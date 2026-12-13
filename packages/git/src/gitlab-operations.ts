import { commitShaSchema } from "@concord/contracts";
import { z } from "zod";
import { GitForgePreflightError, GitForgeRequestError } from "./forge.js";
import {
  projectApi,
  repositoryLocation,
  type CommentTarget,
  type GitForgeOperations,
  type ForgeCheck,
} from "./operations.js";

const resource = z.object({
  iid: z.int().positive(),
  title: z.string(),
  description: z.string().nullish(),
  state: z.string(),
  web_url: z.string(),
  updated_at: z.string(),
});
function summary(row: z.infer<typeof resource>) {
  return {
    number: row.iid,
    title: row.title,
    body: row.description,
    state:
      row.state === "opened"
        ? "open"
        : row.state === "merged"
          ? "closed"
          : row.state,
    html_url: row.web_url,
    updated_at: row.updated_at,
  };
}
const issue = resource.transform(summary);
const source = z.object({
  source_project_id: z.int().positive(),
  source_branch: z.string().min(1),
});
const branch = z.object({
  name: z.string(),
  commit: z.object({ id: commitShaSchema }),
});
const mergeRequest = resource
  .extend({ sha: commitShaSchema, has_conflicts: z.boolean().optional() })
  .transform((row) => ({
    ...summary(row),
    merged: row.state === "merged",
    mergeable: row.has_conflicts === undefined ? undefined : !row.has_conflicts,
    head: { sha: row.sha },
  }));
const author = z.object({ username: z.string() });
const note = z.object({
  id: z.int().positive(),
  body: z.string(),
  created_at: z.string(),
});
const pipeline = z
  .object({
    id: z.int().positive(),
    status: z.string(),
    web_url: z.string(),
    sha: commitShaSchema,
    name: z.string().nullish(),
    ref: z.string().nullish(),
  })
  .transform((row) => ({
    id: row.id,
    status: row.status,
    html_url: row.web_url,
    commit_sha: row.sha,
    title: row.name || row.ref || `Run ${row.id}`,
  }));
