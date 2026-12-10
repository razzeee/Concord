import { createHash } from "node:crypto";
import type { WorkspaceRole } from "@concord/contracts";

export interface PenpotObject {
  id: string;
  kind: "file" | "board" | "flow" | "component";
  name: string;
  pageId: string | null;
  sourceUrl: string;
}

export interface PenpotSnapshot {
  fileId: string;
  name: string;
  revision: number;
  version: number;
  sourceModifiedAt: string;
  sourceUrl: string;
  checksum: string;
  objects: PenpotObject[];
  document: Record<string, unknown>;
}

export interface PenpotProvider {
  testConnection(): Promise<{ id: string; name: string }>;
  readFile(fileId: string): Promise<PenpotSnapshot>;
  listSnapshots(
    fileId: string,
  ): Promise<{ id: string; label: string; revision: number }[]>;
  readSnapshot(fileId: string, snapshotId: string): Promise<PenpotSnapshot>;
}

export type PenpotErrorCode =
  | "penpot_credential_revoked"
  | "penpot_rate_limited"
  | "penpot_unavailable"
  | "penpot_invalid_response";

export class PenpotError extends Error {
  constructor(public readonly code: PenpotErrorCode) {
    super(
      {
        penpot_credential_revoked:
          "Penpot credentials are invalid or lack permission.",
        penpot_rate_limited: "Penpot rate limit reached.",
        penpot_unavailable: "Penpot is unavailable.",
        penpot_invalid_response: "Penpot configuration or response is invalid.",
      }[code],
    );
    this.name = "PenpotError";
  }
}

function invalid(): never {
  throw new PenpotError("penpot_invalid_response");
}
function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) invalid();
  return value as Record<string, unknown>;
}
function text(value: unknown): string {
  if (typeof value !== "string") invalid();
  return value;
}
const zero = "00000000-0000-0000-0000-000000000000";
function uuid(value: unknown): string {
  const result = text(value);
  if (
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      result,
    )
  )
    invalid();
  return result;
}

function integer(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0)
    invalid();
  return value;
}

