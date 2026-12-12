import { createHash } from "node:crypto";
import { redactWorkbenchCredentials, readPage } from "./workbench-text.js";
import {
  workbenchForgeRequests as requests,
  type createDatabase,
} from "@concord/database";
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import {
  codeReviewSourceQuerySchema,
  forgeReceiptSchema,
  workbenchWaitLimits,
  type WorkbenchWatchTarget,
  commitShaSchema,
  repositoryFullNameSchema,
} from "@concord/contracts";

const forgeId = z.uuid().toLowerCase();
const pin = codeReviewSourceQuerySchema
  .strict()
  .extend({ connectionId: forgeId })
  .required({ connectionId: true, sourceGeneration: true });
const numbered = pin.extend({ number: z.int().positive() });
const body = z.string().trim().min(1).max(16000);
const title = z.string().trim().min(1).max(255);
const issue = z.object({
  number: z.int(),
  title: z.string(),
  body: z.string().nullish(),
  state: z.string(),
  html_url: z.string(),
  updated_at: z.string(),
  pull_request: z.unknown().optional(),
});
const check = z.object({
  context: z.string(),
  status: z
    .enum(["pending", "success", "error", "failure", "warning", "unknown"])
    .catch("unknown"),
  description: z.string().nullish(),
  target_url: z.string().nullish(),
});
const pull = issue.extend({
  head: z.object({ sha: commitShaSchema }),
  merged: z.boolean(),
});
const job = pin.extend({
  jobId: z.int().positive(),
  expectedHeadRevision: commitShaSchema,
});
const checks = numbered.extend({ expectedHeadRevision: commitShaSchema });
const listIssues = pin.extend({
  q: z.string().max(200).optional(),
  state: z.enum(["open", "closed", "all"]).optional(),
  page: z.int().positive().optional(),
});
const createIssue = pin.extend({ title, body, requestId: forgeId.optional() });
const editIssue = numbered.extend({
  state: z.enum(["open", "closed"]),
  updatedAt: z.string(),
});
const editPull = checks.extend({
  title,
  body,
  expectedContentDigest: z.string().regex(/^[a-f0-9]{64}$/),
});
const workflowRunInput = pin.extend({ runId: z.int().positive() });
const reviewSchema = z.object({
  id: z.int(),
  state: z.string(),
  body: z.string().nullish(),
  commit_id: z.string().nullish(),
  dismissed: z.boolean().optional(),
  stale: z.boolean().optional(),
  user: z.object({ login: z.string() }).nullish(),
});
const pageNumber = z.int().positive().optional();
const runs = pin.extend({ headRevision: commitShaSchema, page: pageNumber });
const jobs = workflowRunInput.extend({ page: pageNumber });
const issueDetails = numbered.extend({ page: pageNumber });
const actionSummary = z.object({
  id: z.int().positive(),
  status: z.string(),
  html_url: z.string(),
});
const workflowSummary = actionSummary.extend({
  run_attempt: z.int().positive().optional(),
});
const rerunInput = workflowRunInput.extend({
  expectedAttempt: z.int().positive().optional(),
  requestId: forgeId.optional(),
});
const tools = [
  [
    "list_ci_runs",
    "List Forgejo Actions runs at an exact commit. Pages start at 1. Use list_ci_jobs for job IDs.",
    runs,
    true,
  ],
  [
    "list_ci_jobs",
    "Read Forgejo Actions job IDs, status and links for a workflow run. Pages start at 1.",
    jobs,
    true,
  ],
  [
    "list_pull_request_reviews",
    "Read Forgejo review decisions, commit IDs and review messages for a pull request.",
    numbered,
    true,
  ],
  [
    "get_pull_request",
    "Read a Forgejo pull request and its current checks, failures first.",
    numbered,
    true,
  ],
  [
    "wait_for_pull_request",
    "Wait for a Forgejo pull request's checks to finish, its head to change or the request to close. Interrupt this turn to stop waiting.",
    checks.extend({
      timeoutMs: z
        .int()
        .min(1000)
        .max(workbenchWaitLimits.pullRequest)
        .optional(),
    }),
    true,
  ],
  [
    "get_ci_logs",
    "Read a bounded excerpt from a Forgejo Actions job log. Use the job ID, not a workflow run ID.",
    job,
    true,
  ],
  [
    "rerun_ci",
    "Rerun a Forgejo Actions workflow when requested. Pass run_attempt as expectedAttempt if available. Reuse requestId and expectedAttempt on retries.",
    rerunInput,
    false,
  ],
  [
    "list_issues",
    "List or search Forgejo issues by text and state.",
    listIssues,
    true,
  ],
  [
    "get_issue",
    "Read a Forgejo issue with 30 comments per page, starting at page 1.",
    issueDetails,
    true,
  ],
  [
    "create_issue",
    "Create a Forgejo issue when requested. Reuse requestId on retries.",
    createIssue,
    false,
  ],
  [
    "comment_on_issue",
    "Reply to a Forgejo issue or pull request when requested. Reuse requestId on retries.",
    numbered.extend({ body, requestId: forgeId.optional() }),
    false,
  ],
  [
    "set_issue_state",
    "Close or reopen a Forgejo issue at its last observed updated_at.",
    editIssue,
    false,
  ],
  [
    "update_pull_request",
    "Update a Forgejo pull request title and description. Pass contentDigest from get_pull_request as expectedContentDigest.",
    editPull,
    false,
  ],
] as const;

