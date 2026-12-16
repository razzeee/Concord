import { commitShaSchema, repositoryFullNameSchema } from "@concord/contracts";
import { z } from "zod";
import {
  GitForgeRequestError,
  parseNextLink,
  rethrowForgeConnectionError,
} from "./forge.js";

export const issue = z.object({
  number: z.int(),
  title: z.string(),
  body: z.string().nullish(),
  state: z.string(),
  html_url: z.string(),
  updated_at: z.string(),
  pull_request: z.unknown().optional(),
});
const memberChange = z.strictObject({
  field: z.enum(["labels", "reviewers"]),
  name: z
    .string()
    .trim()
    .min(1)
    .max(255)
    .regex(/^[^\p{C}]+$/u),
  action: z.enum(["add", "remove"]),
});
export const pullMetadataChange = z.discriminatedUnion("field", [
  memberChange,
  z.strictObject({ field: z.literal("draft"), value: z.boolean() }),
  z.strictObject({
    field: z.literal("state"),
    value: z.enum(["open", "closed"]),
  }),
]);
const reviewBody = z.string().trim().min(1).max(4000);
const commentId = z
  .string()
  .min(1)
  .max(255)
  .regex(/^[^\p{C}]+$/u);
export const publishedReview = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("reply"), commentId, body: reviewBody }),
  z.strictObject({ action: z.enum(["resolve", "reopen"]), commentId }),
  z.strictObject({
    action: z.literal("line"),
    path: z
      .string()
      .min(1)
      .max(1024)
      .regex(/^[^\p{C}]+$/u),
    line: z.int().positive(),
    side: z.enum(["base", "head"]),
    body: reviewBody,
  }),
  z.strictObject({
    action: z.literal("submit"),
    decision: z.enum(["comment", "approve", "request_changes"]),
    body: reviewBody,
  }),
]);
type PublishedReview = z.infer<typeof publishedReview>;
export const pull = issue.extend({
  head: z.object({ sha: commitShaSchema }),
  merged: z.boolean(),
  mergeable: z.boolean().nullish(),
});
export const check = z.object({
  context: z.string(),
  status: z
    .enum(["pending", "success", "error", "failure", "warning", "unknown"])
    .catch("unknown"),
  description: z.string().nullish(),
  target_url: z.string().nullish(),
});
export const review = z.object({
  id: z.int(),
  state: z.string(),
  body: z.string().nullish(),
  commit_id: z.string().nullish(),
  dismissed: z.boolean().optional(),
  stale: z.boolean().optional(),
  user: z.object({ login: z.string() }).nullish(),
});
export const action = z.object({
  id: z.int().positive(),
  status: z.string(),
  html_url: z.string(),
});
export const workflow = action.extend({
  run_attempt: z.int().positive().optional(),
});
export const runJob = action.extend({
  run_id: z.int().positive(),
  name: z.string(),
  attempt: z.int().positive().optional(),
});
export const comment = z.object({
  id: z.int(),
  html_url: z.string().optional(),
  body: z.string(),
  created_at: z.string().optional(),
});
export type ForgeCheck = z.infer<typeof check>;
export type ForgeReview = z.infer<typeof review>;
type Issue = z.infer<typeof issue>;
type Pull = z.infer<typeof pull> & {
  labels?: string[];
  reviewers?: string[];
  draft?: boolean;
};
type Run = z.infer<typeof workflow>;
type Comment = z.infer<typeof comment>;
type Versioned<T> = { value: T; etag?: string | null };
export type CommentTarget = "issue" | "pull_request";
export interface GitForgeOperations {
  readonly reviewsIncludeComments?: boolean;
  features(): Promise<{ issues: boolean; pullRequests: boolean; ci: boolean }>;
  retryScope: "run" | "failed_or_canceled_jobs";
  actionsUrl: string;
  pullRequestsUrl: string;
  listRuns(
    sha: string,
    page: number,
  ): Promise<(Run & { commit_sha: string; title: string })[]>;
  listJobs(runId: number, page: number): Promise<z.infer<typeof runJob>[]>;
  getRun(runId: number, includeAttempt?: boolean): Promise<Run>;
  retry(runId: number): Promise<void>;
  job(jobId: number): Promise<{ url: string; sha?: string | undefined }>;
  log(jobId: number): Promise<Response>;
  getPull(number: number): Promise<Versioned<Pull> & { diffBaseSha?: string }>;
  publication?: {
    actions: PublishedReview["action"][];
    commentVersion(number: number, commentId: string): Promise<string | null>;
    publishIfCurrent(request: {
      number: number;
      head: string;
      commentVersion: string | null;
      review: PublishedReview;
      requestId: string;
    }): Promise<void>;
    published(number: number, requestId: string): Promise<boolean>;
  };
  metadata?: {
    fields: z.infer<typeof pullMetadataChange>["field"][];
    changeIfCurrent(
      number: number,
      head: string,
      version: string,
      change: z.infer<typeof pullMetadataChange>,
    ): Promise<void>;
  };
  checks(sha: string): Promise<{ statuses: ForgeCheck[]; partial: boolean }>;
  reviews(
    number: number,
  ): AsyncIterable<{ items: ForgeReview[]; partial?: boolean }>;
  listIssues(query: {
    q?: string | undefined;
    state?: string | undefined;
    page?: number | undefined;
  }): Promise<Issue[]>;
  issues(): AsyncIterable<Issue[]>;
  getIssue(number: number): Promise<Versioned<Issue>>;
  createIssue(title: string, body: string): Promise<Issue>;
  comments(
    number: number,
    target: CommentTarget,
    page: number,
  ): Promise<Comment[]>;
  allComments(number: number, target: CommentTarget): AsyncIterable<Comment[]>;
  comment(
    number: number,
    target: CommentTarget,
    body: string,
  ): Promise<Pick<Comment, "id" | "html_url">>;
  editIssue?(number: number, state: string, etag: string): Promise<Issue>;
  editPull?(
    number: number,
    title: string,
    body: string,
    etag: string,
  ): Promise<Pull>;
}

