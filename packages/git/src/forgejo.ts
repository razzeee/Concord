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
  ensureWorkspaceRepository(input: ForgejoWorkspaceRepositoryInput): Promise<ForgejoWorkspaceRepository>;
  ensureRepositoryWebhook(input: ForgejoRepositoryWebhookInput): Promise<ForgejoRepositoryWebhook>;
  ensurePullRequest(input: ForgejoPullRequestInput): Promise<ForgejoPullRequest>;
}

export interface ForgejoWorkspaceRepositoryInput {
  name: string;
  marker: string;
}

export interface ForgejoWorkspaceRepository extends ForgejoRepository {
  revision: string;
  sourceTimestamp: string;
}

export interface ForgejoRepositoryWebhookInput {
  fullName: string;
  callbackUrl: string;
  secret: string;
}

export interface ForgejoRepositoryWebhook {
  id: number;
}

export interface ForgejoPullRequestInput {
  fullName: string;
  title: string;
  body: string;
  head: string;
  base: string;
  operationId: string;
}

export interface ForgejoPullRequest {
  id: number;
  number: number;
  url: string;
  state: "open" | "closed";
  head: { ref: string; revision: string };
  base: { ref: string; revision: string };
  merged: boolean;
  mergeRevision: string | null;
}

export interface ForgejoPullRequestEvent {
  repositoryId: number;
  action: "opened" | "reopened" | "synchronized" | "closed";
  pullRequest: ForgejoPullRequest;
  sourceTimestamp: string;
}

export type ForgejoPullRequestReviewWebhookEvent = "pull_request_approved" | "pull_request_rejected";

