import { createHmac, generateKeyPairSync, verify } from "node:crypto";
import { expect, test, vi } from "vitest";
import {
  createGitForgeOperations,
  createGitForgeProvider,
  getGitForgeWebhookAdapter,
  gitForgeIssueUrl,
  gitForgePullRequestUrl,
  gitHubAppReview,
} from "./index.js";

const base = "https://github.com";
const name = "team/app";
const api = "https://api.github.com/repos/team/app";
const sha = "a".repeat(40);
const now = "2026-10-10T00:00:00Z";
const repo = { id: 3, full_name: name };
const { privateKey, publicKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
});
const installation = {
  appId: 7,
  installationId: 11,
  repositoryId: 3,
  privateKey,
};
const destination = {
  fullName: name,
  base: "main",
  revision: sha,
  head: "topic",
};
const permissions = {
  contents: "write",
  pull_requests: "write",
  metadata: "read",
};
test("the selected GitHub App repository previews protected main with a read-only token", async () => {
  const send = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(
      Response.json({ id: 11, app_id: 7, permissions, suspended_at: null }),
    )
    .mockResolvedValueOnce(
      Response.json({
        token: "read",
        permissions: { contents: "read", metadata: "read" },
        repositories: [repo],
      }),
    )
    .mockResolvedValueOnce(
      Response.json({ name: "main", protected: true, commit: { sha } }),
    );
  const { preview } = await gitHubAppReview(
    installation,
    destination,
    "preview",
    send,
  );
  expect(preview).toEqual({
    installationId: 11,
    repositoryId: 3,
    fullName: name,
    permissions,
    base: "main",
    revision: sha,
    protected: true,
    head: "topic",
  });
  const [header, payload, signature] = new Headers(
    send.mock.calls[0]![1]?.headers,
  )
    .get("authorization")!
    .slice(7)
    .split(".");
  expect(
    verify(
      "sha256",
      Buffer.from(`${header}.${payload}`),
      publicKey,
      Buffer.from(signature!, "base64url"),
    ),
  ).toBe(true);
  expect(JSON.parse(Buffer.from(header!, "base64url").toString())).toEqual({
    alg: "RS256",
    typ: "JWT",
  });
  const claims = JSON.parse(Buffer.from(payload!, "base64url").toString());
  expect(claims.iss).toBe(7);
  expect(claims.exp - claims.iat).toBe(600);
  expect(send.mock.calls[0]![0]).toBe(`${api}/installation`);
  expect(send.mock.calls[1]![0]).toBe(
    "https://api.github.com/app/installations/11/access_tokens",
  );
  expect(JSON.parse(String(send.mock.calls[1]![1]?.body))).toEqual({
    repository_ids: [3],
    permissions: { contents: "read" },
  });
  expect(
    new Headers(send.mock.calls[2]![1]?.headers).get("authorization"),
  ).toBe("Bearer read");
});
test("GitHub App review limits writes to the selected repository and never pushes the base", async () => {
  const send = vi.fn<typeof fetch>();
  const connect = (head: string, selected = repo) => {
    send
      .mockReset()
      .mockResolvedValueOnce(
        Response.json({ id: 11, app_id: 7, permissions, suspended_at: null }),
      )
      .mockResolvedValueOnce(
        Response.json({
          token: "scoped",
          permissions,
          repositories: [selected],
        }),
      )
      .mockResolvedValueOnce(
        Response.json({ name: "main", protected: true, commit: { sha } }),
      );
    return gitHubAppReview(
      installation,
      { ...destination, head },
      "submit",
      send,
    );
  };
  await expect(connect("topic")).resolves.toMatchObject({ token: "scoped" });
  expect(JSON.parse(String(send.mock.calls[1]![1]?.body))).toEqual({
    repository_ids: [3],
    permissions: { contents: "write", pull_requests: "write" },
  });
  await expect(connect("main")).rejects.toThrow();
  await expect(connect("topic", { ...repo, id: 4 })).rejects.toThrow();
});
const pull = {
  id: 9,
  number: 4,
  title: "Review",
  body: "<!-- concord-operation:op -->",
  state: "open",
  head: { ref: "topic", sha, repo },
  base: { ref: "main", sha: "b".repeat(40), repo },
  merge_commit_sha: "c".repeat(40),
  merged_at: null,
  created_at: now,
  updated_at: now,
  html_url: `${base}/${name}/pull/4`,
};
function setup(host = base) {
  const send = vi.fn<typeof fetch>();
  const provider = createGitForgeProvider("github", host, "token", send);
  const operations = createGitForgeOperations(
    "github",
    host,
    name,
    "token",
    send,
  );
  return { send, provider, operations };
}