function canonical(value: unknown, depth = 0): string {
  if (depth > 256) invalid();
  if (Array.isArray(value))
    return `[${value.map((item) => canonical(item, depth + 1)).join(",")}]`;
  if (value !== null && typeof value === "object") {
    return `{${Object.entries(value)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(
        ([key, item]) => `${JSON.stringify(key)}:${canonical(item, depth + 1)}`,
      )
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

export function createPenpotProvider(
  baseUrl: string,
  token: string,
  fetchImplementation: typeof fetch = fetch,
): PenpotProvider {
  const request = penpotRpc(baseUrl, token, fetchImplementation);
  const prefix = new URL(baseUrl).href.replace(/\/+$/, "");
  function normalize(
    value: unknown,
    fileId: string,
    historical = false,
  ): PenpotSnapshot {
    const document = record(value);
    if (uuid(document.id) !== fileId) invalid();
    const name = text(document.name);
    const revision = integer(document.revn);
    const version = integer(document.vern);
    const sourceModifiedAt = text(document.modifiedAt);
    if (!Number.isFinite(Date.parse(sourceModifiedAt))) invalid();
    const data = record(document.data);
    if (!Array.isArray(data.pages)) invalid();
    const pages = data.pages.map(uuid);
    const pagesIndex = record(data.pagesIndex);
    if (
      new Set(pages).size !== pages.length ||
      Object.keys(pagesIndex).length !== pages.length
    )
      invalid();
    const projectId = uuid(document.projectId);
    const teamId =
      typeof document.teamId === "string" &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
        document.teamId,
      )
        ? document.teamId
        : null;
    function link(pageId: string | null, selection?: string): string {
      const query = new URLSearchParams();
      if (teamId) query.set("team-id", teamId);
      query.set("project-id", projectId);
      query.set("file-id", fileId);
      if (pageId) query.set("page-id", pageId);
      if (selection) query.set("selection", selection);
      return `${prefix}/#/workspace?${query}`;
    }
    const sourceUrl = link(pages[0] ?? null);
    const objects: PenpotObject[] = [
      { id: fileId, kind: "file", name, pageId: null, sourceUrl },
    ];
    for (const pageId of pages) {
      const page = record(pagesIndex[pageId]);
      if (uuid(page.id) !== pageId) invalid();
      text(page.name);
      for (const [key, value] of Object.entries(record(page.objects)).sort(
        ([a], [b]) => (a < b ? -1 : a > b ? 1 : 0),
      )) {
        const shape = record(value);
        const id = uuid(shape.id);
        if (key !== id) invalid();
        const type = text(shape.type);
        const shapeName = text(shape.name);
        if (type === "frame" && id !== zero)
          objects.push({
            id,
            kind: "board",
            name: shapeName,
            pageId,
            sourceUrl: link(pageId, id),
          });
      }
      for (const [key, value] of Object.entries(
        page.flows === undefined ? {} : record(page.flows),
      ).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
        const flow = record(value);
        const id = uuid(flow.id);
        if (key !== id) invalid();
        objects.push({
          id,
          kind: "flow",
          name: text(flow.name),
          pageId,
          sourceUrl: link(pageId, uuid(flow.startingFrame)),
        });
      }
    }
    for (const [key, value] of Object.entries(
      data.components === undefined ? {} : record(data.components),
    ).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
      const component = record(value);
      const id = uuid(component.id);
      if (key !== id) invalid();
      const componentName = text(component.name);
      const pageId =
        component.mainInstancePage == null
          ? null
          : uuid(component.mainInstancePage);
      const selection =
        component.mainInstanceId == null
          ? undefined
          : uuid(component.mainInstanceId);
      if (component.deleted === true) continue;
      objects.push({
        id,
        kind: "component",
        name: componentName,
        pageId,
        sourceUrl: link(pageId, selection),
      });
    }
    // Hash design content, not permission, timestamp or revision/version-counter metadata.
    // Historical name is current file metadata; file-format version belongs to the snapshot.
    const checksum = createHash("sha256")
      .update(
        canonical({
          id: fileId,
          ...(historical ? {} : { name }),
          data,
          version: integer(document.version),
        }),
      )
      .digest("hex");
    return {
      fileId,
      name,
      revision,
      version,
      sourceModifiedAt,
      sourceUrl,
      checksum,
      objects,
      document,
    };
  }
  return {
    async listSnapshots(fileId) {
      uuid(fileId);
      const result = await request("get-file-snapshots", { fileId });
      if (!Array.isArray(result)) invalid();
      return result.map((value) => {
        const snapshot = record(value);
        return {
          id: uuid(snapshot.id),
          label: text(snapshot.label),
          revision: integer(snapshot.revn),
        };
      });
    },
    async readSnapshot(fileId, snapshotId) {
      uuid(fileId);
      uuid(snapshotId);
      const snapshot = normalize(
        await request("get-file-snapshot", { fileId, id: snapshotId }),
        fileId,
        true,
      );
      // Historical get-file-snapshot generates vern on every read; it is not a version.
      return { ...snapshot, version: 0 };
    },
    async readFile(fileId: string): Promise<PenpotSnapshot> {
      uuid(fileId);
      return normalize(await request("get-file", { id: fileId }), fileId);
    },
    async testConnection(): Promise<{ id: string; name: string }> {
      const profile = record(await request("get-profile", {}));
      const id = uuid(profile.id);
      if (id === zero) throw new PenpotError("penpot_credential_revoked");
      return { id, name: text(profile.fullname) };
    },
  };
}

export interface PenpotBoardElementBrief {
  id: string;
  type: string;
  name: string;
  width?: number;
  height?: number;
  fills?: string[];
  text?: string;
}

export interface PenpotBoardBrief {
  id: string;
  name: string;
  pageId: string;
  pageName: string;
  width: number;
  height: number;
  fills: string[];
  texts: string[];
  elements: PenpotBoardElementBrief[];
  sourceUrl?: string | undefined;
  linked: boolean;
}

export interface PenpotDesignBrief {
  sourceName: string;
  fileId: string;
  snapshotId: string;
  revision: string;
  boards: PenpotBoardBrief[];
  components: Array<{ id: string; name: string; sourceUrl?: string }>;
  palette: string[];
}

function extractTextFromContent(node: unknown, out: string[], depth = 0): void {
  if (depth > 32 || !node || typeof node !== "object") return;
  if (Array.isArray(node)) {
    for (const item of node) extractTextFromContent(item, out, depth + 1);
    return;
  }
  const obj = node as Record<string, unknown>;
  if (typeof obj.text === "string" && obj.text.trim()) {
    out.push(obj.text.trim());
  }
  if (Array.isArray(obj.children)) {
    for (const child of obj.children)
      extractTextFromContent(child, out, depth + 1);
  }
}

