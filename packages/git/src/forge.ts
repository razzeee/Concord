import { z } from "zod";
import type {
  CommitStatus,
  GitForgeErrorCode as ContractGitForgeErrorCode,
  GitForgeProviderType,
  ReviewReadiness,
} from "@werkli/contracts";

export type { GitForgeProviderType };

const requestDate = z.iso.datetime({ offset: true });

export function requestTimestamp(value: unknown): string {
  if (typeof value !== "string") return "";
  const iso = value.replace(/^(\d{4}-\d\d-\d\d) ([\d:.]+) UTC$/, "$1T$2Z");
  return requestDate.safeParse(iso).success ? new Date(iso).toISOString() : "";
}

export function parseNextLink(header: string | null): string | null {
  if (!header) return null;
  const link = /\s*<([^>]+)>\s*/y;
  const parameter =
    /;\s*([^=;,\s]+)\s*(?:=\s*(?:"((?:[^"\\]|\\.)*)"|([^,;\s]+))\s*)?/y;
  let offset = 0;
  while (offset < header.length) {
    link.lastIndex = offset;
    const target = link.exec(header);
    if (!target) return null;
    offset = link.lastIndex;
    while (header[offset] === ";") {
      parameter.lastIndex = offset;
      const field = parameter.exec(header);
      if (!field) return null;
      offset = parameter.lastIndex;
      if (
        field[1]!.toLowerCase() === "rel" &&
        (field[2] ?? field[3] ?? "").toLowerCase().split(/\s+/).includes("next")
      )
        return target[1]!;
    }
    if (header[offset++] !== ",") return null;
  }
  return null;
}

export interface GitForgeConnection {
  id: number;
  username: string;
}

export interface GitForgeRepository {
  public?: boolean;
  id: number;
  fullName: string;
  cloneUrl: string;
  defaultBranch: string;
  permissions: {
    pull?: boolean | undefined;
    push: boolean;
    admin: boolean;
  };
}

export interface GitForgeWorkspaceRepositoryInput {
  name: string;
  marker: string;
}

export interface GitForgeWorkspaceRepository extends GitForgeRepository {
  revision: string;
  sourceTimestamp: string;
}

export interface GitForgeRepositoryWebhookInput {
  fullName: string;
  callbackUrl: string;
  secret: string;
}

export interface GitForgeRepositoryWebhook {
  id: number;
}

export interface GitForgePullRequestInput {
  fullName: string;
  title: string;
  body: string;
  head: string;
  base: string;
  operationId: string;
  matchOperationOnly?: boolean;
  beforeCreate?: () => Promise<void>;
}

export type GitForgePullRequestIdentity = Pick<
  GitForgePullRequestInput,
  "fullName" | "head" | "base" | "operationId"
>;

export class GitForgePullRequestRejectedError extends Error {
  constructor() {
    super("The Git forge rejected pull request creation");
    this.name = "GitForgePullRequestRejectedError";
  }
}

export interface GitForgePullRequest {
  id: number;
  number: number;
  url: string;
  state: "open" | "closed";
  head: { ref: string; revision: string };
  base: { ref: string; revision: string };
  fastForwardCandidate?: string;
  merged: boolean;
  mergeRevision: string | null;
}

export function reviewReadiness(draft: unknown): ReviewReadiness {
  return draft === true ? "draft" : draft === false ? "ready" : "unknown";
}

export function titleReadinessChange(
  previous: unknown,
  current: unknown,
  draft: unknown,
) {
  if (typeof previous !== "string" || typeof current !== "string") return;
  const prefix = /^(?:\[(?:draft|wip)\]|\((?:draft|wip)\)|(?:draft|wip):)/i;
  const now = prefix.test(current);
  if (prefix.test(previous) === now || draft !== now) return;
  return now ? "draft" : "ready";
}

export interface GitForgePullRequestDetail {
  fastForwardCandidate?: string;
  mergedAt?: string;
  readiness?: ReviewReadiness;
  number: number;
  mergeBlockReason?: string;
  title: string;
  body: string;
  state: string;
  merged: boolean;
  mergeRevision: string | null;
  headRef: string;
  headRepositoryId?: number;
  headSha: string | null;
  baseRef: string;
  baseSha: string | null;
  url: string;
  createdAt: string;
  updatedAt: string;
}

export interface GitForgePullRequestFile {
  path: string;
  previousPath?: string;
  status: string;
  additions: number;
  deletions: number;
  patch: string;
  patchOmitted?: boolean;
}

export interface GitForgePullRequestDiffFile {
  path: string;
  status: string;
  additions: number;
  deletions: number;
}

export interface GitForgePullRequestDiff {
  partial?: boolean;
  pullRequestNumber: number;
  diff: string;
  changedFiles: GitForgePullRequestDiffFile[];
}

export interface GitForgeFileContent {
  sha: string;
  content: string;
  lastCommitId?: string;
}

export interface GitForgeCreateBranchInput {
  name: string;
  fromRef: string;
}