test("keeps web and API hosts separate and paginates without following untrusted links", async () => {
  const { provider, send } = setup();
  const row = {
    ...repo,
    clone_url: `${base}/${name}.git`,
    visibility: "public",
    private: false,
    default_branch: "main",
    permissions: { admin: true, push: true },
  };
  send
    .mockResolvedValueOnce(Response.json({ id: 42, login: "octo" }))
    .mockResolvedValueOnce(
      Response.json([row], {
        headers: { link: '<https://elsewhere.test>; rel="next"' },
      }),
    )
    .mockResolvedValueOnce(
      Response.json([{ ...row, id: 7, visibility: "internal" }]),
    );
  expect(await provider.testConnection()).toEqual({ id: 42, username: "octo" });
  const repositories = await provider.listRepositories();
  expect(
    repositories.filter((repo) => repo.public).map((repo) => repo.id),
  ).toEqual([3]);
  expect(repositories).toMatchObject([{ id: 3, fullName: name }, { id: 7 }]);
  expect(send).toHaveBeenLastCalledWith(
    "https://api.github.com/user/repos?per_page=100&page=2",
    expect.objectContaining({
      redirect: "error",
      headers: expect.objectContaining({ authorization: "Bearer token" }),
    }),
  );
  expect(gitForgeIssueUrl("github", base, name, 5)).toBe(
    `${base}/${name}/issues/5`,
  );
});

test("prefers an HTTP-date Retry-After over the GitHub reset timestamp", async () => {
  const { provider, send } = setup("https://git.example.test/");
  send.mockResolvedValueOnce(
    new Response(null, {
      status: 429,
      headers: {
        "retry-after": "Thu, 03 Sep 2026 12:30:00 GMT",
        "x-ratelimit-reset": "1800000000",
      },
    }),
  );
  await expect(provider.testConnection()).rejects.toMatchObject({
    code: "git_forge_rate_limited",
    retryAt: new Date("2026-09-03T12:30:00Z"),
  });
});

test("reports GitHub Enterprise rate limits separately from revoked credentials", async () => {
  const { provider, send } = setup("https://git.example.test/");
  send
    .mockResolvedValueOnce(
      new Response(null, {
        status: 403,
        headers: {
          "x-ratelimit-remaining": "0",
          "x-ratelimit-reset": "1800000000",
        },
      }),
    )
    .mockResolvedValueOnce(new Response(null, { status: 401 }));
  await expect(provider.testConnection()).rejects.toMatchObject({
    code: "git_forge_rate_limited",
    retryAt: new Date(1800000000000),
  });
  expect(send).toHaveBeenCalledWith(
    "https://git.example.test/api/v3/user",
    expect.anything(),
  );
  await expect(provider.testConnection()).rejects.toMatchObject({
    code: "git_forge_credential_revoked",
  });
});

