import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";
import { createInterface } from "node:readline";
import { PassThrough } from "node:stream";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, test, vi } from "vitest";
import { createAcpBridge } from "./bridge.js";
import { consumeSseStream } from "./werkli-client.js";
import { parseBridgeConfig } from "./config.js";
import { stripWorktreePaths } from "./paths.js";

test("delivers split UTF-8 events with CR and CRLF delimiters in order", async () => {
  const bytes = new TextEncoder().encode(
    "event: change\rdata: café\rdata: next\r\rdata: done\r\n\r\n",
  );
  const events: string[] = [];
  await consumeSseStream(
    new ReadableStream({
      start(controller) {
        for (const byte of bytes) controller.enqueue(Uint8Array.of(byte));
        controller.close();
      },
    }),
    async ({ event, data }) => {
      if (event === "change")
        await new Promise((resolve) => setImmediate(resolve));
      events.push(`${event}:${data}`);
    },
  );
  expect(events).toEqual(["change:café\nnext", "message:done"]);
});

const workspaceOneId = "10000000-0000-4000-8000-000000000001";
const acmeWorkspaceId = "10000000-0000-4000-8000-000000000002";
const cliWorkspaceId = "10000000-0000-4000-8000-000000000003";
const personalProfileId = "10000000-0000-4000-8000-000000000013";
const botProfileId = "10000000-0000-4000-8000-000000000004";
const scheduleId = "10000000-0000-4000-8000-000000000005";
const scheduleRunId = "10000000-0000-4000-8000-000000000006";
const collaborativeThreadId = "10000000-0000-4000-8000-000000000007";
const scheduledThreadId = "10000000-0000-4000-8000-000000000008";
const configThreadId = "10000000-0000-4000-8000-000000000009";
const newThreadId = "10000000-0000-4000-8000-000000000010";
const promptThreadId = "10000000-0000-4000-8000-000000000011";
const cliThreadId = "10000000-0000-4000-8000-000000000012";

const threadDefaults = {
  agentProfileId: botProfileId,
  activeProvider: null,
  activeModel: null,
  modelOverride: null,
  branch: "main",
  baseBranch: "main",
  permissionMode: "supervised",
  pullRequestNumber: null,
  pullRequestUrl: null,
  busy: false,
  pendingQuestionCount: 0,
  pendingApprovalCount: 0,
  createdAt: "2026-12-01T00:00:00.000Z",
} as const;

function createStdioHarness(
  config = {
    url: "http://127.0.0.1:1",
    workspaceId: workspaceOneId,
    token: "werkli_pat_test",
  },
) {
  const input = new PassThrough();
  const output = new PassThrough();
  const stderr = new PassThrough();

  const received: Record<string, unknown>[] = [];
  createInterface({ input: output }).on("line", (line) => {
    if (line.trim()) received.push(JSON.parse(line));
  });

  let stderrText = "";
  stderr.setEncoding("utf8");
  stderr.on("data", (chunk: string) => {
    stderrText += chunk;
  });

  const bridge = createAcpBridge({ config, input, output, stderr });

  const sendRaw = (line: string) => {
    input.write(`${line}\n`);
  };

  const send = (message: unknown) => {
    sendRaw(JSON.stringify(message));
  };

  const waitForMessage = (
    predicate: (msg: Record<string, unknown>) => boolean,
    timeout = 3_000,
  ) => vi.waitUntil(() => received.find(predicate), { timeout, interval: 10 });

  return {
    bridge,
    input,
    output,
    stderr,
    received,
    getStderr: () => stderrText,
    sendRaw,
    send,
    waitForMessage,
    close: async () => {
      input.end();
      await bridge.close();
    },
  };
}

describe("parseBridgeConfig", () => {
  test("rejects remote HTTP endpoints for bearer credentials", () => {
    expect(
      parseBridgeConfig([], {
        WERKLI_URL: "http://werkli.example",
        WERKLI_WORKSPACE_ID: "workspace",
        WERKLI_TOKEN: "token",
      }).kind,
    ).toBe("error");
  });
  test("reads WERKLI_URL, WERKLI_WORKSPACE_ID, and WERKLI_TOKEN from env and trims trailing slash", () => {
    const result = parseBridgeConfig([], {
      WERKLI_URL: "https://werkli.example.com///",
      WERKLI_WORKSPACE_ID: "ws-123",
      WERKLI_TOKEN: "werkli_pat_secret",
    });

    expect(result).toEqual({
      kind: "config",
      config: {
        url: "https://werkli.example.com",
        workspaceId: "ws-123",
        token: "werkli_pat_secret",
      },
    });
  });

  test("CLI flags override env vars and support --flag=value and --flag value forms", () => {
    const result = parseBridgeConfig(
      [
        "--url=http://127.0.0.1:4100/",
        "--workspace-id",
        "ws-override",
        "--token",
        "werkli_pat_cli",
      ],
      {
        WERKLI_URL: "https://ignored.example.com",
        WERKLI_WORKSPACE_ID: "ws-env",
        WERKLI_TOKEN: "werkli_pat_env",
      },
    );

    expect(result).toEqual({
      kind: "config",
      config: {
        url: "http://127.0.0.1:4100",
        workspaceId: "ws-override",
        token: "werkli_pat_cli",
      },
    });
  });

  test("returns error when required configuration is missing", () => {
    const result = parseBridgeConfig([], {});
    expect(result.kind).toBe("error");
    if (result.kind === "error") {
      expect(result.message).toContain("WERKLI_URL");
      expect(result.message).toContain("WERKLI_WORKSPACE_ID");
      expect(result.message).toContain("WERKLI_TOKEN");
    }
  });

  test("supports --help and --version flags", () => {
    expect(parseBridgeConfig(["--help"], {}).kind).toBe("help");
    expect(parseBridgeConfig(["--version"], {}).kind).toBe("version");
  });
});

describe("ACP stdio framing and initialize", () => {
  test("recovers from invalid frames and negotiates capabilities on the same stream", async () => {
    const h = createStdioHarness();
    try {
      h.sendRaw("{not valid json");
      const malformed = await h.waitForMessage((m) => "error" in m);
      expect(malformed).toEqual({
        jsonrpc: "2.0",
        id: null,
        error: { code: -32700, message: expect.any(String) },
      });
      h.send([
        { jsonrpc: "2.0", id: 1, method: "initialize", params: {} },
        { jsonrpc: "2.0", id: 2, method: "session/list", params: {} },
      ]);

      const batch = await h.waitForMessage(
        (m) => m !== malformed && "error" in m,
      );
      expect(batch).toEqual({
        jsonrpc: "2.0",
        id: null,
        error: {
          code: -32600,
          message: expect.stringContaining("batch"),
        },
      });
      h.send({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: 1,
          clientCapabilities: {
            fs: { readTextFile: true, writeTextFile: true },
            terminal: true,
          },
          clientInfo: { name: "t3-code", version: "1.0.0" },
        },
      });

      const res = await h.waitForMessage((m) => m.id === 1);
      expect(res).toEqual({
        jsonrpc: "2.0",
        id: 1,
        result: {
          protocolVersion: 1,
          agentCapabilities: {
            loadSession: true,
            _meta: { werkli: { readReport: "_werkli/read_report" } },
            sessionCapabilities: {
              list: {},
            },
          },
          agentInfo: {
            name: "werkli-acp",
            title: "Werkli Workbench",
            version: "0.0.0",
          },
          authMethods: [],
        },
      });

      h.send({ jsonrpc: "2.0", id: 2, method: "unknown/method", params: {} });
      const unknown = await h.waitForMessage((m) => m.id === 2);
      expect(unknown).toEqual({
        jsonrpc: "2.0",
        id: 2,
        error: {
          code: -32601,
          message: expect.stringContaining("unknown/method"),
        },
      });
    } finally {
      await h.close();
    }
  });
});

interface FakeWerkliRequest {
  method: string;
  url: string;
  authorization?: string;
  body?: unknown;
}

interface FakeWerkliServer {
  url: string;
  requests: FakeWerkliRequest[];
  sseClients: Map<string, Set<ServerResponse>>;
  pushSse: (threadId: string, event: string, data: unknown) => void;
  close: () => Promise<void>;
}

interface FakeRouteResult {
  status: number;
  body: unknown;
}

