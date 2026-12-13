import { z } from "zod";
import { isDeepStrictEqual } from "node:util";
import { fetchPinnedExternalUrl, readBoundedText } from "@concord/git";
import {
  remoteOperationSchema,
  type CatalogOperation,
} from "@concord/contracts";

const versions = z.enum(["2025-11-25", "2025-06-18", "2025-03-26"]);
const initialized = z.object({
  protocolVersion: versions,
  capabilities: z.object({ tools: z.object({}) }),
});
const page = z.object({
  tools: z.array(remoteOperationSchema).max(100),
  nextCursor: z.string().min(1).max(1024).optional(),
});

function validateMetadata(
  value: unknown,
  token: string | undefined,
  depth = 0,
) {
  if (
    depth > 32 ||
    (typeof value === "string" &&
      (value.includes("\0") ||
        /[\uD800-\uDFFF]/u.test(value) ||
        (token && value.includes(token)))) ||
    (typeof value === "number" && !Number.isFinite(value))
  )
    throw new Error("Unsafe metadata");
  if (value && typeof value === "object") {
    for (const [key, item] of Object.entries(value)) {
      if (key === "__proto__") throw new Error("Invalid key");
      validateMetadata(key, token, depth + 1);
      validateMetadata(item, token, depth + 1);
    }
  }
}

export async function discoverCatalog(
  current: {
    id: string;
    endpoint: string;
    operations: CatalogOperation[];
    status: string;
    checkedAt: Date | null;
  },
  token: string | undefined,
  reserved: ReadonlySet<string>,
  checkAccess: () => Promise<void>,
) {
  const { id, endpoint } = current;
  const signal = AbortSignal.timeout(10000);
  const headers = new Headers({
    accept: "application/json, text/event-stream",
    "content-type": "application/json",
  });
  if (token) headers.set("authorization", `Bearer ${token}`);
  const unauthenticated = new Error("Authentication required");
  async function send(method: string, requestId?: number, params?: object) {
    if (method !== "initialize") await checkAccess();
    const response = await fetchPinnedExternalUrl(
      endpoint,
      {
        method: "POST",
        headers: new Headers(headers),
        signal,
        body: JSON.stringify({ jsonrpc: "2.0", method, id: requestId, params }),
      },
      {},
    );
    if (!response.ok || requestId === undefined) {
      await response.body?.cancel();
      if (response.status === 401 || response.status === 403)
        throw unauthenticated;
      if (response.status !== 202 || requestId !== undefined)
        throw new Error("MCP request failed");
      return;
    }
    if (method === "initialize") {
      const session = response.headers.get("mcp-session-id");
      if (session)
        headers.set(
          "mcp-session-id",
          z
            .string()
            .regex(/^[!-~]{1,512}$/)
            .parse(session),
        );
    }
    const text = await readBoundedText(response, 128 * 1024);
    const type = response.headers.get("content-type")?.split(";")[0]?.trim();
    const messages =
      type === "text/event-stream"
        ? text
            .split(/\r?\n\r?\n/)
            .map((event) =>
              event
                .split(/\r?\n/)
                .filter((line) => line.startsWith("data:"))
                .map((line) => line.slice(5))
                .join("\n"),
            )
            .filter(Boolean)
        : type === "application/json"
          ? [text]
          : [];
    for (const message of messages) {
      const rpc = z
        .object({
          jsonrpc: z.literal("2.0"),
          id: z.literal(requestId),
          result: z.unknown(),
        })
        .safeParse(JSON.parse(message));
      if (rpc.success) return rpc.data.result;
    }
    throw new Error("Missing MCP response");
  }
  try {
    const hello = initialized.parse(
      await send("initialize", 1, {
        protocolVersion: "2025-11-25",
        capabilities: {},
        clientInfo: { name: "Concord", version: "1" },
      }),
    );
    headers.set("mcp-protocol-version", hello.protocolVersion);
    await send("notifications/initialized");
    const operations: CatalogOperation[] = [];
    let changed = current.status === "changed";
    let cursor: string | undefined;
    for (let request = 2; request <= 5; request++) {
      const payload = await send("tools/list", request, { cursor });
      validateMetadata(payload, token);
      const result = page.parse(payload);
      for (const tool of result.tools) {
        if (
          reserved.has(tool.name) ||
          operations.some((op) => op.name === tool.name)
        )
          throw new Error("Tool name collision");
        if (operations.length >= 100) throw new Error("Catalog too large");
        const previous = current.operations.find((op) => op.name === tool.name);
        const operation = {
          ...tool,
          identity: `mcp:${id}:${tool.name}`,
          approved: previous?.approved ?? false,
        };
        if (!isDeepStrictEqual(previous, operation)) {
          if (current.checkedAt) changed = true;
          operation.approved = false;
        }
        operations.push(operation);
      }
      if (!result.nextCursor) {
        if (current.operations.length > operations.length) changed = true;
        return {
          status: changed ? ("changed" as const) : ("disabled" as const),
          operations,
        };
      }
      cursor = result.nextCursor;
    }
    throw new Error("Too many catalog pages");
  } catch (error) {
    return {
      status:
        error === unauthenticated
          ? ("unauthenticated" as const)
          : ("unreachable" as const),
      operations: [],
    };
  }
}
