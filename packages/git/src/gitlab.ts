import { createHash, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { commitShaSchema, type CommitStatus } from "@werkli/contracts";
import {
  GitForgeError,
  GitForgePullRequestRejectedError,
  GitForgeRequestError,
  parseRetryAt,
  rethrowForgeConnectionError,
  formatOperationMarker,
  hasOperationMarker,
  pullRequestBody,
  type GitForgeConnection,
  type GitForgeProvider,
  type GitForgePullRequest,
  type GitForgePullRequestDetail,
  reviewReadiness,
  titleReadinessChange,
  requestTimestamp,
  type GitForgePullRequestEvent,
  type GitForgePullRequestFile,
  type GitForgePullRequestIdentity,
  type GitForgePullRequestReviewEvent,
  type GitForgePushEvent,
  type GitForgeRepository,
  type GitForgeWebhookAdapter,
} from "./forge.js";

const DEFAULT_MAX_PR_DIFF_BYTES = 1_000_000;
const ZERO_SHA = /^0{40,64}$/;
const SHA_PATTERN = /^[0-9a-f]{40,64}$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readPositiveInt(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0
    ? value
    : null;
}

function normalizeTimestamp(value: unknown): string {
  if (typeof value === "string" && value.trim()) {
    const parsed = new Date(value);
    if (!Number.isNaN(parsed.getTime())) return parsed.toISOString();
  }
  return new Date().toISOString();
}

function readErrorMessage(bodyText: string): string {
  try {
    const parsed: unknown = JSON.parse(bodyText);
    if (isRecord(parsed)) {
      if (typeof parsed.message === "string") return parsed.message;
      if (isRecord(parsed.message)) return JSON.stringify(parsed.message);
      if (typeof parsed.error === "string") return parsed.error;
    }
  } catch {
    return bodyText.slice(0, 300);
  }
  return bodyText.slice(0, 300);
}

function alignCloneUrl(
  httpUrlToRepo: string,
  pathWithNamespace: string,
  normalizedBaseUrl: string,
): string {
  try {
    const repoUrl = new URL(httpUrlToRepo);
    const base = new URL(normalizedBaseUrl);
    const basePath = base.pathname.replace(/\/+$/, "");
    if (
      repoUrl.origin === base.origin &&
      (!basePath || repoUrl.pathname.startsWith(`${basePath}/`))
    ) {
      return httpUrlToRepo;
    }
    return `${normalizedBaseUrl}/${pathWithNamespace}.git`;
  } catch {
    return `${normalizedBaseUrl}/${pathWithNamespace}.git`;
  }
}

export function verifyGitLabWebhook(
  _rawBody: string | Uint8Array,
  signatureHeader: string | null | undefined,
  secret: string,
): boolean {
  if (!signatureHeader || !secret) return false;
  const provided = Buffer.from(signatureHeader, "utf8");
  const expected = Buffer.from(secret, "utf8");
  if (provided.length !== expected.length) return false;
  return timingSafeEqual(provided, expected);
}

function readValidSha(value: unknown): string | null {
  return typeof value === "string" && SHA_PATTERN.test(value) ? value : null;
}

function mergeRequestState(state: unknown): "open" | "closed" {
  if (state === "opened") return "open";
  if (state === "closed" || state === "merged") return "closed";
  throw new GitForgeError("git_forge_unavailable");
}

function extractMergeRequestFields(value: Record<string, unknown>) {
  const diffRefs = isRecord(value.diff_refs) ? value.diff_refs : null;
  const headSha =
    (diffRefs && typeof diffRefs.head_sha === "string"
      ? diffRefs.head_sha
      : null) ?? (typeof value.sha === "string" ? value.sha : null);
  const baseSha =
    diffRefs && typeof diffRefs.base_sha === "string"
      ? diffRefs.base_sha
      : null;
  const state = typeof value.state === "string" ? value.state : "";
  const merged = state === "merged";
  const mergeRevision =
    (typeof value.merge_commit_sha === "string" && value.merge_commit_sha) ||
    (typeof value.squash_commit_sha === "string" && value.squash_commit_sha) ||
    null;
  return {
    id: readPositiveInt(value.id),
    number: readPositiveInt(value.iid),
    title: typeof value.title === "string" ? value.title : "",
    body: typeof value.description === "string" ? value.description : "",
    url: typeof value.web_url === "string" ? value.web_url : "",
    state: mergeRequestState(state),
    merged,
    mergeRevision: merged ? mergeRevision : null,
    headRef: typeof value.source_branch === "string" ? value.source_branch : "",
    headSha,
    baseRef: typeof value.target_branch === "string" ? value.target_branch : "",
    baseSha,
    createdAt: requestTimestamp(value.created_at),
    updatedAt: requestTimestamp(value.updated_at),
  };
}

function fastForwardCandidate(
  merged: boolean,
  mergeRevision: string | null,
  head: unknown,
) {
  const sha = readValidSha(head);
  return merged && !mergeRevision && sha && !ZERO_SHA.test(sha)
    ? { fastForwardCandidate: sha }
    : {};
}

function parseWebhookMergeRequest(payload: Record<string, unknown>): {
  repositoryId: number;
  action: string;
  pullRequest: GitForgePullRequest;
  sourceTimestamp: string;
  reviewer?: string | undefined;
} {
  const project = isRecord(payload.project) ? payload.project : null;
  const attrs = isRecord(payload.object_attributes)
    ? payload.object_attributes
    : null;
  if (!project || !attrs) {
    throw new Error("Invalid GitLab merge request webhook payload");
  }
  const repositoryId = readPositiveInt(project.id);
  const id = readPositiveInt(attrs.id);
  const number = readPositiveInt(attrs.iid);
  const url = typeof attrs.url === "string" ? attrs.url : "";
  const state = typeof attrs.state === "string" ? attrs.state : "";
  const action = typeof attrs.action === "string" ? attrs.action : "";
  const sourceBranch =
    typeof attrs.source_branch === "string" ? attrs.source_branch : "";
  const targetBranch =
    typeof attrs.target_branch === "string" ? attrs.target_branch : "";
  const lastCommit = isRecord(attrs.last_commit) ? attrs.last_commit : null;
  const headRevision =
    (lastCommit ? readValidSha(lastCommit.id) : null) ?? "0".repeat(40);
  const mergeRevision =
    readValidSha(attrs.merge_commit_sha) ??
    readValidSha(attrs.squash_commit_sha);
  const baseRevision =
    mergeRevision ?? readValidSha(attrs.base_sha) ?? "0".repeat(40);

  if (
    !repositoryId ||
    !id ||
    !number ||
    !url ||
    !sourceBranch ||
    !targetBranch
  ) {
    throw new Error("Invalid GitLab merge request webhook payload");
  }

  const merged = state === "merged";
  const normalizedState = mergeRequestState(state);
  if (
    (action === "merge" && !merged) ||
    (action === "close" && state !== "closed") ||
    (["open", "reopen", "approved", "unapproved"].includes(action) &&
      normalizedState !== "open")
  )
    throw new Error("Invalid GitLab merge request lifecycle");
  const user = isRecord(payload.user) ? payload.user : null;
  const reviewer =
    user && typeof user.username === "string" && user.username.trim()
      ? user.username.trim()
      : undefined;

  return {
    repositoryId,
    action,
    reviewer,
    sourceTimestamp: requestTimestamp(attrs.updated_at),
    pullRequest: {
      id,
      number,
      url,
      state: normalizedState,
      head: { ref: sourceBranch, revision: headRevision },
      base: { ref: targetBranch, revision: baseRevision },
      merged,
      mergeRevision: merged ? mergeRevision : null,
      ...fastForwardCandidate(merged, mergeRevision, headRevision),
    },
  };
}

export const gitLabWebhookAdapter: GitForgeWebhookAdapter = {
  type: "gitlab",
  extractHeaders(headers, rawBody) {
    const readHeader = (name: string): string => {
      const value = headers[name] ?? headers[name.toLowerCase()];
      return typeof value === "string" ? value.trim() : "";
    };
    const event = readHeader("x-gitlab-event");
    if (!event || event.length > 255) return null;
    let deliveryId =
      readHeader("x-gitlab-event-uuid") || readHeader("x-gitlab-webhook-uuid");
    if (!deliveryId) {
      if (rawBody === undefined) return null;
      const hash = createHash("sha256")
        .update(event)
        .update(":")
        .update(rawBody)
        .digest("hex")
        .slice(0, 32);
      deliveryId = `gl-${hash}`;
    }
    if (deliveryId.length > 255) return null;
    const signature = readHeader("x-gitlab-token") || undefined;
    return { deliveryId, event, signature };
  },
  verifySignature: verifyGitLabWebhook,
  classifyEvent(rawEvent, payload) {
    if (rawEvent === "Push Hook") return "push";
    if (rawEvent === "Merge Request Hook") {
      const action =
        isRecord(payload) &&
        isRecord(payload.object_attributes) &&
        typeof payload.object_attributes.action === "string"
          ? payload.object_attributes.action
          : "";
      if (action === "approved" || action === "unapproved") {
        return "pull_request_review";
      }
      return "pull_request";
    }
    return "unsupported";
  },
  normalizePushEvent(payload): GitForgePushEvent {
    if (!isRecord(payload)) {
      throw new Error("Invalid GitLab push webhook payload");
    }
    const project = isRecord(payload.project) ? payload.project : null;
    const repositoryId =
      (project ? readPositiveInt(project.id) : null) ??
      readPositiveInt(payload.project_id);
    const ref = typeof payload.ref === "string" ? payload.ref : "";
    const before = typeof payload.before === "string" ? payload.before : "";
    const after = typeof payload.after === "string" ? payload.after : "";
    if (
      !repositoryId ||
      !/^refs\/[^\s]+$/.test(ref) ||
      !SHA_PATTERN.test(before) ||
      !SHA_PATTERN.test(after)
    ) {
      throw new Error("Invalid GitLab push webhook payload");
    }
    const commits = Array.isArray(payload.commits) ? payload.commits : [];
    const lastCommit = commits.length > 0 ? commits[commits.length - 1] : null;
    const timestamp =
      isRecord(lastCommit) && typeof lastCommit.timestamp === "string"
        ? lastCommit.timestamp
        : undefined;
    return {
      repositoryId,
      ref,
      before,
      after,
      deleted: ZERO_SHA.test(after),
      sourceTimestamp: normalizeTimestamp(timestamp),
    };
  },
  normalizeBranchEvent(payload, deleted): GitForgePushEvent {
    const push = this.normalizePushEvent(payload);
    return { ...push, deleted };
  },
  supportsImplementationSource: () => true,
  implementationEvent(name, payload) {
    if (
      this.classifyEvent(name, payload) !== "pull_request" ||
      !isRecord(payload) ||
      !isRecord(payload.object_attributes)
    )
      return null;
    const attrs = payload.object_attributes;
    if (attrs.state === "closed" && attrs.action !== "close") return null;
    const event = this.normalizePullRequestEvent(payload);
    if (attrs.action !== "update" || !isRecord(payload.changes)) return event;
    const changes = payload.changes;
    const draft = attrs.draft ?? attrs.work_in_progress;
    const change = changes.draft ?? changes.work_in_progress;
    if (isRecord(change)) {
      if (
        typeof draft === "boolean" &&
        change.current === draft &&
        change.previous === !draft
      )
        event.readinessChange = draft ? "draft" : "ready";
    } else if (
      isRecord(changes.title) &&
      changes.title.current === attrs.title
    ) {
      const readiness = titleReadinessChange(
        changes.title.previous,
        attrs.title,
        draft,
      );
      if (readiness) event.readinessChange = readiness;
    }
    return event;
  },
  normalizePullRequestEvent(payload): GitForgePullRequestEvent {
    if (!isRecord(payload)) {
      throw new Error("Invalid GitLab merge request webhook payload");
    }
    const parsed = parseWebhookMergeRequest(payload);
    const action =
      parsed.pullRequest.state === "closed"
        ? "closed"
        : parsed.action === "open"
          ? "opened"
          : parsed.action === "reopen"
            ? "reopened"
            : "synchronized";
    return {
      repositoryId: parsed.repositoryId,
      action,
      pullRequest: parsed.pullRequest,
      sourceTimestamp: parsed.sourceTimestamp,
    };
  },
  normalizePullRequestReviewEvent(
    payload,
    _rawEvent,
  ): GitForgePullRequestReviewEvent {
    if (!isRecord(payload)) {
      throw new Error("Invalid GitLab merge request review webhook payload");
    }
    const parsed = parseWebhookMergeRequest(payload);
    if (parsed.action !== "approved" && parsed.action !== "unapproved") {
      throw new Error("Invalid GitLab merge request review action");
    }
    return {
      repositoryId: parsed.repositoryId,
      reviewer: parsed.reviewer,
      action: parsed.action === "approved" ? "approved" : "rejected",
      pullRequest: parsed.pullRequest,
      sourceTimestamp: parsed.sourceTimestamp,
    };
  },
};

const nonempty = z.string().trim().min(1);
const accountSchema = z.object({ id: z.int().positive(), username: nonempty });
const accessSchema = z
  .object({ access_level: z.int().nonnegative() })
  .nullish()
  .catch(null);
const projectSchema = z.object({
  id: z.int().positive(),
  path_with_namespace: nonempty,
  http_url_to_repo: nonempty,
  default_branch: nonempty.catch("main"),
  visibility: z.string().nullish().catch(null),
  permissions: z
    .object({ project_access: accessSchema, group_access: accessSchema })
    .nullish()
    .catch(null),
});

function parseProject(
  value: unknown,
  normalizedBaseUrl: string,
): GitForgeRepository {
  const parsed = projectSchema.safeParse(value);
  if (!parsed.success) throw new GitForgeError("git_forge_unavailable");
  const {
    id,
    path_with_namespace: fullName,
    http_url_to_repo: httpUrl,
    default_branch: defaultBranch,
    visibility,
    permissions,
  } = parsed.data;
  const accessLevel = Math.max(
    permissions?.project_access?.access_level ?? 0,
    permissions?.group_access?.access_level ?? 0,
  );
  return {
    id,
    fullName,
    cloneUrl: alignCloneUrl(httpUrl, fullName, normalizedBaseUrl),
    ...(visibility === "public" ? { public: true } : {}),
    defaultBranch,
    permissions: {
      ...(accessLevel >= 20 && accessLevel < 30 ? { pull: true } : {}),
      push: accessLevel >= 30,
      admin: accessLevel >= 40,
    },
  };
}

function parseMergeRequestCore(value: unknown): GitForgePullRequest {
  if (!isRecord(value)) throw new GitForgeError("git_forge_unavailable");
  const fields = extractMergeRequestFields(value);
  if (
    !fields.id ||
    !fields.number ||
    !fields.url ||
    !fields.headRef ||
    !fields.baseRef
  ) {
    throw new GitForgeError("git_forge_unavailable");
  }
  return {
    id: fields.id,
    number: fields.number,
    url: fields.url,
    state: fields.state,
    head: {
      ref: fields.headRef,
      revision: readValidSha(fields.headSha) ?? "0".repeat(40),
    },
    base: {
      ref: fields.baseRef,
      revision: readValidSha(fields.baseSha) ?? "0".repeat(40),
    },
    merged: fields.merged,
    mergeRevision: readValidSha(fields.mergeRevision),
  };
}

function mergeBlockReason(status: unknown) {
  switch (status) {
    case "not_approved":
      return "GitLab requires approval before merging.";
    case "draft_status":
      return "Mark the merge request as ready in GitLab before merging.";
    case "ci_still_running":
      return "Wait for the GitLab pipeline to finish, then try again.";
    case "ci_must_pass":
      return "The GitLab pipeline must pass before merging.";
    case "discussions_not_resolved":
      return "Resolve the open discussions in GitLab before merging.";
    case "conflict":
      return "Resolve the merge conflicts before merging in GitLab.";
    case "need_rebase":
      return "Rebase the source branch, then review the new commit before merging.";
    case "requested_changes":
      return "A reviewer requested changes in GitLab.";
    case "checking":
    case "preparing":
    case "approvals_syncing":
    case "unchecked":
      return "GitLab is still checking the merge request. Try again shortly.";
    default:
      return undefined;
  }
}

function parseMergeRequestDetail(value: unknown): GitForgePullRequestDetail {
  if (!isRecord(value)) {
    throw new GitForgeRequestError(
      502,
      "",
      "Invalid GitLab merge request response",
    );
  }
  const fields = extractMergeRequestFields(value);
  if (!fields.number) {
    throw new GitForgeRequestError(
      502,
      "",
      "Invalid GitLab merge request number",
    );
  }
  const headRepositoryId = readPositiveInt(value.source_project_id);
  const reason = mergeBlockReason(value.detailed_merge_status);
  const mergedAt = requestTimestamp(value.merged_at);
  return {
    number: fields.number,
    ...(reason ? { mergeBlockReason: reason } : {}),
    readiness: reviewReadiness(value.draft ?? value.work_in_progress),
    title: fields.title,
    body: fields.body,
    state: fields.state,
    merged: fields.merged,
    mergeRevision: fields.mergeRevision,
    headRef: fields.headRef,
    ...(headRepositoryId ? { headRepositoryId } : {}),
    headSha: fields.headSha,
    ...fastForwardCandidate(
      fields.merged,
      fields.mergeRevision,
      fields.headSha,
    ),
    baseRef: fields.baseRef,
    baseSha: fields.baseSha,
    url: fields.url,
    createdAt: fields.createdAt,
    updatedAt: fields.updatedAt,
    ...(mergedAt && { mergedAt }),
  };
}

function countDiffLines(patch: string): {
  additions: number;
  deletions: number;
} {
  let additions = 0;
  let deletions = 0;
  for (const line of patch.split("\n")) {
    if (line.startsWith("+") && !line.startsWith("+++")) additions += 1;
    else if (line.startsWith("-") && !line.startsWith("---")) deletions += 1;
  }
  return { additions, deletions };
}

function mapPipelineStatus(status: string): CommitStatus {
  switch (status) {
    case "success":
      return "success";
    case "failed":
      return "failure";
    case "running":
    case "pending":
    case "created":
    case "preparing":
    case "waiting_for_resource":
    case "scheduled":
      return "pending";
    case "canceled":
    case "manual":
    case "skipped":
      return "warning";
    default:
      return "unknown";
  }
}

export function createGitLabProvider(
  baseUrl: string,
  token: string,
  fetchImplementation?: typeof fetch,
): GitForgeProvider {
  const normalizedBaseUrl = baseUrl.replace(/\/+$/, "");

  const apiUrl = (path: string) =>
    `${normalizedBaseUrl}/api/v4/${path.replace(/^\/+/, "")}`;

  const projectPath = (fullName: string) =>
    `projects/${encodeURIComponent(fullName)}`;

  const sendFetch = (
    method: string,
    path: string,
    body?: unknown,
    timeoutMs = 15_000,
  ) =>
    (fetchImplementation ?? fetch)(apiUrl(path), {
      method,
      headers: {
        "PRIVATE-TOKEN": token,
        accept: "application/json",
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      redirect: "manual",
      signal: AbortSignal.timeout(timeoutMs),
    });

  const request = async (
    method: string,
    path: string,
    body?: unknown,
    allowedStatuses: number[] = [],
  ): Promise<Response> => {
    let response: Response;
    try {
      response = await sendFetch(method, path, body);
    } catch {
      throw new GitForgeError("git_forge_unavailable");
    }
    if (response.status >= 300 && response.status < 400) {
      throw new GitForgeError("git_forge_unavailable");
    }
    if (allowedStatuses.includes(response.status)) return response;
    if (response.status === 401) {
      throw new GitForgeError("git_forge_credential_revoked");
    }
    if (response.status === 403) {
      const detail = readErrorMessage(await response.text().catch(() => ""));
      throw new GitForgeError(
        "git_forge_permission_denied",
        undefined,
        detail || "GitLab token lacks required permissions",
      );
    }
    if (response.status === 429) {
      throw new GitForgeError(
        "git_forge_rate_limited",
        parseRetryAt(response.headers),
      );
    }
    if (!response.ok) {
      const detail = readErrorMessage(await response.text().catch(() => ""));
      throw new GitForgeError("git_forge_unavailable", undefined, detail);
    }
    return response;
  };

  const rawRequest = async (
    method: string,
    path: string,
    body?: unknown,
    timeoutMs = 15_000,
  ): Promise<Response> => {
    try {
      return await sendFetch(method, path, body, timeoutMs);
    } catch (error) {
      throw new GitForgeRequestError(
        502,
        "",
        error instanceof Error ? error.message : "GitLab request failed",
      );
    }
  };

  const assertOk = async (res: Response): Promise<void> => {
    if (res.ok) return;
    const text = await res.text().catch(() => "");
    throw new GitForgeRequestError(res.status, text.slice(0, 300));
  };

  const readJson = async (response: Response): Promise<unknown> => {
    try {
      return await response.json();
    } catch {
      throw new GitForgeError("git_forge_unavailable");
    }
  };

  const paginate = async (
    path: string,
    maxPages: number,
  ): Promise<unknown[]> => {
    const items: unknown[] = [];
    const separator = path.includes("?") ? "&" : "?";
    for (let page = 1; page <= maxPages; page += 1) {
      const response = await request(
        "GET",
        `${path}${separator}per_page=100&page=${page}`,
      );
      const body = await readJson(response);
      if (!Array.isArray(body)) {
        throw new GitForgeError("git_forge_unavailable");
      }
      items.push(...body);
      const nextPage = response.headers.get("x-next-page")?.trim();
      if (!nextPage || body.length < 100) break;
    }
    return items;
  };

  const loadAccount = async (): Promise<GitForgeConnection> => {
    const response = await request("GET", "user");
    const body = await readJson(response);
    if (!isRecord(body)) throw new GitForgeError("git_forge_unavailable");
    const account = accountSchema.safeParse(body);
    if (!account.success)
      throw new GitForgeError("git_forge_credential_revoked");
    return account.data;
  };

  const operationMarker = (operationId: string) =>
    formatOperationMarker(operationId, "gitlab");
  const findPullRequest = async (
    input: GitForgePullRequestIdentity,
    allowOpenMatch: boolean,
  ) => {
    const marker = operationMarker(input.operationId);
    let openMatch: GitForgePullRequest | null = null;
    for (let page = 1; ; page += 1) {
      const response = await request(
        "GET",
        `${projectPath(input.fullName)}/merge_requests?state=all&source_branch=${encodeURIComponent(input.head)}&target_branch=${encodeURIComponent(input.base)}&per_page=50&page=${page}`,
      );
      const body = await readJson(response);
      if (!Array.isArray(body)) {
        throw new GitForgeError("git_forge_unavailable");
      }
      for (const item of body) {
        if (
          !isRecord(item) ||
          item.source_branch !== input.head ||
          item.target_branch !== input.base
        )
          continue;
        if (
          typeof item.description === "string" &&
          hasOperationMarker(item.description, marker)
        )
          return parseMergeRequestCore(item);
        if (allowOpenMatch && !openMatch && item.state === "opened")
          openMatch = parseMergeRequestCore(item);
      }
      if (body.length < 50 && !response.headers.get("x-next-page"))
        return openMatch;
    }
  };

  return {
    type: "gitlab",
    testConnection: loadAccount,

    async listRepositories() {
      const items = await paginate(
        "projects?membership=true&archived=false",
        50,
      );
      return items.map((item) => parseProject(item, normalizedBaseUrl));
    },

    async ensureWorkspaceRepository() {
      throw new GitForgeError(
        "git_forge_unavailable",
        undefined,
        "Automatic workspace repository provisioning is not supported for GitLab",
      );
    },

    async ensureRepositoryWebhook(input) {
      const hooksPath = `${projectPath(input.fullName)}/hooks`;
      const hookPayload = {
        url: input.callbackUrl,
        token: input.secret,
        push_events: true,
        merge_requests_events: true,
        enable_ssl_verification: true,
      };
      const wrapPermissionError = (error: unknown): never => {
        if (
          error instanceof GitForgeError &&
          error.code === "git_forge_permission_denied"
        ) {
          throw new GitForgeError(
            "git_forge_permission_denied",
            undefined,
            "GitLab rejected webhook registration (HTTP 403). Maintainer or Owner permissions on the project and the api token scope are required.",
          );
        }
        throw error;
      };

      const existingIds: number[] = [];
      let rawHooks: unknown[];
      try {
        rawHooks = await paginate(hooksPath, 20);
      } catch (error) {
        wrapPermissionError(error);
        throw error;
      }
      for (const item of rawHooks) {
        if (
          isRecord(item) &&
          typeof item.url === "string" &&
          item.url === input.callbackUrl
        ) {
          const id = readPositiveInt(item.id);
          if (id) existingIds.push(id);
        }
      }

      const handleHookMutation = async (
        method: "POST" | "PUT",
        path: string,
      ): Promise<number> => {
        let response: Response;
        try {
          response = await request(method, path, hookPayload, [422]);
        } catch (error) {
          wrapPermissionError(error);
          throw error;
        }
        if (response.status === 422) {
          const detail = readErrorMessage(
            await response.text().catch(() => ""),
          );
          if (/local network|blocked|url/i.test(detail)) {
            throw new GitForgeError(
              "git_forge_webhook_blocked",
              undefined,
              detail ||
                "GitLab rejected the webhook URL. Allow local network webhook requests in GitLab Admin settings if Werkli runs on an internal network.",
            );
          }
          throw new GitForgeError("git_forge_unavailable", undefined, detail);
        }
        const body = await readJson(response);
        const id = isRecord(body) ? readPositiveInt(body.id) : null;
        if (!id) throw new GitForgeError("git_forge_unavailable");
        return id;
      };

      if (existingIds.length > 0) {
        const [canonicalId, ...duplicates] = existingIds;
        await handleHookMutation("PUT", `${hooksPath}/${canonicalId}`);
        for (const duplicateId of duplicates) {
          await request(
            "DELETE",
            `${hooksPath}/${duplicateId}`,
            undefined,
            [404],
          );
        }
        return { id: canonicalId! };
      }

      const createdId = await handleHookMutation("POST", hooksPath);
      return { id: createdId };
    },

    findOperationPullRequest(input) {
      return findPullRequest(input, false);
    },
    async requiresReview(fullName, branch) {
      const response = await request(
        "GET",
        `${projectPath(fullName)}/repository/branches/${encodeURIComponent(branch)}`,
      );
      const info = z
        .object({
          name: z.literal(branch),
          protected: z.boolean(),
          can_push: z.boolean().optional(),
        })
        .parse(await readJson(response));
      return info.protected || info.can_push !== true;
    },

    async ensurePullRequest(input) {
      const mrsPath = `${projectPath(input.fullName)}/merge_requests`;
      const marker = operationMarker(input.operationId);
      const description = input.body.includes(marker)
        ? input.body
        : `${input.body}\n\n${marker}`;

      const existing = await findPullRequest(input, !input.matchOperationOnly);
      if (existing) return existing;

      await input.beforeCreate?.();
      const created = await request(
        "POST",
        mrsPath,
        {
          source_branch: input.head,
          target_branch: input.base,
          title: input.title,
          description,
        },
        input.matchOperationOnly ? [400, 404, 409, 422] : [409],
      );
      if (created.status === 409) {
        const raced = await findPullRequest(input, !input.matchOperationOnly);
        if (raced) return raced;
        if (input.matchOperationOnly)
          throw new GitForgePullRequestRejectedError();
        throw new GitForgeError("git_forge_unavailable");
      }
      if (!created.ok) throw new GitForgePullRequestRejectedError();
      return parseMergeRequestCore(await readJson(created));
    },

    async listPullRequests(fullName, options) {
      const state =
        options?.state === "open"
          ? "opened"
          : options?.state === "closed"
            ? "closed"
            : "all";
      const limit = options?.limit ?? 30;
      const res = await rawRequest(
        "GET",
        `${projectPath(fullName)}/merge_requests?state=${state}&per_page=${limit}${options?.page ? `&page=${options.page}` : ""}`,
      );
      await assertOk(res);
      const body: unknown = await res.json();
      if (!Array.isArray(body))
        throw new GitForgeError("git_forge_unavailable");
      return body.map(parseMergeRequestDetail);
    },

    async getPullRequest(fullName, number) {
      const res = await rawRequest(
        "GET",
        `${projectPath(fullName)}/merge_requests/${number}`,
      );
      if (res.status === 404) return null;
      await assertOk(res);
      return parseMergeRequestDetail(await res.json());
    },

    async hasPullRequestApproval(fullName, number, reviewer) {
      const response = await rawRequest(
        "GET",
        `${projectPath(fullName)}/merge_requests/${number}/approvals`,
      );
      await assertOk(response);
      const body: unknown = await response.json();
      if (!isRecord(body) || !Array.isArray(body.approved_by))
        throw new GitForgeRequestError(
          502,
          "",
          "Invalid GitLab approval response",
        );
      return body.approved_by.some(
        (entry) =>
          isRecord(entry) &&
          isRecord(entry.user) &&
          entry.user.username === reviewer,
      );
    },
    async getPullRequestFiles(fullName, number, options) {
      const limit = options?.limit ?? 100;
      const res = await rawRequest(
        "GET",
        `${projectPath(fullName)}/merge_requests/${number}/diffs?per_page=${limit}`,
      );
      await assertOk(res);
      const body: unknown = await res.json();
      if (!Array.isArray(body)) return [];
      const files: GitForgePullRequestFile[] = [];
      for (const entry of body) {
        if (!isRecord(entry)) continue;
        const path =
          (typeof entry.new_path === "string" && entry.new_path) ||
          (typeof entry.old_path === "string" && entry.old_path) ||
          "";
        if (!path) continue;
        const patch = typeof entry.diff === "string" ? entry.diff : "";
        const { additions, deletions } = countDiffLines(patch);
        const status = entry.new_file
          ? "added"
          : entry.deleted_file
            ? "deleted"
            : entry.renamed_file
              ? "renamed"
              : "modified";
        const previousPath =
          status === "renamed" && typeof entry.old_path === "string"
            ? entry.old_path
            : undefined;
        files.push({
          path,
          ...(previousPath && { previousPath }),
          status,
          additions,
          deletions,
          patch,
          ...(entry.collapsed || entry.too_large ? { patchOmitted: true } : {}),
        });
      }
      return files;
    },

    async getPullRequestDiff(fullName, number, options) {
      const maxBytes = options?.maxBytes ?? DEFAULT_MAX_PR_DIFF_BYTES;
      const files = await this.getPullRequestFiles(fullName, number, {
        limit: options?.filesLimit ?? 100,
      });
      const statusMap: Record<string, string> = {
        added: "A",
        deleted: "D",
        renamed: "R",
        modified: "M",
      };
      const changedFiles = files.map((file) => ({
        path: file.path,
        status: statusMap[file.status] ?? "M",
        additions: file.additions,
        deletions: file.deletions,
      }));
      let partial =
        files.length >= Math.min(options?.filesLimit ?? 100, 100) ||
        files.some((file) => file.patchOmitted);
      let diff = "";
      for (const file of files) {
        const rename = file.previousPath
          ? `rename from ${file.previousPath}\nrename to ${file.path}\n`
          : "";
        const chunk = `diff --git a/${file.previousPath ?? file.path} b/${file.path}\n${rename}${file.patch}${file.patch.endsWith("\n") ? "" : "\n"}`;
        if (Buffer.byteLength(diff + chunk, "utf8") > maxBytes) {
          partial = true;
          const remaining = maxBytes - Buffer.byteLength(diff, "utf8");
          if (remaining > 0) {
            diff += Buffer.from(chunk, "utf8")
              .subarray(0, remaining)
              .toString("utf8");
          }
          break;
        }
        diff += chunk;
      }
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
        const pipelinesRes = await rawRequest(
          "GET",
          `${projectPath(fullName)}/pipelines?sha=${encodeURIComponent(sha)}&per_page=1&order_by=id&sort=desc`,
          undefined,
          10_000,
        );
        if (pipelinesRes.ok) {
          const pipelines: unknown = await pipelinesRes.json();
          if (Array.isArray(pipelines) && pipelines.length > 0) {
            const latest = pipelines[0];
            if (isRecord(latest) && typeof latest.status === "string") {
              return mapPipelineStatus(latest.status);
            }
            return "unknown";
          }
        } else if (pipelinesRes.status >= 500 || pipelinesRes.status === 401) {
          return "unavailable";
        }

        const statusesRes = await rawRequest(
          "GET",
          `${projectPath(fullName)}/repository/commits/${encodeURIComponent(sha)}/statuses?per_page=50`,
          undefined,
          10_000,
        );
        if (!statusesRes.ok) return "unavailable";
        const statuses: unknown = await statusesRes.json();
        if (!Array.isArray(statuses)) return "unknown";
        if (statuses.length === 0) return "none";
        const mapped = statuses.map((item) =>
          isRecord(item) && typeof item.status === "string"
            ? mapPipelineStatus(item.status)
            : ("unknown" as CommitStatus),
        );
        if (mapped.includes("failure")) return "failure";
        if (mapped.includes("error")) return "error";
        if (mapped.includes("pending")) return "pending";
        if (mapped.every((s) => s === "success")) return "success";
        if (mapped.includes("warning")) return "warning";
        return "unknown";
      } catch {
        return "unavailable";
      }
    },

    async createBranch(fullName, input) {
      const res = await rawRequest(
        "POST",
        `${projectPath(fullName)}/repository/branches`,
        { branch: input.name, ref: input.fromRef },
      );
      await assertOk(res);
    },

    async getFileContent(fullName, path, ref) {
      const res = await rawRequest(
        "GET",
        `${projectPath(fullName)}/repository/files/${encodeURIComponent(path)}?ref=${encodeURIComponent(ref)}`,
      );
      if (res.status === 404) return null;
      await assertOk(res);
      const json: unknown = await res.json();
      if (!isRecord(json)) {
        throw new GitForgeRequestError(502, "", "Invalid GitLab file response");
      }
      const sha =
        (typeof json.blob_id === "string" && json.blob_id) ||
        (typeof json.last_commit_id === "string" && json.last_commit_id) ||
        "";
      if (!sha) {
        throw new GitForgeRequestError(
          502,
          "",
          "GitLab did not return a file SHA",
        );
      }
      const content =
        typeof json.content === "string" && json.encoding === "base64"
          ? Buffer.from(json.content, "base64").toString("utf8")
          : "";
      return {
        sha,
        content,
        ...(typeof json.last_commit_id === "string"
          ? { lastCommitId: json.last_commit_id }
          : {}),
      };
    },

    async writeFileContent(fullName, input) {
      const res = await rawRequest(
        input.sha ? "PUT" : "POST",
        `${projectPath(fullName)}/repository/files/${encodeURIComponent(input.path)}`,
        {
          branch: input.branch,
          content: Buffer.from(input.content, "utf8").toString("base64"),
          encoding: "base64",
          commit_message: input.message,
          ...(input.lastCommitId ? { last_commit_id: input.lastCommitId } : {}),
        },
      );
      await assertOk(res);
    },

    async deleteFileContent(fullName, input) {
      const res = await rawRequest(
        "DELETE",
        `${projectPath(fullName)}/repository/files/${encodeURIComponent(input.path)}`,
        {
          branch: input.branch,
          commit_message: input.message,
        },
      );
      await assertOk(res);
    },

    async createPullRequest(fullName, input) {
      const res = await sendFetch(
        "POST",
        `${projectPath(fullName)}/merge_requests`,
        {
          source_branch: input.head,
          target_branch: input.base,
          title: input.title,
          description: pullRequestBody(input, operationMarker),
        },
      ).catch(rethrowForgeConnectionError);
      await assertOk(res);
      const json: unknown = await res.json();
      if (!isRecord(json)) {
        throw new GitForgeRequestError(
          502,
          "",
          "Invalid GitLab merge request creation response",
        );
      }
      const number = readPositiveInt(json.iid);
      const url = typeof json.web_url === "string" ? json.web_url : "";
      if (!number || !url) {
        throw new GitForgeRequestError(
          502,
          "",
          "GitLab merge request response missing iid or web_url",
        );
      }
      return { number, url };
    },

    async mergePullRequest(fullName, number, input) {
      if (input.strategy === "rebase") {
        throw new GitForgeRequestError(
          501,
          "Review the rebased commit on GitLab before merging.",
        );
      }
      const res = await rawRequest(
        "PUT",
        `${projectPath(fullName)}/merge_requests/${number}/merge`,
        {
          sha: commitShaSchema.parse(input.expectedHeadRevision),
          squash: input.strategy === "squash",
          should_remove_source_branch: input.deleteBranch ?? false,
          ...(input.message
            ? input.strategy === "squash"
              ? { squash_commit_message: input.message }
              : { merge_commit_message: input.message }
            : {}),
        },
      );
      await assertOk(res);
    },
  };
}