const pagedTools = tools.map(([name, description, schema, read]) => {
  if (read && name !== "wait_for_pull_request")
    return [
      name,
      `${description} Continue with resultDigest and nextTextOffset as textOffset.`,
      schema.extend(readPage),
      read,
    ] as const;
  return [name, description, schema, read] as const;
});
export const forgeTools = pagedTools.map(
  ([name, description, schema, read]) => ({
    name,
    requestIdentity: "requestId" in schema.shape,
    description,
    inputSchema: z.toJSONSchema(schema, { io: "input" }),
    replay: read ? ("safe" as const) : ("unsafe" as const),
  }),
);

export function forgeInput(name: string, args: Record<string, unknown>) {
  const tool = pagedTools.find((t) => t[0] === name);
  if (!tool) return null;
  const parsed = tool[2].parse(args);
  const { textOffset, resultDigest, ...input } = {
    textOffset: undefined,
    resultDigest: undefined,
    ...parsed,
  };
  return {
    input,
    resultDigest,
    textOffset: "textOffset" in tool[2].shape ? (textOffset ?? 0) : null,
  };
}
export async function executeForgeTool(
  db: ReturnType<typeof createDatabase>["db"],
  context: { threadId: string; actorId: string },
  name: string,
  input: Record<string, unknown>,
  client: (
    name: string,
    input: Record<string, unknown>,
    reconcile?: boolean,
  ) => Promise<unknown>,
) {
  const submit = () => client(name, input);
  if (forgeTools.find((tool) => tool.name === name)?.requestIdentity)
    return submitForgeRequest(
      db,
      context.threadId,
      context.actorId,
      name,
      input,
      submit,
      () => client(name, input, true),
    );
  if (name === "update_pull_request" || name === "set_issue_state") {
    const { connectionId, number } = numbered.strip().parse(input);
    return db.transaction(async (tx) => {
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtextextended(${`forge-edit:${connectionId}:${number}`},0))`,
      );
      return submit();
    });
  }
  return submit();
}

export async function submitForgeRequest(
  db: ReturnType<typeof createDatabase>["db"],
  threadId: string,
  actorId: string,
  name: string,
  input: object,
  submit: () => Promise<unknown>,
  reconcile: () => Promise<unknown>,
) {
  const { requestId: id } = z.object({ requestId: forgeId }).parse(input);
  const digest = createHash("sha256")
    .update(JSON.stringify([name, { ...input, requestId: id }]))
    .digest("hex");
  const [reservation] = await db
    .insert(requests)
    .values({ id, threadId, actorId, digest })
    .onConflictDoNothing()
    .returning();
  if (!reservation) {
    const [existing] = await db
      .select()
      .from(requests)
      .where(
        and(
          eq(requests.id, id),
          eq(requests.threadId, threadId),
          eq(requests.actorId, actorId),
          eq(requests.digest, digest),
        ),
      );
    if (!existing) throw new Error("Request ID conflict");
    if (existing.receipt) return { ...existing.receipt, requestId: id };
  }
  const result = reservation ? await submit() : await reconcile();
  if (!reservation && name === "rerun_ci" && result) {
    const { expectedAttempt } = rerunInput.strip().parse(input);
    const { run_attempt } = workflowSummary.partial().parse(result);
    if (expectedAttempt && run_attempt && run_attempt > expectedAttempt)
      return {
        requestId: id,
        currentRun: result,
        attemptAdvanced: true,
        unconfirmed: true,
        message:
          "A newer attempt is running or finished. Forgejo cannot identify which request started it. Do not retry.",
      };
  }
  if (!result || (!reservation && name === "rerun_ci"))
    return {
      requestId: id,
      unconfirmed: true,
      ...(result ? { currentRun: result } : {}),
      message: "Check Forgejo before submitting another request.",
    };
  const receipt = forgeReceiptSchema.parse(result);
  await db.update(requests).set({ receipt }).where(eq(requests.id, id));
  return { ...receipt, requestId: id };
}

function forgeBody(text: string, requestId: unknown) {
  return `${text}\n\n<!-- concord-request:${forgeId.parse(requestId)} -->`;
}

export async function callForge(
  name: string,
  args: Record<string, unknown>,
  base: string,
  repository: string,
  token: string,
  reconcile = false,
) {
  const url = new URL(base);
  if (
    url.username ||
    url.password ||
    !["https:", "http:"].includes(url.protocol)
  )
    throw new Error("Invalid Git host");
  const repo = repositoryFullNameSchema
    .parse(repository)
    .split("/")
    .map(encodeURIComponent)
    .join("/");
  const root = `${url.origin}${url.pathname.replace(/\/+$/, "")}/api/v1/repos/${repo}/`;
  async function request(
    path: string,
    method = "GET",
    payload?: object,
    etag?: string | null,
  ) {
    const response = await fetch(root + path, {
      method,
      redirect: "error",
      signal: AbortSignal.timeout(15000),
      headers: {
        authorization: `token ${token}`,
        ...(etag ? { "If-Match": etag } : {}),
        ...(payload ? { "content-type": "application/json" } : {}),
      },
      ...(payload ? { body: JSON.stringify(payload) } : {}),
    });
    if (!response.ok) throw new Error(`Forgejo returned ${response.status}`);
    return response;
  }
  const read = async (path: string) => (await request(path)).json();
  async function* pages<T>(path: string, schema: z.ZodType<T>) {
    const separator = path.includes("?") ? "&" : "?";
    for (let page = 1; page <= 20; page++) {
      const response = await request(
        `${path}${separator}limit=50&page=${page}`,
      );
      const batch = schema.array().parse(await response.json());
      yield batch;
      if (
        !batch.length ||
        (batch.length < 50 &&
          !response.headers.get("link")?.includes('rel="next"'))
      )
        return;
    }
    throw new Error("Too many results. Check Forgejo.");
  }
  async function findWrite<T extends { body?: string | null | undefined }>(
    path: string,
    schema: z.ZodType<T>,
    requestId: unknown,
  ) {
    const marker = forgeBody("", requestId).trim();
    let match: T | null = null;
    for await (const batch of pages(path, schema)) {
      for (const item of batch) {
        if (!item.body?.trimEnd().endsWith(marker)) continue;
        if (match) return null;
        match = item;
      }
    }
    return match;
  }
  async function edit(
    path: string,
    response: Response,
    url: string,
    changes: object,
    schema: typeof issue | typeof pull,
  ) {
    const tag = response.headers.get("etag");
    if (!tag || !/^"[^"]+"$/.test(tag))
      return {
        unavailable:
          "Forgejo did not provide a strong revision tag. Edit on Forgejo.",
        url,
      };
    const updated = await request(path, "PATCH", changes, tag);
    return schema.parse(await updated.json());
  }
  if (name === "list_ci_runs") {
    const { headRevision, page = 1 } = runs.parse(args);
    const { workflow_runs } = z
      .object({
        workflow_runs: workflowSummary
          .extend({ commit_sha: commitShaSchema, title: z.string() })
          .array(),
      })
      .parse(
        await read(
          `actions/runs?head_sha=${headRevision}&limit=30&page=${page}`,
        ),
      );
    return workflow_runs.filter((run) => run.commit_sha === headRevision);
  }
  if (name === "list_ci_jobs") {
    const { runId, page = 1 } = jobs.parse(args);
    return actionSummary
      .extend({ run_id: z.literal(runId), name: z.string() })
      .array()
      .parse(await read(`actions/runs/${runId}/jobs?limit=30&page=${page}`));
  }
  if (name === "list_pull_request_reviews") {
    const { number } = numbered.parse(args);
    const digest = createHash("sha256");
    let reviews: z.infer<typeof reviewSchema>[] = [];
    let total = 0;
    for await (const batch of pages(`pulls/${number}/reviews`, reviewSchema)) {
      for (const review of batch) digest.update(JSON.stringify(review));
      total += batch.length;
      reviews = reviews.concat(batch).slice(-50);
    }
    let remaining = 12000;
    let shortened = false;
    reviews = reviews
      .reverse()
      .filter((review) => {
        if (Buffer.byteLength(JSON.stringify(review.body ?? "")) > 2000) {
          review.body = null;
          shortened = true;
        }
        const size = Buffer.byteLength(JSON.stringify(review, null, 2)) + 64;
        if (size > remaining) return false;
        remaining -= size;
        return true;
      })
      .reverse();
    return {
      reviewDigest: digest.digest("hex"),
      partial: shortened || total > reviews.length,
      reviews,
    };
  }
  if (name === "list_issues") {
    const { q, state, page } = listIssues.parse(args);
    const query = new URLSearchParams({
      type: "issues",
      limit: "20",
      q: q ?? "",
      state: state ?? "open",
      page: String(page ?? 1),
    });
    return issue
      .omit({ body: true, pull_request: true })
      .array()
      .parse(await read(`issues?${query}`));
  }
  if (name === "create_issue") {
    const { title, body, requestId } = createIssue.parse(args);
    const content = forgeBody(body, requestId);
    if (reconcile)
      return findWrite("issues?type=issues&state=all", issue, requestId);
    return issue.parse(
      await (await request("issues", "POST", { title, body: content })).json(),
    );
  }
  if (name === "rerun_ci") {
    const { runId, expectedAttempt } = rerunInput.parse(args);
    if (reconcile || expectedAttempt) {
      const current = await read(`actions/runs/${runId}`)
        .then((data) =>
          workflowSummary.extend({ id: z.literal(runId) }).parse(data),
        )
        .catch(() => null);
      if (reconcile) return current;
      if (current?.run_attempt !== expectedAttempt)
        throw new Error("Workflow attempt changed or unavailable.");
    }
    await request(`actions/runs/${runId}/rerun`, "POST");
    return { runId, requested: true };
  }
  if (name === "get_ci_logs") {
    const { jobId, expectedHeadRevision } = job.parse(args);
    const path = `actions/jobs/${jobId}`;
    const metadata = await read(path)
      .then((data) =>
        actionSummary
          .extend({
            id: z.literal(jobId),
            run_id: z.int().positive().optional(),
            head_sha: commitShaSchema.optional(),
            commit_sha: commitShaSchema.optional(),
          })
          .parse(data),
      )
      .catch(() => null);
    const jobUrl = metadata?.html_url || null;
    const actionsUrl = `${url.origin}${url.pathname.replace(/\/+$/, "")}/${repo}/actions`;
    let sha = metadata?.head_sha ?? metadata?.commit_sha;
    if (!sha && metadata?.run_id) {
      const runId = metadata.run_id;
      sha = await read(`actions/runs/${runId}`)
        .then(
          (data) =>
            z
              .object({ id: z.literal(runId), commit_sha: commitShaSchema })
              .parse(data).commit_sha,
        )
        .catch(() => undefined);
    }
    if (!sha)
      return {
        jobId,
        jobUrl,
        actionsUrl,
        unavailable: jobUrl
          ? "Forgejo did not identify the job commit."
          : "Forgejo did not return the job link or commit. Find the job in Actions.",
      };
    if (sha !== expectedHeadRevision)
      return { jobId, jobUrl, actionsUrl, sha, stale: true };
    const response = await request(`${path}/logs`).catch(() => null);
    const unavailable = {
      sha,
      jobId,
      jobUrl,
      actionsUrl,
      unavailable: jobUrl
        ? "Forgejo did not return a job log. Check Actions access and log retention."
        : "Forgejo did not return the job link or log. Find the job in Actions.",
    };
    if (!response?.body) return unavailable;
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let text = "";
    try {
      while (text.length < 256000) {
        const { done, value } = await reader.read();
        if (done) break;
        text += decoder.decode(value, { stream: true });
      }
    } catch {
      return unavailable;
    } finally {
      await reader.cancel().catch(() => {});
    }
    if (!text) return unavailable;
    const sanitized = redactWorkbenchCredentials(text, "log").replaceAll(
      token,
      "[REDACTED]",
    );
    let excerpt = sanitized.slice(-12000);
    while (Buffer.byteLength(JSON.stringify(excerpt)) > 12000)
      excerpt = excerpt.slice(Math.ceil(excerpt.length / 4));
    return {
      jobId,
      jobUrl,
      actionsUrl,
      sha,
      stale: false,
      partial: text.length >= 256000 || excerpt.length < sanitized.length,
      excerpt,
    };
  }
  const { number } = numbered.pick({ number: true }).strip().parse(args);
  if (name === "comment_on_issue") {
    const content = forgeBody(body.parse(args.body), args.requestId);
    if (reconcile)
      return findWrite(
        `issues/${number}/comments`,
        z.object({
          id: z.int(),
          html_url: z.string().optional(),
          body: z.string(),
        }),
        args.requestId,
      );
    const comment = await request(`issues/${number}/comments`, "POST", {
      body: content,
    });
    return z
      .object({ id: z.int(), html_url: z.string().optional() })
      .parse(await comment.json());
  }
  if (name === "get_issue" || name === "set_issue_state") {
    const path = `issues/${number}`;
    const response = await request(path);
    const current = issue.parse(await response.json());
    if (current.pull_request) throw new Error("Use the pull request tools");
    if (name === "get_issue")
      return {
        issue: current,
        comments: z
          .array(
            z.object({ id: z.int(), body: z.string(), created_at: z.string() }),
          )
          .parse(
            await read(
              `${path}/comments?limit=30&page=${issueDetails.parse(args).page ?? 1}`,
            ),
          ),
      };
    const { updatedAt, state } = editIssue.parse(args);
    if (current.updated_at !== updatedAt)
      return { conflict: true, issue: current };
    return edit(path, response, current.html_url, { state }, issue);
  }
  const path = `pulls/${number}`;
  const response = await request(path);
  const current = pull.parse(await response.json());
  const sha = current.head.sha;
  const contentDigest = createHash("sha256")
    .update(JSON.stringify([current.title, current.body, current.updated_at]))
    .digest("hex");
  if (args.expectedHeadRevision && sha !== args.expectedHeadRevision)
    return { headChanged: true, sha };
  if (name === "verify_pull_request_head") return { sha };
  if (name === "update_pull_request") {
    const { title, body, expectedContentDigest } = editPull.parse(args);
    if (contentDigest !== expectedContentDigest)
      return { conflict: true, contentDigest, pullRequest: current };
    return edit(path, response, current.html_url, { title, body }, pull);
  }
  const statusSchema = z.object({
    sha: commitShaSchema,
    statuses: check.array().nullable(),
    total_count: z.int(),
  });
  const statusPath = `commits/${sha}/status?limit=50`;
  const status = statusSchema.parse(await read(statusPath));
  if (status.sha !== sha) throw new Error("Stale check response");
  const statuses = status.statuses ?? [];
  for (
    let page = 2;
    statuses.length < status.total_count && page <= 20 && statuses.length;
    page++
  ) {
    const next = statusSchema.parse(await read(`${statusPath}&page=${page}`));
    if (next.sha !== sha || next.total_count !== status.total_count)
      throw new Error("Stale check response");
    if (!next.statuses?.length) break;
    statuses.push(...next.statuses);
  }
  const partial = status.total_count > statuses.length;
  const failed = statuses.some(checkFailed);
  if (name === "get_pull_request" && failed)
    statuses.sort((a, b) => Number(checkFailed(b)) - Number(checkFailed(a)));
  if (name === "wait_for_pull_request" || name === "get_pull_request") {
    const latest = pull.parse(await read(path));
    if (latest.head.sha !== sha)
      return { headChanged: true, sha: latest.head.sha };
    if (latest.state !== current.state)
      return {
        state: latest.state,
        merged: latest.merged,
        checks: statuses,
        pullRequest: latest,
        sha,
        partial,
        waiting: false,
      };
  }
  return {
    sha,
    contentDigest,
    state: current.state,
    merged: current.merged,
    checks: statuses,
    partial,
    waiting:
      !failed &&
      current.state === "open" &&
      (partial ||
        !statuses.length ||
        statuses.some((s) => s.status === "pending" || s.status === "unknown")),
    pullRequest: current,
  };
}

function checkFailed(item: z.infer<typeof check>) {
  return item.status === "failure" || item.status === "error";
}

export async function inspectPullRequest(
  client: (
    name: string,
    input: Record<string, unknown>,
  ) => ReturnType<typeof callForge>,
  target: Extract<WorkbenchWatchTarget, { kind: "pull_request" }>,
) {
  const { connectionId, sourceGeneration, number } = target;
  const reviews = target.reviewDigest
    ? await client("list_pull_request_reviews", {
        connectionId,
        sourceGeneration,
        number,
      })
    : null;
  const result = await client("wait_for_pull_request", target);
  if (!result) return "Status unavailable";
  if ("headChanged" in result) return "Head changed";
  if (!("checks" in result) || !result.checks) return "Status unavailable";
  const link = result.pullRequest.html_url;
  if (result.state === "closed") return `Closed: ${link}`;
  const changed =
    target.reviewDigest &&
    reviews &&
    "reviewDigest" in reviews &&
    reviews.reviewDigest !== target.reviewDigest;
  const failed = result.checks.filter(checkFailed);
  if (!failed.length) {
    if (changed) return `Reviews changed: ${link}`;
    if (target.reviewDigest || result.waiting) return null;
  }
  const summary = (failed.length ? failed : result.checks)
    .slice(0, 20)
    .map(
      (c) =>
        `${c.status} ${c.target_url || `(${c.context}, job link unavailable; pull request: ${link})`}`,
    )
    .join(", ");
  return `${changed ? `Reviews changed: ${link}. ` : ""}Checks: ${summary}`;
}
