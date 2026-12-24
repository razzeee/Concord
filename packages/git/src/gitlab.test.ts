import { describe, expect, it, vi } from "vitest";
import {
  createGitForgeProvider,
  createGitLabProvider,
  getGitForgeWebhookAdapter,
  gitHttpUsername,
  gitLabWebhookAdapter,
  parseGitForgeType,
  verifyGitLabWebhook,
} from "./index.js";

function jsonResponse(
  body: unknown,
  init: { status?: number; headers?: Record<string, string> } = {},
) {
  return new Response(JSON.stringify(body), {
    status: init.status ?? 200,
    headers: {
      "content-type": "application/json",
      ...init.headers,
    },
  });
}

describe("GitLab provider registry and HTTP auth helpers", () => {
  it("registers gitlab alongside forgejo and resolves oauth2 HTTP username", () => {
    expect(parseGitForgeType("gitlab")).toBe("gitlab");
    expect(parseGitForgeType("forgejo")).toBe("forgejo");
    expect(gitHttpUsername("gitlab", "alice")).toBe("oauth2");
    expect(gitHttpUsername("forgejo", "alice")).toBe("alice");
    expect(getGitForgeWebhookAdapter("gitlab").type).toBe("gitlab");
  });
});

describe("createGitLabProvider", () => {
  const mr = {
    id: 21,
    iid: 7,
    url: "https://git.example/team/app/-/merge_requests/7",
    source_branch: "topic",
    target_branch: "main",
    action: "update",
    updated_at: "2026-03-01 10:00:00 UTC",
  };
  it.each(["locked", "transient", undefined])(
    "rejects %s lifecycle evidence",
    async (state) => {
      const row = { ...mr, state };
      const provider = createGitLabProvider(
        "https://git.example",
        "token",
        vi
          .fn<typeof fetch>()
          .mockResolvedValueOnce(jsonResponse(row))
          .mockResolvedValueOnce(jsonResponse([row])),
      );
      await expect(provider.getPullRequest("team/app", 7)).rejects.toThrow();
      await expect(provider.listPullRequests("team/app")).rejects.toThrow();
      expect(() =>
        gitLabWebhookAdapter.normalizePullRequestEvent({
          project: { id: 7 },
          object_attributes: row,
        }),
      ).toThrow();
    },
  );
  it.each([undefined, "invalid", "2026-02-30T12:00:00Z"])(
    "keeps closed edits closed without inferring %s event times",
    (updated_at) => {
      const event = gitLabWebhookAdapter.normalizePullRequestEvent({
        project: { id: 7 },
        object_attributes: {
          ...mr,
          state: "closed",
          created_at: mr.updated_at,
          updated_at,
        },
      });
      expect(event).toMatchObject({
        action: "closed",
        sourceTimestamp: "",
        pullRequest: { state: "closed", merged: false },
      });
    },
  );
  it("uses the GitLab UTC event time for a closed edit", () => {
    expect(
      gitLabWebhookAdapter.implementationEvent("Merge Request Hook", {
        project: { id: 7 },
        object_attributes: { ...mr, state: "closed" },
      }),
    ).toBeNull();
    expect(
      gitLabWebhookAdapter.normalizePullRequestEvent({
        project: { id: 7 },
        object_attributes: { ...mr, state: "closed" },
      }),
    ).toMatchObject({
      action: "closed",
      sourceTimestamp: "2026-03-01T10:00:00.000Z",
    });
  });
  it("uses the current merge request approval list", async () => {
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResponse({ approved_by: [{ user: { username: "reviewer" } }] }),
      )
      .mockResolvedValueOnce(jsonResponse({ approved_by: [] }));
    const provider = createGitLabProvider(
      "https://git.example.test",
      "token",
      request,
    );
    expect(
      await provider.hasPullRequestApproval!("team/app", 7, "reviewer"),
    ).toBe(true);
    expect(
      await provider.hasPullRequestApproval!("team/app", 7, "reviewer"),
    ).toBe(false);
  });
  it("uses the last file commit to guard an update against concurrent edits", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResponse({
          blob_id: "file-blob",
          last_commit_id: "last-file-commit",
          encoding: "base64",
          content: Buffer.from("original").toString("base64"),
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({ message: "File changed" }, { status: 400 }),
      );
    const provider = createGitLabProvider(
      "https://git.internal.test",
      "glpat-test",
      fetchMock,
    );
    const file = await provider.getFileContent(
      "org/context",
      "story.md",
      "main",
    );
    expect(file).toEqual({
      sha: "file-blob",
      lastCommitId: "last-file-commit",
      content: "original",
    });
    await expect(
      provider.writeFileContent("org/context", {
        path: "story.md",
        branch: "main",
        message: "Record delivery",
        content: "updated",
        sha: file?.sha,
        lastCommitId: file?.lastCommitId,
      }),
    ).rejects.toThrow();
    expect(
      JSON.parse(String(fetchMock.mock.calls[1]?.[1]?.body)),
    ).toMatchObject({ last_commit_id: "last-file-commit" });
  });

  it("supports sub-path self-hosted base URLs, nested subgroups, and origin-aligned clone URLs", async () => {
    const calls: Array<{ url: string; headers: Headers; method: string }> = [];
    const fetchMock: typeof fetch = vi.fn(async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      calls.push({
        url,
        method: init?.method ?? "GET",
        headers: new Headers(init?.headers),
      });
      if (url.endsWith("/gitlab/api/v4/user")) {
        return jsonResponse({ id: 77, username: "gitlab-bot" });
      }
      if (url.includes("/gitlab/api/v4/projects?membership=true")) {
        return jsonResponse([
          {
            id: 501,
            visibility: "public",
            path_with_namespace: "org/platform/sub/context",
            http_url_to_repo:
              "https://external.gitlab.example/org/platform/sub/context.git",
            default_branch: "main",
            permissions: {
              project_access: { access_level: 40 },
              group_access: null,
            },
          },
          {
            id: 502,
            visibility: "internal",
            path_with_namespace: "org/app",
            http_url_to_repo: "https://git.internal.test/gitlab/org/app.git",
            default_branch: "develop",
            permissions: {
              project_access: null,
              group_access: { access_level: 30 },
            },
          },
        ]);
      }
      return jsonResponse({ message: "not found" }, { status: 404 });
    });

    const provider = createGitForgeProvider(
      "gitlab",
      "https://git.internal.test/gitlab/",
      "glpat-secret",
      fetchMock,
    );

    const account = await provider.testConnection();
    expect(account).toEqual({ id: 77, username: "gitlab-bot" });
    expect(calls[0]?.url).toBe("https://git.internal.test/gitlab/api/v4/user");
    expect(calls[0]?.headers.get("private-token")).toBe("glpat-secret");

    const repos = await provider.listRepositories();
    expect(repos).toEqual([
      {
        id: 501,
        public: true,
        fullName: "org/platform/sub/context",
        cloneUrl:
          "https://git.internal.test/gitlab/org/platform/sub/context.git",
        defaultBranch: "main",
        permissions: { push: true, admin: true },
      },
      {
        id: 502,
        fullName: "org/app",
        cloneUrl: "https://git.internal.test/gitlab/org/app.git",
        defaultBranch: "develop",
        permissions: { push: true, admin: false },
      },
    ]);
  });

  it("does not grant push access for a fractional GitLab access level", async () => {
    const provider = createGitLabProvider(
      "https://gitlab.example",
      "token",
      vi.fn(async () =>
        jsonResponse([
          {
            id: 501,
            path_with_namespace: "org/app",
            http_url_to_repo: "https://gitlab.example/org/app.git",
            permissions: { project_access: { access_level: 30.5 } },
          },
        ]),
      ),
    );
    expect(await provider.listRepositories()).toMatchObject([
      { defaultBranch: "main", permissions: { push: false, admin: false } },
    ]);
  });

  it("maps 401, 403, 429, and local-network webhook 422 errors cleanly", async () => {
    const provider401 = createGitLabProvider(
      "https://gitlab.example",
      "bad",
      vi.fn(async () => jsonResponse({ message: "401" }, { status: 401 })),
    );
    await expect(provider401.testConnection()).rejects.toMatchObject({
      code: "git_forge_credential_revoked",
    });

    const provider403 = createGitLabProvider(
      "https://gitlab.example",
      "dev-token",
      vi.fn(async () =>
        jsonResponse({ message: "403 Forbidden" }, { status: 403 }),
      ),
    );
    await expect(
      provider403.ensureRepositoryWebhook({
        fullName: "org/sub/repo",
        callbackUrl: "https://werkli.example/api/webhooks/git-forge/123",
        secret: "hook-secret",
      }),
    ).rejects.toMatchObject({
      code: "git_forge_permission_denied",
      message: expect.stringMatching(/Maintainer/i),
    });

    const provider429 = createGitLabProvider(
      "https://gitlab.example",
      "token",
      vi.fn(async () =>
        jsonResponse(
          { message: "rate limited" },
          { status: 429, headers: { "retry-after": "30" } },
        ),
      ),
    );
    await expect(provider429.testConnection()).rejects.toMatchObject({
      code: "git_forge_rate_limited",
    });

    const providerBlocked = createGitLabProvider(
      "https://gitlab.example",
      "token",
      vi.fn(async (_url, init) => {
        if ((init?.method ?? "GET") === "GET") return jsonResponse([]);
        return jsonResponse(
          {
            message:
              "Invalid url given: Requests to the local network are not allowed",
          },
          { status: 422 },
        );
      }),
    );
    await expect(
      providerBlocked.ensureRepositoryWebhook({
        fullName: "org/sub/repo",
        callbackUrl: "http://127.0.0.1:4100/api/webhooks/git-forge/123",
        secret: "hook-secret",
      }),
    ).rejects.toMatchObject({ code: "git_forge_webhook_blocked" });
  });

  it("looks up the marked merge request without creating one or accepting a different operation", async () => {
    const identity = {
      fullName: "org/context",
      head: "concord/imports/42",
      base: "docs",
      operationId: "import-42",
    };
    const sameBranches = {
      id: 9001,
      iid: 10,
      web_url: "https://gitlab.example/org/context/-/merge_requests/10",
      state: "opened",
      source_branch: identity.head,
      target_branch: identity.base,
    };
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        Response.json(
          [
            {
              ...sameBranches,
              description: "<!-- concord-operation: other -->",
            },
          ],
          { headers: { "x-next-page": "2" } },
        ),
      )
      .mockResolvedValueOnce(
        Response.json([
          {
            ...sameBranches,
            id: 9002,
            iid: 12,
            state: "merged",
            description: "<!-- concord-operation: import-42 -->",
          },
        ]),
      )
      .mockResolvedValueOnce(Response.json([sameBranches]))
      .mockResolvedValueOnce(Response.json([sameBranches]))
      .mockResolvedValueOnce(
        Response.json({
          ...sameBranches,
          id: 9003,
          iid: 13,
          description: "<!-- concord-operation: import-42 -->",
        }),
      )
      .mockResolvedValueOnce(Response.json([]))
      .mockResolvedValueOnce(new Response(null, { status: 422 }));
    const provider = createGitLabProvider(
      "https://gitlab.example",
      "token",
      fetchMock,
    );
    await expect(
      provider.findOperationPullRequest(identity),
    ).resolves.toMatchObject({
      number: 12,
      merged: true,
    });
    await expect(
      provider.findOperationPullRequest(identity),
    ).resolves.toBeNull();
    await expect(
      provider.ensurePullRequest({
        ...identity,
        matchOperationOnly: true,
        title: "Import Stories",
        body: "<!-- concord-operation: import-42 -->",
      }),
    ).resolves.toMatchObject({ number: 13 });
    expect(fetchMock.mock.calls[4]?.[1]?.body).toContain(
      "<!-- werkli-operation: import-42 -->",
    );
    await expect(
      provider.ensurePullRequest({
        ...identity,
        matchOperationOnly: true,
        title: "Import Stories",
        body: "",
      }),
    ).rejects.toMatchObject({ name: "GitForgePullRequestRejectedError" });
    expect(fetchMock.mock.calls.map(([, request]) => request?.method)).toEqual([
      "GET",
      "GET",
      "GET",
      "GET",
      "POST",
      "GET",
      "POST",
    ]);
  });

  it("registers and deduplicates project webhooks, creates MRs idempotently, and reads diffs & CI status", async () => {
    const sha = "a".repeat(40);
    const baseSha = "b".repeat(40);
    const createdHooks: unknown[] = [];
    const createdMrs: unknown[] = [];
    const fetchMock: typeof fetch = vi.fn(async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = init?.method ?? "GET";
      if (
        url.includes("/projects/org%2Fsub%2Frepo/hooks") &&
        method === "GET"
      ) {
        return jsonResponse([]);
      }
      if (
        url.endsWith("/projects/org%2Fsub%2Frepo/hooks") &&
        method === "POST"
      ) {
        createdHooks.push(JSON.parse(String(init?.body)));
        return jsonResponse({ id: 91 }, { status: 201 });
      }
      if (
        url.includes("/projects/org%2Fsub%2Frepo/merge_requests?state=all") &&
        method === "GET"
      ) {
        return jsonResponse([]);
      }
      if (
        url.endsWith("/projects/org%2Fsub%2Frepo/merge_requests") &&
        method === "POST"
      ) {
        createdMrs.push(JSON.parse(String(init?.body)));
        return jsonResponse(
          {
            id: 9001,
            iid: 12,
            web_url: "https://gitlab.example/org/sub/repo/-/merge_requests/12",
            state: "opened",
            source_branch: "concord/draft-1",
            target_branch: "main",
            diff_refs: { head_sha: sha, base_sha: baseSha },
            merge_commit_sha: null,
          },
          { status: 201 },
        );
      }
      if (url.includes("/projects/org%2Fsub%2Frepo/merge_requests/12/diffs")) {
        return jsonResponse([
          {
            old_path: "README.md",
            new_path: "README.md",
            new_file: false,
            deleted_file: false,
            renamed_file: false,
            diff: "@@ -1,1 +1,2 @@\n hello\n+world\n",
          },
        ]);
      }
      if (url.includes(`/projects/org%2Fsub%2Frepo/pipelines?sha=${sha}`)) {
        return jsonResponse([{ id: 100, status: "running" }]);
      }
      if (url.includes(`/projects/org%2Fsub%2Frepo/pipelines?sha=${baseSha}`)) {
        return jsonResponse([]);
      }
      if (
        url.includes(
          `/projects/org%2Fsub%2Frepo/repository/commits/${baseSha}/statuses`,
        )
      ) {
        return jsonResponse([{ status: "success" }]);
      }
      return jsonResponse({}, { status: 404 });
    });

    const provider = createGitLabProvider(
      "https://gitlab.example",
      "token",
      fetchMock,
    );

    const hook = await provider.ensureRepositoryWebhook({
      fullName: "org/sub/repo",
      callbackUrl: "https://werkli.example/api/webhooks/git-forge/abc",
      secret: "wh-secret",
    });
    expect(hook).toEqual({ id: 91 });
    expect(createdHooks).toEqual([
      {
        url: "https://werkli.example/api/webhooks/git-forge/abc",
        token: "wh-secret",
        push_events: true,
        merge_requests_events: true,
        enable_ssl_verification: true,
      },
    ]);

    const pr = await provider.ensurePullRequest({
      fullName: "org/sub/repo",
      title: "Update context",
      body: "Summary",
      head: "concord/draft-1",
      base: "main",
      operationId: "op-1",
    });
    expect(pr).toMatchObject({
      id: 9001,
      number: 12,
      state: "open",
      merged: false,
      url: "https://gitlab.example/org/sub/repo/-/merge_requests/12",
    });
    expect(createdMrs[0]).toMatchObject({
      source_branch: "concord/draft-1",
      target_branch: "main",
      title: "Update context",
    });

    const diff = await provider.getPullRequestDiff("org/sub/repo", 12);
    expect(diff.changedFiles).toEqual([
      { path: "README.md", status: "M", additions: 1, deletions: 0 },
    ]);
    expect(diff.diff).toContain("+world");
    const partial = await provider.getPullRequestDiff("org/sub/repo", 12, {
      maxBytes: 4,
    });
    expect(partial.partial).toBe(true);

    expect(await provider.getCommitStatus("org/sub/repo", sha)).toBe("pending");
    expect(await provider.getCommitStatus("org/sub/repo", baseSha)).toBe(
      "success",
    );
  });
});