test("rotates the matching webhook and authenticates the exact request bytes", async () => {
  const { provider, send } = setup();
  const callbackUrl = "https://werkli.test/hook";
  send
    .mockResolvedValueOnce(
      Response.json([{ id: 2, config: { url: callbackUrl } }]),
    )
    .mockResolvedValueOnce(Response.json({ id: 2 }));
  await provider.ensureRepositoryWebhook({
    fullName: name,
    callbackUrl,
    secret: "secret",
  });
  expect(send).toHaveBeenLastCalledWith(
    `${api}/hooks/2`,
    expect.objectContaining({ method: "PATCH" }),
  );
  expect(JSON.parse(String(send.mock.calls[1]?.[1]?.body))).toMatchObject({
    events: ["push", "pull_request", "pull_request_review"],
    config: { secret: "secret" },
  });
  const adapter = getGitForgeWebhookAdapter("github");
  const payload = {
    action: "synchronize",
    repository: repo,
    number: 4,
    pull_request: pull,
  };
  const body = Buffer.from(JSON.stringify(payload));
  const signature = `sha256=${createHmac("sha256", "secret").update(body).digest("hex")}`;
  const headers = adapter.extractHeaders({
    "x-github-delivery": "delivery",
    "x-github-event": "pull_request",
    "x-hub-signature-256": signature,
  });
  expect(adapter.verifySignature(body, headers?.signature, "secret")).toBe(
    true,
  );
  expect(adapter.verifySignature(`${body} `, signature, "secret")).toBe(false);
  expect(adapter.verifySignature(body, signature.slice(7), "secret")).toBe(
    false,
  );
  expect(adapter.normalizePullRequestEvent(payload)).toMatchObject({
    action: "synchronized",
    pullRequest: { merged: false, mergeRevision: null },
  });
  for (const updated_at of [undefined, "invalid", now]) {
    const closed = {
      ...payload,
      action: "edited",
      pull_request: { ...pull, state: "closed", updated_at },
    };
    expect(adapter.implementationEvent("pull_request", closed)).toBeNull();
    expect(() => adapter.normalizePullRequestEvent(closed)).toThrow();
    if (updated_at !== now)
      expect(() =>
        adapter.normalizePullRequestEvent({ ...closed, action: "closed" }),
      ).toThrow();
  }
  const review = {
    ...payload,
    action: "submitted",
    review: {
      state: "approved",
      commit_id: sha,
      user: { login: "octo" },
      submitted_at: now,
    },
  };
  expect(
    adapter.normalizePullRequestReviewEvent(review, "pull_request_review"),
  ).toMatchObject({ action: "approved", reviewer: "octo" });
  review.review.commit_id = "d".repeat(40);
  expect(() =>
    adapter.normalizePullRequestReviewEvent(review, "pull_request_review"),
  ).toThrow();
});

test("reconciles a raced creation without adopting a fork with the same branch", async () => {
  const { provider, send } = setup();
  send
    .mockResolvedValueOnce(
      Response.json([
        {
          ...pull,
          head: { ...pull.head, repo: { id: 5, full_name: "other/app" } },
        },
      ]),
    )
    .mockResolvedValueOnce(new Response(null, { status: 422 }))
    .mockResolvedValueOnce(Response.json([pull]));
  const beforeCreate = vi.fn(async () => {});
  expect(
    await provider.ensurePullRequest({
      fullName: name,
      title: "Review",
      body: "",
      base: "main",
      head: "topic",
      operationId: "op",
      beforeCreate,
    }),
  ).toMatchObject({ number: 4, mergeRevision: null });
  expect(beforeCreate).toHaveBeenCalledOnce();
  expect(send.mock.calls[1]?.[1]?.method).toBe("POST");
});

test("pins merges and file updates to reviewed SHAs", async () => {
  const { provider, send } = setup();
  send
    .mockResolvedValueOnce(Response.json({ merged: true }))
    .mockResolvedValueOnce(Response.json({}));
  await provider.mergePullRequest(name, 4, {
    expectedHeadRevision: sha,
    strategy: "squash",
  });
  expect(send).toHaveBeenCalledWith(
    `${api}/pulls/4/merge`,
    expect.objectContaining({
      method: "PUT",
      body: JSON.stringify({ sha, merge_method: "squash" }),
    }),
  );
  await provider.writeFileContent(name, {
    branch: "topic",
    message: "Update",
    path: "context/a b.md",
    sha,
    content: "text",
  });
  expect(send).toHaveBeenLastCalledWith(
    `${api}/contents/context/a%20b.md`,
    expect.objectContaining({ method: "PUT" }),
  );
  expect(JSON.parse(String(send.mock.calls[1]?.[1]?.body))).toMatchObject({
    sha,
    content: "dGV4dA==",
  });
});

