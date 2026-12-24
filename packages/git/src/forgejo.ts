import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { commitShaSchema, type CommitStatus } from "@werkli/contracts";
import {
  GitForgeError,
  GitForgePullRequestRejectedError,
  reviewReadiness,
  titleReadinessChange,
  requestTimestamp,
  GitForgeRequestError,
  parseRetryAt,
  parseNextLink,
  rethrowForgeConnectionError,
  formatOperationMarker,
  hasOperationMarker,
  pullRequestBody,
  type GitForgeConnection,
  type GitForgeCoreProvider,
  type GitForgeErrorCode,
  type GitForgeProvider,
  type GitForgePullRequest,
  type GitForgePullRequestDetail,
  type GitForgePullRequestEvent,
  type GitForgePullRequestFile,
  type GitForgePullRequestIdentity,
  type GitForgePullRequestInput,
  type GitForgePullRequestReviewEvent,
  type GitForgePushEvent,
  type GitForgeRepository,
  type GitForgeRepositoryWebhook,
  type GitForgeRepositoryWebhookInput,
  type GitForgeWebhookAdapter,
  type GitForgeWorkspaceRepository,
  type GitForgeWorkspaceRepositoryInput,
} from "./forge.js";

export type ForgejoConnection = GitForgeConnection;
export type ForgejoRepository = GitForgeRepository;
export type ForgejoProvider = GitForgeCoreProvider;
export type ForgejoWorkspaceRepositoryInput = GitForgeWorkspaceRepositoryInput;
export type ForgejoWorkspaceRepository = GitForgeWorkspaceRepository;
export type ForgejoRepositoryWebhookInput = GitForgeRepositoryWebhookInput;
export type ForgejoRepositoryWebhook = GitForgeRepositoryWebhook;
export type ForgejoPullRequestInput = GitForgePullRequestInput;
export type ForgejoPullRequest = GitForgePullRequest;
export type ForgejoPullRequestEvent = GitForgePullRequestEvent;
export type ForgejoPullRequestReviewWebhookEvent =
  "pull_request_approved" | "pull_request_rejected";
export type ForgejoPullRequestReviewEvent = GitForgePullRequestReviewEvent;
export type ForgejoPushEvent = GitForgePushEvent;
export type ForgejoBranchEvent = ForgejoPushEvent;

export type ForgejoErrorCode = GitForgeErrorCode;

export class ForgejoError extends GitForgeError {
  constructor(code: GitForgeErrorCode, retryAt?: Date) {
    super(code, retryAt);
    this.name = "ForgejoError";
  }
}

export class ForgejoRepositoryNameConflict extends ForgejoError {
  constructor() {
    super("git_forge_unavailable");
  }
}

export function verifyForgejoWebhook(
  rawBody: string | Uint8Array,
  signatureHeader: string | null | undefined,
  secret: string,
): boolean {
  const match = /^(?:sha256=)?([0-9a-f]{64})$/i.exec(signatureHeader ?? "");
  if (!match) return false;
  const provided = Buffer.from(match[1]!, "hex");
  const expected = createHmac("sha256", secret).update(rawBody).digest();
  return timingSafeEqual(provided, expected);
}

export function normalizeForgejoPushEvent(payload: unknown): ForgejoPushEvent {
  if (
    !isRecord(payload) ||
    typeof payload.ref !== "string" ||
    !/^refs\/[^\s]+$/.test(payload.ref) ||
    typeof payload.before !== "string" ||
    !/^[0-9a-f]{40,64}$/.test(payload.before) ||
    typeof payload.after !== "string" ||
    !/^[0-9a-f]{40,64}$/.test(payload.after) ||
    (payload.deleted !== undefined && typeof payload.deleted !== "boolean") ||
    !isRecord(payload.repository) ||
    !Number.isSafeInteger(payload.repository.id) ||
    (payload.repository.id as number) <= 0 ||
    (payload.head_commit !== null &&
      payload.head_commit !== undefined &&
      !isRecord(payload.head_commit))
  ) {
    throw new Error("Invalid Forgejo push event");
  }

  if (
    isRecord(payload.head_commit) &&
    typeof payload.head_commit.timestamp !== "string"
  ) {
    throw new Error("Invalid Forgejo push event");
  }
  const timestamp = isRecord(payload.head_commit)
    ? payload.head_commit.timestamp
    : payload.repository.updated_at;
  if (typeof timestamp !== "string" || !/^\d{4}-\d{2}-\d{2}T/.test(timestamp)) {
    throw new Error("Invalid Forgejo push event");
  }
  const milliseconds = Date.parse(timestamp);
  if (!Number.isFinite(milliseconds))
    throw new Error("Invalid Forgejo push event");

  return {
    repositoryId: payload.repository.id as number,
    ref: payload.ref,
    before: payload.before,
    after: payload.after,
    deleted: payload.deleted === true || /^0+$/.test(payload.after),
    sourceTimestamp: new Date(milliseconds).toISOString(),
  };
}