function extractFillColors(rawFills: unknown): string[] {
  if (!Array.isArray(rawFills)) return [];
  const colors: string[] = [];
  for (const fill of rawFills) {
    if (!fill || typeof fill !== "object") continue;
    const f = fill as Record<string, unknown>;
    const color =
      typeof f.fillColor === "string"
        ? f.fillColor
        : typeof f["fill-color"] === "string"
          ? f["fill-color"]
          : null;
    if (color && !colors.includes(color.toLowerCase()))
      colors.push(color.toLowerCase());
  }
  return colors;
}

/** Extracts a compact, LLM-friendly design brief (boards, layout elements, text copy, and color palette) from a retained Penpot snapshot document. */
export function extractPenpotDesignBrief(input: {
  sourceName: string;
  fileId: string;
  snapshotId: string;
  revision: string;
  objects?: PenpotObject[];
  document?: Record<string, unknown> | null;
  preferredObjectIds?: string[];
  includeNestedBoards?: boolean | undefined;
}): PenpotDesignBrief {
  const preferred = new Set(input.preferredObjectIds ?? []);
  const urlById = new Map<string, string>();
  for (const obj of input.objects ?? []) urlById.set(obj.id, obj.sourceUrl);

  const boards: PenpotBoardBrief[] = [];
  const components: Array<{ id: string; name: string; sourceUrl?: string }> =
    [];
  const paletteSet = new Set<string>();

  for (const obj of input.objects ?? []) {
    if (obj.kind === "component") {
      components.push({ id: obj.id, name: obj.name, sourceUrl: obj.sourceUrl });
    }
  }

  const doc = input.document;
  const data =
    doc && typeof doc.data === "object" && doc.data !== null
      ? (doc.data as Record<string, unknown>)
      : doc;
  const pagesIndex =
    data && typeof data.pagesIndex === "object" && data.pagesIndex !== null
      ? (data.pagesIndex as Record<string, Record<string, unknown>>)
      : data &&
          typeof data["pages-index"] === "object" &&
          data["pages-index"] !== null
        ? (data["pages-index"] as Record<string, Record<string, unknown>>)
        : null;

  if (pagesIndex) {
    for (const [pageId, page] of Object.entries(pagesIndex)) {
      const pageName = typeof page.name === "string" ? page.name : "Page";
      const pageObjects = (
        page.objects && typeof page.objects === "object" ? page.objects : {}
      ) as Record<string, Record<string, unknown>>;
      const childrenByParent = new Map<
        string,
        Array<{ id: string; raw: Record<string, unknown> }>
      >();
      for (const [objId, raw] of Object.entries(pageObjects)) {
        if (objId === zero) continue;
        const parentId =
          typeof raw.parentId === "string"
            ? raw.parentId
            : typeof raw["parent-id"] === "string"
              ? raw["parent-id"]
              : zero;
        const list = childrenByParent.get(parentId) ?? [];
        list.push({ id: objId, raw });
        childrenByParent.set(parentId, list);
      }

      const candidates = input.includeNestedBoards
        ? Object.entries(pageObjects).map(([id, raw]) => ({ id, raw }))
        : (childrenByParent.get(zero) ?? []);
      const frames = candidates.filter(
        ({ id, raw }) => id !== zero && raw.type === "frame",
      );
      for (const { id: boardId, raw: boardRaw } of frames) {
        const boardName =
          typeof boardRaw.name === "string" ? boardRaw.name : "Board";
        const boardFills = extractFillColors(boardRaw.fills);
        for (const c of boardFills) paletteSet.add(c);
        const texts: string[] = [];
        const elements: PenpotBoardElementBrief[] = [];

        const walk = (parentId: string, depth: number) => {
          if (depth > 8 || elements.length >= 40) return;
          for (const { id: childId, raw: child } of childrenByParent.get(
            parentId,
          ) ?? []) {
            const type = typeof child.type === "string" ? child.type : "shape";
            const name = typeof child.name === "string" ? child.name : type;
            const fills = extractFillColors(child.fills);
            for (const c of fills) paletteSet.add(c);
            const nodeTexts: string[] = [];
            if (child.content) extractTextFromContent(child.content, nodeTexts);
            const joinedText = nodeTexts.join(" ").trim();
            if (joinedText) texts.push(joinedText);
            elements.push({
              id: childId,
              type,
              name,
              ...(typeof child.width === "number"
                ? { width: Math.round(child.width) }
                : {}),
              ...(typeof child.height === "number"
                ? { height: Math.round(child.height) }
                : {}),
              ...(fills.length ? { fills } : {}),
              ...(joinedText ? { text: joinedText } : {}),
            });
            walk(childId, depth + 1);
          }
        };
        walk(boardId, 0);

        boards.push({
          id: boardId,
          name: boardName,
          pageId,
          pageName,
          width:
            typeof boardRaw.width === "number" ? Math.round(boardRaw.width) : 0,
          height:
            typeof boardRaw.height === "number"
              ? Math.round(boardRaw.height)
              : 0,
          fills: boardFills,
          texts,
          elements,
          sourceUrl: urlById.get(boardId),
          linked: preferred.has(boardId) || preferred.has(pageId),
        });
      }
    }
  } else if (input.objects) {
    for (const obj of input.objects) {
      if (obj.kind === "board") {
        boards.push({
          id: obj.id,
          name: obj.name,
          pageId: obj.pageId ?? "",
          pageName: "Page",
          width: 0,
          height: 0,
          fills: [],
          texts: [],
          elements: [],
          sourceUrl: obj.sourceUrl,
          linked:
            preferred.has(obj.id) ||
            (obj.pageId ? preferred.has(obj.pageId) : false),
        });
      }
    }
  }

  boards.sort(
    (a, b) =>
      Number(b.linked) - Number(a.linked) || a.name.localeCompare(b.name),
  );
  return {
    sourceName: input.sourceName,
    fileId: input.fileId,
    snapshotId: input.snapshotId,
    revision: input.revision,
    boards,
    components,
    palette: [...paletteSet],
  };
}

