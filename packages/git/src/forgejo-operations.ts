import { commitShaSchema } from "@concord/contracts";
import { z } from "zod";
import { GitForgePreflightError } from "./forge.js";
import {
  action as actionSummary,
  check,
  comment,
  issue,
  projectApi,
  pull,
  repositoryLocation,
  review,
  runJob as jobSummary,
  workflow as workflowSummary,
  type CommentTarget,
  type GitForgeOperations,
} from "./operations.js";
export function forgejoOperations(
  base: string,
  repository: string,
  token: string,
  fetchImplementation = fetch,
): GitForgeOperations {
  const { host, repo, web } = repositoryLocation(base, repository);
  const api = projectApi(
    `${host}/api/v1/repos/${repo}`,
    { authorization: `token ${token}` },
    "limit",
    fetchImplementation,
  );
  const { request, read, pages } = api;
  const runJob = (runId: number) =>
    jobSummary.extend({ run_id: z.literal(runId) });
  return {
    ...issueAndReviewOperations(api, "limit"),
    actionsUrl: `${web}/actions`,
    pullRequestsUrl: `${web}/pulls`,
    retryScope: "run",
    async features() {
      const info = z
        .object({
          has_issues: z.boolean().optional(),
          has_pull_requests: z.boolean().optional(),
          has_actions: z.boolean().optional(),
        })
        .parse(await read(""));
      return {
        issues: info.has_issues !== false,
        pullRequests: info.has_pull_requests !== false,
        ci: info.has_actions !== false,
      };
    },
    async listRuns(headRevision, page) {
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
    },
    async listJobs(runId, page) {
      return runJob(runId)
        .array()
        .parse(await read(`actions/runs/${runId}/jobs?limit=30&page=${page}`));
    },
    async getRun(runId, includeAttempt) {
      const run = workflowSummary
        .extend({ id: z.literal(runId) })
        .parse(await read(`actions/runs/${runId}`));
      if (!includeAttempt || run.run_attempt) return run;
      let attempt: number | undefined;
      for await (const batch of pages(
        `actions/runs/${runId}/jobs`,
        runJob(runId),
      )) {
        for (const job of batch) {
          if (!job.attempt || (attempt && job.attempt !== attempt)) return run;
          attempt = job.attempt;
        }
      }
      return attempt ? { ...run, run_attempt: attempt } : run;
    },
    async retry(runId) {
      await request(`actions/runs/${runId}/rerun`, "POST");
    },
    async job(jobId) {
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
      if (!metadata) throw new Error("Missing job metadata");

      let sha = metadata.head_sha ?? metadata.commit_sha;
      if (!sha && metadata.run_id) {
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

      return { url: metadata.html_url, sha };
    },
    log: (jobId) => request(`actions/jobs/${jobId}/logs`),
    async checks(sha) {
      const statusSchema = z.object({
        sha: commitShaSchema,
        statuses: check.array().nullable(),
        total_count: z.int(),
      });
      const statusPath = `commits/${sha}/status?limit=50`;
      const response = await read(statusPath);
      const emptyStatus = z.object({
        sha: z.literal(""),
        state: z.literal(""),
        total_count: z.literal(0),
        statuses: z.null(),
      });
      if (emptyStatus.safeParse(response).success)
        return { statuses: [], partial: false };
      const status = statusSchema.parse(response);
      if (status.sha !== sha) throw new Error("Stale check response");
      const statuses = status.statuses ?? [];
      for (
        let page = 2;
        statuses.length < status.total_count && page <= 20 && statuses.length;
        page++
      ) {
        const next = statusSchema.parse(
          await read(`${statusPath}&page=${page}`),
        );
        if (next.sha !== sha || next.total_count !== status.total_count)
          throw new Error("Stale check response");
        if (!next.statuses?.length) break;
        statuses.push(...next.statuses);
      }
      const partial = status.total_count > statuses.length;
      for (const item of statuses) {
        if (item.target_url?.startsWith("/"))
          item.target_url = new URL(host).origin + item.target_url;
      }
      return { statuses, partial };
    },
    async listIssues({ q, state, page }) {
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
    },
    issues: () => pages("issues?type=issues&state=all", issue),
  };
}

export function issueAndReviewOperations(
  { request, read, pages }: ReturnType<typeof projectApi>,
  pageSizeKey: "limit" | "per_page",
): Pick<
  GitForgeOperations,
  | "getPull"
  | "reviews"
  | "getIssue"
  | "createIssue"
  | "comments"
  | "allComments"
  | "comment"
> {
  async function commentPath(number: number, target: CommentTarget) {
    const item = issue.parse(await read(`issues/${number}`));
    if (
      item.number !== number ||
      !!item.pull_request !== (target === "pull_request")
    )
      throw new GitForgePreflightError(
        "The comment target does not match the issue or pull request.",
      );
    return `issues/${number}/comments`;
  }
  return {
    async getPull(number) {
      const response = await request(`pulls/${number}`);
      const row: unknown = await response.json();
      const base = z
        .object({ base: z.object({ sha: commitShaSchema }) })
        .safeParse(row).data;
      return {
        value: pull.parse(row),
        ...(base ? { diffBaseSha: base.base.sha } : {}),
        etag: response.headers.get("etag"),
      };
    },
    async *reviews(number) {
      for await (const items of pages(`pulls/${number}/reviews`, review))
        yield { items };
    },
    async getIssue(number) {
      const response = await request(`issues/${number}`);
      return {
        value: issue.parse(await response.json()),
        etag: response.headers.get("etag"),
      };
    },
    async createIssue(title, body) {
      return issue.parse(
        await (await request("issues", "POST", { title, body })).json(),
      );
    },
    async comments(number, _target, page) {
      return comment
        .array()
        .parse(
          await read(
            `issues/${number}/comments?${pageSizeKey}=30&page=${page}`,
          ),
        );
    },
    async *allComments(number, target) {
      yield* pages(await commentPath(number, target), comment);
    },
    async comment(number, target, body) {
      const path = await commentPath(number, target).catch((error) => {
        if (error instanceof GitForgePreflightError) throw error;
        throw new GitForgePreflightError(
          "Could not verify the comment target.",
        );
      });
      return comment
        .pick({ id: true, html_url: true })
        .parse(await (await request(path, "POST", { body })).json());
    },
  };
}