export function normalizeForgejoBranchEvent(
  payload: unknown,
  deleted: boolean,
): ForgejoBranchEvent {
  if (
    !isRecord(payload) ||
    typeof payload.ref !== "string" ||
    !payload.ref ||
    /\s/.test(payload.ref) ||
    !["branch", "tag"].includes(String(payload.ref_type)) ||
    (!deleted &&
      (typeof payload.sha !== "string" ||
        !/^[0-9a-f]{40,64}$/.test(payload.sha))) ||
    !isRecord(payload.repository) ||
    !Number.isSafeInteger(payload.repository.id) ||
    (payload.repository.id as number) <= 0 ||
    typeof payload.repository.updated_at !== "string"
  ) {
    throw new Error("Invalid Forgejo branch event");
  }
  const milliseconds = Date.parse(payload.repository.updated_at);
  if (!Number.isFinite(milliseconds))
    throw new Error("Invalid Forgejo branch event");
  const prefix = payload.ref_type === "branch" ? "heads" : "tags";
  return {
    repositoryId: payload.repository.id as number,
    ref: `refs/${prefix}/${payload.ref}`,
    before: "0".repeat(40),
    after: deleted ? "0".repeat(40) : (payload.sha as string),
    deleted,
    sourceTimestamp: new Date(milliseconds).toISOString(),
  };
}

