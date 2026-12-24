import type { KeyObject } from "node:crypto";
import { commitShaSchema, repositoryFullNameSchema } from "@werkli/contracts";
import { CompactSign } from "jose";
import { z } from "zod";
import {
  GitForgeError,
  GitForgePullRequestRejectedError,
  reviewReadiness,
  GitForgeRequestError,
  parseRetryAt,
  formatOperationMarker,
  hasOperationMarker,
  pullRequestBody,
  parseNextLink,
  rethrowForgeConnectionError,
  type GitForgeCreatePullRequestInput,
  type GitForgeProvider,
  type GitForgePullRequest,
  type GitForgePullRequestIdentity,
  type GitForgeWebhookAdapter,
} from "./forge.js";
import {
  DIFF_FILE_STATUS_MAP,
  normalizeForgejoBranchEvent,
  normalizeForgejoPushEvent,
  readBoundedDiff,
  verifyForgejoWebhook,
} from "./forgejo.js";
import { gitHubApi, gitHubOperations } from "./github-operations.js";

const id = z.int().positive();
const identity = z.object({ id });
const branch = z.object({
  ref: z.string().regex(/^\S+$/),
  sha: commitShaSchema,
  repo: identity.extend({ full_name: z.string().optional() }).nullish(),
});
const pull = identity.extend({
  number: id,
  html_url: z.httpUrl(),
  state: z.enum(["open", "closed"]),
  head: branch,
  base: branch,
  body: z.string().nullish(),
  merged: z.boolean().optional(),
  merged_at: z.iso.datetime({ offset: true }).nullish(),
  merge_commit_sha: commitShaSchema.nullish(),
  updated_at: z.iso.datetime({ offset: true }),
});
const detail = pull.extend({
  title: z.string(),
  created_at: z.iso.datetime({ offset: true }),
  draft: z.unknown().optional(),
});
function normalize(row: z.infer<typeof pull>): GitForgePullRequest {
  const merged = row.merged ?? !!row.merged_at;
  if (merged && (row.state !== "closed" || !row.merge_commit_sha))
    throw new Error("Invalid GitHub merge");
  return {
    id: row.id,
    number: row.number,
    url: row.html_url,
    state: row.state,
    head: { ref: row.head.ref, revision: row.head.sha },
    base: { ref: row.base.ref, revision: row.base.sha },
    merged,
    mergeRevision: merged ? (row.merge_commit_sha ?? null) : null,
  };
}
function pullDetail(row: z.infer<typeof detail>) {
  const pr = normalize(row);
  return {
    number: pr.number,
    readiness: reviewReadiness(row.draft),
    title: row.title,
    body: row.body ?? "",
    state: pr.state,
    merged: pr.merged,
    mergeRevision: pr.mergeRevision,
    headRef: pr.head.ref,
    headSha: pr.head.revision,
    ...(row.head.repo && { headRepositoryId: row.head.repo.id }),
    baseRef: pr.base.ref,
    baseSha: pr.base.revision,
    url: pr.url,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    ...(row.merged_at && { mergedAt: row.merged_at }),
  };
}
const pullAction = z.enum(["opened", "reopened", "synchronize", "closed"]);
const event = z.object({
  repository: identity,
  pull_request: pull,
  action: z.string(),
});
const reviewEvent = event.extend({
  action: z.literal("submitted"),
  review: z.object({
    state: z.enum(["approved", "changes_requested"]),
    user: z.object({ login: z.string().min(1) }),
    commit_id: commitShaSchema,
    submitted_at: z.iso.datetime({ offset: true }),
  }),
});
export const gitHubWebhookAdapter: GitForgeWebhookAdapter = {
  type: "github",
  extractHeaders(headers) {
    const read = (key: string) => {
      const value = headers[key];
      return typeof value === "string" ? value.trim() : "";
    };
    const deliveryId = read("x-github-delivery");
    const event = read("x-github-event");
    if (!deliveryId || deliveryId.length > 255 || !event || event.length > 255)
      return null;
    return { deliveryId, event, signature: read("x-hub-signature-256") };
  },
  verifySignature(body, signature, secret) {
    return (
      !!signature?.startsWith("sha256=") &&
      verifyForgejoWebhook(body, signature, secret)
    );
  },
  classifyEvent(name, payload) {
    if (name === "ping" || name === "push") return name;
    if (name !== "pull_request" && name !== "pull_request_review")
      return "unsupported";
    const parsed = event.safeParse(payload);
    if (
      parsed.success &&
      parsed.data.pull_request.head.repo?.id !== parsed.data.repository.id
    )
      return "unsupported";
    if (
      name === "pull_request" &&
      z.object({ action: pullAction }).safeParse(payload).success
    )
      return "pull_request";
    if (
      name === "pull_request_review" &&
      z
        .object({
          action: z.literal("submitted"),
          review: reviewEvent.shape.review.pick({ state: true }),
        })
        .safeParse(payload).success
    )
      return "pull_request_review";
    return "unsupported";
  },
  normalizePushEvent: normalizeForgejoPushEvent,
  normalizeBranchEvent: normalizeForgejoBranchEvent,
  supportsImplementationSource: (repositoryId, headRepositoryId) =>
    repositoryId === headRepositoryId,
  implementationEvent(name, payload) {
    if (name !== "pull_request") return null;
    const change = event.extend({ number: id }).safeParse(payload);
    if (
      !change.success ||
      !this.supportsImplementationSource(
        change.data.repository.id,
        change.data.pull_request.head.repo?.id,
      )
    )
      return null;
    if (
      ["ready_for_review", "converted_to_draft"].includes(change.data.action)
    ) {
      const normalized = this.normalizePullRequestEvent({
        ...change.data,
        action: "synchronize",
      });
      normalized.readinessChange =
        change.data.action === "ready_for_review" ? "ready" : "draft";
      return normalized;
    }
    return this.classifyEvent(name, payload) === "pull_request"
      ? this.normalizePullRequestEvent(payload)
      : null;
  },
  normalizePullRequestEvent(payload) {
    const data = event
      .extend({
        number: id,
        action: pullAction,
      })
      .parse(payload);
    const pr = normalize(data.pull_request);
    if (
      pr.number !== data.number ||
      (data.action === "closed") !== (pr.state === "closed")
    )
      throw new Error("Invalid GitHub pull request event");
    return {
      repositoryId: data.repository.id,
      action: data.action === "synchronize" ? "synchronized" : data.action,
      pullRequest: pr,
      sourceTimestamp: data.pull_request.updated_at,
    };
  },
  normalizePullRequestReviewEvent(payload, name) {
    const data = reviewEvent.parse(payload);
    const pr = normalize(data.pull_request);
    if (
      name !== "pull_request_review" ||
      pr.state !== "open" ||
      data.review.commit_id !== pr.head.revision
    )
      throw new Error("Invalid GitHub review");
    return {
      repositoryId: data.repository.id,
      reviewer: data.review.user.login,
      action: data.review.state === "approved" ? "approved" : "rejected",
      pullRequest: pr,
      sourceTimestamp: data.review.submitted_at,
    };
  },
};