export function repositoryLocation(base: string, repository: string) {
  const url = new URL(base);
  if (
    url.username ||
    url.password ||
    !["https:", "http:"].includes(url.protocol)
  )
    throw new Error("Invalid Git host");
  const host = `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
  const name = repositoryFullNameSchema.parse(repository);
  const repo = name.split("/").map(encodeURIComponent).join("/");
  return { host, name, repo, web: `${host}/${repo}` };
}

export function projectApi(
  root: string,
  headers: Record<string, string>,
  pageSizeKey: "limit" | "per_page",
  fetchImplementation: typeof fetch,
) {
  async function request(path: string, method = "GET", payload?: object) {
    const response = await fetchImplementation(
      path ? `${root}/${path}` : root,
      {
        method,
        redirect: "error",
        signal: AbortSignal.timeout(15000),
        headers: {
          ...headers,
          ...(payload ? { "content-type": "application/json" } : {}),
        },
        ...(payload ? { body: JSON.stringify(payload) } : {}),
      },
    ).catch(rethrowForgeConnectionError);
    if (!response.ok) throw new GitForgeRequestError(response.status);
    return response;
  }
  const read = async (path: string) => (await request(path)).json();
  async function* pages<T>(path: string, schema: z.ZodType<T>) {
    const separator = path.includes("?") ? "&" : "?";
    for (let page = 1; page <= 20; page++) {
      const response = await request(
        `${path}${separator}${pageSizeKey}=50&page=${page}`,
      );
      const batch = schema.array().parse(await response.json());
      yield batch;
      if (
        !batch.length ||
        (!response.headers.get("x-next-page") &&
          !parseNextLink(response.headers.get("link")) &&
          batch.length < 50)
      )
        return;
    }
    throw new Error("Too many results. Check the Git host.");
  }
  return { request, read, pages };
}