export interface ForgejoPullRequestReviewEvent {
  repositoryId: number;
  reviewer?: string;
  action: "approved" | "rejected";
  pullRequest: ForgejoPullRequest;
  sourceTimestamp: string;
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

export class ForgejoRepositoryNameConflict extends ForgejoError {
  constructor() { super("forgejo_unavailable"); }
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

export function normalizeForgejoPullRequestEvent(payload: unknown): ForgejoPullRequestEvent {
  const message = "Invalid Forgejo pull request event";
  if (!isRecord(payload)
    || !["opened", "reopened", "synchronized", "closed"].includes(String(payload.action))
    || !Number.isSafeInteger(payload.number)
    || (payload.number as number) <= 0
    || !validRepositoryId(payload.repository)) {
    throw new Error(message);
  }
  try {
    const parsed = parsePullRequest(payload.pull_request, message);
    if (payload.number !== parsed.pullRequest.number
      || (payload.action === "closed") !== (parsed.pullRequest.state === "closed")) {
      throw new Error(message);
    }
    return {
      repositoryId: (payload.repository as Record<string, unknown>).id as number,
      action: payload.action as ForgejoPullRequestEvent["action"],
      pullRequest: parsed.pullRequest,
      sourceTimestamp: parsed.updatedAt,
    };
  } catch {
    throw new Error(message);
  }
}

export function normalizeForgejoPullRequestReviewEvent(
  payload: unknown,
  event: ForgejoPullRequestReviewWebhookEvent,
): ForgejoPullRequestReviewEvent {
  const message = "Invalid Forgejo pull request review event";
  if (event !== "pull_request_approved" && event !== "pull_request_rejected") throw new Error(message);
  const expectedTypes = event === "pull_request_approved"
    ? ["approve", "pull_request_review_approved"]
    : ["reject", "pull_request_review_rejected"];
  if (!isRecord(payload)
    || payload.action !== "reviewed"
    || !Number.isSafeInteger(payload.number)
    || (payload.number as number) <= 0
    || !isRecord(payload.review)
    || typeof payload.review.type !== "string" || !expectedTypes.includes(payload.review.type)
    || typeof payload.review.content !== "string"
    || !validRepositoryId(payload.repository)) {
    throw new Error(message);
  }
  try {
    const parsed = parsePullRequest(payload.pull_request, message);
    if (payload.number !== parsed.pullRequest.number || parsed.pullRequest.state !== "open") throw new Error(message);
    return {
      repositoryId: (payload.repository as Record<string, unknown>).id as number,
      action: event === "pull_request_approved" ? "approved" : "rejected",
      ...(isRecord(payload.sender) && typeof payload.sender.login === "string" && payload.sender.login ? { reviewer: payload.sender.login } : {}),
      pullRequest: parsed.pullRequest,
      sourceTimestamp: parsed.updatedAt,
    };
  } catch {
    throw new Error(message);
  }
}

export function createForgejoProvider(baseUrl: string, token: string, fetchImplementation: typeof fetch = fetch): ForgejoProvider {
  const url = new URL(baseUrl);
  if (url.username || url.password) throw new Error("Forgejo base URL must not contain credentials");
  url.pathname = `${url.pathname.replace(/\/+$/, "")}/`;

  const request = async (method: "GET" | "POST" | "PATCH" | "DELETE", path: string, body?: unknown, acceptedStatuses: number[] = []) => {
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
    if (!response.ok && !acceptedStatuses.includes(response.status)) throw new ForgejoError("forgejo_unavailable");
    return response;
  };
  const loadAccount = async () => {
    const response = await request("GET", "api/v1/user");
    const body: unknown = await readJson(response);
    if (!isRecord(body) || !Number.isInteger(body.id) || typeof body.login !== "string") {
      throw new ForgejoError("forgejo_unavailable");
    }
    return { id: body.id as number, username: body.login };
  };

  return {
    testConnection: loadAccount,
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
    async ensureWorkspaceRepository(input) {
      if (!/^[a-z0-9][a-z0-9._-]{0,99}$/.test(input.name) || !input.marker || /[\r\n]/.test(input.marker)) {
        throw new Error("Invalid managed Forgejo repository identity");
      }
      const account = await loadAccount();
      const repositoryPath = `api/v1/repos/${encodeURIComponent(account.username)}/${encodeURIComponent(input.name)}`;
      let response = await request("GET", repositoryPath, undefined, [404]);
      if (response.status === 404) {
        response = await request("POST", "api/v1/user/repos", {
          name: input.name,
          description: input.marker,
          private: true,
          auto_init: true,
          default_branch: "main",
        }, [409]);
        if (response.status === 409) response = await request("GET", repositoryPath);
      }
      const body: unknown = await readJson(response);
      const repository = parseManagedRepository(body, input.marker);
      const commitsPath = `${repositoryPath}/commits?sha=${encodeURIComponent(repository.defaultBranch)}&path=.concord-provisioning&limit=1&page=1`;
      const loadSeedCommit = async () => {
        const response = await request("GET", commitsPath, undefined, [404]);
        if (response.status === 404) return null;
        const commits = await readJson(response);
        if (!Array.isArray(commits)) throw new ForgejoError("forgejo_unavailable");
        const match = commits.find((commit) => isRecord(commit)
          && isRecord(commit.commit)
          && typeof commit.commit.message === "string"
          && commit.commit.message.trimEnd() === input.marker);
        return match ? parseProvisioningCommit(match) : null;
      };
      let seedCommit = await loadSeedCommit();
      if (!seedCommit) {
        const seedResponse = await request("POST", `${repositoryPath}/contents/.concord-provisioning`, {
          content: Buffer.from(`${input.marker}\n`).toString("base64"),
          message: input.marker,
          branch: repository.defaultBranch,
        }, [409, 422]);
        seedCommit = seedResponse.ok ? parseProvisioningCommit(await readJson(seedResponse)) : await loadSeedCommit();
      }
      if (!seedCommit) throw new ForgejoError("forgejo_unavailable");
      return { ...repository, revision: seedCommit.revision, sourceTimestamp: seedCommit.sourceTimestamp };
    },
    async ensureRepositoryWebhook(input) {
      const [owner, repository] = repositoryParts(input.fullName);
      const hooksPath = `api/v1/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repository)}/hooks`;
      const configuration = {
        active: true,
        config: { url: input.callbackUrl, content_type: "json", secret: input.secret },
        events: ["push", "create", "delete", "pull_request", "pull_request_review_approved", "pull_request_review_rejected"],
      };
      const loadMatchingHooks = async () => {
        const matching: ForgejoHook[] = [];
        for (let page = 1; ; page += 1) {
          const response = await request("GET", `${hooksPath}?limit=50&page=${page}`);
          const body: unknown = await readJson(response);
          if (!Array.isArray(body)) throw new ForgejoError("forgejo_unavailable");
          matching.push(...body.map(parseHook).filter((hook) => hook.active
            && (hook.type === "forgejo" || hook.type === "gitea")
            && hook.url === input.callbackUrl));
          if (body.length < 50) return matching;
        }
      };
      let matching = await loadMatchingHooks();
      let created: ForgejoRepositoryWebhook | null = null;
      if (matching.length === 0) {
        created = parseWebhook(await readJson(await request("POST", hooksPath, { type: "forgejo", ...configuration })));
        matching = await loadMatchingHooks();
      }
      const canonicalId = matching.map((hook) => hook.id).concat(created ? [created.id] : []).toSorted((a, b) => a - b)[0];
      if (!canonicalId) throw new ForgejoError("forgejo_unavailable");
      const response = await request("PATCH", `${hooksPath}/${canonicalId}`, configuration);
      for (const duplicateId of matching.map((hook) => hook.id).filter((id) => id !== canonicalId)) {
        await request("DELETE", `${hooksPath}/${duplicateId}`);
      }
      return parseWebhook(await readJson(response));
    },
    async ensurePullRequest(input) {
      const [owner, repository] = repositoryParts(input.fullName);
      if (!input.operationId || /[\r\n]|-->/.test(input.operationId)) {
        throw new Error("Invalid Forgejo pull request operation ID");
      }
      const marker = `<!-- concord-operation:${input.operationId} -->`;
      const pullsPath = `api/v1/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repository)}/pulls`;
      for (let page = 1; ; page += 1) {
        const response = await request("GET", `${pullsPath}?state=all&limit=50&page=${page}`);
        const body: unknown = await readJson(response);
        if (!Array.isArray(body)) throw new ForgejoError("forgejo_unavailable");
        const pullRequests = body.map((value) => parsePullRequest(value).pullRequestWithBody);
        const existing = pullRequests.find((pullRequest) => pullRequest.head.ref === input.head
          && pullRequest.base.ref === input.base
          && pullRequest.body.includes(marker));
        if (existing) {
          const { body: _body, ...pullRequest } = existing;
          return pullRequest;
        }
        if (body.length < 50) break;
      }

      const body = input.body ? `${input.body}\n\n${marker}` : marker;
      const response = await request("POST", pullsPath, {
        title: input.title,
        body,
        head: input.head,
        base: input.base,
      });
      return parsePullRequest(await readJson(response)).pullRequest;
    },
  };
}

function parseManagedRepository(value: unknown, marker: string): ForgejoRepository {
  const repository = parseRepository(value);
  if (!isRecord(value)) throw new ForgejoError("forgejo_unavailable");
  if (value.private !== true || value.description !== marker) throw new ForgejoRepositoryNameConflict();
  if (!repository.permissions.admin || !repository.permissions.push) throw new ForgejoError("forgejo_credential_revoked");
  return repository;
}

function parseProvisioningCommit(value: unknown): { revision: string; sourceTimestamp: string } {
  const commit = isRecord(value) && isRecord(value.commit) ? value.commit : value;
  const revision = isRecord(value) && typeof value.sha === "string" ? value.sha
    : isRecord(commit) && typeof commit.sha === "string" ? commit.sha
    : null;
  const author = isRecord(commit) && isRecord(commit.author) ? commit.author : null;
  const committer = isRecord(commit) && isRecord(commit.committer) ? commit.committer : null;
  const timestamp = author && typeof author.date === "string" ? author.date
    : committer && typeof committer.date === "string" ? committer.date
    : isRecord(commit) && typeof commit.created === "string" ? commit.created
    : null;
  if (!revision || !validRevision(revision) || !timestamp) {
    throw new ForgejoError("forgejo_unavailable");
  }
  const milliseconds = Date.parse(timestamp);
  if (!Number.isFinite(milliseconds)) throw new ForgejoError("forgejo_unavailable");
  return { revision, sourceTimestamp: new Date(milliseconds).toISOString() };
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

function parsePullRequest(value: unknown, invalidMessage?: string): {
  pullRequest: ForgejoPullRequest;
  pullRequestWithBody: ForgejoPullRequest & { body: string };
  updatedAt: string;
} {
  const invalid = () => {
    if (invalidMessage) throw new Error(invalidMessage);
    throw new ForgejoError("forgejo_unavailable");
  };
  if (!isRecord(value)
    || !Number.isSafeInteger(value.id)
    || (value.id as number) <= 0
    || !Number.isSafeInteger(value.number)
    || (value.number as number) <= 0
    || typeof value.html_url !== "string"
    || !validHttpUrl(value.html_url)
    || !["open", "closed"].includes(String(value.state))
    || typeof value.body !== "string"
    || !validPullRequestBranch(value.head)
    || !validPullRequestBranch(value.base)
    || typeof value.merged !== "boolean"
    || (value.merge_commit_sha !== null && (typeof value.merge_commit_sha !== "string" || !validRevision(value.merge_commit_sha)))
    || (value.merged && (value.state !== "closed" || typeof value.merge_commit_sha !== "string"))
    || (!value.merged && value.merge_commit_sha !== null)
    || typeof value.updated_at !== "string") {
    return invalid();
  }
  const milliseconds = Date.parse(value.updated_at);
  if (!Number.isFinite(milliseconds)) return invalid();
  const pullRequest: ForgejoPullRequest = {
    id: value.id as number,
    number: value.number as number,
    url: value.html_url,
    state: value.state as ForgejoPullRequest["state"],
    head: {
      ref: (value.head as Record<string, unknown>).ref as string,
      revision: (value.head as Record<string, unknown>).sha as string,
    },
    base: {
      ref: (value.base as Record<string, unknown>).ref as string,
      revision: (value.base as Record<string, unknown>).sha as string,
    },
    merged: value.merged,
    mergeRevision: value.merge_commit_sha as string | null,
  };
  return {
    pullRequest,
    pullRequestWithBody: { ...pullRequest, body: value.body },
    updatedAt: new Date(milliseconds).toISOString(),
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

function validRepositoryId(value: unknown): value is Record<string, unknown> {
  return isRecord(value) && Number.isSafeInteger(value.id) && (value.id as number) > 0;
}

function validPullRequestBranch(value: unknown): value is Record<string, unknown> {
  return isRecord(value)
    && typeof value.ref === "string"
    && value.ref.length > 0
    && !/\s/.test(value.ref)
    && typeof value.sha === "string"
    && validRevision(value.sha);
}

function validRevision(value: string): boolean {
  return /^[0-9a-f]{40,64}$/.test(value);
}

function validHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return (url.protocol === "http:" || url.protocol === "https:") && !url.username && !url.password;
  } catch {
    return false;
  }
}
