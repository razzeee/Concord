import { createHmac, timingSafeEqual } from "node:crypto";

export interface ForgejoConnection {
  id: number;
  username: string;
}

export interface ForgejoRepository {
  id: number;
  fullName: string;
  cloneUrl: string;
  defaultBranch: string;
  permissions: {
    push: boolean;
    admin: boolean;
  };
}

export interface ForgejoProvider {
  testConnection(): Promise<ForgejoConnection>;
  listRepositories(): Promise<ForgejoRepository[]>;
  ensureRepositoryWebhook(input: ForgejoRepositoryWebhookInput): Promise<ForgejoRepositoryWebhook>;
}

export interface ForgejoRepositoryWebhookInput {
  fullName: string;
  callbackUrl: string;
  secret: string;
}

export interface ForgejoRepositoryWebhook {
  id: number;
}

export interface ForgejoPushEvent {
  repositoryId: number;
  ref: string;
  before: string;
  after: string;
  deleted: boolean;
  sourceTimestamp: string;
}

export type ForgejoBranchEvent = ForgejoPushEvent;

export type ForgejoErrorCode = "forgejo_credential_revoked" | "forgejo_rate_limited" | "forgejo_unavailable";

export class ForgejoError extends Error {
  constructor(public readonly code: ForgejoErrorCode, public readonly retryAt?: Date) {
    super(code);
    this.name = "ForgejoError";
  }
}

export function verifyForgejoWebhook(rawBody: string | Uint8Array, signatureHeader: string | null | undefined, secret: string): boolean {
  const match = /^(?:sha256=)?([0-9a-f]{64})$/i.exec(signatureHeader ?? "");
  if (!match) return false;
  const provided = Buffer.from(match[1]!, "hex");
  const expected = createHmac("sha256", secret).update(rawBody).digest();
  return timingSafeEqual(provided, expected);
}

export function normalizeForgejoPushEvent(payload: unknown): ForgejoPushEvent {
  if (!isRecord(payload)
    || typeof payload.ref !== "string"
    || !/^refs\/[^\s]+$/.test(payload.ref)
    || typeof payload.before !== "string"
    || !/^[0-9a-f]{40,64}$/.test(payload.before)
    || typeof payload.after !== "string"
    || !/^[0-9a-f]{40,64}$/.test(payload.after)
    || (payload.deleted !== undefined && typeof payload.deleted !== "boolean")
    || !isRecord(payload.repository)
    || !Number.isSafeInteger(payload.repository.id)
    || (payload.repository.id as number) <= 0
    || (payload.head_commit !== null && payload.head_commit !== undefined && !isRecord(payload.head_commit))) {
    throw new Error("Invalid Forgejo push event");
  }

  if (isRecord(payload.head_commit) && typeof payload.head_commit.timestamp !== "string") {
    throw new Error("Invalid Forgejo push event");
  }
  const timestamp = isRecord(payload.head_commit) ? payload.head_commit.timestamp : payload.repository.updated_at;
  if (typeof timestamp !== "string" || !/^\d{4}-\d{2}-\d{2}T/.test(timestamp)) {
    throw new Error("Invalid Forgejo push event");
  }
  const milliseconds = Date.parse(timestamp);
  if (!Number.isFinite(milliseconds)) throw new Error("Invalid Forgejo push event");

  return {
    repositoryId: payload.repository.id as number,
    ref: payload.ref,
    before: payload.before,
    after: payload.after,
    deleted: payload.deleted === true || /^0+$/.test(payload.after),
    sourceTimestamp: new Date(milliseconds).toISOString(),
  };
}

export function normalizeForgejoBranchEvent(payload: unknown, deleted: boolean): ForgejoBranchEvent {
  if (!isRecord(payload)
    || typeof payload.ref !== "string"
    || !payload.ref
    || /\s/.test(payload.ref)
    || !["branch", "tag"].includes(String(payload.ref_type))
    || (!deleted && (typeof payload.sha !== "string" || !/^[0-9a-f]{40,64}$/.test(payload.sha)))
    || !isRecord(payload.repository)
    || !Number.isSafeInteger(payload.repository.id)
    || (payload.repository.id as number) <= 0
    || typeof payload.repository.updated_at !== "string") {
    throw new Error("Invalid Forgejo branch event");
  }
  const milliseconds = Date.parse(payload.repository.updated_at);
  if (!Number.isFinite(milliseconds)) throw new Error("Invalid Forgejo branch event");
  const prefix = payload.ref_type === "branch" ? "heads" : "tags";
  return {
    repositoryId: payload.repository.id as number,
    ref: `refs/${prefix}/${payload.ref}`,
    before: "0".repeat(40),
    after: deleted ? "0".repeat(40) : payload.sha as string,
    deleted,
    sourceTimestamp: new Date(milliseconds).toISOString(),
  };
}