export function formatDesignBriefsForPrompt(
  briefs: PenpotDesignBrief[],
  options: { full?: boolean | undefined } = {},
): string {
  if (briefs.length === 0) return "";
  const sections = briefs.map((brief) => {
    const lines: string[] = [
      `Design file: ${brief.sourceName} (snapshot ${brief.snapshotId.slice(0, 8)}, rev ${brief.revision})`,
    ];
    if (brief.palette.length > 0)
      lines.push(`Colors: ${brief.palette.join(", ")}`);
    for (const board of options.full
      ? brief.boards
      : brief.boards.slice(0, 12)) {
      const dims =
        board.width && board.height ? ` (${board.width}x${board.height})` : "";
      const tag = board.linked ? "[LINKED TO STORY] " : "";
      lines.push(
        `- ${tag}Board "${board.name}" on ${board.pageName}${dims}${board.fills.length ? ` bg=${board.fills.join("/")}` : ""}`,
      );
      if (board.texts.length > 0)
        lines.push(
          `  Text copy: ${board.texts.map((t) => JSON.stringify(t)).join(", ")}`,
        );
      if (board.elements.length > 0) {
        const elements = options.full
          ? board.elements
          : board.elements.slice(0, 15);
        const summary = elements.map((el) => {
          const elDims =
            el.width && el.height ? ` ${el.width}x${el.height}` : "";
          const elFill = el.fills?.length ? ` ${el.fills.join("/")}` : "";
          const elText = el.text ? ` "${el.text}"` : "";
          return `${el.type}:${el.name}${elDims}${elFill}${elText}`;
        });
        lines.push(`  Elements: ${summary.join("; ")}`);
      }
    }
    if (brief.components.length > 0) {
      const components = options.full
        ? brief.components
        : brief.components.slice(0, 15);
      lines.push(
        `Components: ${components.map((component) => component.name).join(", ")}`,
      );
    }
    return lines.join("\n");
  });
  return `Linked & Workspace Penpot Designs:\n${sections.join("\n\n")}`;
}

export interface ProvisionPenpotUserResult {
  profileId: string;
  email: string;
  fullname: string;
  token: string;
  password: string;
}

/**
 * Provisions a Penpot counterpart user account via Penpot's RPC API
 * (prepare-register-profile -> register-profile -> login-with-password -> create-access-token).
 */