const repository = identity.extend({
  visibility: z.string().optional(),
  private: z.boolean().optional(),
  full_name: repositoryFullNameSchema,
  clone_url: z.httpUrl(),
  default_branch: z.string(),
  permissions: z.object({
    pull: z.boolean().optional(),
    push: z.boolean(),
    admin: z.boolean(),
  }),
});
const ref = z.object({
  name: z.string(),
  commit: z.object({ sha: commitShaSchema }),
});
const file = z.object({
  filename: z.string(),
  previous_filename: z.string().optional(),
  status: z.string(),
  additions: z.int(),
  deletions: z.int(),
  patch: z.string().optional(),
});
function encodePath(path: string) {
  return path
    .split("/")
    .map((segment) => {
      if (!segment || segment === "." || segment === "..")
        throw new Error("Invalid GitHub path");
      return encodeURIComponent(segment);
    })
    .join("/");
}
function repo(name: string) {
  if (name.split("/").length !== 2)
    throw new Error("Invalid GitHub repository");
  return `repos/${encodePath(repositoryFullNameSchema.parse(name))}`;
}
function operationMarker(value: string) {
  if (!value || /[\r\n]|-->/.test(value))
    throw new Error("Invalid operation ID");
  return formatOperationMarker(value);
}

type GitHubInstallation = {
  appId: number;
  installationId: number;
  repositoryId: number;
  privateKey: KeyObject;
};