async function startFakeWerkliServer(handlers: {
  basePath?: string;
  stallRequest?: (
    request: FakeWerkliRequest,
    response: ServerResponse,
  ) => boolean;
  threads?: unknown[];
  threadDetails?: Record<string, unknown>;
  earlierPages?: Record<string, unknown>;
  agents?: unknown[];
  authStatus?: { status: number; code: string; message: string };
  onCreateThread?: (
    body: unknown,
    req: FakeWerkliRequest,
  ) => FakeRouteResult | Promise<FakeRouteResult>;
  onPatchThread?: (
    threadId: string,
    body: unknown,
    req: FakeWerkliRequest,
  ) => FakeRouteResult | Promise<FakeRouteResult>;
  onPostMessage?: (
    threadId: string,
    body: unknown,
    req: FakeWerkliRequest,
  ) => FakeRouteResult | Promise<FakeRouteResult>;
  messageReceipt?: (
    requestId: string,
  ) => FakeRouteResult | Promise<FakeRouteResult>;
  onAbortThread?: (
    threadId: string,
    req: FakeWerkliRequest,
  ) => FakeRouteResult | Promise<FakeRouteResult>;
  onRespondQuestion?: (
    threadId: string,
    taskId: string,
    body: unknown,
    req: FakeWerkliRequest,
  ) => FakeRouteResult | Promise<FakeRouteResult>;
  onReviewCommand?: (
    sessionId: string,
    commandId: string,
    action: "approve" | "deny",
    body: unknown,
    req: FakeWerkliRequest,
  ) => FakeRouteResult | Promise<FakeRouteResult>;
}): Promise<FakeWerkliServer> {
  const requests: FakeWerkliRequest[] = [];
  const sseClients = new Map<string, Set<ServerResponse>>();

  const readJsonBody = async (req: IncomingMessage): Promise<unknown> => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
    if (chunks.length === 0) return undefined;
    const raw = Buffer.concat(chunks).toString("utf8").trim();
    if (!raw) return undefined;
    return JSON.parse(raw) as unknown;
  };

  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    void (async () => {
      const reqUrl = req.url ?? "/";
      const body =
        req.method === "POST" || req.method === "PATCH"
          ? await readJsonBody(req)
          : undefined;
      const recorded: FakeWerkliRequest = {
        method: req.method ?? "GET",
        url: reqUrl,
        ...(req.headers.authorization !== undefined
          ? { authorization: req.headers.authorization }
          : {}),
        ...(body !== undefined ? { body } : {}),
      };
      requests.push(recorded);
      if (handlers.stallRequest?.(recorded, res)) return;

      if (handlers.authStatus) {
        res.writeHead(handlers.authStatus.status, {
          "Content-Type": "application/json",
        });
        res.end(
          JSON.stringify({
            error: {
              code: handlers.authStatus.code,
              message: handlers.authStatus.message,
            },
          }),
        );
        return;
      }

      const parsedUrl = new URL(reqUrl, "http://127.0.0.1");
      if (
        handlers.basePath &&
        parsedUrl.pathname.startsWith(`${handlers.basePath}/`)
      ) {
        parsedUrl.pathname = parsedUrl.pathname.slice(handlers.basePath.length);
      }
      if (parsedUrl.pathname.endsWith("/entries") && handlers.earlierPages) {
        const page =
          handlers.earlierPages[parsedUrl.searchParams.get("before") ?? ""];
        res.writeHead(page ? 200 : 404, { "Content-Type": "application/json" });
        res.end(JSON.stringify(page));
        return;
      }

      const agentsMatch = parsedUrl.pathname.match(
        /^\/api\/workspaces\/([^/]+)\/agents$/,
      );
      if (agentsMatch && req.method === "GET") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify(handlers.agents ?? []));
        return;
      }

      const listMatch = parsedUrl.pathname.match(
        /^\/api\/workspaces\/([^/]+)\/workbench\/threads$/,
      );
      if (listMatch && req.method === "GET") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify(handlers.threads ?? []));
        return;
      }
      if (listMatch && req.method === "POST" && handlers.onCreateThread) {
        const result = await handlers.onCreateThread(body, recorded);
        res.writeHead(result.status, { "Content-Type": "application/json" });
        res.end(JSON.stringify(result.body));
        return;
      }

      const detailMatch = parsedUrl.pathname.match(
        /^\/api\/workspaces\/([^/]+)\/workbench\/threads\/([^/]+)$/,
      );
      if (detailMatch && req.method === "GET") {
        const threadId = decodeURIComponent(detailMatch[2]!);
        const detail = handlers.threadDetails?.[threadId];
        if (!detail) {
          res.writeHead(404, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              error: {
                code: "thread_not_found",
                message: "Interactive thread not found",
              },
            }),
          );
          return;
        }
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify(detail));
        return;
      }
      if (detailMatch && req.method === "PATCH" && handlers.onPatchThread) {
        const threadId = decodeURIComponent(detailMatch[2]!);
        const result = await handlers.onPatchThread(threadId, body, recorded);
        res.writeHead(result.status, { "Content-Type": "application/json" });
        res.end(JSON.stringify(result.body));
        return;
      }

      const messagesMatch = parsedUrl.pathname.match(
        /^\/api\/workspaces\/([^/]+)\/workbench\/threads\/([^/]+)\/messages$/,
      );
      const receiptMatch = parsedUrl.pathname.match(/\/messages\/([^/]+)$/);
      if (receiptMatch && req.method === "GET" && handlers.messageReceipt) {
        const result = await handlers.messageReceipt(receiptMatch[1]!);
        res.writeHead(result.status, { "Content-Type": "application/json" });
        res.end(JSON.stringify(result.body));
        return;
      }
      if (messagesMatch && req.method === "POST" && handlers.onPostMessage) {
        const threadId = decodeURIComponent(messagesMatch[2]!);
        const result = await handlers.onPostMessage(threadId, body, recorded);
        res.writeHead(result.status, { "Content-Type": "application/json" });
        res.end(JSON.stringify(result.body));
        return;
      }

      const abortMatch = parsedUrl.pathname.match(
        /^\/api\/workspaces\/([^/]+)\/workbench\/threads\/([^/]+)\/abort$/,
      );
      if (abortMatch && req.method === "POST" && handlers.onAbortThread) {
        const threadId = decodeURIComponent(abortMatch[2]!);
        const result = await handlers.onAbortThread(threadId, recorded);
        res.writeHead(result.status, { "Content-Type": "application/json" });
        res.end(JSON.stringify(result.body));
        return;
      }

      const questionMatch = parsedUrl.pathname.match(
        /^\/api\/workspaces\/([^/]+)\/workbench\/threads\/([^/]+)\/questions\/([^/]+)\/respond$/,
      );
      if (
        questionMatch &&
        req.method === "POST" &&
        handlers.onRespondQuestion
      ) {
        const threadId = decodeURIComponent(questionMatch[2]!);
        const taskId = decodeURIComponent(questionMatch[3]!);
        const result = await handlers.onRespondQuestion(
          threadId,
          taskId,
          body,
          recorded,
        );
        res.writeHead(result.status, { "Content-Type": "application/json" });
        res.end(JSON.stringify(result.body));
        return;
      }

      const commandReviewMatch = parsedUrl.pathname.match(
        /^\/api\/workspaces\/([^/]+)\/analysis-sessions\/([^/]+)\/commands\/([^/]+)\/(approve|deny)$/,
      );
      if (
        commandReviewMatch &&
        req.method === "POST" &&
        handlers.onReviewCommand
      ) {
        const sessionId = decodeURIComponent(commandReviewMatch[2]!);
        const commandId = decodeURIComponent(commandReviewMatch[3]!);
        const action = commandReviewMatch[4]! as "approve" | "deny";
        const result = await handlers.onReviewCommand(
          sessionId,
          commandId,
          action,
          body,
          recorded,
        );
        res.writeHead(result.status, { "Content-Type": "application/json" });
        res.end(JSON.stringify(result.body));
        return;
      }

      const streamMatch = parsedUrl.pathname.match(
        /^\/api\/workspaces\/([^/]+)\/workbench\/threads\/([^/]+)\/stream$/,
      );
      if (streamMatch && req.method === "GET") {
        const threadId = decodeURIComponent(streamMatch[2]!);
        res.writeHead(200, {
          "Content-Type": "text/event-stream",
          "Cache-Control": "no-cache",
          Connection: "keep-alive",
        });
        res.write(": connected\n\n");
        let clients = sseClients.get(threadId);
        if (!clients) {
          clients = new Set();
          sseClients.set(threadId, clients);
        }
        clients.add(res);
        req.on("close", () => {
          clients?.delete(res);
        });
        return;
      }

      res.writeHead(404, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({ error: { code: "not_found", message: "Not found" } }),
      );
    })();
  });

  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const addr = server.address() as AddressInfo;

  return {
    url: `http://127.0.0.1:${addr.port}`,
    requests,
    sseClients,
    pushSse(threadId: string, event: string, data: unknown) {
      const clients = sseClients.get(threadId);
      if (!clients) return;
      const frame = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
      for (const client of clients) {
        if (!client.writableEnded && !client.destroyed) {
          client.write(frame);
        }
      }
    },
    async close() {
      for (const clients of sseClients.values()) {
        for (const client of clients) {
          client.end();
        }
      }
      sseClients.clear();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

describe("ACP session/list", () => {
  const servers: FakeWerkliServer[] = [];
  afterEach(async () => {
    while (servers.length > 0) {
      await servers.pop()!.close();
    }
  });

  test("lists collaborative threads and scheduled Runs with bearer auth and ignores client cwd", async () => {
    const threads = [
      {
        ...threadDefaults,
        id: collaborativeThreadId,
        number: 7,
        url: "/workspace-one/workbench/7",
        workspaceId: workspaceOneId,
        title: "Fix checkout race condition",
        status: "active",
        branch: "workbench/fix-checkout",
        baseBranch: "main",
        busy: false,
        scheduleId: null,
        scheduleName: null,
        scheduleRunId: null,
        createdBy: { id: "u-1", name: "Alice", email: "alice@example.test" },
        createdAt: "2026-12-01T10:00:00.000Z",
        updatedAt: "2026-12-01T12:00:00.000Z",
      },
      {
        ...threadDefaults,
        id: scheduledThreadId,
        number: 8,
        url: "/workspace-one/workbench/8",
        workspaceId: workspaceOneId,
        title: "Nightly Spec Drift Check",
        status: "active",
        branch: "workbench/nightly-drift",
        baseBranch: "main",
        busy: true,
        scheduleId: scheduleId,
        scheduleName: "Nightly Drift",
        scheduleRunId: scheduleRunId,
        createdBy: { id: "u-2", name: "Bob", email: "bob@example.test" },
        createdAt: "2026-12-01T02:00:00.000Z",
        updatedAt: "2026-12-01T02:15:00.000Z",
      },
    ];
    const fake = await startFakeWerkliServer({
      basePath: "/werkli",
      threads,
    });
    servers.push(fake);

    const h = createStdioHarness({
      url: `${fake.url}/werkli`,
      workspaceId: workspaceOneId,
      token: "werkli_pat_list_token",
    });

    try {
      h.send({
        jsonrpc: "2.0",
        id: 10,
        method: "session/list",
        params: { cwd: "/Users/dev/local-project" },
      });

      const res = await h.waitForMessage((m) => m.id === 10);
      expect(res).toEqual({
        jsonrpc: "2.0",
        id: 10,
        result: {
          sessions: [
            expect.objectContaining({
              sessionId: collaborativeThreadId,
              _meta: {
                werkli: expect.objectContaining({
                  url: `${fake.url}/werkli/workspace-one/workbench/7`,
                }),
              },
              cwd: "/",
              title: "Fix checkout race condition",
              updatedAt: "2026-12-01T12:00:00.000Z",
            }),
            expect.objectContaining({
              sessionId: scheduledThreadId,
              cwd: "/",
              title: "Nightly Spec Drift Check",
              updatedAt: "2026-12-01T02:15:00.000Z",
            }),
          ],
        },
      });

      expect(fake.requests).toEqual([
        {
          method: "GET",
          url: `/werkli/api/workspaces/${workspaceOneId}/workbench/threads`,
          authorization: "Bearer werkli_pat_list_token",
        },
      ]);
      threads.length = 0;
      h.send({ jsonrpc: "2.0", id: 11, method: "session/list", params: {} });
      expect(await h.waitForMessage((m) => m.id === 11)).toEqual({
        jsonrpc: "2.0",
        id: 11,
        result: { sessions: [] },
      });
    } finally {
      await h.close();
    }
  });

  test("rejects a noncanonical Workbench browser path", async () => {
    const fake = await startFakeWerkliServer({
      threads: [
        {
          ...threadDefaults,
          id: "10000000-0000-4000-8000-000000000049",
          number: 1,
          workspaceId: workspaceOneId,
          url: `/workspaces/${workspaceOneId}/workbench/thread-1`,
          title: "Thread",
          status: "active",
          updatedAt: "2026-12-01T12:00:00.000Z",
        },
      ],
    });
    servers.push(fake);
    const h = createStdioHarness({
      url: fake.url,
      workspaceId: workspaceOneId,
      token: "werkli_pat_list_token",
    });
    try {
      h.send({ jsonrpc: "2.0", id: 10, method: "session/list", params: {} });
      const response = await h.waitForMessage((m) => m.id === 10);
      expect(response).toHaveProperty("error");
    } finally {
      await h.close();
    }
  });

  test("returns clear ACP auth error when Werkli rejects the token", async () => {
    const fake = await startFakeWerkliServer({
      authStatus: {
        status: 401,
        code: "token_expired",
        message: "Workspace access token has expired",
      },
    });
    servers.push(fake);

    const h = createStdioHarness({
      url: fake.url,
      workspaceId: workspaceOneId,
      token: "werkli_pat_expired",
    });

    try {
      h.send({ jsonrpc: "2.0", id: 11, method: "session/list", params: {} });
      const res = await h.waitForMessage((m) => m.id === 11);
      expect(res).toEqual({
        jsonrpc: "2.0",
        id: 11,
        error: {
          code: -32000,
          message: expect.stringContaining("expired"),
          data: {
            status: 401,
            code: "token_expired",
          },
        },
      });
    } finally {
      await h.close();
    }
  });
});

describe("ACP session/load replay, live SSE streaming, and path stripping", () => {
  test.each(["werkli", "concord"])(
    "strips only complete local %s worktree paths",
    (prefix) => {
      const root = `/${prefix}-worktrees/demo`;
      const checkout = `${root}/threads/task/worktree`;
      const text = [
        `https://docs.example${root}/barely.txt`,
        `https://docs.example/O'Neil${checkout}/README`,
        `${root}/barely.txt`,
        `${root}/bare,backup.txt`,
        `${checkout}.json`,
        `${checkout}[1].json`,
        `${checkout}'s-copy.json`,
        `${checkout}].json`,
        `${checkout}).txt`,
        `${checkout}:2026.json`,
        `${checkout})[1].json`,
      ].join(" ");
      const context = { workspaceId: "demo", threadId: "task" };
      expect(
        stripWorktreePaths(
          `[root](${checkout})[docs](https://docs.example)`,
          context,
        ),
      ).toBe("[root](.)[docs](https://docs.example)");
      expect(
        stripWorktreePaths(
          JSON.stringify({ cwd: checkout, ok: true }),
          context,
        ),
      ).toBe('{"cwd":".","ok":true}');
      expect(
        stripWorktreePaths(
          `|[docs](https://docs.example)|${checkout}/README|`,
          context,
        ),
      ).toBe("|[docs](https://docs.example)|README|");
      expect(
        stripWorktreePaths(
          `[docs](https://docs.example)![plot](${checkout}/plot.png)`,
          context,
        ),
      ).toBe("[docs](https://docs.example)![plot](plot.png)");
      expect(
        stripWorktreePaths(
          `[docs](https://docs.example)[file](${checkout}/README) in ${checkout}.`,
          context,
        ),
      ).toBe("[docs](https://docs.example)[file](README) in ..");
      expect(
        stripWorktreePaths(
          `${text} ${root}/bare/HEAD ${checkout}/src/a.ts`,
          context,
        ),
      ).toBe(`${text} HEAD src/a.ts`);
      expect(
        stripWorktreePaths(text, { ...context, knownPrefixes: [checkout] }),
      ).toBe(text);
    },
  );

  const servers: FakeWerkliServer[] = [];
  afterEach(async () => {
    while (servers.length > 0) {
      await servers.pop()!.close();
    }
  });

  test("replays history with stripped server worktree paths and streams live multiplayer updates", async () => {
    const workspaceId = acmeWorkspaceId;
    const threadId = "10000000-0000-4000-8000-000000000050";
    const worktreeRoot = `/var/lib/werkli-worktrees/${workspaceId}/threads/${threadId}/worktree`;

    const initialItems = [
      {
        id: "item-1",
        kind: "user",
        text: "",
        attachments: [{ name: "checkout.txt" }],
        images: [{ index: 0, mimeType: "image/png" }],
        author: { id: "u-1", name: "Alice", email: "alice@example.test" },
      },
      {
        id: "item-2",
        kind: "thinking",
        text: `Inspecting ${worktreeRoot}/src/checkout.ts`,
      },
      {
        id: "item-3",
        kind: "tool_call",
        toolName: "read",
        toolCallId: "call-read-1",
        text: JSON.stringify({
          path: `${worktreeRoot}/src/checkout.ts`,
          cwd: worktreeRoot,
        }),
      },
      {
        id: "item-4",
        kind: "tool_result",
        toolName: "read",
        toolCallId: "call-read-1",
        text: `File: ${worktreeRoot}/src/checkout.ts\n--- a/${worktreeRoot}/src/checkout.ts\n+++ b/${worktreeRoot}/src/checkout.ts\nexport function checkout() {}`,
        isError: false,
      },
      {
        id: "item-5",
        kind: "assistant",
        text: `I inspected ${worktreeRoot}/src/checkout.ts and found the issue.`,
      },
    ];

    const fake = await startFakeWerkliServer({
      earlierPages: {
        "3": { items: initialItems.slice(0, 2), beforeEntryId: null },
      },
      threadDetails: {
        [threadId]: {
          thread: {
            ...threadDefaults,
            id: threadId,
            number: 42,
            url: "/workspace-one/workbench/42",
            workspaceId,
            title: "Checkout fix",
            status: "active",
            branch: "workbench/checkout-fix",
            baseBranch: "main",
            updatedAt: "2026-12-01T12:00:00.000Z",
          },
          view: {
            busy: false,
            streamingText: "",
            activeTools: [],
            pendingQuestions: [],
            beforeEntryId: "3",
            items: initialItems.slice(2),
          },
          diff: { files: [] },
          commands: [],
        },
      },
    });
    servers.push(fake);

    const h = createStdioHarness({
      url: fake.url,
      workspaceId,
      token: "werkli_pat_read",
    });

    try {
      h.send({
        jsonrpc: "2.0",
        id: 20,
        method: "session/load",
        params: {
          sessionId: threadId,
          cwd: "/Users/dev/should-be-ignored",
          mcpServers: [],
        },
      });

      const loadRes = await h.waitForMessage((m) => m.id === 20);
      expect(loadRes).toEqual({
        jsonrpc: "2.0",
        id: 20,
        result: {},
      });

      const loadResIndex = h.received.findIndex((m) => m.id === 20);
      const replayUpdates = h.received
        .slice(0, loadResIndex)
        .filter((m) => m.method === "session/update")
        .map((m) => (m.params as { update: Record<string, unknown> }).update);

      expect(replayUpdates).toHaveLength(5);
      expect(replayUpdates[0]).toMatchObject({
        sessionUpdate: "user_message_chunk",
        content: {
          type: "text",
          text: "Image 1: image/png\nAttachment: checkout.txt",
        },
      });
      expect(replayUpdates[1]).toMatchObject({
        sessionUpdate: "agent_thought_chunk",
        content: { type: "text", text: "Inspecting src/checkout.ts" },
      });
      expect(replayUpdates[2]).toMatchObject({
        sessionUpdate: "tool_call",
        toolCallId: "call-read-1",
        kind: "read",
        status: "in_progress",
        rawInput: {
          path: "src/checkout.ts",
          cwd: ".",
        },
        locations: [{ path: "src/checkout.ts" }],
      });
      expect(replayUpdates[3]).toMatchObject({
        sessionUpdate: "tool_call_update",
        toolCallId: "call-read-1",
        status: "completed",
      });
      expect(replayUpdates[4]).toMatchObject({
        sessionUpdate: "agent_message_chunk",
        content: {
          type: "text",
          text: "I inspected src/checkout.ts and found the issue.",
        },
      });

      expect(JSON.stringify(replayUpdates)).not.toContain(
        "/var/lib/werkli-worktrees",
      );
      expect(JSON.stringify(replayUpdates)).not.toContain(worktreeRoot);

      const teammateItem = {
        id: "item-6",
        kind: "user",
        text: "Please also run the tests",
        author: { id: "u-2", name: "Bob", email: "bob@example.test" },
      };

      fake.pushSse(threadId, "update", {
        busy: true,
        streamingText: "Running ",
        activeTools: [],
        pendingQuestions: [],
        items: [...initialItems, teammateItem],
      });

      await h.waitForMessage(
        (m) =>
          m.method === "session/update" &&
          (m.params as { update: { content?: { text?: string } } }).update
            .content?.text === "Running ",
      );

      fake.pushSse(threadId, "update", {
        busy: true,
        streamingText: "Running tests now.",
        activeTools: [
          {
            id: "call-bash-2",
            name: "bash",
            status: "running",
            output: `Checking ${worktreeRoot}/src/checkout.test.ts`,
          },
        ],
        pendingQuestions: [],
        items: [...initialItems, teammateItem],
      });

      await h.waitForMessage(
        (m) =>
          m.method === "session/update" &&
          (m.params as { update: { toolCallId?: string } }).update
            .toolCallId === "call-bash-2",
      );

      fake.pushSse(threadId, "update", {
        busy: false,
        streamingText: "",
        activeTools: [],
        pendingQuestions: [],
        items: [
          ...initialItems,
          teammateItem,
          {
            id: "item-7",
            kind: "tool_result",
            toolName: "bash",
            toolCallId: "call-bash-2",
            text: `PASS ${worktreeRoot}/src/checkout.test.ts`,
            isError: false,
          },
          {
            id: "item-8",
            kind: "assistant",
            text: "Running tests now.",
          },
        ],
      });

      await h.waitForMessage(
        (m) =>
          m.method === "session/update" &&
          (m.params as { update: { toolCallId?: string; status?: string } })
            .update.toolCallId === "call-bash-2" &&
          (m.params as { update: { status?: string } }).update.status ===
            "completed",
      );

      const liveUpdates = h.received
        .slice(loadResIndex + 1)
        .filter((m) => m.method === "session/update")
        .map((m) => (m.params as { update: Record<string, unknown> }).update);

      const userChunks = liveUpdates.filter(
        (u) => u.sessionUpdate === "user_message_chunk",
      );
      expect(userChunks).toHaveLength(1);
      expect(userChunks[0]).toMatchObject({
        content: { type: "text", text: "Please also run the tests" },
      });

      const assistantText = liveUpdates
        .filter((u) => u.sessionUpdate === "agent_message_chunk")
        .map((u) => (u.content as { text: string }).text)
        .join("");
      expect(assistantText).toBe("Running tests now.");

      expect(JSON.stringify(liveUpdates)).not.toContain(
        "/var/lib/werkli-worktrees",
      );
      expect(JSON.stringify(liveUpdates)).toContain("src/checkout.test.ts");
    } finally {
      await h.close();
    }
  });

  test("returns -32602 for missing sessionId and -32002 for unknown thread", async () => {
    const fake = await startFakeWerkliServer({ threadDetails: {} });
    servers.push(fake);

    const h = createStdioHarness({
      url: fake.url,
      workspaceId: workspaceOneId,
      token: "werkli_pat_read",
    });

    try {
      h.send({ jsonrpc: "2.0", id: 21, method: "session/load", params: {} });
      const invalid = await h.waitForMessage((m) => m.id === 21);
      expect(invalid).toMatchObject({
        jsonrpc: "2.0",
        id: 21,
        error: { code: -32602 },
      });

      h.send({
        jsonrpc: "2.0",
        id: 22,
        method: "session/load",
        params: { sessionId: "missing-thread", cwd: "/tmp" },
      });
      const notFound = await h.waitForMessage((m) => m.id === 22);
      expect(notFound).toMatchObject({
        jsonrpc: "2.0",
        id: 22,
        error: {
          code: -32002,
          data: { status: 404, code: "thread_not_found" },
        },
      });
    } finally {
      await h.close();
    }
  });
});

describe("ACP interactive turns — session/new, session/prompt, session/cancel, configOptions", () => {
  const servers: FakeWerkliServer[] = [];
  afterEach(async () => {
    while (servers.length > 0) {
      await servers.pop()!.close();
    }
  });

  const sampleAgents = [
    {
      id: botProfileId,
      workspaceId: workspaceOneId,
      scope: "workspace_bot",
      ownerUserId: null,
      name: "Alpha Bot",
      provider: "openai-completions",
      model: "gpt-4o-mini",
      baseUrl: null,
      enabled: true,
      allowedCapabilities: ["core"],
      hasCredential: true,
      createdAt: "2026-12-01T00:00:00.000Z",
      updatedAt: "2026-12-01T00:00:00.000Z",
    },
    {
      id: "profile-disabled",
      workspaceId: workspaceOneId,
      scope: "workspace_bot",
      ownerUserId: null,
      name: "Disabled Bot",
      provider: "openai-completions",
      model: "gpt-3.5-turbo",
      baseUrl: null,
      enabled: false,
      allowedCapabilities: ["core"],
      hasCredential: true,
      createdAt: "2026-12-01T00:00:00.000Z",
      updatedAt: "2026-12-01T00:00:00.000Z",
    },
    {
      id: personalProfileId,
      workspaceId: workspaceOneId,
      scope: "user_agent",
      ownerUserId: "u-1",
      name: "My Personal Agent",
      provider: "anthropic",
      model: "claude-sonnet-4-5",
      baseUrl: null,
      enabled: true,
      allowedCapabilities: ["core"],
      hasCredential: true,
      createdAt: "2026-12-01T00:00:00.000Z",
      updatedAt: "2026-12-01T00:00:00.000Z",
    },
  ];

  test("session/new creates an idle Workbench thread, subscribes to SSE, returns sessionId + configOptions, and rejects read-only tokens", async () => {
    const fake = await startFakeWerkliServer({
      agents: sampleAgents,
      onCreateThread: (_body, req) => {
        if (req.authorization === "Bearer werkli_pat_readonly") {
          return {
            status: 403,
            body: {
              error: {
                code: "insufficient_scope",
                message: "Token requires workbench:write scope",
              },
            },
          };
        }
        return {
          status: 201,
          body: {
            id: newThreadId,
            number: 99,
            url: "/workspace-one/workbench/99",
            title: "New thread",
            branch: "concord/impl-new-thread-thread",
            baseBranch: "main",
            status: "active",
            permissionMode: "supervised",
          },
        };
      },
    });
    servers.push(fake);

    const readOnly = createStdioHarness({
      url: fake.url,
      workspaceId: workspaceOneId,
      token: "werkli_pat_readonly",
    });
    try {
      readOnly.send({
        jsonrpc: "2.0",
        id: 1,
        method: "session/new",
        params: { cwd: "/Users/dev/ignored", mcpServers: [] },
      });
      const errRes = await readOnly.waitForMessage((m) => m.id === 1);
      expect(errRes).toMatchObject({
        jsonrpc: "2.0",
        id: 1,
        error: {
          code: -32000,
          data: { status: 403, code: "insufficient_scope" },
        },
      });
    } finally {
      await readOnly.close();
    }

    const h = createStdioHarness({
      url: fake.url,
      workspaceId: workspaceOneId,
      token: "werkli_pat_write",
    });
    try {
      h.send({
        jsonrpc: "2.0",
        id: 2,
        method: "session/new",
        params: { cwd: "/Users/dev/ignored", mcpServers: [] },
      });
      const res = await h.waitForMessage((m) => m.id === 2);
      expect(res).toEqual({
        jsonrpc: "2.0",
        id: 2,
        result: {
          sessionId: newThreadId,
          configOptions: [
            {
              id: "model",
              name: "Model",
              description: "Authorized Werkli agent profile and model",
              category: "model",
              type: "select",
              currentValue: botProfileId,
              options: [
                {
                  value: botProfileId,
                  name: "Alpha Bot (gpt-4o-mini)",
                  description: "openai-completions · Workspace bot",
                },
                {
                  value: personalProfileId,
                  name: "My Personal Agent (claude-sonnet-4-5)",
                  description: "anthropic · Personal agent",
                },
              ],
            },
          ],
        },
      });

      expect(h.bridge.getSession(newThreadId)?.subscription).not.toBeNull();
      expect(fake.sseClients.get(newThreadId)?.size).toBe(1);
    } finally {
      await h.close();
    }
  });

  test("session/load returns configOptions and session/set_config_option updates the profile and rejects read-only tokens", async () => {
    const patchedBodies: Array<{ threadId: string; body: unknown }> = [];
    const fake = await startFakeWerkliServer({
      agents: sampleAgents,
      threadDetails: {
        [configThreadId]: {
          thread: {
            ...threadDefaults,
            id: configThreadId,
            number: 5,
            url: "/workspace-one/workbench/5",
            workspaceId: workspaceOneId,
            agentProfileId: botProfileId,
            title: "Config test thread",
            status: "active",
            updatedAt: "2026-12-01T12:00:00.000Z",
          },
          view: {
            busy: false,
            streamingText: "",
            activeTools: [],
            pendingQuestions: [],
            items: [],
          },
          diff: { files: [] },
          commands: [],
        },
      },
      onPatchThread: (threadId, body, req) => {
        if (req.authorization === "Bearer werkli_pat_readonly") {
          return {
            status: 403,
            body: {
              error: {
                code: "insufficient_scope",
                message: "Token requires workbench:write scope",
              },
            },
          };
        }
        patchedBodies.push({ threadId, body });
        return {
          status: 200,
          body: {
            id: threadId,
            number: 5,
            title: "Config test thread",
            branch: "main",
            baseBranch: "main",
            status: "active",
            permissionMode: "supervised",
          },
        };
      },
    });
    servers.push(fake);

    const readOnly = createStdioHarness({
      url: fake.url,
      workspaceId: workspaceOneId,
      token: "werkli_pat_readonly",
    });
    try {
      readOnly.send({
        jsonrpc: "2.0",
        id: 1,
        method: "session/load",
        params: { sessionId: configThreadId, cwd: "/tmp", mcpServers: [] },
      });
      const loadRes = await readOnly.waitForMessage((m) => m.id === 1);
      expect(loadRes).toMatchObject({
        jsonrpc: "2.0",
        id: 1,
        result: {
          configOptions: [
            {
              id: "model",
              category: "model",
              type: "select",
              currentValue: botProfileId,
            },
          ],
        },
      });

      readOnly.send({
        jsonrpc: "2.0",
        id: 2,
        method: "session/set_config_option",
        params: {
          sessionId: configThreadId,
          configId: "model",
          value: personalProfileId,
        },
      });
      const errRes = await readOnly.waitForMessage((m) => m.id === 2);
      expect(errRes).toMatchObject({
        jsonrpc: "2.0",
        id: 2,
        error: {
          code: -32000,
          data: { status: 403, code: "insufficient_scope" },
        },
      });
    } finally {
      await readOnly.close();
    }

    const h = createStdioHarness({
      url: fake.url,
      workspaceId: workspaceOneId,
      token: "werkli_pat_write",
    });
    try {
      h.send({
        jsonrpc: "2.0",
        id: 3,
        method: "session/load",
        params: { sessionId: configThreadId, cwd: "/tmp", mcpServers: [] },
      });
      await h.waitForMessage((m) => m.id === 3);

      h.send({
        jsonrpc: "2.0",
        id: 4,
        method: "session/set_config_option",
        params: {
          sessionId: configThreadId,
          configId: "model",
          value: personalProfileId,
        },
      });
      const setRes = await h.waitForMessage((m) => m.id === 4);
      expect(setRes).toMatchObject({
        jsonrpc: "2.0",
        id: 4,
        result: {
          configOptions: [
            {
              id: "model",
              category: "model",
              type: "select",
              currentValue: personalProfileId,
            },
          ],
        },
      });
      expect(patchedBodies).toEqual([
        {
          threadId: configThreadId,
          body: { agentProfileId: personalProfileId },
        },
      ]);
    } finally {
      await h.close();
    }
  });

  test("session/prompt posts prompt, streams thought/tool/text updates, resolves with end_turn, and rejects read-only tokens", async () => {
    const postedMessages: Array<{ threadId: string; body: unknown }> = [];
    const finished = new Set<string>();
    const fake = await startFakeWerkliServer({
      agents: sampleAgents,
      threadDetails: {
        [promptThreadId]: {
          thread: {
            ...threadDefaults,
            id: promptThreadId,
            number: 10,
            url: "/workspace-one/workbench/10",
            workspaceId: workspaceOneId,
            agentProfileId: botProfileId,
            title: "New thread",
            status: "active",
            updatedAt: "2026-12-01T12:00:00.000Z",
          },
          view: {
            busy: false,
            streamingText: "",
            activeTools: [],
            pendingQuestions: [],
            items: [],
          },
          diff: { files: [] },
          commands: [],
        },
      },
      onPatchThread: (threadId) => ({
        status: 200,
        body: {
          id: threadId,
          number: 10,
          title: "New thread",
          branch: "main",
          baseBranch: "main",
          status: "active",
          permissionMode: "supervised",
        },
      }),
      messageReceipt: (requestId) => {
        if (postedMessages.length <= 2)
          return {
            status: 404,
            body: { error: { code: "message_not_found" } },
          };
        return {
          status: 200,
          body: finished.has(requestId)
            ? {
                submissionId: requestId,
                status: "done",
                answerEntryId: "21",
              }
            : { submissionId: requestId, status: "placed" },
        };
      },
      onPostMessage: (threadId, body, req) => {
        if (req.authorization === "Bearer werkli_pat_readonly") {
          return {
            status: 403,
            body: {
              error: {
                code: "insufficient_scope",
                message: "Token requires workbench:write scope",
              },
            },
          };
        }
        postedMessages.push({ threadId, body });
        if (postedMessages.length <= 2) {
          return { status: 503, body: { message: "Temporarily unavailable" } };
        }
        const { requestId } = body as { requestId: string };
        const accepted = {
          status: 202,
          body: {
            submissionId: requestId,
            mode: "follow-up",
            provider: "anthropic",
            model: "claude-sonnet-4-5",
          },
        };
        if (finished.has(requestId)) return accepted;

        setTimeout(() => {
          fake.pushSse(threadId, "update", {
            busy: true,
            streamingText: "",
            activeTools: [],
            pendingQuestions: [],
            items: [
              {
                id: "item-u1",
                kind: "user",
                text: "Explain src/app.ts",
                author: { id: "u-1", name: "Alice" },
              },
              {
                id: "item-t1",
                kind: "thinking",
                text: "Reading src/app.ts first.",
              },
              {
                id: "item-tc1",
                kind: "tool_call",
                toolName: "read",
                toolCallId: "call-1",
                text: JSON.stringify({
                  path: `/var/lib/concord-worktrees/${workspaceOneId}/threads/${promptThreadId}/worktree/src/app.ts`,
                }),
              },
            ],
          });
        }, 10);

        setTimeout(() => {
          fake.pushSse(threadId, "update", {
            busy: true,
            streamingText: "Here is ",
            activeTools: [],
            pendingQuestions: [],
            items: [
              {
                id: "item-u1",
                kind: "user",
                text: "Explain src/app.ts",
                author: { id: "u-1", name: "Alice" },
              },
              {
                id: "item-t1",
                kind: "thinking",
                text: "Reading src/app.ts first.",
              },
              {
                id: "item-tc1",
                kind: "tool_call",
                toolName: "read",
                toolCallId: "call-1",
                text: JSON.stringify({
                  path: `/var/lib/concord-worktrees/${workspaceOneId}/threads/${promptThreadId}/worktree/src/app.ts`,
                }),
              },
              {
                id: "item-tr1",
                kind: "tool_result",
                toolName: "read",
                toolCallId: "call-1",
                text: "export const app = true;",
                isError: false,
              },
            ],
          });
        }, 25);

        setTimeout(() => {
          fake.pushSse(threadId, "update", {
            busy: false,
            lastEntryId: 21,
            streamingText: "",
            activeTools: [],
            pendingQuestions: [],
            items: [
              {
                id: "item-u1",
                kind: "user",
                text: "Explain src/app.ts",
                author: { id: "u-1", name: "Alice" },
              },
              {
                id: "item-t1",
                kind: "thinking",
                text: "Reading src/app.ts first.",
              },
              {
                id: "item-tc1",
                kind: "tool_call",
                toolName: "read",
                toolCallId: "call-1",
                text: JSON.stringify({
                  path: `/var/lib/concord-worktrees/${workspaceOneId}/threads/${promptThreadId}/worktree/src/app.ts`,
                }),
              },
              {
                id: "item-tr1",
                kind: "tool_result",
                toolName: "read",
                toolCallId: "call-1",
                text: "export const app = true;",
                isError: false,
              },
              {
                id: "21",
                kind: "assistant",
                text: "Here is the summary.",
              },
            ],
          });
          finished.add(requestId);
        }, 40);
        return accepted;
      },
    });
    servers.push(fake);

    const readOnly = createStdioHarness({
      url: fake.url,
      workspaceId: workspaceOneId,
      token: "werkli_pat_readonly",
    });
    try {
      readOnly.send({
        jsonrpc: "2.0",
        id: 1,
        method: "session/load",
        params: { sessionId: promptThreadId, cwd: "/tmp", mcpServers: [] },
      });
      await readOnly.waitForMessage((m) => m.id === 1);

      readOnly.send({
        jsonrpc: "2.0",
        id: 2,
        method: "session/prompt",
        params: {
          sessionId: promptThreadId,
          prompt: [{ type: "text", text: "Should fail" }],
        },
      });
      const errRes = await readOnly.waitForMessage((m) => m.id === 2);
      expect(errRes).toMatchObject({
        jsonrpc: "2.0",
        id: 2,
        error: {
          code: -32000,
          data: { status: 403, code: "insufficient_scope" },
        },
      });
    } finally {
      await readOnly.close();
    }

    const h = createStdioHarness({
      url: fake.url,
      workspaceId: workspaceOneId,
      token: "werkli_pat_write",
    });
    try {
      h.send({
        jsonrpc: "2.0",
        id: 3,
        method: "session/load",
        params: { sessionId: promptThreadId, cwd: "/tmp", mcpServers: [] },
      });
      await h.waitForMessage((m) => m.id === 3);

      h.send({
        jsonrpc: "2.0",
        id: 4,
        method: "session/set_config_option",
        params: {
          sessionId: promptThreadId,
          configId: "model",
          value: personalProfileId,
        },
      });
      await h.waitForMessage((m) => m.id === 4);

      const currentStream = h.bridge.getSession(promptThreadId)!.subscription!;
      for (const stream of fake.sseClients.get(promptThreadId)!) stream.end();
      await currentStream.done;
      expect(h.bridge.getSession(promptThreadId)!.subscription).toBeNull();
      const requestId = "ABCDEF00-0000-4000-8000-000000000001";
      const prompt = {
        sessionId: promptThreadId,
        prompt: [{ type: "text", text: "Explain src/app.ts" }],
      };
      const sendPrompt = (id: number, clientRequestId?: string) =>
        h.send({
          jsonrpc: "2.0",
          id,
          method: "session/prompt",
          params: {
            ...prompt,
            ...(clientRequestId
              ? { _meta: { werkli: { requestId: clientRequestId } } }
              : {}),
          },
        });
      sendPrompt(40, "not-a-uuid");
      expect(await h.waitForMessage((m) => m.id === 40)).toMatchObject({
        error: { code: -32602 },
      });
      expect(postedMessages).toHaveLength(0);
      sendPrompt(5, requestId);

      const promptRes = await h.waitForMessage((m) => m.id === 5);
      expect(promptRes).toEqual({
        jsonrpc: "2.0",
        id: 5,
        result: { stopReason: "end_turn" },
      });

      expect(postedMessages).toHaveLength(3);
      for (const message of postedMessages)
        expect(message).toEqual({
          threadId: promptThreadId,
          body: {
            requestId: requestId.toLowerCase(),
            content: "Explain src/app.ts",
            mode: "follow-up",
          },
        });

      const promptResIdx = h.received.findIndex((m) => m.id === 5);
      const updates = h.received
        .slice(0, promptResIdx)
        .filter((m) => m.method === "session/update")
        .map((m) => (m.params as { update: Record<string, unknown> }).update);

      expect(updates).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            sessionUpdate: "agent_thought_chunk",
            content: { type: "text", text: "Reading src/app.ts first." },
          }),
          expect.objectContaining({
            sessionUpdate: "tool_call",
            toolCallId: "call-1",
            kind: "read",
            locations: [{ path: "src/app.ts" }],
          }),
          expect.objectContaining({
            sessionUpdate: "tool_call_update",
            toolCallId: "call-1",
            status: "completed",
          }),
        ]),
      );

      const assistantText = updates
        .filter((u) => u.sessionUpdate === "agent_message_chunk")
        .map((u) => (u.content as { text: string }).text)
        .join("");
      expect(assistantText).toBe("Here is the summary.");
      sendPrompt(44, requestId);
      expect(await h.waitForMessage((m) => m.id === 44)).toMatchObject({
        result: { stopReason: "end_turn" },
      });
      for (const id of [42, 43]) {
        sendPrompt(id);
        expect(await h.waitForMessage((m) => m.id === id)).toMatchObject({
          result: { stopReason: "end_turn" },
        });
      }
      const keys = postedMessages.map(
        ({ body }) => (body as { requestId: string }).requestId,
      );
      expect(new Set(keys).size).toBe(3);
    } finally {
      await h.close();
    }
  });

  test("a bounded stream snapshot fills the journal gap before advancing the receipt cursor", async () => {
    const fake = await startFakeWerkliServer({
      earlierPages: {
        "16": {
          items: [{ id: "16", kind: "assistant", text: "First answer" }],
          beforeEntryId: "15",
          hasEarlier: true,
        },
        "15": {
          items: [{ id: "12", kind: "user", text: "First prompt" }],
          beforeEntryId: "10",
          hasEarlier: true,
        },
      },
    });
    servers.push(fake);
    const h = createStdioHarness({
      url: fake.url,
      workspaceId: workspaceOneId,
      token: "werkli_pat_test",
    });
    try {
      const base = {
        busy: false,
        streamingText: "",
        activeTools: [],
        pendingQuestions: [],
      };
      const session = await h.bridge.attachSessionStream(
        { id: promptThreadId, url: "/ws/workbench/1" },
        { ...base, lastEntryId: 10, items: [] },
      );
      fake.pushSse(promptThreadId, "update", {
        ...base,
        lastEntryId: 19,
        beforeEntryId: "16",
        items: [{ id: "19", kind: "user", text: "Second prompt" }],
      });
      fake.pushSse(promptThreadId, "update", {
        ...base,
        lastEntryId: 21,
        beforeEntryId: "19",
        items: [{ id: "21", kind: "assistant", text: "Second answer" }],
      });
      await h.waitForMessage(
        (m) =>
          m.method === "session/update" &&
          (m.params as { update: { content: { text: string } } }).update.content
            .text === "Second answer",
      );
      expect(
        h.received
          .filter((m) => m.method === "session/update")
          .map(
            (m) =>
              (m.params as { update: { content: { text: string } } }).update
                .content.text,
          ),
      ).toEqual([
        "First prompt",
        "First answer",
        "Second prompt",
        "Second answer",
      ]);
      expect(session.translator.lastDeliveredEntryId).toBe(21);
      expect(
        fake.requests
          .filter((r) => r.url.includes("/entries?"))
          .map((r) => new URL(r.url, fake.url).searchParams.get("before")),
      ).toEqual(["16", "15"]);
    } finally {
      await h.close();
    }
  });

  test("a receipt ahead of the stream replays the prior answer before the accepted prompt and its answer", async () => {
    const postedBodies: unknown[] = [];
    let status = "queued";
    const receiptKeys: string[] = [];
    const answer = {
      id: "34",
      kind: "assistant",
      text: "Handling follow-up... complete.",
    };
    const turnItems = [
      { id: "30", kind: "user", text: "Follow up after Bob" },
      {
        id: "31-call-read",
        kind: "tool_call",
        toolCallId: "read",
        toolName: "read",
        text: "{}",
      },
      {
        id: "32",
        kind: "tool_result",
        toolCallId: "read",
        toolName: "read",
        text: "README contents",
      },
      answer,
    ];
    const threadId = "10000000-0000-4000-8000-000000000051";
    const initialItems = [
      {
        id: "26",
        kind: "user",
        text: "Teammate prompt already running",
        author: { id: "u-2", name: "Bob" },
      },
    ];
    const previousAnswer = {
      id: "28",
      kind: "assistant",
      text: "Done with Bob's task.",
    };

    const fake = await startFakeWerkliServer({
      agents: sampleAgents,
      earlierPages: {
        "34": {
          items: turnItems.slice(2),
          beforeEntryId: "31",
          hasEarlier: true,
        },
        "31": {
          items: [previousAnswer, ...turnItems.slice(0, 2)],
          beforeEntryId: "26",
          hasEarlier: true,
        },
      },
      threadDetails: {
        [threadId]: {
          thread: {
            ...threadDefaults,
            id: threadId,
            number: 11,
            url: "/workspace-one/workbench/11",
            workspaceId: workspaceOneId,
            agentProfileId: botProfileId,
            title: "Busy thread",
            status: "active",
            busy: true,
            updatedAt: "2026-12-01T12:00:00.000Z",
          },
          view: {
            busy: true,
            queuedInputs: 0,
            streamingText: "Working on Bob's task...",
            lastEntryId: 26,
            activeTools: [],
            pendingQuestions: [],
            items: initialItems,
          },
          diff: { files: [] },
          commands: [],
        },
      },
      messageReceipt: (key) => {
        receiptKeys.push(key);
        if (receiptKeys.length === 1) return { status: 503, body: {} };
        return {
          status: 200,
          body: {
            submissionId: "sub-followup-1",
            status,
            ...(status === "done" && {
              answerEntryId: answer.id,
            }),
          },
        };
      },
      onPostMessage: (_tid, body) => {
        postedBodies.push(body);
        return {
          status: 202,
          body: {
            submissionId: "sub-followup-1",
            mode: "follow-up",
            provider: "openai-completions",
            model: "gpt-4o-mini",
          },
        };
      },
    });
    servers.push(fake);

    const h = createStdioHarness({
      url: fake.url,
      workspaceId: workspaceOneId,
      token: "werkli_pat_write",
    });

    try {
      h.send({
        jsonrpc: "2.0",
        id: 1,
        method: "session/load",
        params: { sessionId: threadId, cwd: "/tmp", mcpServers: [] },
      });
      await h.waitForMessage((m) => m.id === 1);

      h.send({
        jsonrpc: "2.0",
        id: 2,
        method: "session/prompt",
        params: {
          sessionId: threadId,
          prompt: [{ type: "text", text: "Follow up after Bob" }],
        },
      });

      await new Promise((r) => setTimeout(r, 40));
      expect(postedBodies).toEqual([
        {
          requestId: expect.any(String),
          content: "Follow up after Bob",
          mode: "follow-up",
        },
      ]);

      fake.pushSse(threadId, "update", {
        busy: false,
        queuedInputs: 0,
        streamingText: "",
        activeTools: [],
        pendingQuestions: [],
        items: [...initialItems],
      });
      await new Promise((r) => setTimeout(r, 1100));
      expect(h.received.find((m) => m.id === 2)).toBeUndefined();

      const beforeReceipt = h.received.length;
      status = "done";
      const promptRes = await h.waitForMessage((m) => m.id === 2);
      expect(promptRes).toEqual({
        jsonrpc: "2.0",
        id: 2,
        result: { stopReason: "end_turn" },
      });
      expect(postedBodies).toHaveLength(1);
      expect(receiptKeys.length).toBeGreaterThanOrEqual(3);
      expect(new Set(receiptKeys)).toEqual(
        new Set([(postedBodies[0] as { requestId: string }).requestId]),
      );
      const updatesSince = (start: number, end?: number) =>
        h.received
          .slice(start, end)
          .filter((m) => m.method === "session/update")
          .map(
            (m) => (m.params as { update: { sessionUpdate: string } }).update,
          );
      expect(
        updatesSince(beforeReceipt, h.received.indexOf(promptRes)),
      ).toMatchObject([
        {
          sessionUpdate: "agent_message_chunk",
          content: { text: previousAnswer.text },
        },
        {
          sessionUpdate: "user_message_chunk",
          content: { text: "Follow up after Bob" },
        },
        { sessionUpdate: "tool_call", toolCallId: "read" },
        {
          sessionUpdate: "tool_call_update",
          toolCallId: "read",
          rawOutput: "README contents",
        },
        {
          sessionUpdate: "agent_message_chunk",
          content: { text: answer.text },
        },
      ]);
      fake.pushSse(threadId, "update", {
        busy: true,
        streamingText: "Handling follow-up...",
        activeTools: [],
        pendingQuestions: [],
        lastEntryId: 32,
        items: [previousAnswer, ...turnItems.slice(0, -1)],
      });
      fake.pushSse(threadId, "update", {
        busy: false,
        streamingText: "",
        activeTools: [],
        pendingQuestions: [],
        lastEntryId: 35,
        items: [
          previousAnswer,
          ...turnItems,
          { id: "35", kind: "user", text: "Next prompt" },
        ],
      });
      await h.waitForMessage(
        (m) =>
          m.method === "session/update" &&
          (m.params as { update: { content?: { text?: string } } }).update
            .content?.text === "Next prompt",
      );
      expect(updatesSince(h.received.indexOf(promptRes) + 1)).toMatchObject([
        {
          sessionUpdate: "user_message_chunk",
          content: { text: "Next prompt" },
        },
      ]);
      const beforeRetry = h.received.length;
      h.send({
        jsonrpc: "2.0",
        id: 3,
        method: "session/prompt",
        params: {
          sessionId: threadId,
          prompt: [{ type: "text", text: "Follow up after Bob" }],
          _meta: { werkli: { requestId: receiptKeys[0] } },
        },
      });
      expect(await h.waitForMessage((m) => m.id === 3)).toMatchObject({
        result: { stopReason: "end_turn" },
      });
      expect(updatesSince(beforeRetry)).toEqual([]);
      expect(
        fake.requests
          .filter((r) => r.url.includes("/entries?"))
          .map((r) => new URL(r.url, fake.url).search),
      ).toEqual(["?before=34&limit=200", "?before=31&limit=200"]);
    } finally {
      await h.close();
    }
  });

  test("a caller-supplied key with a different payload requires POST confirmation", async () => {
    const requestId = crypto.randomUUID();
    const bodies: unknown[] = [];
    const fake = await startFakeWerkliServer({
      messageReceipt: () => ({
        status: 200,
        body: { submissionId: "original", status: "done", answerEntryId: "1" },
      }),
      earlierPages: {
        "1": { items: [], beforeEntryId: null, hasEarlier: false },
      },
      onPostMessage: (_threadId, body) => {
        bodies.push(body);
        return bodies.length <= 2
          ? { status: 502, body: {} }
          : { status: 409, body: { error: { code: "request_conflict" } } };
      },
    });
    servers.push(fake);
    const h = createStdioHarness({
      url: fake.url,
      workspaceId: workspaceOneId,
      token: "werkli_pat_write",
    });
    try {
      await h.bridge.attachSessionStream({
        id: promptThreadId,
        url: "/workspace-one/workbench/10",
      });
      h.send({
        jsonrpc: "2.0",
        id: 1,
        method: "session/prompt",
        params: {
          sessionId: promptThreadId,
          prompt: [{ type: "text", text: "Different payload" }],
          _meta: { werkli: { requestId } },
        },
      });
      expect(await h.waitForMessage((m) => m.id === 1)).toMatchObject({
        error: { data: { status: 409, code: "request_conflict" } },
      });
      expect(bodies).toHaveLength(3);
      for (const body of bodies)
        expect(body).toEqual({
          requestId,
          content: "Different payload",
          mode: "follow-up",
        });
      expect(fake.requests.some((r) => r.url.includes("/messages/"))).toBe(
        false,
      );
    } finally {
      await h.close();
    }
  });

  test.each(["detail", "history", "subscribe"] as const)(
    "cancel interrupts disconnected prompt setup during %s without posting",
    async (stage) => {
      const thread = {
        ...threadDefaults,
        id: promptThreadId,
        number: 10,
        url: "/workspace-one/workbench/10",
        workspaceId: workspaceOneId,
        title: "Disconnected thread",
        status: "active",
        updatedAt: threadDefaults.createdAt,
      };
      let reconnecting = false;
      const blocked: ServerResponse[] = [];
      const fake = await startFakeWerkliServer({
        threadDetails: {
          [thread.id]: {
            thread,
            view: {
              busy: false,
              items: [],
              beforeEntryId: stage === "history" ? "20" : null,
            },
          },
        },
        stallRequest: (req, res) => {
          const path = new URL(req.url, "http://localhost").pathname;
          if (
            !reconnecting ||
            !path.endsWith(
              stage === "detail"
                ? thread.id
                : stage === "history"
                  ? "/entries"
                  : "/stream",
            )
          )
            return false;
          blocked.push(res);
          return true;
        },
        onAbortThread: () => ({ status: 200, body: { aborted: false } }),
      });
      servers.push(fake);
      const h = createStdioHarness({
        url: fake.url,
        workspaceId: workspaceOneId,
        token: "werkli_pat_write",
      });
      try {
        const session = await h.bridge.attachSessionStream(thread);
        const stream = session.subscription!;
        stream.close();
        await stream.done;
        expect(session.subscription).toBeNull();
        reconnecting = true;
        h.send({
          jsonrpc: "2.0",
          id: 1,
          method: "session/prompt",
          params: {
            sessionId: thread.id,
            prompt: [{ type: "text", text: "Reconnect and send" }],
          },
        });
        await vi.waitFor(() => expect(blocked).toHaveLength(1));
        h.send({
          jsonrpc: "2.0",
          id: 2,
          method: "session/cancel",
          params: { sessionId: thread.id },
        });
        expect(await h.waitForMessage((m) => m.id === 2)).toMatchObject({
          result: {},
        });
        expect(await h.waitForMessage((m) => m.id === 1)).toMatchObject({
          result: { stopReason: "cancelled" },
        });
        await vi.waitFor(() => expect(blocked[0]!.destroyed).toBe(true));
        expect(
          fake.requests.filter((r) => r.method === "POST").map((r) => r.url),
        ).toEqual([
          `/api/workspaces/${workspaceOneId}/workbench/threads/${thread.id}/abort`,
        ]);
        reconnecting = false;
        await vi.waitFor(
          () => {
            expect(fake.sseClients.get(thread.id)?.size).toBe(1);
          },
          { timeout: 3000 },
        );
        fake.pushSse(thread.id, "update", {
          items: [{ id: "21", kind: "user", text: "Still following" }],
        });
        await h.waitForMessage(
          (m) =>
            m.method === "session/update" &&
            JSON.stringify(m.params).includes("Still following"),
        );
      } finally {
        reconnecting = false;
        await h.close();
        for (const response of blocked) response.destroy();
      }
    },
  );

  test.each([
    "posting",
    "ambiguous post",
    "admission backoff",
    "receipt backoff",
    "lost acknowledgments",
    "accepted",
    "disconnected",
  ] as const)(
    "session/cancel orders abort after prompt admission when %s",
    async (phase) => {
      const abortedThreads: string[] = [];
      let admit!: () => void;
      const admission = new Promise<void>((resolve) => {
        admit = resolve;
      });
      let accepted = false;
      const backingOff =
        phase === "admission backoff" || phase === "receipt backoff";
      const threadId = "10000000-0000-4000-8000-000000000052";

      const fake = await startFakeWerkliServer({
        agents: sampleAgents,
        threadDetails: {
          [threadId]: {
            thread: {
              ...threadDefaults,
              id: threadId,
              number: 12,
              url: "/workspace-one/workbench/12",
              workspaceId: workspaceOneId,
              agentProfileId: botProfileId,
              title: "Cancel test",
              status: "active",
              updatedAt: "2026-12-01T12:00:00.000Z",
            },
            view: {
              busy: false,
              streamingText: "",
              activeTools: [],
              pendingQuestions: [],
              items: [],
            },
            diff: { files: [] },
            commands: [],
          },
        },
        onPostMessage: async (tid) => {
          if (backingOff) {
            accepted = true;
            return { status: 503, body: {} };
          }
          if (phase === "lost acknowledgments")
            return { status: 502, body: {} };
          await admission;
          accepted = true;
          if (phase === "ambiguous post") return { status: 502, body: {} };
          setTimeout(() => {
            fake.pushSse(tid, "update", {
              busy: true,
              streamingText: "Working on a long task...",
              activeTools: [],
              pendingQuestions: [],
              items: [
                {
                  id: "item-u1",
                  kind: "user",
                  text: "Do something long",
                },
              ],
            });
          }, 10);
          return {
            status: 202,
            body: {
              submissionId: "sub-cancel-1",
              mode: "follow-up",
              provider: "openai-completions",
              model: "gpt-4o-mini",
            },
          };
        },
        messageReceipt: async () => {
          if (phase === "admission backoff")
            return {
              status: 404,
              body: { error: { code: "message_not_found" } },
            };
          if (phase === "receipt backoff") return { status: 503, body: {} };
          if (phase === "lost acknowledgments") {
            await admission;
            accepted = true;
          }
          return {
            status: 200,
            body: abortedThreads.length
              ? {
                  submissionId: "sub-cancel-1",
                  status: "unanswered",
                  reason: "aborted",
                }
              : { submissionId: "sub-cancel-1", status: "placed" },
          };
        },
        onAbortThread: (tid, req) => {
          if (req.authorization === "Bearer werkli_pat_readonly") {
            return {
              status: 403,
              body: {
                error: {
                  code: "insufficient_scope",
                  message: "Token requires workbench:write scope",
                },
              },
            };
          }
          if (accepted) abortedThreads.push(tid);
          setTimeout(() => {
            fake.pushSse(tid, "update", {
              busy: false,
              streamingText: "",
              activeTools: [],
              pendingQuestions: [],
              items: [
                {
                  id: "item-u1",
                  kind: "user",
                  text: "Do something long",
                },
              ],
            });
          }, 15);
          return { status: 200, body: { aborted: true } };
        },
      });
      servers.push(fake);

      const readOnly = createStdioHarness({
        url: fake.url,
        workspaceId: workspaceOneId,
        token: "werkli_pat_readonly",
      });
      try {
        readOnly.send({
          jsonrpc: "2.0",
          id: 1,
          method: "session/cancel",
          params: { sessionId: threadId },
        });
        const errRes = await readOnly.waitForMessage((m) => m.id === 1);
        expect(errRes).toMatchObject({
          jsonrpc: "2.0",
          id: 1,
          error: {
            code: -32000,
            data: { status: 403, code: "insufficient_scope" },
          },
        });
      } finally {
        await readOnly.close();
      }

      const h = createStdioHarness({
        url: fake.url,
        workspaceId: workspaceOneId,
        token: "werkli_pat_write",
      });
      try {
        h.send({
          jsonrpc: "2.0",
          id: 2,
          method: "session/load",
          params: { sessionId: threadId, cwd: "/tmp", mcpServers: [] },
        });
        await h.waitForMessage((m) => m.id === 2);

        h.send({
          jsonrpc: "2.0",
          id: 3,
          method: "session/prompt",
          params: {
            sessionId: threadId,
            prompt: [{ type: "text", text: "Do something long" }],
          },
        });

        if (phase === "lost acknowledgments" || backingOff) {
          await vi.waitFor(() =>
            expect(
              fake.requests.some((r) => r.url.includes("/messages/")),
            ).toBe(true),
          );
        } else if (phase === "posting" || phase === "ambiguous post") {
          await vi.waitFor(() =>
            expect(fake.requests.some((r) => r.url.endsWith("/messages"))).toBe(
              true,
            ),
          );
        } else {
          admit();
          await h.waitForMessage(
            (m) =>
              m.method === "session/update" &&
              (m.params as { update: { content?: { text?: string } } }).update
                .content?.text === "Working on a long task...",
          );
        }

        if (phase === "disconnected") {
          const stream = h.bridge.getSession(threadId)!.subscription!;
          for (const response of fake.sseClients.get(threadId)!)
            response.destroy();
          await stream.done;
          await vi.waitFor(
            () => {
              expect(h.bridge.getSession(threadId)!.subscription).toBeTruthy();
            },
            { timeout: 2500 },
          );
        }

        if (phase === "ambiguous post")
          h.send({
            jsonrpc: "2.0",
            id: 5,
            method: "session/prompt",
            params: {
              sessionId: threadId,
              prompt: [{ type: "text", text: "Queued before cancel" }],
            },
          });
        h.send({
          jsonrpc: "2.0",
          ...(phase === "accepted" ? {} : { id: 6 }),
          method: "session/cancel",
          params: { sessionId: threadId },
        });
        if (phase === "lost acknowledgments") {
          h.send({ jsonrpc: "2.0", id: 4, method: "session/list", params: {} });
          await h.waitForMessage((m) => m.id === 4);
          expect(
            fake.requests.some(
              (request) =>
                request.url.endsWith("/abort") &&
                request.authorization === "Bearer werkli_pat_write",
            ),
          ).toBe(false);
          admit();
        } else if (phase === "posting" || phase === "ambiguous post") {
          admit();
        }

        if (phase !== "accepted")
          expect(await h.waitForMessage((m) => m.id === 6)).toMatchObject({
            result: {},
          });
        if (phase === "ambiguous post")
          expect(await h.waitForMessage((m) => m.id === 5)).toMatchObject({
            result: { stopReason: "cancelled" },
          });
        const promptRes = await h.waitForMessage((m) => m.id === 3);
        expect(promptRes).toEqual({
          jsonrpc: "2.0",
          id: 3,
          result: { stopReason: "cancelled" },
        });
        expect(abortedThreads).toEqual([threadId]);
        const posts = fake.requests.filter(
          (request) =>
            request.method === "POST" && request.url.endsWith("/messages"),
        );
        expect(posts).toHaveLength(
          phase === "lost acknowledgments" || backingOff ? 2 : 1,
        );
        if (backingOff)
          expect(
            fake.requests.filter((r) => r.url.includes("/messages/")),
          ).toHaveLength(1);
        if (phase === "ambiguous post") {
          const receiptIndex = fake.requests.findIndex((r) =>
            r.url.includes("/messages/"),
          );
          const abortIndex = fake.requests.findIndex(
            (r) =>
              r.url.endsWith("/abort") &&
              r.authorization === "Bearer werkli_pat_write",
          );
          expect(receiptIndex).toBeGreaterThan(-1);
          expect(abortIndex).toBeGreaterThan(receiptIndex);
        }
        if (phase === "lost acknowledgments") {
          const key = (posts[0]!.body as { requestId: string }).requestId;
          expect(posts[1]!.body).toEqual(posts[0]!.body);
          expect(
            fake.requests
              .filter((r) => r.url.includes("/messages/"))
              .every((r) => r.url.endsWith(`/messages/${key}`)),
          ).toBe(true);
        }
      } finally {
        admit();
        await h.close();
      }
    },
  );
});

