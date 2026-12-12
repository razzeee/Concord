import { createHash } from "node:crypto";
import {
  workbenchForgeRequests as requests,
  type createDatabase,
} from "@concord/database";
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import {
  codeReviewSourceQuerySchema,
  forgeReceiptSchema,
  type WorkbenchWatchTarget,
  commitShaSchema,
  repositoryFullNameSchema,
} from "@concord/contracts";

const pin = codeReviewSourceQuerySchema
  .strict()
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
const job = pin.extend({ jobId: z.int().positive() });
const checks = numbered.extend({ expectedHeadRevision: commitShaSchema });
const listIssues = pin.extend({
  q: z.string().max(200).optional(),
  state: z.enum(["open", "closed", "all"]).optional(),
  page: z.int().positive().optional(),
});
const createIssue = pin.extend({ title, body, requestId: z.uuid().optional() });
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
const runs = pin.extend({ headRevision: commitShaSchema });
const actionSummary = z.object({
  id: z.int().positive(),
  status: z.string(),
  html_url: z.string(),
});
const tools = [
  [
    "list_ci_runs",
    "List Forgejo Actions runs at an exact commit. Use list_ci_jobs for job IDs.",
    runs,
    true,
  ],
  [
    "list_ci_jobs",
    "Read Forgejo Actions job IDs, status and links for a workflow run.",
    workflowRunInput,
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
    "Read a Forgejo pull request and checks for its current head.",
    numbered,
    true,
  ],
  [
    "wait_for_pull_request",
    "Wait for a Forgejo pull request's checks to finish, its head to change or the request to close. Interrupt this turn to stop waiting.",
    checks.extend({ timeoutMs: z.int().min(1000).max(86400000).optional() }),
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
    "Rerun a Forgejo Actions workflow run when requested. Reuse requestId on retries.",
    workflowRunInput.extend({ requestId: z.uuid().optional() }),
    false,
  ],
  [
    "list_issues",
    "List or search Forgejo issues by text and state.",
    listIssues,
    true,
  ],
  ["get_issue", "Read a Forgejo issue and up to 30 comments.", numbered, true],
  [
    "create_issue",
    "Create a Forgejo issue when requested. Reuse requestId on retries.",
    createIssue,
    false,
  ],
  [
    "comment_on_issue",
    "Reply to a Forgejo issue or pull request when requested. Reuse requestId on retries.",
    numbered.extend({ body, requestId: z.uuid().optional() }),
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

export const forgeTools = tools.map(([name, description, schema, read]) => ({
  name,
  requestIdentity: "requestId" in schema.shape,
  description,
  inputSchema: z.toJSONSchema(schema, { io: "input" }),
  replay: read ? ("safe" as const) : ("unsafe" as const),
}));

export function forgeInput(name: string, args: Record<string, unknown>) {
  const tool = tools.find((t) => t[0] === name);
  if (!tool) return null;
  return tool[2].parse(args);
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
  const { requestId: id } = z.object({ requestId: z.uuid() }).parse(input);
  const digest = createHash("sha256")
    .update(JSON.stringify([name, input]))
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
  if (!result)
    return {
      requestId: id,
      unconfirmed: true,
      message: "Check Forgejo before submitting another request.",
    };
  const receipt = forgeReceiptSchema.parse(result);
  await db.update(requests).set({ receipt }).where(eq(requests.id, id));
  return { ...receipt, requestId: id };
}

function forgeBody(text: string, requestId: unknown) {
  return `${text}\n\n<!-- concord-request:${z.uuid().parse(requestId)} -->`;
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
  if (name === "list_ci_runs") {
    const { headRevision } = runs.parse(args);
    const { workflow_runs } = z
      .object({
        workflow_runs: actionSummary
          .extend({ commit_sha: commitShaSchema, title: z.string() })
          .array(),
      })
      .parse(await read(`actions/runs?head_sha=${headRevision}&limit=30`));
    return workflow_runs.filter((run) => run.commit_sha === headRevision);
  }
  if (name === "list_ci_jobs") {
    const { runId } = workflowRunInput.parse(args);
    return actionSummary
      .extend({ run_id: z.literal(runId), name: z.string() })
      .array()
      .parse(await read(`actions/runs/${runId}/jobs`));
  }
  if (name === "list_pull_request_reviews") {
    const { number } = numbered.parse(args);
    const reviews = reviewSchema
      .array()
      .parse(await read(`pulls/${number}/reviews?limit=50`));
    return {
      reviews,
      reviewDigest: createHash("sha256")
        .update(JSON.stringify(reviews))
        .digest("hex"),
      partial: reviews.length === 50,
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
      .array()
      .parse(await read(`issues?${query}`))
      .map(({ body, pull_request, ...summary }) => summary);
  }
  if (name === "create_issue") {
    const { title, body, requestId } = createIssue.parse(args);
    const content = forgeBody(body, requestId);
    if (reconcile) {
      const recent = issue
        .array()
        .parse(await read("issues?type=issues&state=all&limit=50"));
      return (
        recent.find((item) => item.title === title && item.body === content) ??
        null
      );
    }
    return issue.parse(
      await (await request("issues", "POST", { title, body: content })).json(),
    );
  }
  if (name === "rerun_ci") {
    const { runId } = workflowRunInput.strip().parse(args);
    if (reconcile) {
      const run = actionSummary
        .extend({ id: z.literal(runId) })
        .parse(await read(`actions/runs/${runId}`));
      if (!["waiting", "running", "queued"].includes(run.status)) return null;
      return { runId, requested: true };
    }
    await request(`actions/runs/${runId}/rerun`, "POST");
    return { runId, requested: true };
  }
  if (name === "get_ci_logs") {
    const { jobId } = job.parse(args);
    const path = `actions/jobs/${jobId}`;
    const metadata = await read(path)
      .then((data) =>
        actionSummary.extend({ id: z.literal(jobId) }).parse(data),
      )
      .catch(() => null);
    const jobUrl = metadata?.html_url ?? root + path;
    const response = await request(`${path}/logs`).catch(() => null);
    if (!response?.body)
      return {
        jobId,
        jobUrl,
        unavailable:
          "Forgejo did not return a job log. Check Actions access and log retention.",
      };
    const reader = response.body?.getReader();
    if (!reader) throw new Error("Log unavailable");
    const decoder = new TextDecoder();
    let text = "";
    try {
      while (text.length < 256000) {
        const { done, value } = await reader.read();
        if (done) break;
        text += decoder.decode(value, { stream: true });
      }
    } finally {
      await reader.cancel();
    }
    return {
      jobId,
      jobUrl,
      partial: text.length > 12000,
      excerpt: text
        .replaceAll(token, "[REDACTED]")
        .replace(
          /^.*(?:password|token|secret|authorization|private.key).*$/gim,
          "[REDACTED]",
        )
        .slice(-12000),
    };
  }
  const { number } = numbered.pick({ number: true }).strip().parse(args);
  if (name === "comment_on_issue") {
    const content = forgeBody(body.parse(args.body), args.requestId);
    if (reconcile) {
      const comments = z
        .array(
          z.object({
            id: z.int(),
            html_url: z.string().optional(),
            body: z.string(),
          }),
        )
        .parse(await read(`issues/${number}/comments?limit=50`));
      return comments.find((item) => item.body === content) ?? null;
    }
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
          .parse(await read(`${path}/comments?limit=30`)),
      };
    const { updatedAt, state } = editIssue.parse(args);
    if (current.updated_at !== updatedAt)
      return { conflict: true, issue: current };
    if (!strongEtag(response))
      return {
        unavailable:
          "Forgejo did not provide a strong revision tag. Edit the issue on Forgejo.",
        url: current.html_url,
      };
    return issue.parse(
      await (
        await request(path, "PATCH", { state }, response.headers.get("etag"))
      ).json(),
    );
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
  if (name === "update_pull_request") {
    const { title, body, expectedContentDigest } = editPull.parse(args);
    if (contentDigest !== expectedContentDigest)
      return { conflict: true, contentDigest, pullRequest: current };
    if (!strongEtag(response))
      return {
        unavailable:
          "Forgejo did not provide a strong revision tag. Edit the pull request on Forgejo.",
        url: current.html_url,
      };
    return pull.parse(
      await (
        await request(
          path,
          "PATCH",
          { title, body },
          response.headers.get("etag"),
        )
      ).json(),
    );
  }
  const status = z
    .object({
      sha: commitShaSchema,
      statuses: check.array().nullable(),
      total_count: z.int(),
    })
    .parse(await read(`commits/${sha}/status?limit=50`));
  if (status.sha !== sha) throw new Error("Stale check response");
  const statuses = status.statuses ?? [];
  const partial = status.total_count > statuses.length;
  const failed = statuses.some(checkFailed);
  if (name === "wait_for_pull_request") {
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

function strongEtag(response: Response) {
  return /^"[^"]+"$/.test(response.headers.get("etag") ?? "");
}

export async function inspectPullRequest(
  client: (
    name: string,
    input: Record<string, unknown>,
  ) => ReturnType<typeof callForge>,
  target: Extract<WorkbenchWatchTarget, { kind: "pull_request" }>,
) {
  const { connectionId, sourceGeneration, number } = target;
  const result = await client("wait_for_pull_request", target);
  if (!result) return "Status unavailable";
  if ("headChanged" in result) return "Head changed";
  if (!("checks" in result) || !result.checks) return "Status unavailable";
  const link = result.pullRequest.html_url;
  if (target.reviewDigest && result.state === "open") {
    const reviews = await client("list_pull_request_reviews", {
      connectionId,
      sourceGeneration,
      number,
    });
    if (
      reviews &&
      "reviewDigest" in reviews &&
      reviews.reviewDigest !== target.reviewDigest
    )
      return `Reviews changed: ${link}`;
    if (!result.checks.some(checkFailed)) return null;
  }
  if (result.waiting) return null;
  return result.state === "closed"
    ? `Closed: ${link}`
    : `Checks: ${result.checks.map((c) => `${c.status} ${c.target_url || link}`).join(", ")}`;
}