export async function provisionPenpotUser(input: {
  baseUrl: string;
  email: string;
  fullname: string;
  password?: string;
  tokenName?: string;
  fetchImplementation?: typeof fetch;
}): Promise<ProvisionPenpotUserResult> {
  let base: URL;
  try {
    base = new URL(input.baseUrl);
  } catch {
    invalid();
  }
  if (
    !["http:", "https:"].includes(base.protocol) ||
    base.username ||
    base.password
  )
    invalid();
  const prefix = base.href.replace(/\/+$/, "");
  const fetcher = input.fetchImplementation ?? fetch;
  const password =
    input.password ??
    `concord-${createHash("sha256").update(`${input.email}:${Date.now()}:${Math.random()}`).digest("hex").slice(0, 20)}`;
  let cookie = "";

  async function rpc(
    method: string,
    body: Record<string, unknown> = {},
  ): Promise<Record<string, unknown>> {
    let response: Response;
    try {
      response = await fetcher(`${prefix}/api/main/methods/${method}`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
          "X-Client": "concord",
          ...(cookie ? { Cookie: cookie } : {}),
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(20_000),
      });
    } catch {
      throw new PenpotError("penpot_unavailable");
    }
    const setCookies =
      typeof response.headers.getSetCookie === "function"
        ? response.headers.getSetCookie()
        : response.headers.get("set-cookie")
          ? [response.headers.get("set-cookie")!]
          : [];
    if (setCookies.length > 0) {
      cookie = setCookies.map((c) => c.split(";", 1)[0]).join("; ");
    }
    const raw = await response.text();
    if (!response.ok) {
      const err = new Error(
        `Penpot RPC ${method} failed (HTTP ${response.status}): ${raw.slice(0, 300)}`,
      ) as Error & { status?: number; raw?: string };
      err.status = response.status;
      err.raw = raw;
      throw err;
    }
    if (!raw) return {};
    try {
      return JSON.parse(raw) as Record<string, unknown>;
    } catch {
      throw new PenpotError("penpot_invalid_response");
    }
  }

  let profile: Record<string, unknown>;
  try {
    const prepared = await rpc("prepare-register-profile", {
      email: input.email,
      password,
      fullname: input.fullname,
    });
    if (typeof prepared.token === "string") {
      await rpc("register-profile", { token: prepared.token });
    }
    profile = await rpc("login-with-password", {
      email: input.email,
      password,
    });
  } catch (err) {
    // If registration failed because the email already exists, try logging in with the supplied password
    if (input.password) {
      profile = await rpc("login-with-password", {
        email: input.email,
        password: input.password,
      });
    } else {
      throw err;
    }
  }

  const pat = await rpc("create-access-token", {
    name: input.tokenName ?? "Concord user counterpart",
  });
  const token = typeof pat.token === "string" ? pat.token : "";
  if (!token) throw new PenpotError("penpot_invalid_response");
  const profileId = typeof profile.id === "string" ? profile.id : "";
  return {
    profileId,
    email: input.email,
    fullname:
      typeof profile.fullname === "string" ? profile.fullname : input.fullname,
    token,
    password,
  };
}

function penpotRpc(
  baseUrl: string,
  token: string,
  fetchImplementation: typeof fetch,
) {
  let base: URL;
  try {
    base = new URL(baseUrl);
  } catch {
    invalid();
  }
  if (
    !["http:", "https:"].includes(base.protocol) ||
    base.username ||
    base.password ||
    baseUrl.includes("?") ||
    baseUrl.includes("#")
  )
    invalid();
  const prefix = base.href.replace(/\/+$/, "");
  async function request(
    method: string,
    body: Record<string, unknown>,
  ): Promise<unknown> {
    const controller = new AbortController();
    let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
    let timer: ReturnType<typeof setTimeout>;
    const deadline = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(new PenpotError("penpot_unavailable"));
      }, 15_000);
    });
    try {
      const response = await Promise.race([
        deadline,
        fetchImplementation(`${prefix}/api/main/methods/${method}`, {
          method: "POST",
          redirect: "error",
          signal: controller.signal,
          headers: {
            Authorization: `Token ${token}`,
            Accept: "application/json",
            "Content-Type": "application/json",
            "X-Client": "concord",
          },
          body: JSON.stringify(body),
        }),
      ]);
      if (!response.ok || response.redirected) {
        void response.body?.cancel().catch(() => {});
        throw new PenpotError(
          response.status === 401 || response.status === 403
            ? "penpot_credential_revoked"
            : response.status === 429
              ? "penpot_rate_limited"
              : "penpot_unavailable",
        );
      }
      if (!response.body) invalid();
      reader = response.body.getReader();
      const limit = 32 * 1024 * 1024;
      if (Number(response.headers.get("content-length")) > limit) invalid();
      const decoder = new TextDecoder("utf-8", { fatal: true });
      const chunks: string[] = [];
      let size = 0;
      while (true) {
        const { done, value } = await Promise.race([deadline, reader.read()]);
        if (done) break;
        size += value.byteLength;
        if (size > limit) invalid();
        try {
          chunks.push(decoder.decode(value, { stream: true }));
        } catch {
          invalid();
        }
      }
      try {
        return JSON.parse(chunks.join("") + decoder.decode()) as unknown;
      } catch {
        return invalid();
      }
    } catch (error) {
      controller.abort();
      void reader?.cancel().catch(() => {});
      if (error instanceof PenpotError) throw error;
      throw new PenpotError("penpot_unavailable");
    } finally {
      clearTimeout(timer!);
      reader?.releaseLock();
    }
  }
  return request;
}