describe("ACP parked questions, command approvals, and multiplayer cancellation", () => {
  const servers: FakeWerkliServer[] = [];
  afterEach(async () => {
    while (servers.length > 0) {
      await servers.pop()!.close();
    }
  });

  test("sends elicitation/create (mode: form) when client advertises elicitation.form and forwards accepted answers and decline/cancel dismissals", async () => {
    const threadId = "10000000-0000-4000-8000-000000000053";
    const questionResponses: Array<{
      threadId: string;
      taskId: string;
      body: unknown;
    }> = [];

    const fake = await startFakeWerkliServer({
      threadDetails: {
        [threadId]: {
          thread: {
            ...threadDefaults,
            id: threadId,
            number: 21,
            url: "/workspace-one/workbench/21",
            workspaceId: workspaceOneId,
            title: "Question elicitation thread",
            status: "active",
            updatedAt: "2026-12-01T12:00:00.000Z",
          },
          view: {
            busy: false,
            streamingText: "",
            activeTools: [],
            pendingQuestions: [],
            items: [],
          },
          diff: { files: [] },
          commands: [],
          canApproveCommands: true,
        },
      },
      onRespondQuestion: (tid, taskId, body) => {
        questionResponses.push({ threadId: tid, taskId, body });
        return { status: 200, body: { responded: true } };
      },
    });
    servers.push(fake);

    const h = createStdioHarness({
      url: fake.url,
      workspaceId: workspaceOneId,
      token: "werkli_pat_write",
    });

    try {
      h.send({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: 1,
          clientCapabilities: {
            elicitation: { form: {} },
          },
        },
      });
      await h.waitForMessage((m) => m.id === 1);

      h.send({
        jsonrpc: "2.0",
        id: 2,
        method: "session/load",
        params: { sessionId: threadId, cwd: "/tmp", mcpServers: [] },
      });
      await h.waitForMessage((m) => m.id === 2);

      fake.pushSse(threadId, "update", {
        busy: true,
        streamingText: "",
        activeTools: [],
        pendingQuestions: [
          {
            taskId: "q-task-accept",
            createdAt: "2026-12-01T12:01:00.000Z",
            questions: [
              {
                id: "db",
                header: "Database",
                question: "Which database should we target?",
                options: [
                  { label: "PostgreSQL", value: "pg" },
                  { label: "SQLite", value: "sqlite" },
                ],
              },
              {
                id: "notes",
                header: "Notes",
                question: "Any migration constraints?",
                options: [],
                allowCustomAnswer: true,
              },
              {
                id: "regions",
                header: "Regions",
                question: "Where should we deploy?",
                options: [{ label: "East" }, { label: "West", value: "w" }],
                multiSelect: true,
                allowCustomAnswer: true,
              },
            ],
          },
        ],
        items: [],
      });

      const elicitReq = await h.waitForMessage(
        (m) => m.method === "elicitation/create",
      );
      expect(elicitReq).toMatchObject({
        jsonrpc: "2.0",
        method: "elicitation/create",
        params: {
          sessionId: threadId,
          mode: "form",
          message: expect.stringContaining("Which database should we target?"),
          requestedSchema: {
            type: "object",
            properties: {
              db: expect.objectContaining({ type: "string" }),
              notes: expect.objectContaining({ type: "string" }),
              regions: { type: "array", items: { enum: ["East", "w"] } },
            },
          },
        },
      });

      h.send({
        jsonrpc: "2.0",
        id: elicitReq.id,
        result: {
          action: "accept",
          content: {
            db: "pg",
            notes: "Zero downtime",
            regions: ["East", " w ", "North"],
          },
        },
      });

      await vi.waitUntil(() => questionResponses[0]);
      expect(questionResponses).toEqual([
        {
          threadId,
          taskId: "q-task-accept",
          body: {
            kind: "answered",
            answers: [
              { id: "db", values: ["pg"] },
              { id: "notes", values: [], custom: "Zero downtime" },
              { id: "regions", values: ["East", "w"], custom: "North" },
            ],
          },
        },
      ]);

      fake.pushSse(threadId, "update", {
        busy: true,
        streamingText: "",
        activeTools: [],
        pendingQuestions: [
          {
            taskId: "q-task-decline",
            createdAt: "2026-12-01T12:02:00.000Z",
            questions: [
              {
                id: "confirm",
                header: "Confirm",
                question: "Proceed with cleanup?",
                options: [
                  { label: "Yes", value: "yes" },
                  { label: "No", value: "no" },
                ],
              },
            ],
          },
        ],
        items: [],
      });

      const declineReq = await h.waitForMessage(
        (m) => m.method === "elicitation/create" && m.id !== elicitReq.id,
      );
      h.send({
        jsonrpc: "2.0",
        id: declineReq.id,
        result: { action: "decline" },
      });

      expect(await vi.waitUntil(() => questionResponses[1])).toEqual({
        threadId,
        taskId: "q-task-decline",
        body: { kind: "dismissed" },
      });
    } finally {
      await h.close();
    }
  });

  test("falls back to session/request_permission for single-choice questions and emits a web-link notice for multi-question or free-text questions when elicitation.form is not advertised", async () => {
    const threadId = "10000000-0000-4000-8000-000000000054";
    const questionResponses: Array<{
      threadId: string;
      taskId: string;
      body: unknown;
    }> = [];

    const fake = await startFakeWerkliServer({
      basePath: "/werkli",
      threadDetails: {
        [threadId]: {
          thread: {
            ...threadDefaults,
            id: threadId,
            number: 22,
            url: "/workspace-one/workbench/22",
            workspaceId: workspaceOneId,
            title: "Question fallback thread",
            status: "active",
            updatedAt: "2026-12-01T12:00:00.000Z",
          },
          view: {
            busy: false,
            streamingText: "",
            activeTools: [],
            pendingQuestions: [],
            items: [],
          },
          diff: { files: [] },
          commands: [],
          canApproveCommands: true,
        },
      },
      onRespondQuestion: (tid, taskId, body) => {
        questionResponses.push({ threadId: tid, taskId, body });
        return { status: 200, body: { responded: true } };
      },
    });
    servers.push(fake);

    const h = createStdioHarness({
      url: `${fake.url}/werkli`,
      workspaceId: workspaceOneId,
      token: "werkli_pat_write",
    });

    try {
      h.send({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: 1,
          clientCapabilities: {},
        },
      });
      await h.waitForMessage((m) => m.id === 1);

      h.send({
        jsonrpc: "2.0",
        id: 2,
        method: "session/load",
        params: { sessionId: threadId, cwd: "/tmp", mcpServers: [] },
      });
      await h.waitForMessage((m) => m.id === 2);

      fake.pushSse(threadId, "update", {
        busy: true,
        streamingText: "",
        activeTools: [],
        pendingQuestions: [
          {
            taskId: "q-single-1",
            createdAt: "2026-12-01T12:01:00.000Z",
            questions: [
              {
                id: "env",
                header: "Environment",
                question: "Deploy to staging or production?",
                options: [
                  { label: "Staging", value: "staging" },
                  { label: "Production", value: "prod" },
                ],
              },
            ],
          },
        ],
        items: [],
      });

      const permReq = await h.waitForMessage(
        (m) => m.method === "session/request_permission",
      );
      expect(permReq).toMatchObject({
        jsonrpc: "2.0",
        method: "session/request_permission",
        params: {
          sessionId: threadId,
          toolCall: expect.objectContaining({
            toolCallId: "question:q-single-1",
            title: expect.stringContaining("Deploy to staging or production?"),
          }),
          options: expect.arrayContaining([
            expect.objectContaining({
              optionId: "staging",
              name: "Staging",
              kind: "allow_once",
            }),
            expect.objectContaining({
              optionId: "prod",
              name: "Production",
              kind: "allow_once",
            }),
            expect.objectContaining({
              kind: "reject_once",
            }),
          ]),
        },
      });

      h.send({
        jsonrpc: "2.0",
        id: permReq.id,
        result: {
          outcome: { outcome: "selected", optionId: "staging" },
        },
      });

      await vi.waitUntil(() => questionResponses[0]);
      expect(questionResponses).toEqual([
        {
          threadId,
          taskId: "q-single-1",
          body: {
            kind: "answered",
            answers: [{ id: "env", values: ["staging"] }],
          },
        },
      ]);

      fake.pushSse(threadId, "update", {
        busy: true,
        streamingText: "",
        activeTools: [],
        pendingQuestions: [
          {
            taskId: "q-freetext-2",
            createdAt: "2026-12-01T12:02:00.000Z",
            questions: [
              {
                id: "reason",
                header: "Release notes",
                question: "Enter the release summary text:",
                options: [],
                allowCustomAnswer: true,
              },
            ],
          },
        ],
        items: [],
      });

      const noticeMsg = await h.waitForMessage(
        (m) =>
          m.method === "session/update" &&
          (
            m.params as { update: { content?: { text?: string } } }
          ).update.content?.text?.includes(`/workspace-one/workbench/22`) ===
            true,
      );
      const noticeText = (
        noticeMsg.params as { update: { content: { text: string } } }
      ).update.content.text;
      expect(noticeText).toContain("Enter the release summary text:");
      expect(noticeText).toContain(
        `${fake.url}/werkli/workspace-one/workbench/22`,
      );
      expect(h.received.some((m) => m.method === "elicitation/create")).toBe(
        false,
      );
    } finally {
      await h.close();
    }
  });

  test("sends session/request_permission with allow_once, allow_always, and reject_once for waiting_for_approval commands and forwards decisions to Werkli", async () => {
    const threadId = "10000000-0000-4000-8000-000000000055";
    const reviewCalls: Array<{
      sessionId: string;
      commandId: string;
      action: "approve" | "deny";
      body: unknown;
    }> = [];

    const makePendingCmd = (
      id: string,
      executable: string,
      args: string[],
      digest: string,
    ) => ({
      id,
      status: "waiting_for_approval",
      digest,
      request: {
        analysisSessionId: "asess-1",
        command: {
          executable,
          arguments: args,
          workingDirectory: ".",
        },
      },
      decision: {
        id: `dec-${id}`,
        policy: {
          outcome: "approval_required",
          ruleId: "command.local-tool-review",
          reason: "local_tool_requires_review",
        },
        expiresAt: "2026-12-01T12:15:00.000Z",
      },
      review: null,
    });

    const threadDetails: Record<string, Record<string, unknown>> = {
      [threadId]: {
        thread: {
          ...threadDefaults,
          id: threadId,
          number: 23,
          url: "/workspace-one/workbench/23",
          workspaceId: workspaceOneId,
          title: "Command approval thread",
          status: "active",
          updatedAt: "2026-12-01T12:00:00.000Z",
        },
        view: {
          busy: true,
          streamingText: "",
          activeTools: [],
          pendingQuestions: [],
          items: [],
        },
        diff: { files: [] },
        commands: [makePendingCmd("cmd-1", "pnpm", ["test"], "a".repeat(64))],
        canApproveCommands: true,
      },
    };

    const fake = await startFakeWerkliServer({
      threadDetails,
      onReviewCommand: (sessionId, commandId, action, body) => {
        reviewCalls.push({ sessionId, commandId, action, body });
        return {
          status: 200,
          body: {
            review: {
              id: `rev-${commandId}`,
              commandId,
              outcome: action === "approve" ? "approved" : "denied",
            },
          },
        };
      },
    });
    servers.push(fake);

    const h = createStdioHarness({
      url: fake.url,
      workspaceId: workspaceOneId,
      token: "werkli_pat_approve",
    });

    try {
      h.send({
        jsonrpc: "2.0",
        id: 1,
        method: "session/load",
        params: { sessionId: threadId, cwd: "/tmp", mcpServers: [] },
      });
      await h.waitForMessage((m) => m.id === 1);

      const req1 = await h.waitForMessage(
        (m) =>
          m.method === "session/request_permission" &&
          (m.params as { toolCall?: { toolCallId?: string } }).toolCall
            ?.toolCallId === "command:cmd-1",
      );
      expect(req1).toMatchObject({
        jsonrpc: "2.0",
        method: "session/request_permission",
        params: {
          sessionId: threadId,
          toolCall: {
            toolCallId: "command:cmd-1",
            title: "Run pnpm test",
            kind: "execute",
            status: "pending",
          },
          options: [
            { optionId: "allow_once", name: "Allow once", kind: "allow_once" },
            {
              optionId: "allow_always",
              name: "Always allow in this thread",
              kind: "allow_always",
            },
            { optionId: "reject_once", name: "Deny", kind: "reject_once" },
          ],
        },
      });

      h.send({
        jsonrpc: "2.0",
        id: req1.id,
        result: { outcome: { outcome: "selected", optionId: "allow_once" } },
      });

      expect(await vi.waitUntil(() => reviewCalls[0])).toEqual({
        sessionId: "asess-1",
        commandId: "cmd-1",
        action: "approve",
        body: { expectedDigest: "a".repeat(64) },
      });

      threadDetails[threadId]!.commands = [
        makePendingCmd("cmd-2", "pnpm", ["lint"], "b".repeat(64)),
      ];
      fake.pushSse(threadId, "thread_updated", { threadId });

      const req2 = await h.waitForMessage(
        (m) =>
          m.method === "session/request_permission" &&
          (m.params as { toolCall?: { toolCallId?: string } }).toolCall
            ?.toolCallId === "command:cmd-2",
      );
      h.send({
        jsonrpc: "2.0",
        id: req2.id,
        result: { outcome: { outcome: "selected", optionId: "allow_always" } },
      });

      expect(await vi.waitUntil(() => reviewCalls[1])).toEqual({
        sessionId: "asess-1",
        commandId: "cmd-2",
        action: "approve",
        body: { expectedDigest: "b".repeat(64), alwaysAllow: true },
      });

      threadDetails[threadId]!.commands = [
        makePendingCmd("cmd-3", "git", ["clean", "-fd"], "c".repeat(64)),
      ];
      fake.pushSse(threadId, "thread_updated", { threadId });

      const req3 = await h.waitForMessage(
        (m) =>
          m.method === "session/request_permission" &&
          (m.params as { toolCall?: { toolCallId?: string } }).toolCall
            ?.toolCallId === "command:cmd-3",
      );
      h.send({
        jsonrpc: "2.0",
        id: req3.id,
        result: { outcome: { outcome: "selected", optionId: "reject_once" } },
      });

      expect(await vi.waitUntil(() => reviewCalls[2])).toEqual({
        sessionId: "asess-1",
        commandId: "cmd-3",
        action: "deny",
        body: { expectedDigest: "c".repeat(64) },
      });
    } finally {
      await h.close();
    }
  });

  test("degrades pending command approvals to a web-link notice when token lacks workbench:approve or approval returns 403", async () => {
    const threadId = "10000000-0000-4000-8000-000000000056";
    const pendingCmd = {
      id: "cmd-no-approve-1",
      status: "waiting_for_approval",
      digest: "d".repeat(64),
      request: {
        analysisSessionId: "asess-2",
        command: {
          executable: "pnpm",
          arguments: ["test"],
          workingDirectory: ".",
        },
      },
    };

    const fake1 = await startFakeWerkliServer({
      threadDetails: {
        [threadId]: {
          thread: {
            ...threadDefaults,
            id: threadId,
            number: 24,
            url: "/workspace-one/workbench/24",
            workspaceId: workspaceOneId,
            title: "No approve thread",
            status: "active",
            updatedAt: "2026-12-01T12:00:00.000Z",
          },
          view: {
            busy: true,
            streamingText: "",
            activeTools: [],
            pendingQuestions: [],
            items: [],
          },
          diff: { files: [] },
          commands: [pendingCmd],
          canApproveCommands: false,
        },
      },
    });
    servers.push(fake1);

    const h1 = createStdioHarness({
      url: fake1.url,
      workspaceId: workspaceOneId,
      token: "werkli_pat_write_only",
    });
    try {
      h1.send({
        jsonrpc: "2.0",
        id: 1,
        method: "session/load",
        params: { sessionId: threadId, cwd: "/tmp", mcpServers: [] },
      });
      await h1.waitForMessage((m) => m.id === 1);

      const notice = await h1.waitForMessage(
        (m) =>
          m.method === "session/update" &&
          (
            m.params as { update: { content?: { text?: string } } }
          ).update.content?.text?.includes("pnpm test") === true,
      );
      const noticeText = (
        notice.params as { update: { content: { text: string } } }
      ).update.content.text;
      expect(noticeText).toContain(`${fake1.url}/workspace-one/workbench/24`);
      expect(
        h1.received.some((m) => m.method === "session/request_permission"),
      ).toBe(false);
    } finally {
      await h1.close();
    }

    const fake2 = await startFakeWerkliServer({
      threadDetails: {
        [threadId]: {
          thread: {
            ...threadDefaults,
            id: threadId,
            number: 24,
            url: "/workspace-one/workbench/24",
            workspaceId: workspaceOneId,
            title: "Reactive 403 thread",
            status: "active",
            updatedAt: "2026-12-01T12:00:00.000Z",
          },
          view: {
            busy: true,
            streamingText: "",
            activeTools: [],
            pendingQuestions: [],
            items: [],
          },
          diff: { files: [] },
          commands: [pendingCmd],
        },
      },
      onReviewCommand: () => ({
        status: 403,
        body: {
          error: {
            code: "insufficient_scope",
            message: "Token requires workbench:approve scope",
          },
        },
      }),
    });
    servers.push(fake2);

    const h2 = createStdioHarness({
      url: fake2.url,
      workspaceId: workspaceOneId,
      token: "werkli_pat_write_only",
    });
    try {
      h2.send({
        jsonrpc: "2.0",
        id: 1,
        method: "session/load",
        params: { sessionId: threadId, cwd: "/tmp", mcpServers: [] },
      });
      await h2.waitForMessage((m) => m.id === 1);

      const permReq = await h2.waitForMessage(
        (m) => m.method === "session/request_permission",
      );
      h2.send({
        jsonrpc: "2.0",
        id: permReq.id,
        result: { outcome: { outcome: "selected", optionId: "allow_once" } },
      });

      const notice = await h2.waitForMessage(
        (m) =>
          m.method === "session/update" &&
          (
            m.params as { update: { content?: { text?: string } } }
          ).update.content?.text?.includes("workbench:approve") === true,
      );
      expect(
        (notice.params as { update: { content: { text: string } } }).update
          .content.text,
      ).toContain(`${fake2.url}/workspace-one/workbench/24`);
    } finally {
      await h2.close();
    }
  });

  test("sends $/cancel_request when a teammate resolves a parked question or pending command externally in the web Workbench", async () => {
    const threadId = "10000000-0000-4000-8000-000000000057";
    const threadDetails: Record<string, Record<string, unknown>> = {
      [threadId]: {
        thread: {
          ...threadDefaults,
          id: threadId,
          number: 25,
          url: "/workspace-one/workbench/25",
          workspaceId: workspaceOneId,
          title: "Multiplayer sync thread",
          status: "active",
          updatedAt: "2026-12-01T12:00:00.000Z",
        },
        view: {
          busy: true,
          streamingText: "",
          activeTools: [],
          pendingQuestions: [
            {
              taskId: "q-ext-1",
              createdAt: "2026-12-01T12:01:00.000Z",
              questions: [
                {
                  id: "choice",
                  header: "Choice",
                  question: "Pick A or B",
                  options: [
                    { label: "A", value: "a" },
                    { label: "B", value: "b" },
                  ],
                },
              ],
            },
          ],
          items: [],
        },
        diff: { files: [] },
        commands: [
          {
            id: "cmd-ext-1",
            status: "waiting_for_approval",
            digest: "e".repeat(64),
            request: {
              analysisSessionId: "asess-3",
              command: {
                executable: "pnpm",
                arguments: ["build"],
                workingDirectory: ".",
              },
            },
          },
        ],
        canApproveCommands: true,
      },
    };

    const fake = await startFakeWerkliServer({ threadDetails });
    servers.push(fake);

    const h = createStdioHarness({
      url: fake.url,
      workspaceId: workspaceOneId,
      token: "werkli_pat_approve",
    });

    try {
      h.send({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: 1,
          clientCapabilities: { elicitation: { form: {} } },
        },
      });
      await h.waitForMessage((m) => m.id === 1);

      h.send({
        jsonrpc: "2.0",
        id: 2,
        method: "session/load",
        params: { sessionId: threadId, cwd: "/tmp", mcpServers: [] },
      });
      await h.waitForMessage((m) => m.id === 2);

      const elicitReq = await h.waitForMessage(
        (m) => m.method === "elicitation/create",
      );
      const cmdReq = await h.waitForMessage(
        (m) => m.method === "session/request_permission",
      );

      fake.pushSse(threadId, "update", {
        busy: true,
        streamingText: "",
        activeTools: [],
        pendingQuestions: [],
        items: [
          {
            id: "item-q-res",
            kind: "assistant",
            text: "Thanks for choosing A!",
          },
        ],
      });

      const cancelQ = await h.waitForMessage(
        (m) =>
          m.method === "$/cancel_request" &&
          (m.params as { requestId?: unknown }).requestId === elicitReq.id,
      );
      expect(cancelQ).toEqual({
        jsonrpc: "2.0",
        method: "$/cancel_request",
        params: { requestId: elicitReq.id },
      });
      await h.waitForMessage(
        (m) =>
          m.method === "session/update" &&
          (m.params as { update: { content?: { text?: string } } }).update
            .content?.text === "Thanks for choosing A!",
      );

      threadDetails[threadId]!.commands = [
        {
          id: "cmd-ext-1",
          status: "completed",
          digest: "e".repeat(64),
          request: {
            analysisSessionId: "asess-3",
            command: {
              executable: "pnpm",
              arguments: ["build"],
              workingDirectory: ".",
            },
          },
          review: {
            id: "rev-ext-1",
            reviewerUserId: "u-2",
            outcome: "approved",
            note: null,
            decidedAt: "2026-12-01T12:02:00.000Z",
          },
        },
      ];
      fake.pushSse(threadId, "thread_updated", { threadId });

      const cancelCmd = await h.waitForMessage(
        (m) =>
          m.method === "$/cancel_request" &&
          (m.params as { requestId?: unknown }).requestId === cmdReq.id,
      );
      expect(cancelCmd).toEqual({
        jsonrpc: "2.0",
        method: "$/cancel_request",
        params: { requestId: cmdReq.id },
      });
      await h.waitForMessage(
        (m) =>
          m.method === "session/update" &&
          (m.params as { update: { toolCallId?: string; status?: string } })
            .update.toolCallId === "command:cmd-ext-1" &&
          (m.params as { update: { status?: string } }).update.status ===
            "completed",
      );
    } finally {
      await h.close();
    }
  });

  test("omits allow_always on destination- and secret-scoped commands and surfaces non-resolved 409 review errors", async () => {
    const threadId = "10000000-0000-4000-8000-000000000058";
    const destCmd = {
      id: "cmd-dest-1",
      status: "waiting_for_approval",
      digest: "f".repeat(64),
      requestedDestination: "registry.npmjs.org",
      request: {
        analysisSessionId: "asess-4",
        command: {
          executable: "npm",
          arguments: ["publish"],
          workingDirectory: ".",
        },
      },
    };
    const secretCmd = {
      id: "cmd-secret-1",
      status: "waiting_for_approval",
      digest: "1".repeat(64),
      requestedSecretName: "DEPLOY_TOKEN",
      request: {
        analysisSessionId: "asess-4",
        command: {
          executable: "deploy",
          arguments: ["--prod"],
          workingDirectory: ".",
        },
      },
    };

    const fake = await startFakeWerkliServer({
      threadDetails: {
        [threadId]: {
          thread: {
            ...threadDefaults,
            id: threadId,
            number: 26,
            url: "/workspace-one/workbench/26",
            workspaceId: workspaceOneId,
            title: "Scoped commands thread",
            status: "active",
            updatedAt: "2026-12-01T12:00:00.000Z",
          },
          view: {
            busy: true,
            streamingText: "",
            activeTools: [],
            pendingQuestions: [],
            items: [],
          },
          diff: { files: [] },
          commands: [destCmd, secretCmd],
          canApproveCommands: true,
        },
      },
      onReviewCommand: (_sessionId, commandId) => {
        if (commandId === "cmd-dest-1") {
          return {
            status: 409,
            body: {
              error: {
                code: "command_review_invalid",
                message: "Command review could not be recorded",
              },
            },
          };
        }
        return {
          status: 409,
          body: {
            error: {
              code: "command_already_reviewed",
              message: "Command review could not be recorded",
            },
          },
        };
      },
    });
    servers.push(fake);

    const h = createStdioHarness({
      url: fake.url,
      workspaceId: workspaceOneId,
      token: "werkli_pat_approve",
    });

    try {
      h.send({
        jsonrpc: "2.0",
        id: 1,
        method: "session/load",
        params: { sessionId: threadId, cwd: "/tmp", mcpServers: [] },
      });
      await h.waitForMessage((m) => m.id === 1);

      const destReq = await h.waitForMessage(
        (m) =>
          m.method === "session/request_permission" &&
          (m.params as { toolCall?: { toolCallId?: string } }).toolCall
            ?.toolCallId === "command:cmd-dest-1",
      );
      const secretReq = await h.waitForMessage(
        (m) =>
          m.method === "session/request_permission" &&
          (m.params as { toolCall?: { toolCallId?: string } }).toolCall
            ?.toolCallId === "command:cmd-secret-1",
      );

      const destOptions = (
        destReq.params as { options: Array<{ optionId: string }> }
      ).options.map((o) => o.optionId);
      const secretOptions = (
        secretReq.params as { options: Array<{ optionId: string }> }
      ).options.map((o) => o.optionId);
      expect(destOptions).toEqual(["allow_once", "reject_once"]);
      expect(secretOptions).toEqual(["allow_once", "reject_once"]);

      h.send({
        jsonrpc: "2.0",
        id: destReq.id,
        result: { outcome: { outcome: "selected", optionId: "allow_once" } },
      });
      const invalidNotice = await h.waitForMessage(
        (m) =>
          m.method === "session/update" &&
          (
            m.params as { update: { content?: { text?: string } } }
          ).update.content?.text?.includes("command_review_invalid") === true,
      );
      expect(
        (invalidNotice.params as { update: { content: { text: string } } })
          .update.content.text,
      ).toContain(`${fake.url}/workspace-one/workbench/26`);

      h.send({
        jsonrpc: "2.0",
        id: secretReq.id,
        result: { outcome: { outcome: "selected", optionId: "allow_once" } },
      });
      await expect.poll(h.getStderr).toContain("command_already_reviewed");
      expect(
        h.received.some(
          (m) =>
            m.method === "session/update" &&
            (
              m.params as { update: { content?: { text?: string } } }
            ).update.content?.text?.includes("deploy --prod") === true,
        ),
      ).toBe(false);
    } finally {
      await h.close();
    }
  });
});