export function normalizeForgejoPullRequestEvent(
  payload: unknown,
): ForgejoPullRequestEvent {
  const message = "Invalid Forgejo pull request event";
  if (
    !isRecord(payload) ||
    !["opened", "reopened", "synchronized", "closed"].includes(
      String(payload.action),
    ) ||
    !Number.isSafeInteger(payload.number) ||
    (payload.number as number) <= 0 ||
    !validRepositoryId(payload.repository)
  ) {
    throw new Error(message);
  }
  try {
    const parsed = parsePullRequest(payload.pull_request, message);
    if (
      payload.number !== parsed.pullRequest.number ||
      (payload.action === "closed") !== (parsed.pullRequest.state === "closed")
    ) {
      throw new Error(message);
    }
    return {
      repositoryId: (payload.repository as Record<string, unknown>)
        .id as number,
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
  if (event !== "pull_request_approved" && event !== "pull_request_rejected")
    throw new Error(message);
  const expectedTypes =
    event === "pull_request_approved"
      ? ["approve", "pull_request_review_approved"]
      : ["reject", "pull_request_review_rejected"];
  if (
    !isRecord(payload) ||
    payload.action !== "reviewed" ||
    !Number.isSafeInteger(payload.number) ||
    (payload.number as number) <= 0 ||
    !isRecord(payload.review) ||
    typeof payload.review.type !== "string" ||
    !expectedTypes.includes(payload.review.type) ||
    typeof payload.review.content !== "string" ||
    !validRepositoryId(payload.repository)
  ) {
    throw new Error(message);
  }
  try {
    const parsed = parsePullRequest(payload.pull_request, message);
    if (
      payload.number !== parsed.pullRequest.number ||
      parsed.pullRequest.state !== "open"
    )
      throw new Error(message);
    return {
      repositoryId: (payload.repository as Record<string, unknown>)
        .id as number,
      action: event === "pull_request_approved" ? "approved" : "rejected",
      ...(isRecord(payload.sender) &&
      typeof payload.sender.login === "string" &&
      payload.sender.login
        ? { reviewer: payload.sender.login }
        : {}),
      pullRequest: parsed.pullRequest,
      sourceTimestamp: parsed.updatedAt,
    };
  } catch {
    throw new Error(message);
  }
}

export const forgejoWebhookAdapter: GitForgeWebhookAdapter = {
  type: "forgejo",
  extractHeaders(headers) {
    const readHeader = (name: string): string => {
      const value = headers[name] ?? headers[name.toLowerCase()];
      return typeof value === "string" ? value.trim() : "";
    };
    const deliveryId = readHeader("x-forgejo-delivery");
    const event = readHeader("x-forgejo-event");
    if (!deliveryId || deliveryId.length > 255 || !event || event.length > 255)
      return null;
    const signature = readHeader("x-forgejo-signature") || undefined;
    return { deliveryId, event, signature };
  },
  verifySignature: verifyForgejoWebhook,
  classifyEvent(rawEvent) {
    switch (rawEvent) {
      case "ping":
        return "ping";
      case "push":
        return "push";
      case "create":
        return "branch_created";
      case "delete":
        return "branch_deleted";
      case "pull_request":
        return "pull_request";
      case "pull_request_approved":
      case "pull_request_rejected":
        return "pull_request_review";
      default:
        return "unsupported";
    }
  },
  normalizePushEvent: normalizeForgejoPushEvent,
  normalizeBranchEvent: normalizeForgejoBranchEvent,
  normalizePullRequestEvent: normalizeForgejoPullRequestEvent,
  supportsImplementationSource: () => true,
  implementationEvent(name, payload) {
    if (name !== "pull_request") return null;
    if (!isRecord(payload) || payload.action !== "edited")
      return normalizeForgejoPullRequestEvent(payload);
    const event = normalizeForgejoPullRequestEvent({
      ...payload,
      action: "synchronized",
    });
    if (
      isRecord(payload.changes) &&
      isRecord(payload.changes.title) &&
      isRecord(payload.pull_request)
    ) {
      const readiness = titleReadinessChange(
        payload.changes.title.from,
        payload.pull_request.title,
        payload.pull_request.draft,
      );
      if (readiness) event.readinessChange = readiness;
    }
    return event;
  },
  normalizePullRequestReviewEvent(payload, rawEvent) {
    if (
      rawEvent !== "pull_request_approved" &&
      rawEvent !== "pull_request_rejected"
    ) {
      throw new Error("Invalid Forgejo pull request review event");
    }
    return normalizeForgejoPullRequestReviewEvent(payload, rawEvent);
  },
};

const VALID_COMMIT_STATUSES = new Set<CommitStatus>([
  "success",
  "failure",
  "error",
  "pending",
  "warning",
]);
export const DIFF_FILE_STATUS_MAP: Record<string, string> = {
  added: "A",
  deleted: "D",
  removed: "D",
  modified: "M",
  changed: "M",
  renamed: "R",
};
const DEFAULT_MAX_PR_DIFF_BYTES = 1_000_000;

export async function readBoundedDiff(res: Response, maxBytes: number) {
  if (!res.body) return { diff: "", partial: false };
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let remaining = maxBytes;
  let out = "";
  try {
    let partial = false;
    while (true) {
      const { done, value } = await reader.read();
      if (done || !value) break;
      if (value.byteLength <= remaining) {
        out += decoder.decode(value, { stream: true });
        remaining -= value.byteLength;
      } else {
        out += decoder.decode(value.subarray(0, remaining), { stream: false });
        partial = true;
        await reader.cancel();
        break;
      }
    }
    out += decoder.decode();
    return { diff: out, partial };
  } finally {
    reader.releaseLock();
  }
}

export function createForgejoProvider(
  baseUrl: string,
  token: string,
  fetchImplementation?: typeof fetch,
): GitForgeProvider {
  const url = new URL(baseUrl);
  if (url.username || url.password)
    throw new Error("Forgejo base URL must not contain credentials");
  url.pathname = `${url.pathname.replace(/\/+$/, "")}/`;
  const baseOriginPath = `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
  const getFetch = () => fetchImplementation ?? globalThis.fetch;

  const repoBasePath = (fullName: string) => {
    const [owner, repository] = repositoryParts(fullName);
    return `${baseOriginPath}/api/v1/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repository)}`;
  };

  const repoFetch = (
    fullName: string,
    suffix: string,
    init?: {
      method?: string;
      body?: unknown;
      accept?: string;
      timeoutMs?: number;
    },
  ) => {
    const accept = init?.accept ?? "application/json";
    const headers: Record<string, string> = {
      Authorization: `token ${token}`,
      Accept: accept,
      ...(init?.body === undefined
        ? {}
        : { "Content-Type": "application/json" }),
    };
    return getFetch()(`${repoBasePath(fullName)}/${suffix}`, {
      method: init?.method ?? "GET",
      headers,
      ...(init?.body === undefined ? {} : { body: JSON.stringify(init.body) }),
      redirect: "error",
      signal: AbortSignal.timeout(init?.timeoutMs ?? 10_000),
    });
  };

  const request = async (
    method: "GET" | "POST" | "PATCH" | "DELETE",
    path: string,
    body?: unknown,
    acceptedStatuses: number[] = [],
  ) => {
    let response: Response;
    try {
      response = await getFetch()(new URL(path, url), {
        method,
        redirect: "error",
        headers: {
          accept: "application/json",
          authorization: `token ${token}`,
          ...(body === undefined ? {} : { "content-type": "application/json" }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(10_000),
      });
    } catch {
      throw new ForgejoError("git_forge_unavailable");
    }
    if (response.status === 401 || response.status === 403) {
      throw new ForgejoError("git_forge_credential_revoked");
    }
    if (response.status === 429) {
      throw new ForgejoError(
        "git_forge_rate_limited",
        parseRetryAt(response.headers),
      );
    }
    if (!response.ok && !acceptedStatuses.includes(response.status))
      throw new ForgejoError("git_forge_unavailable");
    return response;
  };
  const loadAccount = async () => {
    const response = await request("GET", "api/v1/user");
    const body: unknown = await readJson(response);
    if (
      !isRecord(body) ||
      !Number.isInteger(body.id) ||
      typeof body.login !== "string"
    ) {
      throw new ForgejoError("git_forge_unavailable");
    }
    return { id: body.id as number, username: body.login };
  };

  const parsePullRequestDetail = (
    raw: unknown,
    fullName: string,
  ): GitForgePullRequestDetail | null => {
    if (
      !isRecord(raw) ||
      typeof raw.number !== "number" ||
      typeof raw.title !== "string"
    )
      return null;
    const head = isRecord(raw.head) ? raw.head : null;
    const headRepository = head && isRecord(head.repo) ? head.repo : null;
    const base = isRecord(raw.base) ? raw.base : null;
    const merged = raw.merged === true;
    const mergedAt = requestTimestamp(raw.merged_at);
    const state = raw.state;
    if (
      (state !== "open" && state !== "closed") ||
      (merged && state !== "closed")
    )
      throw new ForgejoError("git_forge_unavailable");
    return {
      number: raw.number,
      readiness: reviewReadiness(raw.draft),
      title: raw.title,
      body: typeof raw.body === "string" ? raw.body : "",
      state,
      merged,
      mergeRevision:
        typeof raw.merge_commit_sha === "string" ? raw.merge_commit_sha : null,
      headRef: typeof head?.ref === "string" ? head.ref : "",
      ...(typeof headRepository?.id === "number"
        ? { headRepositoryId: headRepository.id }
        : {}),
      headSha: typeof head?.sha === "string" ? head.sha : null,
      baseRef: typeof base?.ref === "string" ? base.ref : "main",
      baseSha: typeof base?.sha === "string" ? base.sha : null,
      url:
        typeof raw.html_url === "string" && raw.html_url
          ? raw.html_url
          : `${baseOriginPath}/${fullName}/pulls/${raw.number}`,
      createdAt: requestTimestamp(raw.created_at),
      updatedAt: requestTimestamp(raw.updated_at),
      ...(mergedAt && { mergedAt }),
    };
  };

  const assertOk = async (res: Response): Promise<void> => {
    if (!res.ok) {
      const snippet = (await res.text().catch(() => "")).slice(0, 200);
      throw new GitForgeRequestError(res.status, snippet);
    }
  };

  const encodeFilePath = (path: string) =>
    path.split("/").map(encodeURIComponent).join("/");

  const parsePullRequestFiles = (raw: unknown): GitForgePullRequestFile[] => {
    if (!Array.isArray(raw)) return [];
    const files: GitForgePullRequestFile[] = [];
    for (const item of raw) {
      if (
        !isRecord(item) ||
        typeof item.filename !== "string" ||
        !item.filename
      )
        continue;
      files.push({
        path: item.filename,
        ...(typeof item.previous_filename === "string" && {
          previousPath: item.previous_filename,
        }),
        status: typeof item.status === "string" ? item.status : "modified",
        additions:
          typeof item.additions === "number" &&
          Number.isInteger(item.additions) &&
          item.additions >= 0
            ? item.additions
            : 0,
        deletions:
          typeof item.deletions === "number" &&
          Number.isInteger(item.deletions) &&
          item.deletions >= 0
            ? item.deletions
            : 0,
        patch: typeof item.patch === "string" ? item.patch : "",
      });
    }
    return files;
  };

  const pullRequestsPath = (fullName: string) => {
    const [owner, repository] = repositoryParts(fullName);
    return `api/v1/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repository)}/pulls`;
  };
  const operationMarker = (operationId: string) => {
    if (!operationId || /[\r\n]|-->/.test(operationId)) {
      throw new Error("Invalid Forgejo pull request operation ID");
    }
    return formatOperationMarker(operationId);
  };
  const findOperationPullRequest = async (
    input: GitForgePullRequestIdentity,
  ) => {
    const marker = operationMarker(input.operationId);
    const pullsPath = pullRequestsPath(input.fullName);
    for (let page = 1; ; page += 1) {
      const response = await request(
        "GET",
        `${pullsPath}?state=all&limit=50&page=${page}`,
      );
      const body: unknown = await readJson(response);
      if (!Array.isArray(body)) throw new ForgejoError("git_forge_unavailable");
      for (const value of body) {
        const { pullRequest, pullRequestWithBody } = parsePullRequest(value);
        if (
          pullRequest.head.ref === input.head &&
          pullRequest.base.ref === input.base &&
          hasOperationMarker(pullRequestWithBody.body, marker)
        )
          return pullRequest;
      }
      if (body.length < 50 && !parseNextLink(response.headers.get("link")))
        return null;
    }
  };

  return {
    type: "forgejo",
    testConnection: loadAccount,
    async listRepositories() {
      const repositories: ForgejoRepository[] = [];
      for (let page = 1; ; page += 1) {
        const response = await request(
          "GET",
          `api/v1/user/repos?limit=50&page=${page}`,
        );
        const body: unknown = await readJson(response);
        if (!Array.isArray(body))
          throw new ForgejoError("git_forge_unavailable");
        repositories.push(...body.map(parseRepository));
        if (body.length < 50) return repositories;
      }
    },
    async ensureWorkspaceRepository(input) {
      if (
        !/^[a-z0-9][a-z0-9._-]{0,99}$/.test(input.name) ||
        !input.marker ||
        /[\r\n]/.test(input.marker)
      ) {
        throw new Error("Invalid managed Forgejo repository identity");
      }
      const account = await loadAccount();
      const repositoryPath = `api/v1/repos/${encodeURIComponent(account.username)}/${encodeURIComponent(input.name)}`;
      let response = await request("GET", repositoryPath, undefined, [404]);
      if (response.status === 404) {
        response = await request(
          "POST",
          "api/v1/user/repos",
          {
            name: input.name,
            description: input.marker,
            private: true,
            auto_init: true,
            default_branch: "main",
          },
          [409],
        );
        if (response.status === 409)
          response = await request("GET", repositoryPath);
      }
      const body: unknown = await readJson(response);
      const repository = parseManagedRepository(body, input.marker);
      const commitsPath = `${repositoryPath}/commits?sha=${encodeURIComponent(repository.defaultBranch)}&limit=1&page=1`;
      const loadSeedCommit = async () => {
        const response = await request("GET", commitsPath, undefined, [404]);
        if (response.status === 404) return null;
        const commits = await readJson(response);
        if (!Array.isArray(commits) || commits.length === 0) return null;
        return parseProvisioningCommit(commits[0]);
      };
      let seedCommit = await loadSeedCommit();
      if (!seedCommit) {
        const seedResponse = await request(
          "POST",
          `${repositoryPath}/contents/README.md`,
          {
            content: Buffer.from(`# ${input.name}\n`).toString("base64"),
            message: "Initial commit",
            branch: repository.defaultBranch,
          },
          [409, 422],
        );
        seedCommit = seedResponse.ok
          ? parseProvisioningCommit(await readJson(seedResponse))
          : await loadSeedCommit();
      }
      if (!seedCommit) throw new ForgejoError("git_forge_unavailable");
      return {
        ...repository,
        revision: seedCommit.revision,
        sourceTimestamp: seedCommit.sourceTimestamp,
      };
    },
    async ensureRepositoryWebhook(input) {
      const [owner, repository] = repositoryParts(input.fullName);
      const hooksPath = `api/v1/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repository)}/hooks`;
      const configuration = {
        active: true,
        config: {
          url: input.callbackUrl,
          content_type: "json",
          secret: input.secret,
        },
        events: [
          "push",
          "create",
          "delete",
          "pull_request",
          "pull_request_review_approved",
          "pull_request_review_rejected",
        ],
      };
      const loadMatchingHooks = async () => {
        const matching: ForgejoHook[] = [];
        for (let page = 1; ; page += 1) {
          const response = await request(
            "GET",
            `${hooksPath}?limit=50&page=${page}`,
          );
          const body: unknown = await readJson(response);
          if (!Array.isArray(body))
            throw new ForgejoError("git_forge_unavailable");
          matching.push(
            ...body
              .map(parseHook)
              .filter(
                (hook) =>
                  hook.active &&
                  (hook.type === "forgejo" || hook.type === "gitea") &&
                  hook.url === input.callbackUrl,
              ),
          );
          if (body.length < 50) return matching;
        }
      };
      let matching = await loadMatchingHooks();
      let created: ForgejoRepositoryWebhook | null = null;
      if (matching.length === 0) {
        created = parseWebhook(
          await readJson(
            await request("POST", hooksPath, {
              type: "forgejo",
              ...configuration,
            }),
          ),
        );
        matching = await loadMatchingHooks();
      }
      const canonicalId = matching
        .map((hook) => hook.id)
        .concat(created ? [created.id] : [])
        .toSorted((a, b) => a - b)[0];
      if (!canonicalId) throw new ForgejoError("git_forge_unavailable");
      const response = await request(
        "PATCH",
        `${hooksPath}/${canonicalId}`,
        configuration,
      );
      for (const duplicateId of matching
        .map((hook) => hook.id)
        .filter((id) => id !== canonicalId)) {
        await request("DELETE", `${hooksPath}/${duplicateId}`);
      }
      return parseWebhook(await readJson(response));
    },
    findOperationPullRequest,
    async requiresReview(fullName, branch) {
      const response = await repoFetch(
        fullName,
        `branches/${encodeURIComponent(branch)}`,
      );
      await assertOk(response);
      return z
        .object({ name: z.literal(branch), protected: z.boolean() })
        .parse(await readJson(response)).protected;
    },
    async ensurePullRequest(input) {
      const existing = await findOperationPullRequest(input);
      if (existing) return existing;
      const marker = operationMarker(input.operationId);
      const body = input.body ? `${input.body}\n\n${marker}` : marker;
      await input.beforeCreate?.();
      const response = await request(
        "POST",
        pullRequestsPath(input.fullName),
        { title: input.title, body, head: input.head, base: input.base },
        input.matchOperationOnly ? [400, 404, 409, 422] : [],
      );
      if (!response.ok) {
        if (response.status === 409) {
          const raced = await findOperationPullRequest(input);
          if (raced) return raced;
        }
        throw new GitForgePullRequestRejectedError();
      }
      return parsePullRequest(await readJson(response)).pullRequest;
    },
    async listPullRequests(fullName, options) {
      const state = options?.state ?? "all";
      const limit = options?.limit ?? 30;
      const res = await repoFetch(
        fullName,
        `pulls?state=${encodeURIComponent(state)}&limit=${limit}${options?.page ? `&page=${options.page}` : ""}`,
      );
      await assertOk(res);
      const raw: unknown = await res.json();
      if (!Array.isArray(raw))
        throw new GitForgeRequestError(
          502,
          "",
          "Invalid pull request list response",
        );
      return raw
        .slice(0, limit)
        .map((item) => parsePullRequestDetail(item, fullName))
        .filter((item): item is GitForgePullRequestDetail => item !== null);
    },
    async getPullRequest(fullName, number) {
      const res = await repoFetch(fullName, `pulls/${number}`);
      if (res.status === 404) return null;
      await assertOk(res);
      return parsePullRequestDetail(await res.json(), fullName);
    },
    async hasPullRequestApproval(fullName, number, reviewer) {
      let approved = false;
      let approvalCommit: unknown;
      let stale = false;
      let latest = 0;
      for (let page = 1; ; page++) {
        const response = await repoFetch(
          fullName,
          `pulls/${number}/reviews?page=${page}&limit=50`,
        );
        await assertOk(response);
        const reviews: unknown = await response.json();
        if (!Array.isArray(reviews))
          throw new ForgejoError("git_forge_unavailable");
        for (const review of reviews) {
          if (
            !isRecord(review) ||
            !isRecord(review.user) ||
            review.user.login !== reviewer ||
            typeof review.id !== "number" ||
            review.id < latest ||
            !["APPROVED", "REQUEST_CHANGES"].includes(String(review.state))
          )
            continue;
          latest = review.id;
          approved = review.state === "APPROVED" && !review.dismissed;
          approvalCommit = review.commit_id;
          stale = review.stale === true;
        }
        if (reviews.length < 50 && !parseNextLink(response.headers.get("link")))
          break;
      }
      if (!approved) return false;
      const pull = await this.getPullRequest(fullName, number);
      if (!pull || pull.state !== "open") return false;
      if (!stale && approvalCommit === pull.headSha) return true;
      const branchResponse = await repoFetch(
        fullName,
        `branches/${encodeURIComponent(pull.baseRef)}`,
      );
      await assertOk(branchResponse);
      const branch: unknown = await branchResponse.json();
      if (!isRecord(branch) || typeof branch.protected !== "boolean")
        throw new ForgejoError("git_forge_unavailable");
      if (!branch.protected) return true;
      if (
        typeof branch.effective_branch_protection_name !== "string" ||
        !branch.effective_branch_protection_name
      )
        return false;
      const policyResponse = await repoFetch(
        fullName,
        `branch_protections/${encodeURIComponent(branch.effective_branch_protection_name)}`,
      );
      if (policyResponse.status === 403 || policyResponse.status === 404)
        return false;
      await assertOk(policyResponse);
      const policy: unknown = await policyResponse.json();
      return (
        isRecord(policy) &&
        policy.dismiss_stale_approvals === false &&
        policy.ignore_stale_approvals === false
      );
    },
    async getPullRequestFiles(fullName, number, options) {
      const limit = options?.limit ?? 100;
      const res = await repoFetch(
        fullName,
        `pulls/${number}/files?limit=${limit}`,
      );
      await assertOk(res);
      return parsePullRequestFiles(await res.json());
    },
    async getPullRequestDiff(fullName, number, options) {
      const maxBytes = options?.maxBytes ?? DEFAULT_MAX_PR_DIFF_BYTES;
      const filesLimit = options?.filesLimit ?? 100;
      const [diffRes, filesRes] = await Promise.all([
        repoFetch(fullName, `pulls/${number}.diff`, { accept: "text/plain" }),
        repoFetch(fullName, `pulls/${number}/files?limit=${filesLimit}`),
      ]);
      if (diffRes.status === 404 || filesRes.status === 404) {
        throw new GitForgeRequestError(
          404,
          "",
          `Pull request #${number} was not found.`,
        );
      }
      if (!diffRes.ok) {
        throw new GitForgeRequestError(
          diffRes.status,
          "",
          "Could not load pull request diff from Forgejo.",
        );
      }
      const { diff, partial } = await readBoundedDiff(diffRes, maxBytes);
      let rawFiles: unknown = null;
      if (filesRes.ok) {
        try {
          rawFiles = await filesRes.json();
        } catch {
          rawFiles = null;
        }
      }
      const changedFiles = parsePullRequestFiles(rawFiles).map((file) => ({
        path: file.path,
        status: DIFF_FILE_STATUS_MAP[file.status.toLowerCase()] ?? "M",
        additions: file.additions,
        deletions: file.deletions,
      }));
      return {
        pullRequestNumber: number,
        diff,
        changedFiles,
        ...(partial && { partial }),
      };
    },
    async getCommitStatus(fullName, sha) {
      if (!commitShaSchema.safeParse(sha).success || !sha) return "unknown";
      try {
        const res = await repoFetch(fullName, `commits/${sha}/status?limit=50`);
        if (!res.ok) return "unavailable";
        const body: unknown = await res.json();
        if (
          !isRecord(body) ||
          typeof body.sha !== "string" ||
          typeof body.state !== "string" ||
          typeof body.total_count !== "number" ||
          !Number.isInteger(body.total_count) ||
          body.total_count < 0 ||
          (body.statuses !== null && !Array.isArray(body.statuses))
        ) {
          return "unknown";
        }
        const checks = body.statuses ?? [];
        if (
          checks.some(
            (check) => !isRecord(check) || typeof check.status !== "string",
          )
        )
          return "unknown";
        const count = res.headers.get("x-total-count");
        const partial =
          parseNextLink(res.headers.get("link")) ||
          (count === null
            ? checks.length >= 50
            : Number(count) !== checks.length);
        if (partial || body.total_count !== checks.length) return "unknown";
        // Forgejo returns a zero-valued CombinedStatus, including an empty SHA, for no checks.
        if (!checks.length && (body.sha === sha || body.sha === ""))
          return "none";
        if (body.sha !== sha || !checks.length) return "unknown";
        if (!VALID_COMMIT_STATUSES.has(body.state as CommitStatus))
          return "unknown";
        if (
          checks.some(
            (check) =>
              !VALID_COMMIT_STATUSES.has(
                (check as { status: string }).status as CommitStatus,
              ),
          )
        )
          return "unknown";
        if (
          body.state === "success" &&
          checks.some(
            (check) => (check as { status: string }).status !== "success",
          )
        )
          return "unknown";
        return body.state as CommitStatus;
      } catch {
        return "unavailable";
      }
    },
    async createBranch(fullName, input) {
      const res = await repoFetch(fullName, "branches", {
        method: "POST",
        body: { new_branch_name: input.name, old_ref_name: input.fromRef },
        timeoutMs: 15_000,
      });
      await assertOk(res);
    },
    async getFileContent(fullName, path, ref) {
      const res = await repoFetch(
        fullName,
        `contents/${encodeFilePath(path)}?ref=${encodeURIComponent(ref)}`,
        {
          method: "GET",
          timeoutMs: 15_000,
        },
      );
      if (res.status === 404) return null;
      await assertOk(res);
      const json: unknown = await res.json();
      if (!isRecord(json) || typeof json.sha !== "string" || !json.sha) {
        throw new GitForgeRequestError(
          502,
          "",
          "Forgejo did not return a file SHA",
        );
      }
      const content =
        typeof json.content === "string" && json.encoding === "base64"
          ? Buffer.from(json.content, "base64").toString("utf8")
          : "";
      return { sha: json.sha, content };
    },
    async writeFileContent(fullName, input) {
      const res = await repoFetch(
        fullName,
        `contents/${encodeFilePath(input.path)}`,
        {
          method: input.sha ? "PUT" : "POST",
          body: {
            branch: input.branch,
            content: Buffer.from(input.content, "utf8").toString("base64"),
            message: input.message,
            ...(input.sha ? { sha: input.sha } : {}),
          },
          timeoutMs: 15_000,
        },
      );
      await assertOk(res);
    },
    async deleteFileContent(fullName, input) {
      const res = await repoFetch(
        fullName,
        `contents/${encodeFilePath(input.path)}`,
        {
          method: "DELETE",
          body: {
            branch: input.branch,
            sha: input.sha,
            message: input.message,
          },
          timeoutMs: 15_000,
        },
      );
      await assertOk(res);
    },
    async createPullRequest(fullName, input) {
      const res = await repoFetch(fullName, "pulls", {
        method: "POST",
        body: {
          title: input.title,
          body: pullRequestBody(input, operationMarker),
          head: input.head,
          base: input.base,
        },
        timeoutMs: 15_000,
      }).catch(rethrowForgeConnectionError);
      await assertOk(res);
      const json: unknown = await res.json();
      if (!isRecord(json) || typeof json.number !== "number") {
        throw new GitForgeRequestError(
          502,
          "",
          "Invalid pull request creation response",
        );
      }
      const prUrl =
        (typeof json.html_url === "string" && json.html_url) ||
        (typeof json.url === "string" && json.url) ||
        `${baseOriginPath}/${fullName}/pulls/${json.number}`;
      return { number: json.number, url: prUrl };
    },
    async mergePullRequest(fullName, number, input) {
      const spec = await request("GET", "swagger.v1.json")
        .then(readJson)
        .catch(() => null);
      if (!advertisesHeadPrecondition(spec))
        throw new GitForgeRequestError(
          501,
          "Review and merge on Forgejo. Its API does not advertise a head precondition.",
        );
      const res = await repoFetch(fullName, `pulls/${number}/merge`, {
        method: "POST",
        body: {
          head_commit_id: commitShaSchema.parse(input.expectedHeadRevision),
          Do: input.strategy,
          delete_branch_after_merge: input.deleteBranch ?? false,
          merge_message_field:
            input.message ?? `Merged via Werkli (#${number})`,
        },
        timeoutMs: 15_000,
      });
      await assertOk(res);
    },
    async updateRepositoryDefaultBranch(fullName, defaultBranch) {
      const [owner, repository] = repositoryParts(fullName);
      await request(
        "PATCH",
        `api/v1/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repository)}`,
        { default_branch: defaultBranch },
      );
    },
    async listRepositoryBranches(fullName) {
      const [owner, repository] = repositoryParts(fullName);
      const branches: Array<{ name: string; revision: string }> = [];
      for (let page = 1; ; page += 1) {
        const res = await request(
          "GET",
          `api/v1/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repository)}/branches?limit=50&page=${page}`,
        );
        const body: unknown = await readJson(res);
        if (!Array.isArray(body))
          throw new ForgejoError("git_forge_unavailable");
        for (const item of body) {
          if (
            isRecord(item) &&
            typeof item.name === "string" &&
            isRecord(item.commit) &&
            typeof item.commit.id === "string"
          ) {
            branches.push({ name: item.name, revision: item.commit.id });
          }
        }
        if (body.length < 50) return branches;
      }
    },
    async listRepositoryTags(fullName) {
      const [owner, repository] = repositoryParts(fullName);
      const tags: Array<{ name: string; revision: string }> = [];
      for (let page = 1; ; page += 1) {
        const res = await request(
          "GET",
          `api/v1/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repository)}/tags?limit=50&page=${page}`,
        );
        const body: unknown = await readJson(res);
        if (!Array.isArray(body))
          throw new ForgejoError("git_forge_unavailable");
        for (const item of body) {
          if (
            isRecord(item) &&
            typeof item.name === "string" &&
            isRecord(item.commit) &&
            typeof item.commit.sha === "string"
          ) {
            tags.push({ name: item.name, revision: item.commit.sha });
          }
        }
        if (body.length < 50) return tags;
      }
    },
    async deleteRepositoryBranch(fullName, branch) {
      const [owner, repository] = repositoryParts(fullName);
      const encodedBranch = branch
        .split("/")
        .map((segment) => encodeURIComponent(segment))
        .join("/");
      await request(
        "DELETE",
        `api/v1/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repository)}/branches/${encodedBranch}`,
        undefined,
        [404],
      );
    },
    async deleteRepositoryTag(fullName, tag) {
      const [owner, repository] = repositoryParts(fullName);
      await request(
        "DELETE",
        `api/v1/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repository)}/tags/${encodeURIComponent(tag)}`,
        undefined,
        [404],
      );
    },
  };
}

