import { createHash } from "node:crypto";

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
  listSnapshots(fileId: string): Promise<{ id: string; label: string; revision: number }[]>;
  readSnapshot(fileId: string, snapshotId: string): Promise<PenpotSnapshot>;
}

export type PenpotErrorCode = "penpot_credential_revoked" | "penpot_rate_limited" | "penpot_unavailable" | "penpot_invalid_response";

export class PenpotError extends Error {
  constructor(public readonly code: PenpotErrorCode) {
    super({
      penpot_credential_revoked: "Penpot credentials are invalid or lack permission.",
      penpot_rate_limited: "Penpot rate limit reached.",
      penpot_unavailable: "Penpot is unavailable.",
      penpot_invalid_response: "Penpot configuration or response is invalid.",
    }[code]);
    this.name = "PenpotError";
  }
}

function invalid(): never { throw new PenpotError("penpot_invalid_response"); }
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
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(result)) invalid();
  return result;
}

function integer(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) invalid();
  return value;
}

function canonical(value: unknown, depth = 0): string {
  if (depth > 256) invalid();
  if (Array.isArray(value)) return `[${value.map((item) => canonical(item, depth + 1)).join(",")}]`;
  if (value !== null && typeof value === "object") {
    return `{${Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
      .map(([key, item]) => `${JSON.stringify(key)}:${canonical(item, depth + 1)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

export function createPenpotProvider(baseUrl: string, token: string, fetchImplementation: typeof fetch = fetch): PenpotProvider {
  let base: URL;
  try { base = new URL(baseUrl); } catch { invalid(); }
  if (!["http:", "https:"].includes(base.protocol) || base.username || base.password || baseUrl.includes("?") || baseUrl.includes("#")) invalid();
  const prefix = base.href.replace(/\/+$/, "");
  function normalize(value: unknown, fileId: string, historical = false): PenpotSnapshot {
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
    if (new Set(pages).size !== pages.length || Object.keys(pagesIndex).length !== pages.length) invalid();
    const projectId = uuid(document.projectId);
    function link(pageId: string | null, selection?: string): string {
      const query = new URLSearchParams({ "project-id": projectId, "file-id": fileId });
      if (pageId) query.set("page-id", pageId);
      if (selection) query.set("selection", selection);
      return `${prefix}/#/workspace?${query}`;
    }
    const sourceUrl = link(null);
    const objects: PenpotObject[] = [{ id: fileId, kind: "file", name, pageId: null, sourceUrl }];
    for (const pageId of pages) {
      const page = record(pagesIndex[pageId]);
      if (uuid(page.id) !== pageId) invalid();
      text(page.name);
      for (const [key, value] of Object.entries(record(page.objects)).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) {
        const shape = record(value);
        const id = uuid(shape.id);
        if (key !== id) invalid();
        const type = text(shape.type);
        const shapeName = text(shape.name);
        if (type === "frame" && id !== zero) objects.push({ id, kind: "board", name: shapeName, pageId, sourceUrl: link(pageId, id) });
      }
      for (const [key, value] of Object.entries(page.flows === undefined ? {} : record(page.flows)).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) {
        const flow = record(value);
        const id = uuid(flow.id);
        if (key !== id) invalid();
        objects.push({ id, kind: "flow", name: text(flow.name), pageId, sourceUrl: link(pageId, uuid(flow.startingFrame)) });
      }
    }
    for (const [key, value] of Object.entries(data.components === undefined ? {} : record(data.components)).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) {
      const component = record(value);
      const id = uuid(component.id);
      if (key !== id) invalid();
      const componentName = text(component.name);
      const pageId = component.mainInstancePage == null ? null : uuid(component.mainInstancePage);
      const selection = component.mainInstanceId == null ? undefined : uuid(component.mainInstanceId);
      if (component.deleted === true) continue;
      objects.push({ id, kind: "component", name: componentName, pageId, sourceUrl: link(pageId, selection) });
    }
    // Hash design content, not permission, timestamp or revision/version-counter metadata.
    // Historical name is current file metadata; file-format version belongs to the snapshot.
    const checksum = createHash("sha256").update(canonical({ id: fileId, ...(historical ? {} : { name }), data, version: integer(document.version) })).digest("hex");
    return { fileId, name, revision, version, sourceModifiedAt, sourceUrl, checksum, objects, document };
  }
  async function request(method: string, body: Record<string, unknown>): Promise<unknown> {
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
      const response = await Promise.race([deadline, fetchImplementation(`${prefix}/api/main/methods/${method}`, {
        method: "POST", redirect: "error", signal: controller.signal,
        headers: { Authorization: `Token ${token}`, Accept: "application/json", "Content-Type": "application/json", "X-Client": "concord" },
        body: JSON.stringify(body),
      })]);
      if (!response.ok || response.redirected) {
        void response.body?.cancel().catch(() => {});
        throw new PenpotError(response.status === 401 || response.status === 403 ? "penpot_credential_revoked"
          : response.status === 429 ? "penpot_rate_limited" : "penpot_unavailable");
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
        try { chunks.push(decoder.decode(value, { stream: true })); } catch { invalid(); }
      }
      try { return JSON.parse(chunks.join("") + decoder.decode()) as unknown; } catch { invalid(); }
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
  return {
    async listSnapshots(fileId) {
      uuid(fileId);
      const result = await request("get-file-snapshots", { fileId });
      if (!Array.isArray(result)) invalid();
      return result.map((value) => {
        const snapshot = record(value);
        return { id: uuid(snapshot.id), label: text(snapshot.label), revision: integer(snapshot.revn) };
      });
    },
    async readSnapshot(fileId, snapshotId) {
      uuid(fileId);
      uuid(snapshotId);
      const snapshot = normalize(await request("get-file-snapshot", { fileId, id: snapshotId }), fileId, true);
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