export async function inviteUserToPenpotTeam(
  input: {
    baseUrl: string;
    ownerToken: string;
    memberToken: string;
    email: string;
    roles: WorkspaceRole[];
    sources: { fileId: string; sourceUrl: string | null }[];
  },
  fetchImplementation = fetch,
) {
  const owner = penpotRpc(input.baseUrl, input.ownerToken, fetchImplementation);
  const member = penpotRpc(
    input.baseUrl,
    input.memberToken,
    fetchImplementation,
  );
  const profile = record(await member("get-profile", {}));
  if (text(profile.email).toLowerCase() !== input.email.toLowerCase()) {
    throw new Error(
      "Link a Penpot account with your Concord email before joining this team.",
    );
  }
  const teamIds = new Set<string>();
  for (const source of input.sources) {
    const url = source.sourceUrl ? new URL(source.sourceUrl) : null;
    const team =
      url?.searchParams.get("team-id") ??
      new URLSearchParams(url?.hash.split("?")[1]).get("team-id");
    teamIds.add(
      uuid(
        team ?? record(await owner("get-team", { fileId: source.fileId })).id,
      ),
    );
  }
  if (!teamIds.size) {
    const teams = await owner("get-teams", {});
    if (!Array.isArray(teams)) invalid();
    if (teams.length !== 1) return false;
    teamIds.add(uuid(record(teams[0]).id));
  }
  const role = input.roles.includes("admin")
    ? "admin"
    : input.roles.every((role) => role === "viewer")
      ? "viewer"
      : "editor";
  async function belongs(teamId: string) {
    const teams = await member("get-teams", {});
    if (!Array.isArray(teams)) invalid();
    return teams.some((team) => record(team).id === teamId);
  }
  for (const teamId of teamIds) {
    if (await belongs(teamId)) continue;
    await owner("create-team-invitations", {
      teamId,
      emails: [input.email],
      role,
    });
    if (await belongs(teamId)) continue;
    const invitation = record(
      await owner("get-team-invitation-token", { teamId, email: input.email }),
    );
    await member("verify-token", { token: text(invitation.token) });
    if (!(await belongs(teamId)))
      throw new Error(
        "Team access is still pending. Check the workspace Penpot connection and retry.",
      );
  }
  return true;
}

export async function provisionWorkspacePenpotProject(
  input: {
    baseUrl: string;
    token: string;
    workspaceName: string;
  },
  fetchImplementation = fetch,
): Promise<{
  teamId: string;
  projectId: string;
  fileId: string;
  fileName: string;
}> {
  const rpc = penpotRpc(input.baseUrl, input.token, fetchImplementation);
  const profile = record(await rpc("get-profile", {}));
  let teamId =
    typeof profile.defaultTeamId === "string" && profile.defaultTeamId
      ? profile.defaultTeamId
      : "";
  if (!teamId) {
    const teams = await rpc("get-teams", {});
    if (Array.isArray(teams) && teams.length > 0) {
      teamId = uuid(record(teams[0]).id);
    }
  }
  if (!teamId) invalid();
  const projectName = input.workspaceName.trim() || "Concord workspace";
  const project = record(
    await rpc("create-project", { teamId, name: projectName }),
  );
  const projectId = uuid(project.id);
  const fileName = `${projectName} Design`;
  const file = record(await rpc("create-file", { projectId, name: fileName }));
  const fileId = uuid(file.id);
  return { teamId, projectId, fileId, fileName };
}

export {
  applyPenpotBoardRpc,
  preparePenpotBoardRpc,
  connectPenpotAuthoring,
  designBoardCode,
  PenpotAuthoringError,
  sanitizeDesignBoard,
  type AppliedDesign,
  type AppliedPenpotRpcBoard,
  type DesignBoard,
  type DesignBoardElement,
  type DesignTarget,
} from "./authoring.js";