export function createForgejoProvider(baseUrl: string, token: string, fetchImplementation: typeof fetch = fetch): ForgejoProvider {
  const url = new URL(baseUrl);
  if (url.username || url.password) throw new Error("Forgejo base URL must not contain credentials");
  url.pathname = `${url.pathname.replace(/\/+$/, "")}/`;

  const request = async (method: "GET" | "POST" | "PATCH", path: string, body?: unknown) => {
    let response: Response;
    try {
      response = await fetchImplementation(new URL(path, url), {
        method,
        redirect: "error",
        headers: {
          accept: "application/json",
          authorization: `token ${token}`,
          ...(body === undefined ? {} : { "content-type": "application/json" }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(10_000),
      });
    } catch {
      throw new ForgejoError("forgejo_unavailable");
    }
    if (response.status === 401 || response.status === 403) {
      throw new ForgejoError("forgejo_credential_revoked");
    }
    if (response.status === 429) {
      throw new ForgejoError("forgejo_rate_limited", parseRetryAt(response.headers.get("retry-after")));
    }
    if (!response.ok) throw new ForgejoError("forgejo_unavailable");
    return response;
  };

  return {
    async testConnection() {
      const response = await request("GET", "api/v1/user");
      const body: unknown = await readJson(response);
      if (!isRecord(body) || !Number.isInteger(body.id) || typeof body.login !== "string") {
        throw new ForgejoError("forgejo_unavailable");
      }
      return { id: body.id as number, username: body.login };
    },
    async listRepositories() {
      const repositories: ForgejoRepository[] = [];
      for (let page = 1; ; page += 1) {
        const response = await request("GET", `api/v1/user/repos?limit=50&page=${page}`);
        const body: unknown = await readJson(response);
        if (!Array.isArray(body)) throw new ForgejoError("forgejo_unavailable");
        repositories.push(...body.map(parseRepository));
        if (body.length < 50) return repositories;
      }
    },
    async ensureRepositoryWebhook(input) {
      const [owner, repository] = repositoryParts(input.fullName);
      const hooksPath = `api/v1/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repository)}/hooks`;
      let existing: ForgejoHook | undefined;
      for (let page = 1; ; page += 1) {
        const response = await request("GET", `${hooksPath}?limit=50&page=${page}`);
        const body: unknown = await readJson(response);
        if (!Array.isArray(body)) throw new ForgejoError("forgejo_unavailable");
        const hooks = body.map(parseHook);
        existing = hooks.find((hook) => hook.active
          && (hook.type === "forgejo" || hook.type === "gitea")
          && hook.url === input.callbackUrl);
        if (existing || body.length < 50) break;
      }

      const configuration = {
        active: true,
        config: { url: input.callbackUrl, content_type: "json", secret: input.secret },
        events: ["push", "create", "delete"],
      };
      const response = existing
        ? await request("PATCH", `${hooksPath}/${existing.id}`, configuration)
        : await request("POST", hooksPath, { type: "forgejo", ...configuration });
      return parseWebhook(await readJson(response));
    },
  };
}

interface ForgejoHook {
  id: number;
  type: string;
  active: boolean;
  url: string;
}

function repositoryParts(fullName: string): [string, string] {
  const parts = fullName.split("/");
  if (parts.length !== 2 || parts.some((part) => !part || part === "." || part === "..")) {
    throw new Error("Invalid Forgejo repository full name");
  }
  return [parts[0]!, parts[1]!];
}

function parseHook(value: unknown): ForgejoHook {
  if (!isRecord(value)
    || !Number.isSafeInteger(value.id)
    || (value.id as number) <= 0
    || typeof value.type !== "string"
    || typeof value.active !== "boolean"
    || !isRecord(value.config)
    || typeof value.config.url !== "string") {
    throw new ForgejoError("forgejo_unavailable");
  }
  return { id: value.id as number, type: value.type, active: value.active, url: value.config.url };
}

function parseWebhook(value: unknown): ForgejoRepositoryWebhook {
  if (!isRecord(value) || !Number.isSafeInteger(value.id) || (value.id as number) <= 0) {
    throw new ForgejoError("forgejo_unavailable");
  }
  return { id: value.id as number };
}

function parseRepository(value: unknown): ForgejoRepository {
  if (!isRecord(value)
    || !Number.isInteger(value.id)
    || typeof value.full_name !== "string"
    || typeof value.clone_url !== "string"
    || typeof value.default_branch !== "string"
    || !isRecord(value.permissions)
    || typeof value.permissions.push !== "boolean"
    || typeof value.permissions.admin !== "boolean") {
    throw new ForgejoError("forgejo_unavailable");
  }
  return {
    id: value.id as number,
    fullName: value.full_name,
    cloneUrl: value.clone_url,
    defaultBranch: value.default_branch,
    permissions: { push: value.permissions.push, admin: value.permissions.admin },
  };
}

async function readJson(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    throw new ForgejoError("forgejo_unavailable");
  }
}

function parseRetryAt(value: string | null): Date | undefined {
  if (value === null) return undefined;
  const seconds = Number(value);
  const milliseconds = Number.isFinite(seconds) && seconds >= 0 ? Date.now() + seconds * 1_000 : Date.parse(value);
  return Number.isFinite(milliseconds) ? new Date(milliseconds) : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