export interface GitForgeWriteFileInput {
  path: string;
  branch: string;
  content: string;
  message: string;
  sha?: string | undefined;
  lastCommitId?: string | undefined;
}

export interface GitForgeDeleteFileInput {
  path: string;
  branch: string;
  message: string;
  sha: string;
}

export interface GitForgeCreatePullRequestInput {
  operationId?: string;
  title: string;
  body: string;
  head: string;
  base: string;
}

export interface GitForgeMergePullRequestInput {
  expectedHeadRevision: string;
  strategy: "merge" | "squash" | "rebase";
  deleteBranch?: boolean;
  message?: string;
}

export interface GitForgeCoreProvider {
  testConnection(): Promise<GitForgeConnection>;
  listRepositories(): Promise<GitForgeRepository[]>;
  ensureWorkspaceRepository(
    input: GitForgeWorkspaceRepositoryInput,
  ): Promise<GitForgeWorkspaceRepository>;
  ensureRepositoryWebhook(
    input: GitForgeRepositoryWebhookInput,
  ): Promise<GitForgeRepositoryWebhook>;
  ensurePullRequest(
    input: GitForgePullRequestInput,
  ): Promise<GitForgePullRequest>;
  findOperationPullRequest?(
    input: GitForgePullRequestIdentity,
  ): Promise<GitForgePullRequest | null>;
  getPullRequest?(
    fullName: string,
    number: number,
  ): Promise<GitForgePullRequestDetail | null>;
  updateRepositoryDefaultBranch?(
    fullName: string,
    defaultBranch: string,
  ): Promise<void>;
  listRepositoryBranches?(
    fullName: string,
  ): Promise<Array<{ name: string; revision: string }>>;
  listRepositoryTags?(
    fullName: string,
  ): Promise<Array<{ name: string; revision: string }>>;
  deleteRepositoryBranch?(fullName: string, branch: string): Promise<void>;
  deleteRepositoryTag?(fullName: string, tag: string): Promise<void>;
}

export interface GitForgeProvider extends GitForgeCoreProvider {
  requiresReview(fullName: string, branch: string): Promise<boolean>;
  readonly type: GitForgeProviderType;
  findOperationPullRequest(
    input: GitForgePullRequestIdentity,
  ): Promise<GitForgePullRequest | null>;
  listPullRequests(
    fullName: string,
    options?: {
      state?: "open" | "closed" | "all";
      limit?: number;
      page?: number;
    },
  ): Promise<GitForgePullRequestDetail[]>;
  getPullRequest(
    fullName: string,
    number: number,
  ): Promise<GitForgePullRequestDetail | null>;
  hasPullRequestApproval?(
    fullName: string,
    number: number,
    reviewer: string,
  ): Promise<boolean>;
  getPullRequestFiles(
    fullName: string,
    number: number,
    options?: { limit?: number },
  ): Promise<GitForgePullRequestFile[]>;
  getPullRequestDiff(
    fullName: string,
    number: number,
    options?: { maxBytes?: number; filesLimit?: number },
  ): Promise<GitForgePullRequestDiff>;
  getCommitStatus(fullName: string, sha: string | null): Promise<CommitStatus>;
  createBranch(
    fullName: string,
    input: GitForgeCreateBranchInput,
  ): Promise<void>;
  getFileContent(
    fullName: string,
    path: string,
    ref: string,
  ): Promise<GitForgeFileContent | null>;
  writeFileContent(
    fullName: string,
    input: GitForgeWriteFileInput,
  ): Promise<void>;
  deleteFileContent(
    fullName: string,
    input: GitForgeDeleteFileInput,
  ): Promise<void>;
  createPullRequest(
    fullName: string,
    input: GitForgeCreatePullRequestInput,
  ): Promise<{ number: number; url: string }>;
  mergePullRequest(
    fullName: string,
    number: number,
    input: GitForgeMergePullRequestInput,
  ): Promise<void>;
}

export type GitForgeErrorCode = Exclude<
  ContractGitForgeErrorCode,
  "git_forge_invalid_webhook_signature" | "git_forge_invalid_webhook_payload"
>;

export function parseRetryAt(
  headers: Headers,
  now = Date.now(),
): Date | undefined {
  const retry = headers.get("retry-after");
  if (retry) {
    const seconds = Number(retry);
    if (Number.isNaN(seconds) || seconds >= 0) {
      const date = new Date(
        Number.isNaN(seconds) ? Date.parse(retry) : now + seconds * 1000,
      );
      if (Number.isFinite(date.getTime())) return date;
    }
  }
  const reset =
    headers.get("x-ratelimit-reset") ?? headers.get("ratelimit-reset");
  if (!reset) return;
  const value = Number(reset);
  const time = Number.isNaN(value)
    ? Date.parse(reset)
    : value > 1_000_000_000_000
      ? value
      : value * 1000;
  const date = new Date(time);
  return date.getTime() > 0 ? date : undefined;
}