const cliPath = fileURLToPath(new URL("../dist/cli.js", import.meta.url));

describe.skipIf(!existsSync(cliPath))("werkli-acp CLI binary", () => {
  const servers: FakeWerkliServer[] = [];
  afterEach(async () => {
    while (servers.length > 0) {
      await servers.pop()!.close();
    }
  });

  test("writes config errors only to stderr and exits non-zero", async () => {
    const child = spawn(process.execPath, [cliPath], {
      env: { PATH: process.env.PATH },
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk: string) => {
      stderr += chunk;
    });

    const exitCode = await new Promise<number | null>((resolve) => {
      child.on("exit", resolve);
    });

    expect(exitCode).toBe(1);
    expect(stdout).toBe("");
    expect(stderr).toContain("WERKLI_URL");
  });

  test("runs initialize and session/list over real process stdio and exits cleanly on stdin EOF", async () => {
    const fake = await startFakeWerkliServer({
      threads: [
        {
          ...threadDefaults,
          id: cliThreadId,
          number: 1,
          url: "/workspace-one/workbench/1",
          workspaceId: cliWorkspaceId,
          title: "CLI Thread",
          status: "active",
          updatedAt: "2026-12-01T12:00:00.000Z",
        },
      ],
    });
    servers.push(fake);

    const child = spawn(
      process.execPath,
      [
        cliPath,
        "--url",
        fake.url,
        "--workspace-id",
        cliWorkspaceId,
        "--token",
        "werkli_pat_cli_test",
      ],
      {
        env: { PATH: process.env.PATH },
        stdio: ["pipe", "pipe", "pipe"],
      },
    );

    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk: string) => {
      stderr += chunk;
    });

    child.stdin.write(
      `${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: 1 } })}\n`,
    );
    child.stdin.write(
      `${JSON.stringify({ jsonrpc: "2.0", id: 2, method: "session/list", params: {} })}\n`,
    );
    child.stdin.end();

    const exitCode = await new Promise<number | null>((resolve) => {
      child.on("exit", resolve);
    });

    expect(exitCode).toBe(0);
    expect(stderr).toBe("");

    const lines = stdout
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatchObject({
      jsonrpc: "2.0",
      id: 1,
      result: {
        protocolVersion: 1,
        agentCapabilities: {
          loadSession: true,
          sessionCapabilities: { list: {} },
        },
      },
    });
    expect(lines[1]).toMatchObject({
      jsonrpc: "2.0",
      id: 2,
      result: {
        sessions: [
          expect.objectContaining({
            sessionId: cliThreadId,
            title: "CLI Thread",
          }),
        ],
      },
    });
  });
});
