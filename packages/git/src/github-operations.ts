import { commitShaSchema } from "@concord/contracts";
import { z } from "zod";
import { GitForgeRequestError } from "./forge.js";
import { issueAndReviewOperations } from "./forgejo-operations.js";
import {
  check,
  issue,
  projectApi,
  repositoryLocation,
  runJob,
  workflow,
  type ForgeCheck,
  type GitForgeOperations,
} from "./operations.js";

export function gitHubApi(base: string, token: string) {
  const url = new URL(base);
  if (
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    !["https:", "http:"].includes(url.protocol)
  )
    throw new Error("Invalid GitHub host");
  const host = url.href.replace(/\/+$/, "");
  const root =
    host === "https://github.com" ? "https://api.github.com" : `${host}/api/v3`;
  return {
    root,
    headers: {
      authorization: `Bearer ${token}`,
      accept: "application/vnd.github+json",
    },
  };
}

const combined = z.object({
  sha: commitShaSchema,
  total_count: z.int().nonnegative(),
  statuses: check
    .omit({ status: true })
    .extend({ state: check.shape.status })
    .array(),
});
const runs = z.object({
  total_count: z.int().nonnegative(),
  check_runs: z
    .object({
      name: z.string(),
      head_sha: commitShaSchema,
      status: z.string(),
      conclusion: z.string().nullable(),
      html_url: z.string().nullish(),
    })
    .array(),
});

function conclusion(value: string | null): ForgeCheck["status"] {
  switch (value) {
    case "success":
    case "skipped":
    case "neutral":
      return "success";
    case "failure":
      return "failure";
    case "cancelled":
    case "timed_out":
    case "action_required":
    case "startup_failure":
      return "error";
    default:
      return "unknown";
  }
}

export function gitHubOperations(
  base: string,
  repository: string,
  token: string,
  fetchImplementation = fetch,
): GitForgeOperations {
  const { web, repo } = repositoryLocation(base, repository);
  const { root, headers } = gitHubApi(base, token);
  const api = `${root}/repos/${repo}`;
  const project = projectApi(api, headers, "per_page", fetchImplementation);
  const { request, read, pages } = project;
  return {
    ...issueAndReviewOperations(project, "per_page"),
    actionsUrl: `${web}/actions`,
    pullRequestsUrl: `${web}/pulls`,
    retryScope: "run",
    async features() {
      const info = z.object({ has_issues: z.boolean() }).parse(await read(""));
      const ci = await request("actions/runs?per_page=1")
        .then(() => true)
        .catch((error) => {
          if (
            error instanceof GitForgeRequestError &&
            [403, 404].includes(error.status)
          )
            return false;
          throw error;
        });
      return { issues: info.has_issues, pullRequests: true, ci };
    },
    async listRuns(sha, page) {
      const run = workflow.extend({
        head_sha: commitShaSchema,
        display_title: z.string(),
        conclusion: z.string().nullish(),
      });
      const data = z
        .object({ workflow_runs: run.array() })
        .parse(
          await read(`actions/runs?head_sha=${sha}&per_page=30&page=${page}`),
        );
      return data.workflow_runs
        .filter((r) => r.head_sha === sha)
        .map(({ head_sha, display_title, conclusion, ...r }) => ({
          ...r,
          status: conclusion ?? r.status,
          commit_sha: head_sha,
          title: display_title,
        }));
    },
    async listJobs(runId, page) {
      const job = runJob.extend({
        run_id: z.literal(runId),
        conclusion: z.string().nullish(),
      });
      return z
        .object({ jobs: job.array() })
        .parse(
          await read(`actions/runs/${runId}/jobs?per_page=30&page=${page}`),
        )
        .jobs.map(({ conclusion, ...j }) => ({
          ...j,
          status: conclusion ?? j.status,
        }));
    },
    async getRun(runId) {
      return workflow
        .extend({ id: z.literal(runId) })
        .parse(await read(`actions/runs/${runId}`));
    },
    async retry(runId) {
      await request(`actions/runs/${runId}/rerun`, "POST");
    },
    async job(jobId) {
      const item = z
        .object({
          id: z.literal(jobId),
          html_url: z.string(),
          head_sha: commitShaSchema,
        })
        .parse(await read(`actions/jobs/${jobId}`));
      return { url: item.html_url, sha: item.head_sha };
    },
    async log(jobId) {
      const signal = AbortSignal.timeout(15000);
      const response = await fetchImplementation(
        `${api}/actions/jobs/${jobId}/logs`,
        { headers, redirect: "manual", signal },
      );
      if (response.ok) return response;
      const location = response.headers.get("location");
      if (response.status !== 302 || !location)
        throw new GitForgeRequestError(response.status);
      const url = new URL(location);
      if (
        url.protocol !== "https:" ||
        url.username ||
        url.password ||
        !(
          url.origin === new URL(api).origin ||
          url.hostname.endsWith(".actions.githubusercontent.com") ||
          url.hostname.endsWith(".blob.core.windows.net")
        )
      )
        throw new Error("Invalid GitHub log location");
      const log = await fetchImplementation(url, { redirect: "error", signal });
      if (!log.ok) throw new GitForgeRequestError(log.status);
      return log;
    },
    async checks(sha) {
      const [legacy, checks] = await Promise.all([
        read(`commits/${sha}/status?per_page=100`).then((data) =>
          combined.parse(data),
        ),
        read(`commits/${sha}/check-runs?per_page=100`).then((data) =>
          runs.parse(data),
        ),
      ]);
      if (
        legacy.sha !== sha ||
        checks.check_runs.some((r) => r.head_sha !== sha)
      )
        throw new Error("Stale check response");
      const statuses: ForgeCheck[] = legacy.statuses.map(
        ({ state, ...row }) => ({ ...row, status: state }),
      );
      for (const row of checks.check_runs)
        statuses.push({
          context: row.name,
          status:
            row.status === "completed" ? conclusion(row.conclusion) : "pending",
          target_url: row.html_url,
        });
      return {
        statuses,
        partial:
          legacy.total_count !== legacy.statuses.length ||
          checks.total_count !== checks.check_runs.length,
      };
    },
    async listIssues({ q, state = "open", page = 1 }) {
      const search = projectApi(root, headers, "per_page", fetchImplementation);
      const terms = [`repo:${repository}`, "is:issue"];
      if (state !== "all") terms.push(`is:${state}`);
      if (q) terms.push(`"${q.replaceAll('"', " ")}"`);
      const query = new URLSearchParams({
        q: terms.join(" "),
        per_page: "20",
        page: String(page),
      });
      const items = z
        .object({
          items: issue.extend({ repository_url: z.literal(api) }).array(),
        })
        .parse(await search.read(`search/issues?${query}`)).items;
      return items.filter((item) => !item.pull_request);
    },
    async *issues() {
      for await (const batch of pages("issues?state=all", issue))
        yield batch.filter((item) => !item.pull_request);
    },
  };
}