describe("gitLabWebhookAdapter", () => {
  it("verifies X-Gitlab-Token in constant time and falls back to body hash when UUID header is absent", () => {
    expect(verifyGitLabWebhook("{}", "secret-123", "secret-123")).toBe(true);
    expect(verifyGitLabWebhook("{}", "wrong", "secret-123")).toBe(false);
    expect(verifyGitLabWebhook("{}", undefined, "secret-123")).toBe(false);

    const withUuid = gitLabWebhookAdapter.extractHeaders({
      "x-gitlab-event": "Push Hook",
      "x-gitlab-event-uuid": "uuid-1",
      "x-gitlab-token": "secret-123",
    });
    expect(withUuid).toEqual({
      deliveryId: "uuid-1",
      event: "Push Hook",
      signature: "secret-123",
    });

    const withoutUuid = gitLabWebhookAdapter.extractHeaders(
      {
        "x-gitlab-event": "Push Hook",
        "x-gitlab-token": "secret-123",
      },
      '{"after":"abc"}',
    );
    expect(withoutUuid?.deliveryId).toMatch(/^gl-[0-9a-f]{32}$/);
  });

  it("classifies and normalizes Push Hook and Merge Request Hook (lifecycle + approvals)", () => {
    const pushPayload = {
      project: { id: 42 },
      ref: "refs/heads/main",
      before: "a".repeat(40),
      after: "b".repeat(40),
      commits: [{ timestamp: "2026-12-04T10:00:00Z" }],
    };
    expect(gitLabWebhookAdapter.classifyEvent("Push Hook", pushPayload)).toBe(
      "push",
    );
    expect(gitLabWebhookAdapter.normalizePushEvent(pushPayload)).toEqual({
      repositoryId: 42,
      ref: "refs/heads/main",
      before: "a".repeat(40),
      after: "b".repeat(40),
      deleted: false,
      sourceTimestamp: "2026-12-04T10:00:00.000Z",
    });

    const approvedPayload = {
      user: { username: "reviewer1" },
      project: { id: 42 },
      object_attributes: {
        id: 1001,
        iid: 7,
        action: "approved",
        state: "opened",
        url: "https://gitlab.example/team/repo/-/merge_requests/7",
        source_branch: "concord/draft",
        target_branch: "main",
        last_commit: { id: "c".repeat(40) },
        updated_at: "2026-12-04T10:05:00Z",
      },
    };
    expect(
      gitLabWebhookAdapter.classifyEvent("Merge Request Hook", approvedPayload),
    ).toBe("pull_request_review");
    expect(
      gitLabWebhookAdapter.normalizePullRequestReviewEvent(
        approvedPayload,
        "Merge Request Hook",
      ),
    ).toMatchObject({
      repositoryId: 42,
      reviewer: "reviewer1",
      action: "approved",
      pullRequest: { id: 1001, number: 7, state: "open", merged: false },
    });

    const mergedPayload = {
      ...approvedPayload,
      object_attributes: {
        ...approvedPayload.object_attributes,
        action: "merge",
        state: "merged",
        merge_commit_sha: "d".repeat(40),
      },
    };
    expect(
      gitLabWebhookAdapter.classifyEvent("Merge Request Hook", mergedPayload),
    ).toBe("pull_request");
    expect(
      gitLabWebhookAdapter.normalizePullRequestEvent(mergedPayload),
    ).toMatchObject({
      repositoryId: 42,
      action: "closed",
      pullRequest: {
        id: 1001,
        number: 7,
        state: "closed",
        merged: true,
        mergeRevision: "d".repeat(40),
      },
    });

    const squashMergedPayload = {
      ...approvedPayload,
      object_attributes: {
        ...approvedPayload.object_attributes,
        action: "merge",
        state: "merged",
        merge_commit_sha: null,
        squash_commit_sha: "e".repeat(40),
      },
    };
    expect(
      gitLabWebhookAdapter.normalizePullRequestEvent({
        ...mergedPayload,
        object_attributes: {
          ...mergedPayload.object_attributes,
          merge_commit_sha: null,
          squash_commit_sha: null,
        },
      }),
    ).toMatchObject({
      action: "closed",
      pullRequest: {
        merged: true,
        mergeRevision: null,
        fastForwardCandidate: "c".repeat(40),
      },
    });
    expect(
      gitLabWebhookAdapter.normalizePullRequestEvent(squashMergedPayload),
    ).toMatchObject({
      repositoryId: 42,
      action: "closed",
      pullRequest: {
        id: 1001,
        number: 7,
        state: "closed",
        merged: true,
        mergeRevision: "e".repeat(40),
      },
    });
  });
});