function parseManagedRepository(
  value: unknown,
  marker: string,
): ForgejoRepository {
  const repository = parseRepository(value);
  if (!isRecord(value)) throw new ForgejoError("git_forge_unavailable");
  if (
    value.private !== true ||
    (value.description !== marker &&
      value.description !==
        marker.replace(/^werkli-workspace:/, "concord-workspace:"))
  )
    throw new ForgejoRepositoryNameConflict();
  if (!repository.permissions.admin || !repository.permissions.push)
    throw new ForgejoError("git_forge_credential_revoked");
  return repository;
}

function parseProvisioningCommit(value: unknown): {
  revision: string;
  sourceTimestamp: string;
} {
  const commit =
    isRecord(value) && isRecord(value.commit) ? value.commit : value;
  const revision =
    isRecord(value) && typeof value.sha === "string"
      ? value.sha
      : isRecord(commit) && typeof commit.sha === "string"
        ? commit.sha
        : null;
  const author =
    isRecord(commit) && isRecord(commit.author) ? commit.author : null;
  const committer =
    isRecord(commit) && isRecord(commit.committer) ? commit.committer : null;
  const timestamp =
    author && typeof author.date === "string"
      ? author.date
      : committer && typeof committer.date === "string"
        ? committer.date
        : isRecord(commit) && typeof commit.created === "string"
          ? commit.created
          : null;
  if (!revision || !validRevision(revision) || !timestamp) {
    throw new ForgejoError("git_forge_unavailable");
  }
  const milliseconds = Date.parse(timestamp);
  if (!Number.isFinite(milliseconds))
    throw new ForgejoError("git_forge_unavailable");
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
  if (
    parts.length !== 2 ||
    parts.some((part) => !part || part === "." || part === "..")
  ) {
    throw new Error("Invalid Forgejo repository full name");
  }
  return [parts[0]!, parts[1]!];
}

