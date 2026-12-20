import {
  forgeWriteRejected,
  pullMetadataChange,
  publishedReview,
  GitForgePreflightError,
  GitForgeRequestError,
  type GitForgeOperations,
  type ForgeCheck,
  type ForgeReview,
} from "@werkli/git";
import { createHash, randomUUID } from "node:crypto";
import { redactWorkbenchCredentials, readPage } from "./workbench-text.js";
import {
  workbenchForgeRequests as requests,
  type createDatabase,
  type PullRequestCursor,
} from "@werkli/database";
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import {
  codeReviewSourceQuerySchema,
  forgeReceiptSchema,
  workbenchWaitLimits,
  type WorkbenchWatchTarget,
  commitShaSchema,
} from "@werkli/contracts";

const forgeId = z.uuid().toLowerCase();
const pin = codeReviewSourceQuerySchema
  .strict()
  .extend({ connectionId: forgeId })
  .required({ connectionId: true, sourceGeneration: true });
const numbered = pin.extend({ number: z.int().positive() });
const body = z.string().trim().min(1).max(16000);
const title = z.string().trim().min(1).max(255);
const job = pin.extend({
  jobId: z.int().positive(),
  expectedHeadRevision: commitShaSchema,
});
const checks = numbered.extend({ expectedHeadRevision: commitShaSchema });
const metadataInput = checks.extend({ change: pullMetadataChange });
const reviewInput = checks.extend({ review: publishedReview });
const metadataPreview = metadataInput.extend({
  id: forgeId,
  url: z.string(),
  version: z.string(),
});
const reviewPreview = reviewInput.extend({
  id: forgeId,
  url: z.string(),
  version: z.string().nullable(),
});
const forgePreview = z.union([metadataPreview, reviewPreview]);
const confirmation = z.string().max(32768);
const applyMetadata = metadataInput.extend({ confirmation });
const publishReview = reviewInput.extend({ confirmation });
export const forgeConfirmationPrefix = "Confirm PR change: ";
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
const pageNumber = z.int().positive().optional();
const runs = pin.extend({ headRevision: commitShaSchema, page: pageNumber });
const jobs = workflowRunInput.extend({ page: pageNumber });
const issueDetails = numbered.extend({ page: pageNumber });
const rerunInput = workflowRunInput.extend({
  expectedAttempt: z.int().positive().optional(),
  requestId: forgeId.optional(),
});
const tools = [
  [
    "get_forge_capabilities",
    "Check which issue, pull request and CI operations this repository supports before editing or retrying.",
    pin,
    true,
  ],
  [
    "list_ci_runs",
    "List CI runs at an exact commit. Pages start at 1. Use list_ci_jobs for job IDs.",
    runs,
    true,
  ],
  [
    "list_ci_jobs",
    "Read CI job IDs, status and links for a workflow run. Pages start at 1.",
    jobs,
    true,
  ],
  [
    "list_pull_request_reviews",
    "Read review decisions, commit IDs and review messages for a pull request.",
    numbered,
    true,
  ],
  [
    "get_pull_request",
    "Read a pull request and its current checks, failures first.",
    numbered,
    true,
  ],
  [
    "wait_for_pull_request",
    "Wait for a pull request's checks to finish, its head to change or the request to close. Interrupt this turn to stop waiting.",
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
    "Read a bounded excerpt from a CI job log. Use the job ID, not a workflow run ID.",
    job,
    true,
  ],
  [
    "rerun_ci",
    "Rerun a CI run or its failed jobs when requested. Pass run_attempt or the common job attempt as expectedAttempt if available. Reuse requestId and expectedAttempt on retries.",
    rerunInput,
    false,
  ],
  [
    "list_forge_issues",
    "List or search external forge issues by text and state.",
    listIssues,
    true,
  ],
  [
    "get_forge_issue",
    "Read an external forge issue with 30 comments per page, starting at page 1.",
    issueDetails,
    true,
  ],
  [
    "create_forge_issue",
    "Create an external forge issue only when the user explicitly requests one. For internal tracking use a Werkli Story draft. Reuse requestId on retries.",
    createIssue,
    false,
  ],
  [
    "comment_on_forge_issue",
    "Reply to an external forge issue or pull request when requested. Set target to pull_request for pull requests; the default is issue. Reuse requestId on retries.",
    numbered.extend({
      target: z.enum(["issue", "pull_request"]).optional(),
      body,
      requestId: forgeId.optional(),
    }),
    false,
  ],
  [
    "set_forge_issue_state",
    "Close or reopen an external forge issue when requested. Pass its last observed updated_at.",
    editIssue,
    false,
  ],
  [
    "preview_pull_request_review",
    "Preview a public forge reply, line review, resolution, reopening or review submission. Show the exact confirmation for the participant to send alone in this thread, or share the manual link. An internal PR code-review finding never publishes a review or approves a merge.",
    reviewInput,
    false,
  ],
  [
    "publish_pull_request_review",
    "Publish one confirmed forge review action. Repeat the same call only to check an uncertain publication. Merge decisions stay in Delivery.",
    publishReview,
    false,
  ],
  [
    "preview_pull_request_metadata",
    "Preview one label, reviewer, draft or open state change. Ask the participant to send the exact confirmation as a standalone message in this thread, or share the manual link.",
    metadataInput,
    false,
  ],
  [
    "apply_pull_request_metadata",
    "Apply a preview after the participant sends its exact confirmation message. Repeat the same call only to reconcile an unconfirmed outcome.",
    applyMetadata,
    false,
  ],
  [
    "update_pull_request",
    "Update a pull request title and description. Pass contentDigest from get_pull_request as expectedContentDigest.",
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
type ForgeActor = { threadId: string; actorId: string };
type ForgeDatabase = ReturnType<typeof createDatabase>["db"];

function forgeDigest(message: string) {
  return createHash("sha256").update(message).digest("hex");
}

function readConfirmation(message: string) {
  if (!message.startsWith(forgeConfirmationPrefix)) return null;
  try {
    return forgePreview.parse(
      JSON.parse(message.slice(forgeConfirmationPrefix.length)),
    );
  } catch {
    return null;
  }
}

function forgeIdentity(actor: ForgeActor, id: string) {
  return and(
    eq(requests.id, id),
    eq(requests.threadId, actor.threadId),
    eq(requests.actorId, actor.actorId),
  );
}

export async function approveForgeChange(
  db: Pick<ForgeDatabase, "update">,
  actor: ForgeActor,
  message: string,
) {
  const preview = readConfirmation(message);
  if (!preview) return null;
  const digest = forgeDigest(message);
  const [approved] = await db
    .update(requests)
    .set({ digest: `approved:${digest}` })
    .where(
      and(
        forgeIdentity(actor, preview.id),
        eq(requests.digest, `preview:${digest}`),
      ),
    )
    .returning({ id: requests.id });
  return approved;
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
  if (
    name === "preview_pull_request_metadata" ||
    name === "preview_pull_request_review"
  ) {
    const result = await submit();
    const parsed = forgePreview.safeParse(result);
    if (!parsed.success) return result;
    const confirmation = forgeConfirmationPrefix + JSON.stringify(parsed.data);
    await db.insert(requests).values({
      ...context,
      id: parsed.data.id,
      digest: `preview:${forgeDigest(confirmation)}`,
    });
    return { ...parsed.data, confirmation };
  }
  if (
    name === "apply_pull_request_metadata" ||
    name === "publish_pull_request_review"
  ) {
    const schema =
      name === "apply_pull_request_metadata" ? applyMetadata : publishReview;
    const { confirmation, ...args } = schema.parse(input);
    const preview = readConfirmation(confirmation);
    const denied = new GitForgePreflightError(
      "Missing, changed or used confirmation. Request a new preview.",
    );
    if (
      !preview ||
      JSON.stringify(args) !==
        JSON.stringify(
          ("review" in preview ? reviewInput : metadataInput)
            .strip()
            .parse(preview),
        )
    )
      throw denied;
    const digest = forgeDigest(confirmation);
    const identity = forgeIdentity(context, preview.id);
    const pending = and(identity, eq(requests.digest, `pending:${digest}`));
    const claimed = await db.transaction(async (tx) => {
      const [row] = await tx
        .select({ digest: requests.digest })
        .from(requests)
        .where(identity)
        .for("update");
      if (row?.digest === `pending:${digest}`) return false;
      if (row?.digest !== `approved:${digest}`) throw denied;
      await tx
        .update(requests)
        .set({ digest: `pending:${digest}` })
        .where(identity);
      return true;
    });
    const result = await client(name, preview, !claimed).catch(() => null);
    if (!result)
      return {
        unconfirmed: true,
        url: preview.url,
        message:
          "Repeat this call to check the outcome. Do not start another change.",
      };
    await db
      .update(requests)
      .set({ digest: `used:${digest}` })
      .where(pending);
    return result;
  }
  if (forgeTools.find((tool) => tool.name === name)?.requestIdentity) {
    forgeInput(name, input);
    return submitForgeRequest(
      db,
      context.threadId,
      context.actorId,
      name,
      input,
      submit,
      () => client(name, input, true),
    );
  }
  if (name === "update_pull_request" || name === "set_forge_issue_state") {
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
  const operation =
    name === "create_forge_issue"
      ? "create_issue"
      : name === "comment_on_forge_issue"
        ? "comment_on_issue"
        : name;
  const digest = createHash("sha256")
    .update(JSON.stringify([operation, { ...input, requestId: id }]))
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
  const identity = and(eq(requests.id, id), eq(requests.digest, digest));
  const result = await (reservation ? submit : reconcile)().catch(
    async (error) => {
      if (reservation && forgeWriteRejected(error)) {
        await db.delete(requests).where(identity);
        throw error;
      }
      return null;
    },
  );
  if (!reservation && name === "rerun_ci" && result) {
    const { expectedAttempt } = rerunInput.strip().parse(input);
    const { run_attempt } = z
      .object({ run_attempt: z.int().positive().optional() })
      .parse(result);
    if (expectedAttempt && run_attempt && run_attempt > expectedAttempt)
      return {
        requestId: id,
        currentRun: result,
        attemptAdvanced: true,
        unconfirmed: true,
        message:
          "A newer attempt is running or finished. The Git host cannot identify which request started it. Do not retry.",
      };
  }
  if (!result || (!reservation && name === "rerun_ci"))
    return {
      requestId: id,
      unconfirmed: true,
      ...(result ? { currentRun: result } : {}),
      message:
        "The Git host did not confirm the action. Repeat the same call with this requestId to check it. Do not submit a new request.",
    };
  const receipt = forgeReceiptSchema.parse(result);
  await db.update(requests).set({ receipt }).where(identity);
  return { ...receipt, requestId: id };
}

function forgeBody(text: string, requestId: unknown) {
  return `${text}\n\n<!-- werkli-request:${forgeId.parse(requestId)} -->`;
}

export async function callForge(
  name: string,
  args: Record<string, unknown>,
  provider: GitForgeOperations,
  token: string,
  reconcile = false,
) {
  async function findWrite<T extends { body?: string | null | undefined }>(
    batches: AsyncIterable<T[]>,
    requestId: unknown,
  ) {
    const marker = forgeBody("", requestId).trim();
    const legacy = marker.replace("werkli-request:", "concord-request:");
    let match: T | null = null;
    for await (const batch of batches) {
      for (const item of batch) {
        const body = item.body?.trimEnd();
        if (!body?.endsWith(marker) && !body?.endsWith(legacy)) continue;
        if (match) return null;
        match = item;
      }
    }
    return match;
  }
  if (name === "get_forge_capabilities") {
    const features = await provider.features();
    return {
      ...features,
      orderedPullRequestLinks: features.pullRequests,
      pullRequestGuides: features.pullRequests,
      pullRequestsUrl: provider.pullRequestsUrl,
      pullRequestsUnavailable: features.pullRequests
        ? null
        : "Pull requests are disabled for this repository.",
      retryScope: features.ci ? provider.retryScope : null,
      conditionalIssueEdits: features.issues && !!provider.editIssue,
      conditionalPullRequestEdits: features.pullRequests && !!provider.editPull,
      pullRequestMetadata: features.pullRequests
        ? (provider.metadata?.fields ?? [])
        : [],
      pullRequestReviews: features.pullRequests
        ? (provider.publication?.actions ?? [])
        : [],
      ciUrl: provider.actionsUrl,
    };
  }
  if (name === "list_ci_runs") {
    const { headRevision, page = 1 } = runs.parse(args);
    return provider.listRuns(headRevision, page);
  }
  if (name === "list_ci_jobs") {
    const { runId, page = 1 } = jobs.parse(args);
    return provider.listJobs(runId, page);
  }
  if (name === "list_pull_request_reviews") {
    const { number } = numbered.parse(args);
    const digest = createHash("sha256");
    let reviews: ForgeReview[] = [];
    let total = 0;
    let partial = false;
    for await (const { items: batch, partial: incomplete } of provider.reviews(
      number,
    )) {
      if (incomplete) partial = true;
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
      partial: partial || shortened || total > reviews.length,
      reviews,
    };
  }
  if (name === "list_forge_issues") {
    const issues = await provider.listIssues(listIssues.parse(args));
    return issues.map(({ number, title, state, html_url, updated_at }) => ({
      number,
      title,
      state,
      html_url,
      updated_at,
    }));
  }
  if (name === "create_forge_issue") {
    const { title, body, requestId } = createIssue.parse(args);
    if (reconcile) return findWrite(provider.issues(), requestId);
    return provider.createIssue(title, forgeBody(body, requestId));
  }
  if (name === "rerun_ci") {
    const { runId, expectedAttempt } = rerunInput.parse(args);
    if (reconcile || expectedAttempt) {
      const current = await provider
        .getRun(runId, !!expectedAttempt)
        .catch(() => null);
      if (reconcile) return current;
      if (current?.run_attempt !== expectedAttempt)
        throw new GitForgePreflightError(
          "Workflow attempt changed or unavailable.",
        );
    }
    await provider.retry(runId);
    return { runId, requested: true };
  }
  if (name === "get_ci_logs") {
    const { jobId, expectedHeadRevision } = job.parse(args);
    const { actionsUrl } = provider;
    const metadata = await provider.job(jobId).catch(() => null);
    const jobUrl = metadata?.url ?? null;
    const sha = metadata?.sha;
    if (!sha)
      return {
        jobId,
        jobUrl,
        actionsUrl,
        unavailable: jobUrl
          ? "The Git host did not identify the job commit."
          : "The Git host did not return the job link or commit. Find the job on the CI page.",
      };
    if (sha !== expectedHeadRevision)
      return { jobId, jobUrl, actionsUrl, sha, stale: true };
    const response = await provider.log(jobId).catch(() => null);
    const unavailable = {
      sha,
      jobId,
      jobUrl,
      actionsUrl,
      unavailable: jobUrl
        ? "The Git host did not return a job log. Check CI access and log retention."
        : "The Git host did not return the job link or log. Find the job on the CI page.",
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
  const unavailable = (url: string) => ({
    unavailable:
      "The Git host cannot guarantee a conflict-free edit. Open the link to edit directly.",
    url,
  });
  if (name === "comment_on_forge_issue") {
    const target = args.target === "pull_request" ? "pull_request" : "issue";
    if (reconcile)
      return findWrite(provider.allComments(number, target), args.requestId);
    return provider.comment(
      number,
      target,
      forgeBody(body.parse(args.body), args.requestId),
    );
  }
  if (name === "get_forge_issue" || name === "set_forge_issue_state") {
    const { value: current, etag } = await provider.getIssue(number);
    if (current.pull_request) throw new Error("Use the pull request tools");
    if (name === "get_forge_issue")
      return {
        issue: current,
        comments: await provider.comments(
          number,
          "issue",
          issueDetails.parse(args).page ?? 1,
        ),
      };
    const { updatedAt, state } = editIssue.parse(args);
    if (current.updated_at !== updatedAt)
      return { conflict: true, issue: current };
    if (!provider.editIssue || !etag || !/^"[^"]+"$/.test(etag))
      return unavailable(current.html_url);
    return provider.editIssue(number, state, etag);
  }
  const { value: current, etag } = await provider.getPull(number);
  const sha = current.head.sha;
  if (
    name === "preview_pull_request_review" ||
    name === "publish_pull_request_review"
  ) {
    const input = reviewInput.strip().parse(args);
    const { review } = input;
    const url = current.html_url;
    const preview =
      name === "publish_pull_request_review" ? reviewPreview.parse(args) : null;
    const publication = provider.publication;
    const manual = {
      review,
      url,
      unavailable:
        "The Git host cannot verify this review when publishing. Open the link to publish it directly.",
    };
    if (current.number !== number || (preview && preview.url !== url))
      return { conflict: true, url };
    if (preview && reconcile)
      return (await publication?.published(number, preview.id))
        ? { reconciled: true, url, review }
        : null;
    if (
      current.merged ||
      current.state !== "open" ||
      sha !== input.expectedHeadRevision
    )
      return { conflict: true, sha, url };
    if (!publication?.actions.includes(review.action)) return manual;
    const commentVersion =
      "commentId" in review
        ? await publication.commentVersion(number, review.commentId)
        : null;
    const version = commentVersion ? forgeDigest(commentVersion) : null;
    if (preview && preview.version !== version) return { conflict: true, url };
    if ("commentId" in review && !version) return manual;
    if (!preview) return { ...input, id: randomUUID(), url, version };
    return conditionalWrite(url, { published: true, url, review }, () =>
      publication.publishIfCurrent({
        number,
        head: sha,
        commentVersion,
        review,
        requestId: preview.id,
      }),
    );
  }
  const contentDigest = createHash("sha256")
    .update(JSON.stringify([current.title, current.body, current.updated_at]))
    .digest("hex");
  if (
    name === "preview_pull_request_metadata" ||
    name === "apply_pull_request_metadata"
  ) {
    const input = metadataInput.strip().parse(args);
    const { change } = input;
    const value = current[change.field];
    const url = current.html_url;
    if (
      current.number !== number ||
      current.merged ||
      sha !== input.expectedHeadRevision
    )
      return { conflict: true, sha, url };
    if (
      !provider.metadata?.fields.includes(change.field) ||
      value === undefined ||
      !etag ||
      !/^"[^"]+"$/.test(etag)
    )
      return {
        change,
        url,
        unavailable:
          "The Git host cannot verify the head and metadata version when applying this change. Open the link to edit directly.",
      };
    const matches =
      "name" in change
        ? Array.isArray(value) &&
          value.includes(change.name) === (change.action === "add")
        : value === change.value;
    const version = forgeDigest(etag);
    if (name === "preview_pull_request_metadata")
      return matches
        ? { unchanged: true, url, change }
        : { ...input, id: randomUUID(), url, version };
    if (url !== args.url) return { conflict: true, url };
    if (reconcile) return matches ? { reconciled: true, url, change } : null;
    if (version !== args.version || matches) return { conflict: true, url };
    const metadata = provider.metadata;
    return conditionalWrite(url, { applied: true, url, change }, () =>
      metadata.changeIfCurrent(number, sha, etag, change),
    );
  }
  async function conditionalWrite<T>(
    url: string,
    success: T,
    write: () => Promise<void>,
  ) {
    try {
      await write();
    } catch (error) {
      if (
        error instanceof GitForgeRequestError &&
        [409, 412].includes(error.status)
      )
        return { conflict: true, url };
      if (forgeWriteRejected(error))
        return {
          unavailable:
            "The Git host rejected the change. Check your access on the host.",
          url,
        };
      throw error;
    }
    return success;
  }
  if (args.expectedHeadRevision && sha !== args.expectedHeadRevision)
    return { headChanged: true, sha };
  if (name === "verify_pull_request_head") return { sha };
  if (name === "update_pull_request") {
    const { title, body, expectedContentDigest } = editPull.parse(args);
    if (contentDigest !== expectedContentDigest)
      return { conflict: true, contentDigest, pullRequest: current };
    if (!provider.editPull || !etag || !/^"[^"]+"$/.test(etag))
      return unavailable(current.html_url);
    return provider.editPull(number, title, body, etag);
  }
  const { statuses, partial } = await provider.checks(sha);
  const failed = statuses.some(checkFailed);
  if (name === "get_pull_request" && failed)
    statuses.sort((a, b) => Number(checkFailed(b)) - Number(checkFailed(a)));
  if (name === "wait_for_pull_request" || name === "get_pull_request") {
    const { value: latest } = await provider.getPull(number);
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

function checkFailed(item: ForgeCheck) {
  return item.status === "failure" || item.status === "error";
}

export async function inspectLifecycle(
  provider: GitForgeOperations,
  number: number,
  previous?: PullRequestCursor,
) {
  const { value: pull } = await provider.getPull(number);
  const terminal = pull.merged
    ? "Merged"
    : pull.state === "closed"
      ? "Closed"
      : null;
  if (terminal && !previous) return `${terminal}: ${pull.html_url}`;
  const head = pull.head.sha;
  const reviews: Record<string, string> = {};
  const comments = new Set(previous?.comments);
  for await (const batch of provider.reviews(number)) {
    if (batch.partial) throw new Error("Review decisions are unavailable.");
    for (const review of batch.items) {
      if (provider.reviewsIncludeComments && review.state === "COMMENT")
        comments.add(review.id);
      else reviews[review.id] = review.dismissed ? "DISMISSED" : review.state;
    }
  }
  if (!provider.reviewsIncludeComments)
    for await (const batch of provider.allComments(number, "pull_request"))
      for (const comment of batch) comments.add(comment.id);
  const cursor: PullRequestCursor = {
    head,
    reviews,
    comments: [...comments],
    conflicts:
      pull.mergeable == null ? (previous?.conflicts ?? false) : !pull.mergeable,
    checks: null,
  };
  if (!terminal) {
    const { statuses, partial } = await provider.checks(head);
    if (statuses.some(checkFailed)) cursor.checks = "failed";
    else if (
      !partial &&
      statuses.length &&
      statuses.every((s) => s.status === "success" || s.status === "warning")
    )
      cursor.checks = "passed";
  }
  if (!previous) return { cursor, outcome: null };
  const changes: string[] = [];
  if (head !== previous.head)
    changes.push(`Head changed from ${previous.head} to ${head}`);
  if (cursor.conflicts && !previous.conflicts) changes.push("Merge conflicts");
  for (const id of cursor.comments.slice(previous.comments.length))
    changes.push(`New comment #${id}`);
  for (const [id, state] of Object.entries(reviews))
    if (previous.reviews[id] !== state) changes.push(`Review #${id}: ${state}`);
  for (const id of Object.keys(previous.reviews))
    if (!(id in reviews)) changes.push(`Review #${id} withdrawn`);
  if (terminal)
    return `${terminal}: ${pull.html_url} at ${head}${changes.length ? `. ${changes.join("; ")}` : ""}`;
  if (
    cursor.checks &&
    (head !== previous.head || cursor.checks !== previous.checks)
  )
    changes.push(`Checks ${cursor.checks}`);
  return {
    cursor,
    outcome: changes.length
      ? `${changes.join("; ")} at ${head}: ${pull.html_url}`
      : null,
  };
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