const job = z.object({
  id: z.int().positive(),
  status: z.string(),
  web_url: z.string(),
  name: z.string(),
  pipeline: z.object({ id: z.int().positive() }),
  commit: z.object({ id: commitShaSchema }),
});
const status = z.object({
  id: z.int().positive().optional(),
  sha: commitShaSchema,
  name: z.string(),
  status: z.string(),
  allow_failure: z.boolean().optional(),
  target_url: z.string().nullish(),
  description: z.string().nullish(),
});
function checkStatus(row: z.infer<typeof status>): ForgeCheck["status"] {
  switch (row.status) {
    case "failed":
      return row.allow_failure ? "warning" : "failure";
    case "canceled":
      return "error";
    case "skipped":
      return "warning";
    case "success":
      return "success";
    case "created":
    case "running":
    case "preparing":
    case "scheduled":
    case "pending":
    case "waiting_for_resource":
      return "pending";
    default:
      return "unknown";
  }
}
const access = z.string().optional();
const project = z.object({
  issues_enabled: z.boolean().optional(),
  merge_requests_enabled: z.boolean().optional(),
  jobs_enabled: z.boolean().optional(),
  issues_access_level: access,
  merge_requests_access_level: access,
  builds_access_level: access,
});
export function gitLabOperations(
  base: string,
  repository: string,
  token: string,
  fetchImplementation = fetch,
): GitForgeOperations {
  const { host, name, web } = repositoryLocation(base, repository);
  const api = (projectId: string | number) =>
    projectApi(
      `${host}/api/v4/projects/${encodeURIComponent(projectId)}`,
      { "PRIVATE-TOKEN": token },
      "per_page",
      fetchImplementation,
    );
  const { request, read, pages } = api(name);
  const targetPath = (number: number, target: CommentTarget) =>
    `${target === "pull_request" ? "merge_requests" : "issues"}/${number}`;
  const notes = (number: number, target: CommentTarget) =>
    `${targetPath(number, target)}/notes`;
  const noteUrl = (number: number, target: CommentTarget, id: number) =>
    `${web}/-/${targetPath(number, target)}#note_${id}`;
  const getRun = async (id: number) => {
    const run = pipeline.parse(await read(`pipelines/${id}`));
    if (run.id !== id) throw new Error("Unexpected pipeline");
    return run;
  };
  const getJob = async (jobId: number) => {
    const row = job.parse(await read(`jobs/${jobId}`));
    if (row.id !== jobId) throw new Error("Unexpected job");
    return { url: row.web_url, sha: row.commit.id };
  };
  return {
    actionsUrl: `${web}/-/pipelines`,
    pullRequestsUrl: `${web}/-/merge_requests`,
    retryScope: "failed_or_canceled_jobs",
    async features() {
      const info = project.parse(await read(""));
      return {
        issues:
          info.issues_enabled !== false &&
          info.issues_access_level !== "disabled",
        pullRequests:
          info.merge_requests_enabled !== false &&
          info.merge_requests_access_level !== "disabled",
        ci:
          info.jobs_enabled !== false &&
          info.builds_access_level !== "disabled",
      };
    },
    async listRuns(sha, page) {
      return pipeline
        .array()
        .parse(await read(`pipelines?sha=${sha}&per_page=30&page=${page}`))
        .filter((run) => run.commit_sha === sha);
    },
    async listJobs(runId, page) {
      return job
        .array()
        .parse(await read(`pipelines/${runId}/jobs?per_page=30&page=${page}`))
        .map((row) => {
          if (row.pipeline.id !== runId) throw new Error("Unexpected pipeline");
          return {
            id: row.id,
            run_id: runId,
            name: row.name,
            status: row.status,
            html_url: row.web_url,
          };
        });
    },
    getRun,
    async retry(runId) {
      await request(`pipelines/${runId}/retry`, "POST");
    },
    job: getJob,
    log: (jobId) => request(`jobs/${jobId}/trace`),
    async getPull(number) {
      const row = await read(`merge_requests/${number}`);
      const value = mergeRequest.parse(row);
      if (value.number !== number) throw new Error("Unexpected merge request");
      if (value.state === "open") {
        const { source_project_id, source_branch } = source.parse(row);
        const head = branch.parse(
          await api(source_project_id).read(
            `repository/branches/${encodeURIComponent(source_branch)}`,
          ),
        );
        if (head.name !== source_branch) throw new Error("Unexpected branch");
        value.head.sha = head.commit.id;
      }
      const diff = z
        .object({
          diff_refs: z.object({
            base_sha: commitShaSchema,
            head_sha: z.literal(value.head.sha),
          }),
        })
        .safeParse(row).data;
      return diff ? { value, diffBaseSha: diff.diff_refs.base_sha } : { value };
    },
    async checks(sha) {
      const statuses: ForgeCheck[] = [];
      let remainingLookups = 20;
      for await (const batch of pages(
        `repository/commits/${sha}/statuses`,
        status,
      )) {
        for (const row of batch) {
          if (row.sha !== sha) throw new Error("Stale check response");
          const state = checkStatus(row);
          let link = row.target_url;
          if (
            !link &&
            row.id &&
            remainingLookups > 0 &&
            (state === "failure" || state === "error")
          ) {
            remainingLookups--;
            const result = await getJob(row.id).catch(() => null);
            if (result?.sha === sha) link = result.url;
          }
          statuses.push({
            context: row.name,
            status: state,
            target_url: link,
            description: row.description,
          });
        }
      }
      return { statuses, partial: false };
    },
    reviewsIncludeComments: true,
    async *reviews(number) {
      const path = targetPath(number, "pull_request");
      const approvals = await read(`${path}/approvals`).catch((error) => {
        if (
          error instanceof GitForgeRequestError &&
          [403, 404].includes(error.status)
        )
          return null;
        throw error;
      });
      if (approvals) {
        const { approved_by } = z
          .object({
            approved_by: z.array(
              z.object({ user: author.extend({ id: z.int() }) }),
            ),
          })
          .parse(approvals);
        yield {
          items: approved_by.map(({ user }) => ({
            id: user.id,
            state: "APPROVED",
            user: { login: user.username },
          })),
        };
      } else yield { items: [], partial: true };
      const reviewNote = note.extend({ system: z.boolean(), author });
      for await (const batch of pages(
        `${path}/notes?sort=asc&order_by=created_at`,
        reviewNote,
      )) {
        yield {
          items: batch
            .filter((row) => !row.system)
            .map((row) => ({
              id: row.id,
              state: "COMMENT",
              body: row.body,
              user: { login: row.author.username },
            })),
        };
      }
    },
    async listIssues({ q, state = "open", page = 1 }) {
      const query = new URLSearchParams({
        scope: "all",
        per_page: "20",
        page: String(page),
      });
      if (state !== "all")
        query.set("state", state === "open" ? "opened" : state);
      if (q) query.set("search", q);
      return issue.array().parse(await read(`issues?${query}`));
    },
    issues: () => pages("issues?scope=all", issue),
    async getIssue(number) {
      const value = issue.parse(await read(`issues/${number}`));
      if (value.number !== number) throw new Error("Unexpected issue");
      return { value };
    },
    async createIssue(title, body) {
      rejectQuickActions(body);
      return issue.parse(
        await (
          await request("issues", "POST", { title, description: body })
        ).json(),
      );
    },
    async comments(number, target, page) {
      return note
        .array()
        .parse(
          await read(
            `${notes(number, target)}?sort=asc&order_by=created_at&per_page=30&page=${page}`,
          ),
        );
    },
    allComments: (number, target) =>
      pages(
        notes(number, target),
        note.transform((row) => ({
          ...row,
          html_url: noteUrl(number, target, row.id),
        })),
      ),
    async comment(number, target, body) {
      rejectQuickActions(body);
      const { id } = note.parse(
        await (await request(notes(number, target), "POST", { body })).json(),
      );
      return {
        id,
        html_url: noteUrl(number, target, id),
      };
    },
  };
}

function rejectQuickActions(body: string) {
  if (/^\s*\/[a-z][\w-]*(?:\s|$)/im.test(body))
    throw new GitForgePreflightError(
      "Quick actions are not supported in issue text or comments.",
    );
}