const webhookSchema = z.object({ id: z.int().positive() });
const hookSchema = webhookSchema.extend({
  type: z.string(),
  active: z.boolean(),
  config: z.object({ url: z.string() }),
});
const repositorySchema = z.object({
  id: z.int(),
  full_name: z.string(),
  clone_url: z.string(),
  default_branch: z.string(),
  private: z.boolean().nullish(),
  internal: z.boolean().nullish(),
  permissions: z.object({
    pull: z.boolean().nullish(),
    push: z.boolean(),
    admin: z.boolean(),
  }),
});
const branchSchema = z.object({
  ref: z.string().regex(/^\S+$/),
  sha: z.string().refine(validRevision),
});
const pullRequestSchema = z
  .object({
    id: z.int().positive(),
    number: z.int().positive(),
    html_url: z.string().refine(validHttpUrl),
    state: z.enum(["open", "closed"]),
    body: z.string(),
    head: branchSchema,
    base: branchSchema,
    merged: z.boolean(),
    merge_commit_sha: z.string().refine(validRevision).nullable(),
    updated_at: z.iso
      .datetime({ offset: true })
      .transform((value) => Date.parse(value))
      .pipe(z.number()),
  })
  .refine((value) =>
    value.merged
      ? value.state === "closed" && value.merge_commit_sha !== null
      : value.merge_commit_sha === null,
  );