test("checks cannot pass on legacy statuses alone or incomplete results", async () => {
  const { provider, send } = setup();
  for (const count of [1, 2]) {
    send
      .mockResolvedValueOnce(
        Response.json({
          sha,
          total_count: 1,
          statuses: [{ context: "lint", state: "success" }],
        }),
      )
      .mockResolvedValueOnce(
        Response.json({
          total_count: count,
          check_runs: [
            {
              head_sha: sha,
              name: "tests",
              status: "completed",
              conclusion: "failure",
            },
          ],
        }),
      );
  }
  expect(await provider.getCommitStatus(name, sha)).toBe("failure");
  expect(await provider.getCommitStatus(name, sha)).toBe("unknown");
});

test("Workbench links to the GitHub pull request and pins its diff base", async () => {
  const { operations, send } = setup();
  send.mockResolvedValueOnce(Response.json({ ...pull, merged: false }));
  expect(operations.pullRequestsUrl).toBe(`${base}/${name}/pulls`);
  expect(gitForgePullRequestUrl("github", base, name, 4)).toBe(pull.html_url);
  expect((await operations.getPull(4)).diffBaseSha).toBe(pull.base.sha);
});

test("job log downloads never forward the token to signed storage URLs", async () => {
  const { operations, send } = setup();
  send
    .mockResolvedValueOnce(
      Response.redirect("https://logs.blob.core.windows.net/test", 302),
    )
    .mockResolvedValueOnce(new Response("job"));
  expect(await (await operations.log(3)).text()).toBe("job");
  expect(send.mock.calls[1]?.[1]?.headers).toBeUndefined();
});

test("issue search stays scoped to the connected repository and excludes pull requests", async () => {
  const { operations, send } = setup();
  const issue = {
    repository_url: api,
    number: 2,
    title: "Bug",
    state: "open",
    html_url: `${base}/${name}/issues/2`,
    updated_at: now,
  };
  send.mockResolvedValueOnce(
    Response.json({
      items: [issue, { ...issue, number: 4, pull_request: {} }],
    }),
  );
  expect(await operations.listIssues({ q: "bug" })).toMatchObject([
    { number: 2 },
  ]);
  const url = new URL(String(send.mock.calls[0]?.[0]));
  expect(url.pathname).toBe("/search/issues");
  expect(url.searchParams.get("q")).toBe(
    'repo:team/app is:issue is:open "bug"',
  );
  send.mockResolvedValueOnce(Response.json(issue));
  await expect(operations.comment(2, "pull_request", "Review")).rejects.toThrow(
    "comment target",
  );
  expect(send).toHaveBeenCalledTimes(2);
});

test("only the latest decisive review of the current head counts as approval", async () => {
  const { provider, send } = setup();
  const approved = {
    id: 1,
    state: "APPROVED",
    commit_id: sha,
    user: { login: "octo" },
  };
  send
    .mockResolvedValueOnce(
      Response.json([
        approved,
        { ...approved, id: 2, state: "CHANGES_REQUESTED" },
      ]),
    )
    .mockResolvedValueOnce(
      Response.json([{ ...approved, commit_id: "f".repeat(40) }]),
    )
    .mockResolvedValueOnce(Response.json(pull));
  expect(await provider.hasPullRequestApproval?.(name, 4, "octo")).toBe(false);
  expect(await provider.hasPullRequestApproval?.(name, 4, "octo")).toBe(false);
});