export async function gitHubAppRepository(
  installation: GitHubInstallation,
  fullName: string,
  operation: "preview" | "submit" | "recover",
  send = fetch,
) {
  const { appId, installationId, repositoryId, privateKey } = installation;
  const write = operation === "submit";
  const access = write ? "write" : "read";
  const path = repo(fullName);
  const now = Math.floor(Date.now() / 1000);
  const claims = { iat: now - 60, exp: now + 540, iss: appId };
  const jwt = await new CompactSign(Buffer.from(JSON.stringify(claims)))
    .setProtectedHeader({ alg: "RS256", typ: "JWT" })
    .sign(privateKey);
  async function read(route: string, credential: string, body?: object) {
    const { root, headers } = gitHubApi("https://github.com", credential);
    const response = await send(`${root}/${route}`, {
      headers: { ...headers, "content-type": "application/json" },
      ...(body && { method: "POST", body: JSON.stringify(body) }),
      redirect: "error",
      signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) throw new GitForgeRequestError(response.status);
    return response.json();
  }
  const { permissions } = z
    .object({
      id: z.literal(installationId),
      app_id: z.literal(appId),
      suspended_at: z.null(),
      permissions: z.record(z.string(), z.string()),
    })
    .parse(await read(`${path}/installation`, jwt));
  if (
    write &&
    (permissions.contents !== "write" || permissions.pull_requests !== "write")
  )
    throw new GitForgeError("git_forge_permission_denied");
  const { token } = z
    .object({
      token: z.string().min(1),
      repositories: z.tuple([
        identity.extend({
          id: z.literal(repositoryId),
          full_name: z.literal(fullName),
        }),
      ]),
      permissions: z.strictObject({
        contents: z.literal(access),
        metadata: z.literal("read").optional(),
        ...(operation !== "preview" && { pull_requests: z.literal(access) }),
      }),
    })
    .parse(
      await read(`app/installations/${installationId}/access_tokens`, jwt, {
        repository_ids: [repositoryId],
        permissions: {
          contents: access,
          ...(operation !== "preview" && { pull_requests: access }),
        },
      }),
    );
  return {
    token,
    permissions,
    branch: (name: string) =>
      read(`${path}/branches/${encodeURIComponent(name)}`, token),
  };
}

export async function gitHubAppReview(
  installation: GitHubInstallation,
  destination: {
    fullName: string;
    base: string;
    revision: string;
    head: string;
  },
  operation: "preview" | "submit" | "recover",
  send = fetch,
) {
  const { installationId, repositoryId } = installation;
  const { fullName, base, revision, head } = destination;
  if (head === base || !/^[a-zA-Z0-9_][a-zA-Z0-9_./-]*$/.test(head))
    throw new GitForgeError("git_forge_permission_denied");
  const {
    token,
    permissions,
    branch: readBranch,
  } = await gitHubAppRepository(installation, fullName, operation, send);
  const branch = ref
    .extend({ protected: z.boolean(), name: z.literal(base) })
    .parse(await readBranch(base));
  if (operation !== "recover" && branch.commit.sha !== revision)
    throw new GitForgeError("git_forge_unavailable");
  return {
    token,
    preview: {
      installationId,
      repositoryId,
      fullName,
      permissions,
      base,
      revision,
      protected: branch.protected,
      head,
    },
  };
}

export function createGitHubProvider(
  base: string,
  token: string,
  fetchImplementation = fetch,
): GitForgeProvider {
  const { root, headers } = gitHubApi(base, token);
  const operations = (name: string) =>
    gitHubOperations(base, name, token, fetchImplementation);
  async function request(
    path: string,
    method = "GET",
    body?: object,
    accept = headers.accept,
  ) {
    const response = await fetchImplementation(`${root}/${path}`, {
      method,
      headers: {
        ...headers,
        accept,
        ...(body && { "content-type": "application/json" }),
      },
      ...(body && { body: JSON.stringify(body) }),
      redirect: "error",
      signal: AbortSignal.timeout(15000),
    }).catch(rethrowForgeConnectionError);
    if (response.ok) return response;
    if (response.status === 401)
      throw new GitForgeError("git_forge_credential_revoked");
    if (
      response.status === 429 ||
      (response.status === 403 &&
        (response.headers.get("x-ratelimit-remaining") === "0" ||
          response.headers.has("retry-after")))
    ) {
      throw new GitForgeError(
        "git_forge_rate_limited",
        parseRetryAt(response.headers),
      );
    }
    if (response.status === 403)
      throw new GitForgeError("git_forge_permission_denied");
    throw new GitForgeRequestError(response.status);
  }
  async function read(path: string) {
    return (await request(path)).json();
  }
  async function optional(path: string) {
    try {
      return await read(path);
    } catch (error) {
      if (error instanceof GitForgeRequestError && error.status === 404)
        return null;
      throw error;
    }
  }
  async function* pages<T>(
    path: string,
    schema: z.ZodType<T>,
    limit = Infinity,
    firstPage = 1,
  ) {
    const separator = path.includes("?") ? "&" : "?";
    const size = Math.min(limit, 100);
    for (let page = firstPage; limit > 0; page++) {
      const response = await request(
        `${path}${separator}per_page=${size}&page=${page}`,
      );
      const rows = schema.array().parse(await response.json());
      yield* rows.slice(0, limit);
      limit -= rows.length;
      if (!rows.length || !parseNextLink(response.headers.get("link"))) return;
    }
  }
  async function refs(path: string) {
    const rows = [];
    for await (const row of pages(path, ref))
      rows.push({ name: row.name, revision: row.commit.sha });
    return rows;
  }
  async function remove(path: string) {
    try {
      await request(path, "DELETE");
    } catch (error) {
      if (!(error instanceof GitForgeRequestError && error.status === 404))
        throw error;
    }
  }
  async function findOperationPullRequest(input: GitForgePullRequestIdentity) {
    const marker = operationMarker(input.operationId);
    const query = new URLSearchParams({
      state: "all",
      head: `${input.fullName.split("/")[0]}:${input.head}`,
      base: input.base,
    });
    for await (const row of pages(
      `${repo(input.fullName)}/pulls?${query}`,
      pull,
    )) {
      if (
        row.head.ref === input.head &&
        row.base.ref === input.base &&
        row.head.repo?.full_name?.toLowerCase() ===
          input.fullName.toLowerCase() &&
        hasOperationMarker(row.body, marker)
      )
        return normalize(row);
    }
    return null;
  }
  async function createPull(
    name: string,
    input: GitForgeCreatePullRequestInput,
  ) {
    const response = await request(`${repo(name)}/pulls`, "POST", {
      title: input.title,
      body: pullRequestBody(input, operationMarker),
      head: input.head,
      base: input.base,
    });
    return response.json();
  }
  return {
    type: "github",
    async testConnection() {
      const user = identity
        .extend({ login: z.string().min(1) })
        .parse(await read("user"));
      return { id: user.id, username: user.login };
    },
    async listRepositories() {
      const items = [];
      for await (const row of pages("user/repos", repository)) {
        if (new URL(row.clone_url).origin !== new URL(base).origin)
          throw new GitForgeError("git_forge_unavailable");
        items.push({
          id: row.id,
          fullName: row.full_name,
          cloneUrl: row.clone_url,
          ...(row.visibility === "public" && row.private === false
            ? { public: true }
            : {}),
          defaultBranch: row.default_branch,
          permissions: row.permissions,
        });
      }
      return items;
    },
    async ensureWorkspaceRepository() {
      throw new GitForgeError(
        "git_forge_unavailable",
        undefined,
        "Automatic workspace repository provisioning is not supported for GitHub",
      );
    },
    async ensureRepositoryWebhook(input) {
      const path = `${repo(input.fullName)}/hooks`;
      const hook = identity.extend({
        config: z.object({ url: z.string().optional() }),
      });
      const config = {
        active: true,
        events: ["push", "pull_request", "pull_request_review"],
        config: {
          url: input.callbackUrl,
          content_type: "json",
          secret: input.secret,
          insecure_ssl: "0",
        },
      };
      for await (const item of pages(path, hook)) {
        if (item.config.url === input.callbackUrl)
          return identity.parse(
            await (await request(`${path}/${item.id}`, "PATCH", config)).json(),
          );
      }
      return identity.parse(
        await (await request(path, "POST", { name: "web", ...config })).json(),
      );
    },
    findOperationPullRequest,
    async requiresReview(name, branch) {
      return z
        .object({ name: z.literal(branch), protected: z.boolean() })
        .parse(
          await read(`${repo(name)}/branches/${encodeURIComponent(branch)}`),
        ).protected;
    },
    async ensurePullRequest(input) {
      const existing = await findOperationPullRequest(input);
      if (existing) return existing;
      await input.beforeCreate?.();
      try {
        return normalize(pull.parse(await createPull(input.fullName, input)));
      } catch (error) {
        if (
          error instanceof GitForgeRequestError &&
          [409, 422].includes(error.status)
        ) {
          const raced = await findOperationPullRequest(input);
          if (raced) return raced;
        }
        if (
          error instanceof GitForgeRequestError &&
          [400, 404, 409, 422].includes(error.status)
        )
          throw new GitForgePullRequestRejectedError();
        throw error;
      }
    },
    async listPullRequests(name, options) {
      const rows = [];
      for await (const row of pages(
        `${repo(name)}/pulls?state=${options?.state ?? "all"}`,
        detail,
        options?.limit ?? 30,
        options?.page,
      ))
        rows.push(pullDetail(row));
      return rows;
    },
    async getPullRequest(name, number) {
      const data = await optional(`${repo(name)}/pulls/${number}`);
      return data === null ? null : pullDetail(detail.parse(data));
    },
    async hasPullRequestApproval(name, number, reviewer) {
      let approvedAt = null;
      for await (const { items } of operations(name).reviews(number)) {
        for (const row of items) {
          if (
            row.user?.login !== reviewer ||
            row.state === "COMMENTED" ||
            row.state === "PENDING"
          )
            continue;
          approvedAt = row.state === "APPROVED" ? row.commit_id : null;
        }
      }
      if (!approvedAt) return false;
      const current = await this.getPullRequest(name, number);
      return current?.state === "open" && approvedAt === current.headSha;
    },
    async getPullRequestFiles(name, number, options) {
      const files = [];
      for await (const row of pages(
        `${repo(name)}/pulls/${number}/files`,
        file,
        options?.limit ?? 100,
      )) {
        files.push({
          path: row.filename,
          ...(row.previous_filename && { previousPath: row.previous_filename }),
          status: row.status,
          additions: row.additions,
          deletions: row.deletions,
          patch: row.patch ?? "",
          ...(row.patch === undefined && { patchOmitted: true }),
        });
      }
      return files;
    },
    async getPullRequestDiff(name, number, options) {
      const limit = options?.filesLimit ?? 100;
      const [diff, files] = await Promise.all([
        request(
          `${repo(name)}/pulls/${number}`,
          "GET",
          undefined,
          "application/vnd.github.diff",
        ).then((response) =>
          readBoundedDiff(response, options?.maxBytes ?? 1_000_000),
        ),
        this.getPullRequestFiles(name, number, { limit: limit + 1 }),
      ]);
      return {
        pullRequestNumber: number,
        diff: diff.diff,
        partial: diff.partial || files.length > limit,
        changedFiles: files
          .slice(0, limit)
          .map(({ path, status, additions, deletions }) => ({
            path,
            status: DIFF_FILE_STATUS_MAP[status] ?? "M",
            additions,
            deletions,
          })),
      };
    },
    async getCommitStatus(name, sha) {
      if (!sha || !commitShaSchema.safeParse(sha).success) return "unknown";
      try {
        const { statuses, partial } = await operations(name).checks(sha);
        if (partial) return "unknown";
        if (!statuses.length) return "none";
        for (const state of [
          "failure",
          "error",
          "unknown",
          "pending",
          "warning",
        ] as const)
          if (statuses.some((item) => item.status === state)) return state;
        return "success";
      } catch {
        return "unavailable";
      }
    },
    async createBranch(name, input) {
      const { sha } = z
        .object({ sha: commitShaSchema })
        .parse(
          await read(`${repo(name)}/commits/${encodePath(input.fromRef)}`),
        );
      await request(`${repo(name)}/git/refs`, "POST", {
        ref: `refs/heads/${input.name}`,
        sha,
      });
    },
    async getFileContent(name, path, ref) {
      const data = await optional(
        `${repo(name)}/contents/${encodePath(path)}?ref=${encodeURIComponent(ref)}`,
      );
      if (data === null) return null;
      const row = z
        .object({
          sha: commitShaSchema,
          encoding: z.literal("base64"),
          content: z.string(),
        })
        .parse(data);
      return {
        sha: row.sha,
        content: Buffer.from(row.content, "base64").toString("utf8"),
      };
    },
    async writeFileContent(name, input) {
      await request(`${repo(name)}/contents/${encodePath(input.path)}`, "PUT", {
        branch: input.branch,
        message: input.message,
        content: Buffer.from(input.content).toString("base64"),
        sha: input.sha,
      });
    },
    async deleteFileContent(name, { path, branch, sha, message }) {
      await request(`${repo(name)}/contents/${encodePath(path)}`, "DELETE", {
        branch,
        sha,
        message,
      });
    },
    async createPullRequest(name, input) {
      const row = z
        .object({ number: id, html_url: z.httpUrl() })
        .parse(await createPull(name, input));
      return { number: row.number, url: row.html_url };
    },
    async mergePullRequest(name, number, input) {
      const sha = commitShaSchema.parse(input.expectedHeadRevision);
      const response = await request(
        `${repo(name)}/pulls/${number}/merge`,
        "PUT",
        { sha, merge_method: input.strategy, commit_message: input.message },
      );
      if (
        !z.object({ merged: z.boolean() }).parse(await response.json()).merged
      )
        throw new GitForgeRequestError(409);
    },
    async updateRepositoryDefaultBranch(name, defaultBranch) {
      await request(repo(name), "PATCH", { default_branch: defaultBranch });
    },
    listRepositoryBranches: (name) => refs(`${repo(name)}/branches`),
    listRepositoryTags: (name) => refs(`${repo(name)}/tags`),
    deleteRepositoryBranch: (name, branch) =>
      remove(`${repo(name)}/git/refs/heads/${encodePath(branch)}`),
    deleteRepositoryTag: (name, tag) =>
      remove(`${repo(name)}/git/refs/tags/${encodePath(tag)}`),
  };
}