export class GitForgeError extends Error {
  constructor(
    public readonly code: GitForgeErrorCode,
    public readonly retryAt?: Date,
    message?: string,
  ) {
    super(message ?? code);
    this.name = "GitForgeError";
  }
}

export function gitHttpUsername(
  provider: GitForgeProviderType,
  accountUsername: string,
): string {
  return provider === "gitlab" ? "oauth2" : accountUsername;
}

export function gitForgeCommitUrl(
  provider: GitForgeProviderType,
  baseUrl: string,
  fullName: string,
  revision: string,
): string {
  const base = baseUrl.replace(/\/+$/, "");
  const commitPath = provider === "gitlab" ? "/-/commit/" : "/commit/";
  return `${base}/${fullName}${commitPath}${revision}`;
}

export class GitForgePreflightError extends Error {}

export function rethrowForgeConnectionError(error: unknown): never {
  const cause = error instanceof Error ? (error.cause ?? error) : undefined;
  if (
    typeof cause === "object" &&
    cause !== null &&
    "code" in cause &&
    (cause.code === "ECONNREFUSED" ||
      cause.code === "ENOTFOUND" ||
      cause.code === "EAI_AGAIN" ||
      cause.code === "UND_ERR_CONNECT_TIMEOUT")
  )
    throw new GitForgePreflightError("Could not connect to the Git host.", {
      cause: error,
    });
  throw error;
}

export function forgeWriteRejected(error: unknown) {
  return (
    error instanceof GitForgePreflightError ||
    (error instanceof GitForgeError &&
      [
        "git_forge_credential_revoked",
        "git_forge_permission_denied",
        "git_forge_rate_limited",
      ].includes(error.code)) ||
    (error instanceof GitForgeRequestError &&
      [400, 401, 403, 404, 409, 422].includes(error.status))
  );
}

export function pullRequestAttribution(requester?: string) {
  const name = requester?.replace(/[\s`]+/g, " ").trim();
  return name
    ? `Created by Werkli on behalf of \`${name}\`.`
    : "Created by Werkli.";
}

export function formatOperationMarker(
  id: string,
  provider?: GitForgeProviderType,
) {
  return `<!-- werkli-operation:${provider === "gitlab" ? " " : ""}${id} -->`;
}

export function hasOperationMarker(
  body: string | null | undefined,
  marker: string,
) {
  return (
    body?.includes(marker) ||
    body?.includes(
      marker.replace("<!-- werkli-operation:", "<!-- concord-operation:"),
    )
  );
}

export function pullRequestBody(
  input: GitForgeCreatePullRequestInput,
  marker: (id: string) => string,
) {
  return input.operationId
    ? `${input.body}\n\n${marker(input.operationId)}`
    : input.body;
}

export class GitForgeRequestError extends Error {
  constructor(
    public readonly status: number,
    public readonly bodySnippet: string = "",
    message?: string,
  ) {
    super(message ?? `Git forge request failed (HTTP ${status})`);
    this.name = "GitForgeRequestError";
  }
}

export interface GitForgePullRequestEvent {
  readinessChange?: "draft" | "ready";
  repositoryId: number;
  action: "opened" | "reopened" | "synchronized" | "closed";
  pullRequest: GitForgePullRequest;
  sourceTimestamp: string;
}

export interface GitForgePullRequestReviewEvent {
  repositoryId: number;
  reviewer?: string | undefined;
  action: "approved" | "rejected";
  pullRequest: GitForgePullRequest;
  sourceTimestamp: string;
}

export interface GitForgePushEvent {
  repositoryId: number;
  ref: string;
  before: string;
  after: string;
  deleted: boolean;
  sourceTimestamp: string;
}

export type GitForgeWebhookEventKind =
  | "ping"
  | "push"
  | "branch_created"
  | "branch_deleted"
  | "pull_request"
  | "pull_request_review"
  | "unsupported";

export interface GitForgeWebhookHeaders {
  deliveryId: string;
  event: string;
  signature?: string | undefined;
}

export interface GitForgeWebhookAdapter {
  readonly type: GitForgeProviderType;
  extractHeaders(
    headers: Record<string, string | string[] | undefined>,
    rawBody?: string | Uint8Array,
  ): GitForgeWebhookHeaders | null;
  verifySignature(
    rawBody: string | Uint8Array,
    signature: string | null | undefined,
    secret: string,
  ): boolean;
  classifyEvent(rawEvent: string, payload?: unknown): GitForgeWebhookEventKind;
  normalizePushEvent(payload: unknown): GitForgePushEvent;
  normalizeBranchEvent(payload: unknown, deleted: boolean): GitForgePushEvent;
  normalizePullRequestEvent(payload: unknown): GitForgePullRequestEvent;
  supportsImplementationSource(
    repositoryId: number,
    headRepositoryId: number | undefined,
  ): boolean;
  implementationEvent(
    rawEvent: string,
    payload: unknown,
  ): GitForgePullRequestEvent | null;
  normalizePullRequestReviewEvent(
    payload: unknown,
    rawEvent: string,
  ): GitForgePullRequestReviewEvent;
}