function parseResponse<T>(
  schema: z.ZodType<T>,
  raw: unknown,
  invalidMessage?: string,
): T {
  const result = schema.safeParse(raw);
  if (result.success) return result.data;
  if (invalidMessage) throw new Error(invalidMessage);
  throw new ForgejoError("git_forge_unavailable");
}

function parseHook(raw: unknown): ForgejoHook {
  const { id, type, active, config } = parseResponse(hookSchema, raw);
  return { id, type, active, url: config.url };
}

function parseWebhook(raw: unknown): ForgejoRepositoryWebhook {
  return parseResponse(webhookSchema, raw);
}

function parseRepository(raw: unknown): ForgejoRepository {
  const value = parseResponse(repositorySchema, raw);
  return {
    id: value.id,
    fullName: value.full_name,
    cloneUrl: value.clone_url,
    ...(value.private === false && value.internal !== true
      ? { public: true }
      : {}),
    defaultBranch: value.default_branch,
    permissions: {
      ...(value.permissions.pull === true ? { pull: true } : {}),
      push: value.permissions.push,
      admin: value.permissions.admin,
    },
  };
}

function parsePullRequest(raw: unknown, invalidMessage?: string) {
  const value = parseResponse(pullRequestSchema, raw, invalidMessage);
  const pullRequest: ForgejoPullRequest = {
    id: value.id,
    number: value.number,
    url: value.html_url,
    state: value.state,
    head: {
      ref: value.head.ref,
      revision: value.head.sha,
    },
    base: {
      ref: value.base.ref,
      revision: value.base.sha,
    },
    merged: value.merged,
    mergeRevision: value.merge_commit_sha,
  };
  return {
    pullRequest,
    pullRequestWithBody: { ...pullRequest, body: value.body },
    updatedAt: new Date(value.updated_at).toISOString(),
  };
}

async function readJson(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    throw new ForgejoError("git_forge_unavailable");
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function advertisesHeadPrecondition(spec: unknown) {
  const type = [
    "definitions",
    "MergePullRequestOption",
    "properties",
    "head_commit_id",
    "type",
  ].reduce<unknown>(
    (node, key) => (isRecord(node) ? node[key] : undefined),
    spec,
  );
  return type === "string";
}

function validRepositoryId(value: unknown): value is Record<string, unknown> {
  return (
    isRecord(value) &&
    Number.isSafeInteger(value.id) &&
    (value.id as number) > 0
  );
}

function validRevision(value: string): boolean {
  return /^[0-9a-f]{40,64}$/.test(value);
}

function validHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return (
      (url.protocol === "http:" || url.protocol === "https:") &&
      !url.username &&
      !url.password
    );
  } catch {
    return false;
  }
}
