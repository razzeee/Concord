import { describe, expect, it, vi } from "vitest";
import type { RepositoryCredential } from "@werkli/contracts";
import {
  createForgejoProvider,
  createGitForgeOperations,
  createGitForgeProvider,
  decryptRepositoryCredential,
  encryptRepositoryCredential,
  ForgejoError,
  ForgejoRepositoryNameConflict,
  getGitForgeWebhookAdapter,
  GitForgeRequestError,
  normalizeForgejoBranchEvent,
  normalizeForgejoPullRequestEvent,
  normalizeForgejoPullRequestReviewEvent,
  normalizeForgejoPushEvent,
  parseGitForgeType,
  verifyForgejoWebhook,
} from "./index.js";

it.each(["forgejo", "gitlab"] as const)(
  "keeps missing %s dates separate from live updates",
  async (type) => {
    const updated_at = "2026-01-02T03:04:05.000Z";
    const row = {
      number: 1,
      iid: 1,
      title: "story",
      state: "closed",
      updated_at,
    };
    const provider = createGitForgeProvider(
      type,
      "https://git.example",
      "token",
      vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(Response.json(row))
        .mockResolvedValueOnce(
          Response.json([
            { ...row, updated_at: undefined, created_at: updated_at },
          ]),
        ),
    );
    expect(await provider.getPullRequest("team/app", 1)).toMatchObject({
      createdAt: "",
      updatedAt: updated_at,
    });
    expect(await provider.listPullRequests("team/app")).toMatchObject([
      { createdAt: updated_at, updatedAt: "" },
    ]);
  },
);
it.each(["forgejo", "gitlab"] as const)(
  "keeps %s merge proof separate from malformed merge times",
  async (type) => {
    const row = {
      number: 1,
      iid: 1,
      title: "story",
      state: type === "gitlab" ? "merged" : "closed",
      merged: true,
      merge_commit_sha: "b".repeat(40),
    };
    const provider = createGitForgeProvider(
      type,
      "https://git.example",
      "token",
      vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(Response.json({ ...row, merged_at: "2099" }))
        .mockResolvedValueOnce(
          Response.json(
            [
              "invalid",
              "2026-02-30T12:00:00Z",
              "2026-01-02T03:04:05+01:00",
            ].map((merged_at) => ({ ...row, merged_at })),
          ),
        ),
    );
    const detail = await provider.getPullRequest("team/app", 1);
    expect(detail).toMatchObject({
      merged: true,
      mergeRevision: row.merge_commit_sha,
    });
    expect(detail?.mergedAt).toBeUndefined();
    const list = await provider.listPullRequests("team/app");
    expect(list.map((request) => request.mergedAt)).toEqual([
      undefined,
      undefined,
      "2026-01-02T02:04:05.000Z",
    ]);
  },
);
it.each(["forgejo", "github", "gitlab"] as const)(
  "reads %s branch protection and refuses incomplete responses",
  async (type) => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        Response.json({ name: "release/a", protected: true }),
      )
      .mockResolvedValueOnce(
        Response.json({ name: "release/a", protected: false, can_push: true }),
      )
      .mockResolvedValueOnce(Response.json({ name: "release/a" }));
    const provider = createGitForgeProvider(
      type,
      type === "github" ? "https://github.com" : "https://git.example",
      "token",
      fetcher,
    );
    const check = () => provider.requiresReview("team/context", "release/a");
    await expect(check()).resolves.toBe(true);
    expect(String(fetcher.mock.calls[0]![0])).toContain(
      "/branches/release%2Fa",
    );
    await expect(check()).resolves.toBe(false);
    await expect(check()).rejects.toThrow();
  },
);

describe("Forgejo pull request checks", () => {
  const sha = "a".repeat(40);
  const empty = { sha: "", total_count: 0, statuses: null, state: "" };

  function checks(response: unknown) {
    return createGitForgeOperations(
      "forgejo",
      "https://forge.example",
      "org/repo",
      "token",
      async () => Response.json(response),
    ).checks(sha);
  }

  it("reports no checks for Forgejo's empty combined status", async () => {
    await expect(checks(empty)).resolves.toEqual({
      statuses: [],
      partial: false,
    });
  });

  it("rejects an empty status for a different commit", async () => {
    await expect(checks({ ...empty, sha: "b".repeat(40) })).rejects.toThrow(
      "Stale check response",
    );
  });

  it("rejects a successful check without a commit SHA", async () => {
    await expect(
      checks({
        sha: "",
        state: "success",
        total_count: 1,
        statuses: [{ context: "build", status: "success" }],
      }),
    ).rejects.toThrow();
  });
});

describe("createForgejoProvider", () => {
  it.each([
    [false, false, true],
    [true, false, false],
    [false, true, false],
  ])(
    "checks the target rule for an older approval (dismiss %s, ignore %s)",
    async (dismiss, ignore, expected) => {
      const request = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(
          Response.json([
            {
              user: { login: "reviewer" },
              id: 1,
              state: "APPROVED",
              commit_id: "a".repeat(40),
              stale: true,
              dismissed: false,
            },
          ]),
        )
        .mockResolvedValueOnce(
          Response.json({
            number: 7,
            title: "Refunds",
            state: "open",
            head: { sha: "b".repeat(40) },
            base: { ref: "release/1" },
          }),
        )
        .mockResolvedValueOnce(
          Response.json({
            protected: true,
            effective_branch_protection_name: "release/*",
          }),
        )
        .mockResolvedValueOnce(
          Response.json({
            dismiss_stale_approvals: dismiss,
            ignore_stale_approvals: ignore,
          }),
        );
      const provider = createForgejoProvider(
        "https://forge.example.test",
        "token",
        request,
      );
      expect(
        await provider.hasPullRequestApproval!("team/app", 7, "reviewer"),
      ).toBe(expected);
      expect(request.mock.calls[3]![0].toString()).toContain(
        "branch_protections/release%2F",
      );
    },
  );
  it("tests a connection with a normalized base URL and safe request options", async () => {
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValue(Response.json({ id: 42, login: "octo" }));

    const provider = createForgejoProvider(
      "https://forge.example.test/git/",
      "secret-token",
      request,
    );

    await expect(provider.testConnection()).resolves.toEqual({
      id: 42,
      username: "octo",
    });
    expect(request).toHaveBeenCalledOnce();
    const [url, init] = request.mock.calls[0]!;
    expect(url.toString()).toBe("https://forge.example.test/git/api/v1/user");
    expect(init).toMatchObject({
      method: "GET",
      redirect: "error",
      headers: {
        accept: "application/json",
        authorization: "token secret-token",
      },
    });
    expect(init?.signal).toBeInstanceOf(AbortSignal);
  });

  it("rejects credentials embedded in the base URL", () => {
    expect(() =>
      createForgejoProvider(
        "https://user:password@forge.example.test",
        "token",
      ),
    ).toThrow("Forgejo base URL must not contain credentials");
  });

  it("lists all accessible repositories across Forgejo pages", async () => {
    const firstPage = Array.from({ length: 50 }, (_, index) => ({
      id: index + 1,
      full_name: `team/repository-${index + 1}`,
      private: index !== 1,
      internal: index === 1,
      clone_url: `https://forge.example.test/team/repository-${index + 1}.git`,
      default_branch: "main",
      permissions: { pull: true, push: index === 0, admin: false },
    }));
    const lastRepository = {
      id: 51,
      full_name: "team/repository-51",
      private: false,
      clone_url: "https://forge.example.test/team/repository-51.git",
      default_branch: "trunk",
      permissions: { pull: true, push: true, admin: true },
    };
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json(firstPage))
      .mockResolvedValueOnce(Response.json([lastRepository]));

    const repositories = await createForgejoProvider(
      "https://forge.example.test",
      "token",
      request,
    ).listRepositories();

    expect(repositories).toHaveLength(51);
    expect(
      repositories.filter((repo) => repo.public).map((repo) => repo.id),
    ).toEqual([51]);
    expect(repositories[0]).toEqual({
      id: 1,
      fullName: "team/repository-1",
      cloneUrl: "https://forge.example.test/team/repository-1.git",
      defaultBranch: "main",
      permissions: { pull: true, push: true, admin: false },
    });
    expect(repositories[50]).toEqual({
      id: 51,
      fullName: "team/repository-51",
      public: true,
      cloneUrl: "https://forge.example.test/team/repository-51.git",
      defaultBranch: "trunk",
      permissions: { pull: true, push: true, admin: true },
    });
    expect(request.mock.calls.map(([url]) => url.toString())).toEqual([
      "https://forge.example.test/api/v1/user/repos?limit=50&page=1",
      "https://forge.example.test/api/v1/user/repos?limit=50&page=2",
    ]);
  });

  it("creates and then reuses a marked private repository with its exact initial revision", async () => {
    const marker =
      "werkli-workspace:01234567-89ab-4def-8123-456789abcdef:context";
    const repository = {
      id: 73,
      full_name: "concord/concord-01234567-context",
      clone_url:
        "https://forge.example.test/concord/concord-01234567-context.git",
      default_branch: "main",
      private: true,
      description: marker,
      permissions: { pull: true, push: true, admin: true },
    };
    const createdCommit = {
      commit: { sha: "a".repeat(40), created: "2026-09-04T10:15:00Z" },
    };
    const listedCommit = {
      sha: "a".repeat(40),
      commit: {
        message: `${marker}\n`,
        author: { date: "2026-09-04T10:15:00Z" },
      },
    };
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ id: 42, login: "concord" }))
      .mockResolvedValueOnce(new Response(null, { status: 404 }))
      .mockResolvedValueOnce(Response.json(repository, { status: 201 }))
      .mockResolvedValueOnce(new Response(null, { status: 404 }))
      .mockResolvedValueOnce(Response.json(createdCommit, { status: 201 }))
      .mockResolvedValueOnce(Response.json({ id: 42, login: "concord" }))
      .mockResolvedValueOnce(
        Response.json({
          ...repository,
          description: marker.replace("werkli-", "concord-"),
        }),
      )
      .mockResolvedValueOnce(Response.json([listedCommit]));
    const provider = createForgejoProvider(
      "https://forge.example.test",
      "secret-token",
      request,
    );
    const input = {
      name: "concord-01234567-context",
      marker,
    };

    await expect(
      provider.ensureWorkspaceRepository(input),
    ).resolves.toMatchObject({
      id: 73,
      fullName: "concord/concord-01234567-context",
      defaultBranch: "main",
      revision: "a".repeat(40),
      sourceTimestamp: "2026-09-04T10:15:00.000Z",
    });
    await expect(
      provider.ensureWorkspaceRepository(input),
    ).resolves.toMatchObject({ id: 73, revision: "a".repeat(40) });

    expect(
      request.mock.calls.filter(
        ([url, init]) =>
          init?.method === "POST" &&
          url.toString().endsWith("/api/v1/user/repos"),
      ),
    ).toHaveLength(1);
    expect(request.mock.calls[2]?.[1]).toMatchObject({
      method: "POST",
      body: JSON.stringify({
        name: input.name,
        description: input.marker,
        private: true,
        auto_init: true,
        default_branch: "main",
      }),
    });
  });

  it("identifies an occupied repository name without writing to that repository", async () => {
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ id: 42, login: "concord" }))
      .mockResolvedValueOnce(
        Response.json({
          id: 73,
          full_name: "concord/billing-context",
          clone_url: "https://forge.example.test/concord/billing-context.git",
          default_branch: "main",
          permissions: { admin: true, push: true },
          private: true,
          description: "Another workspace",
        }),
      );
    const provider = createForgejoProvider(
      "https://forge.example.test",
      "token",
      request,
    );
    await expect(
      provider.ensureWorkspaceRepository({
        name: "billing-context",
        marker: "concord-workspace:billing:context",
      }),
    ).rejects.toBeInstanceOf(ForgejoRepositoryNameConflict);
    expect(request.mock.calls.map(([, options]) => options?.method)).toEqual([
      "GET",
      "GET",
    ]);
  });

  it("recovers a concurrent repository creation conflict by adopting only the matching marker", async () => {
    const marker =
      "concord-workspace:01234567-89ab-4def-8123-456789abcdef:context";
    const repository = {
      id: 73,
      full_name: "concord/concord-01234567-context",
      clone_url:
        "https://forge.example.test/concord/concord-01234567-context.git",
      default_branch: "main",
      private: true,
      description: marker,
      permissions: { pull: true, push: true, admin: true },
    };
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ id: 42, login: "concord" }))
      .mockResolvedValueOnce(new Response(null, { status: 404 }))
      .mockResolvedValueOnce(new Response(null, { status: 409 }))
      .mockResolvedValueOnce(Response.json(repository))
      .mockResolvedValueOnce(
        Response.json([
          {
            sha: "a".repeat(40),
            commit: {
              message: marker,
              author: { date: "2026-09-04T10:15:00Z" },
            },
          },
        ]),
      );

    await expect(
      createForgejoProvider(
        "https://forge.example.test",
        "token",
        request,
      ).ensureWorkspaceRepository({ name: "concord-01234567-context", marker }),
    ).resolves.toMatchObject({ id: 73, revision: "a".repeat(40) });
    expect(request.mock.calls.map(([, init]) => init?.method)).toEqual([
      "GET",
      "GET",
      "POST",
      "GET",
      "GET",
    ]);
  });

  it.each([
    [401, "git_forge_credential_revoked"],
    [503, "git_forge_unavailable"],
  ] as const)(
    "classifies HTTP %i without exposing secrets",
    async (status, code) => {
      const request = vi
        .fn<typeof fetch>()
        .mockResolvedValue(
          new Response("private response details", { status }),
        );
      const promise = createForgejoProvider(
        "https://forge.example.test",
        "secret-token",
        request,
      ).testConnection();

      const error = await promise.catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(ForgejoError);
      expect(error).toMatchObject({ code });
      expect(String(error)).not.toContain("secret-token");
      expect(String(error)).not.toContain("private response details");
    },
  );

  it("reports a rate-limit retry time", async () => {
    const request = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(null, {
        status: 429,
        headers: { "retry-after": "Thu, 03 Sep 2026 12:30:00 GMT" },
      }),
    );

    const error = await createForgejoProvider(
      "https://forge.example.test",
      "token",
      request,
    )
      .testConnection()
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ForgejoError);
    if (!(error instanceof ForgejoError))
      throw new Error("Expected ForgejoError");
    expect(error).toMatchObject({ code: "git_forge_rate_limited" });
    expect(error.retryAt).toEqual(new Date("2026-09-03T12:30:00.000Z"));
  });

  it("classifies network failures as unavailable", async () => {
    const request = vi
      .fn<typeof fetch>()
      .mockRejectedValue(new Error("connect ECONNREFUSED secret-token"));

    const error = await createForgejoProvider(
      "https://forge.example.test",
      "secret-token",
      request,
    )
      .listRepositories()
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ForgejoError);
    expect(error).toMatchObject({ code: "git_forge_unavailable" });
    expect(String(error)).not.toContain("secret-token");
  });

  it("updates an active Forgejo-compatible repository webhook found on a later page", async () => {
    const firstPage = Array.from({ length: 50 }, (_, index) => ({
      id: index + 1,
      type: "forgejo",
      active: true,
      config: { url: `https://callbacks.example.test/other-${index + 1}` },
    }));
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json(firstPage))
      .mockResolvedValueOnce(
        Response.json([
          {
            id: 72,
            type: "gitea",
            active: true,
            config: { url: "https://werkli.example.test/webhooks/forgejo" },
          },
        ]),
      )
      .mockResolvedValueOnce(Response.json({ id: 72 }));

    const result = await createForgejoProvider(
      "https://forge.example.test",
      "secret-token",
      request,
    ).ensureRepositoryWebhook({
      fullName: "product team/context repo",
      callbackUrl: "https://werkli.example.test/webhooks/forgejo",
      secret: "webhook-secret",
    });

    expect(result).toEqual({ id: 72 });
    expect(request.mock.calls.map(([url]) => url.toString())).toEqual([
      "https://forge.example.test/api/v1/repos/product%20team/context%20repo/hooks?limit=50&page=1",
      "https://forge.example.test/api/v1/repos/product%20team/context%20repo/hooks?limit=50&page=2",
      "https://forge.example.test/api/v1/repos/product%20team/context%20repo/hooks/72",
    ]);
    expect(request.mock.calls[2]?.[1]).toMatchObject({
      method: "PATCH",
      redirect: "error",
      headers: {
        accept: "application/json",
        authorization: "token secret-token",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        active: true,
        config: {
          url: "https://werkli.example.test/webhooks/forgejo",
          content_type: "json",
          secret: "webhook-secret",
        },
        events: [
          "push",
          "create",
          "delete",
          "pull_request",
          "pull_request_review_approved",
          "pull_request_review_rejected",
        ],
      }),
    });
  });

  it("creates a repository webhook when no active matching callback exists", async () => {
    const created = {
      id: 91,
      type: "forgejo",
      active: true,
      config: { url: "https://werkli.example.test/hook" },
    };
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        Response.json([
          {
            id: 5,
            type: "slack",
            active: true,
            config: { url: "https://werkli.example.test/webhooks/forgejo" },
          },
          {
            id: 6,
            type: "forgejo",
            active: false,
            config: { url: "https://werkli.example.test/webhooks/forgejo" },
          },
        ]),
      )
      .mockResolvedValueOnce(Response.json({ id: 91 }, { status: 201 }))
      .mockResolvedValueOnce(Response.json([created]))
      .mockResolvedValueOnce(Response.json({ id: 91 }));

    const result = await createForgejoProvider(
      "https://forge.example.test",
      "token",
      request,
    ).ensureRepositoryWebhook({
      fullName: "team/context",
      callbackUrl: "https://werkli.example.test/hook",
      secret: "secret",
    });

    expect(result).toEqual({ id: 91 });
    expect(request.mock.calls[1]?.[0].toString()).toBe(
      "https://forge.example.test/api/v1/repos/team/context/hooks",
    );
    expect(request.mock.calls[1]?.[1]).toMatchObject({
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        type: "forgejo",
        active: true,
        config: {
          url: "https://werkli.example.test/hook",
          content_type: "json",
          secret: "secret",
        },
        events: [
          "push",
          "create",
          "delete",
          "pull_request",
          "pull_request_review_approved",
          "pull_request_review_rejected",
        ],
      }),
    });
  });

  it("reuses the created callback on retry instead of posting a duplicate", async () => {
    const created = {
      id: 17,
      type: "forgejo",
      active: true,
      config: { url: "https://werkli.example.test/hook" },
    };
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json([]))
      .mockResolvedValueOnce(Response.json(created, { status: 201 }))
      .mockResolvedValueOnce(Response.json([created]))
      .mockResolvedValueOnce(Response.json({ id: 17 }))
      .mockResolvedValueOnce(Response.json([created]))
      .mockResolvedValueOnce(Response.json({ id: 17 }));
    const provider = createForgejoProvider(
      "https://forge.example.test",
      "token",
      request,
    );
    const input = {
      fullName: "team/context",
      callbackUrl: "https://werkli.example.test/hook",
      secret: "rotated-secret",
    };

    await expect(provider.ensureRepositoryWebhook(input)).resolves.toEqual({
      id: 17,
    });
    await expect(provider.ensureRepositoryWebhook(input)).resolves.toEqual({
      id: 17,
    });

    expect(
      request.mock.calls.filter(([, init]) => init?.method === "POST"),
    ).toHaveLength(1);
    expect(
      request.mock.calls.filter(([, init]) => init?.method === "PATCH"),
    ).toHaveLength(2);
  });

  it("converges concurrent matching callbacks to the lowest Forgejo hook ID", async () => {
    const callbackUrl = "https://werkli.example.test/hook";
    const canonical = {
      id: 17,
      type: "forgejo",
      active: true,
      config: { url: callbackUrl },
    };
    const duplicate = {
      id: 18,
      type: "forgejo",
      active: true,
      config: { url: callbackUrl },
    };
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json([]))
      .mockResolvedValueOnce(Response.json({ id: 18 }, { status: 201 }))
      .mockResolvedValueOnce(Response.json([canonical, duplicate]))
      .mockResolvedValueOnce(Response.json({ id: 17 }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));

    await expect(
      createForgejoProvider(
        "https://forge.example.test",
        "token",
        request,
      ).ensureRepositoryWebhook({
        fullName: "team/context",
        callbackUrl,
        secret: "secret",
      }),
    ).resolves.toEqual({ id: 17 });

    expect(request.mock.calls[3]?.[0].toString()).toMatch(/\/hooks\/17$/);
    expect(request.mock.calls[4]?.[0].toString()).toMatch(/\/hooks\/18$/);
    expect(request.mock.calls[4]?.[1]?.method).toBe("DELETE");
  });

  it("reuses an open or closed pull request with the same head, base, and operation marker", async () => {
    const otherPullRequests = Array.from({ length: 2 }, (_, index) =>
      pullRequestPayload({
        id: index + 1,
        number: index + 1,
        body: "Unrelated operation",
      }),
    );
    const existing = pullRequestPayload({
      id: 72,
      number: 19,
      body: "Published by Werkli\n\n<!-- concord-operation:operation-42 -->",
      state: "closed",
    });
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        Response.json(otherPullRequests, {
          headers: {
            link: '<https://forge.example.test/api/v1/repos/product/context/pulls?page=2>; rel="next"',
          },
        }),
      )
      .mockResolvedValueOnce(Response.json([existing]));

    const pullRequest = await createForgejoProvider(
      "https://forge.example.test",
      "token",
      request,
    ).findOperationPullRequest({
      fullName: "product team/context repo",
      head: "concord/draft-42",
      base: "main",
      operationId: "operation-42",
    });

    expect(pullRequest).toEqual({
      id: 72,
      number: 19,
      url: "https://forge.example.test/product/context/pulls/19",
      state: "closed",
      head: {
        ref: "concord/draft-42",
        revision: "abcdef0123456789abcdef0123456789abcdef01",
      },
      base: {
        ref: "main",
        revision: "0123456789abcdef0123456789abcdef01234567",
      },
      merged: false,
      mergeRevision: null,
    });
    expect(request.mock.calls.map(([url]) => url.toString())).toEqual([
      "https://forge.example.test/api/v1/repos/product%20team/context%20repo/pulls?state=all&limit=50&page=1",
      "https://forge.example.test/api/v1/repos/product%20team/context%20repo/pulls?state=all&limit=50&page=2",
    ]);
    expect(
      request.mock.calls.filter(([, init]) => init?.method === "POST"),
    ).toHaveLength(0);
  });

  it("creates one marked pull request and reuses it on retry", async () => {
    const created = pullRequestPayload({
      body: "Context changes\n\n<!-- werkli-operation:operation-7 -->",
    });
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json([]))
      .mockResolvedValueOnce(Response.json(created, { status: 201 }))
      .mockResolvedValueOnce(Response.json([created]));
    const provider = createForgejoProvider(
      "https://forge.example.test",
      "token",
      request,
    );
    const input = {
      fullName: "product/context",
      title: "Update context",
      body: "Context changes",
      head: "concord/draft-42",
      base: "main",
      operationId: "operation-7",
    };

    await expect(provider.ensurePullRequest(input)).resolves.toMatchObject({
      id: 91,
      number: 12,
      state: "open",
    });
    await expect(provider.ensurePullRequest(input)).resolves.toMatchObject({
      id: 91,
      number: 12,
      state: "open",
    });

    expect(
      request.mock.calls.filter(([, init]) => init?.method === "POST"),
    ).toHaveLength(1);
    expect(request.mock.calls[1]?.[1]).toMatchObject({
      method: "POST",
      body: JSON.stringify({
        title: "Update context",
        body: "Context changes\n\n<!-- werkli-operation:operation-7 -->",
        head: "concord/draft-42",
        base: "main",
      }),
    });
  });

  it.each([
    "team",
    "team/repository/extra",
    "team/",
    "../repository",
    "team/.",
  ])(
    "rejects invalid repository full name %s before making a request",
    async (fullName) => {
      const request = vi.fn<typeof fetch>();
      const provider = createForgejoProvider(
        "https://forge.example.test",
        "token",
        request,
      );

      await expect(
        provider.ensureRepositoryWebhook({
          fullName,
          callbackUrl: "https://werkli.example.test/hook",
          secret: "secret",
        }),
      ).rejects.toThrow("Invalid Forgejo repository full name");
      expect(request).not.toHaveBeenCalled();
    },
  );

  it.each([
    [403, "git_forge_credential_revoked"],
    [429, "git_forge_rate_limited"],
    [500, "git_forge_unavailable"],
  ] as const)(
    "classifies repository webhook HTTP %i without exposing the response",
    async (status, code) => {
      const request = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(Response.json([]))
        .mockResolvedValueOnce(
          new Response("private Forgejo error", { status }),
        );

      const error = await createForgejoProvider(
        "https://forge.example.test",
        "token",
        request,
      )
        .ensureRepositoryWebhook({
          fullName: "team/context",
          callbackUrl: "https://werkli.example.test/hook",
          secret: "secret",
        })
        .catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(ForgejoError);
      expect(error).toMatchObject({ code });
      expect(String(error)).not.toContain("private Forgejo error");
      expect(request.mock.calls[1]?.[1]?.method).toBe("POST");
    },
  );
});

const pullRequestPayload = (overrides: Record<string, unknown> = {}) => ({
  id: 91,
  number: 12,
  html_url: "https://forge.example.test/product/context/pulls/19",
  state: "open",
  body: "Context changes",
  head: {
    ref: "concord/draft-42",
    sha: "abcdef0123456789abcdef0123456789abcdef01",
  },
  base: { ref: "main", sha: "0123456789abcdef0123456789abcdef01234567" },
  merged: false,
  merge_commit_sha: null,
  updated_at: "2026-09-03T12:30:00Z",
  ...overrides,
});

describe("verifyForgejoWebhook", () => {
  it("verifies the raw request bytes against a sha256 HMAC", () => {
    const digest =
      "1cc8b99a4e55c34536b989e54720ed379fd864526bd428fa3246fcdc1540dc3e";

    expect(
      verifyForgejoWebhook(
        '{"ref":"refs/heads/main"}',
        digest,
        "webhook-secret",
      ),
    ).toBe(true);
    expect(
      verifyForgejoWebhook(
        '{"ref":"refs/heads/main"}',
        `sha256=${digest}`,
        "webhook-secret",
      ),
    ).toBe(true);
    expect(
      verifyForgejoWebhook(
        new TextEncoder().encode('{"ref":"refs/heads/dev"}'),
        digest,
        "webhook-secret",
      ),
    ).toBe(false);
    expect(
      verifyForgejoWebhook(
        '{"ref":"refs/heads/main"}',
        `md5=${digest}`,
        "webhook-secret",
      ),
    ).toBe(false);
  });

  it.each([
    null,
    "sha256=abc",
    "sha256=gggggggggggggggggggggggggggggggggggggggggggggggggggggggggggggggg",
  ])("returns false for malformed signature %s", (signature) => {
    expect(verifyForgejoWebhook("body", signature, "secret")).toBe(false);
  });
});

describe("normalizeForgejoPushEvent", () => {
  const revision = "0123456789abcdef0123456789abcdef01234567";
  const payload = {
    ref: "refs/heads/main",
    before: revision,
    after: "abcdef0123456789abcdef0123456789abcdef01",
    deleted: false,
    repository: { id: 42, updated_at: "2026-09-03T12:00:00Z" },
    head_commit: { timestamp: "2026-09-03T14:15:16+02:00" },
  };

  it("normalizes a valid push payload", () => {
    const { deleted: _deleted, ...forgejoPayload } = payload;
    expect(normalizeForgejoPushEvent(forgejoPayload)).toEqual({
      repositoryId: 42,
      ref: "refs/heads/main",
      before: revision,
      after: "abcdef0123456789abcdef0123456789abcdef01",
      deleted: false,
      sourceTimestamp: "2026-09-03T12:15:16.000Z",
    });
  });

  it("uses the repository timestamp for a deleted ref without a head commit", () => {
    expect(
      normalizeForgejoPushEvent({
        ...payload,
        deleted: true,
        head_commit: null,
      }),
    ).toMatchObject({
      deleted: true,
      sourceTimestamp: "2026-09-03T12:00:00.000Z",
    });
  });

  it.each([
    null,
    { ...payload, ref: "" },
    { ...payload, before: "abc" },
    { ...payload, after: revision.toUpperCase() },
    { ...payload, deleted: "false" },
    { ...payload, repository: { id: 0, updated_at: "2026-09-03T12:00:00Z" } },
    { ...payload, head_commit: { timestamp: 5 } },
    {
      ...payload,
      head_commit: { timestamp: "not-a-date" },
      repository: { id: 42, updated_at: "also-not-a-date" },
    },
  ])("rejects malformed payload %#", (invalidPayload) => {
    expect(() => normalizeForgejoPushEvent(invalidPayload)).toThrow(
      "Invalid Forgejo push event",
    );
  });
});

describe("normalizeForgejoBranchEvent", () => {
  const payload = {
    ref: "main",
    ref_type: "branch",
    sha: "abcdef0123456789abcdef0123456789abcdef01",
    repository: { id: 42, updated_at: "2026-09-03T12:00:00Z" },
  };

  it("normalizes branch creation at its exact revision", () => {
    expect(normalizeForgejoBranchEvent(payload, false)).toEqual({
      repositoryId: 42,
      ref: "refs/heads/main",
      before: "0".repeat(40),
      after: payload.sha,
      deleted: false,
      sourceTimestamp: "2026-09-03T12:00:00.000Z",
    });
  });

  it("normalizes branch deletion without requiring a revision", () => {
    const { sha: _sha, ...deletedPayload } = payload;
    expect(normalizeForgejoBranchEvent(deletedPayload, true)).toMatchObject({
      ref: "refs/heads/main",
      after: "0".repeat(40),
      deleted: true,
    });
  });

  it.each([
    null,
    { ...payload, ref: "" },
    { ...payload, ref_type: "commit" },
    { ...payload, sha: "abc" },
    { ...payload, repository: { id: 0, updated_at: "2026-09-03T12:00:00Z" } },
  ])("rejects malformed payload %#", (invalidPayload) => {
    expect(() => normalizeForgejoBranchEvent(invalidPayload, false)).toThrow(
      "Invalid Forgejo branch event",
    );
  });
});

describe("normalizeForgejoPullRequestEvent", () => {
  it.each(["invalid", undefined, "2026-09-03T12:30:00Z"])(
    "never reopens a closed edit with timestamp %s",
    (updated_at) => {
      expect(() =>
        normalizeForgejoPullRequestEvent({
          action: "edited",
          number: 12,
          repository: { id: 42 },
          pull_request: pullRequestPayload({ state: "closed", updated_at }),
        }),
      ).toThrow();
    },
  );
  it.each(["reopened", "closed"] as const)(
    "normalizes the %s lifecycle action with revisions needed for stale-target checks",
    (action) => {
      const merged = action === "closed";
      const payload = {
        action,
        number: 12,
        repository: { id: 42 },
        pull_request: pullRequestPayload({
          state: action === "closed" ? "closed" : "open",
          merged,
          merge_commit_sha: merged
            ? "fedcba9876543210fedcba9876543210fedcba98"
            : null,
        }),
      };

      for (const updated_at of [undefined, "invalid", "2026-02-30T12:00:00Z"])
        expect(() =>
          normalizeForgejoPullRequestEvent({
            ...payload,
            pull_request: { ...payload.pull_request, updated_at },
          }),
        ).toThrow();
      expect(normalizeForgejoPullRequestEvent(payload)).toEqual({
        repositoryId: 42,
        action,
        pullRequest: {
          id: 91,
          number: 12,
          url: "https://forge.example.test/product/context/pulls/19",
          state: action === "closed" ? "closed" : "open",
          head: {
            ref: "concord/draft-42",
            revision: "abcdef0123456789abcdef0123456789abcdef01",
          },
          base: {
            ref: "main",
            revision: "0123456789abcdef0123456789abcdef01234567",
          },
          merged,
          mergeRevision: merged
            ? "fedcba9876543210fedcba9876543210fedcba98"
            : null,
        },
        sourceTimestamp: "2026-09-03T12:30:00.000Z",
      });
    },
  );

  it.each([
    {
      action: "edited",
      number: 12,
      repository: { id: 42 },
      pull_request: pullRequestPayload(),
    },
    {
      action: "opened",
      number: 12,
      repository: { id: 0 },
      pull_request: pullRequestPayload(),
    },
    {
      action: "opened",
      number: 12,
      repository: { id: 42 },
      pull_request: pullRequestPayload({ state: "unknown" }),
    },
    {
      action: "opened",
      number: 12,
      repository: { id: 42 },
      pull_request: pullRequestPayload({ state: ["open"] }),
    },
    {
      action: "opened",
      number: 12,
      repository: { id: 42 },
      pull_request: pullRequestPayload({ head: { ref: "main", sha: "bad" } }),
    },
    {
      action: "closed",
      number: 12,
      repository: { id: 42 },
      pull_request: pullRequestPayload({ merged: true }),
    },
    {
      action: "opened",
      number: 12,
      repository: { id: 42 },
      pull_request: pullRequestPayload({ state: "closed" }),
    },
    {
      action: "opened",
      number: 13,
      repository: { id: 42 },
      pull_request: pullRequestPayload(),
    },
  ])("rejects malformed lifecycle payload %#", (payload) => {
    expect(() => normalizeForgejoPullRequestEvent(payload)).toThrow(
      "Invalid Forgejo pull request event",
    );
  });
});

describe("normalizeForgejoPullRequestReviewEvent", () => {
  it.each([
    ["pull_request_approved", "pull_request_review_approved", "approved"],
    ["pull_request_rejected", "pull_request_review_rejected", "rejected"],
  ] as const)("normalizes %s", (event, reviewType, action) => {
    expect(
      normalizeForgejoPullRequestReviewEvent(
        {
          action: "reviewed",
          number: 12,
          review: { type: reviewType, content: "Looks good" },
          sender: { login: "reviewer" },
          repository: { id: 42 },
          pull_request: pullRequestPayload(),
        },
        event,
      ),
    ).toEqual({
      repositoryId: 42,
      reviewer: "reviewer",
      action,
      pullRequest: expect.objectContaining({ id: 91, number: 12 }),
      sourceTimestamp: "2026-09-03T12:30:00.000Z",
    });
  });

  it("rejects a payload whose review type disagrees with the event", () => {
    expect(() =>
      normalizeForgejoPullRequestReviewEvent(
        {
          action: "reviewed",
          number: 12,
          review: { type: "reject", content: "Changes needed" },
          repository: { id: 42 },
          pull_request: pullRequestPayload(),
        },
        "pull_request_approved",
      ),
    ).toThrow("Invalid Forgejo pull request review event");
  });
});

describe("decryptRepositoryCredential", () => {
  const key = Buffer.alloc(32, 7).toString("base64");

  it("returns a schema-valid stored credential", () => {
    const encrypted = encryptRepositoryCredential(
      { username: "git", token: "secret" },
      key,
    );

    expect(decryptRepositoryCredential(encrypted, key)).toEqual({
      username: "git",
      token: "secret",
    });
  });

  it("rejects authenticated stored JSON that is not a repository credential", () => {
    const malformed = {
      username: "git",
      token: "",
      unexpected: true,
    } as unknown as RepositoryCredential;
    const encrypted = encryptRepositoryCredential(malformed, key);

    expect(() => decryptRepositoryCredential(encrypted, key)).toThrow();
  });
});

describe("GitForgeProvider abstraction", () => {
  it("dispatches provider and webhook adapter by type and rejects unknown providers", () => {
    const provider = createGitForgeProvider(
      "forgejo",
      "https://forge.example.test",
      "secret-token",
    );
    expect(provider.type).toBe("forgejo");
    const adapter = getGitForgeWebhookAdapter("forgejo");
    expect(adapter.type).toBe("forgejo");
    expect(
      adapter.extractHeaders({
        "x-forgejo-delivery": "del-1",
        "x-forgejo-event": "push",
        "x-forgejo-signature": "sig-1",
      }),
    ).toEqual({ deliveryId: "del-1", event: "push", signature: "sig-1" });
    expect(
      adapter.extractHeaders({ "x-forgejo-delivery": "del-1" }),
    ).toBeNull();
    expect(adapter.classifyEvent("push")).toBe("push");
    expect(adapter.classifyEvent("create")).toBe("branch_created");
    expect(adapter.classifyEvent("delete")).toBe("branch_deleted");
    expect(adapter.classifyEvent("pull_request")).toBe("pull_request");
    expect(adapter.classifyEvent("pull_request_approved")).toBe(
      "pull_request_review",
    );
    expect(adapter.classifyEvent("pull_request_rejected")).toBe(
      "pull_request_review",
    );
    expect(adapter.classifyEvent("ping")).toBe("ping");
    expect(adapter.classifyEvent("issues")).toBe("unsupported");

    expect(() => parseGitForgeType("unknown")).toThrow(
      "Unsupported git forge provider: unknown",
    );
  });

  it("supports branch, file content, PR CRUD, and merge operations via GitForgeProvider", async () => {
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ name: "feat/x" }, { status: 201 }))
      .mockResolvedValueOnce(new Response(null, { status: 404 }))
      .mockResolvedValueOnce(
        Response.json({ content: { sha: "abc" } }, { status: 201 }),
      )
      .mockResolvedValueOnce(
        Response.json({
          sha: "abc",
          encoding: "base64",
          content: Buffer.from("hello").toString("base64"),
        }),
      )
      .mockResolvedValueOnce(Response.json({}, { status: 200 }))
      .mockResolvedValueOnce(
        Response.json(
          {
            number: 7,
            html_url: "https://forge.example.test/team/app/pulls/7",
          },
          { status: 201 },
        ),
      )
      .mockResolvedValueOnce(
        Response.json({
          number: 7,
          title: "Add hello",
          body: "Body",
          state: "open",
          merged: false,
          head: { ref: "feat/x", sha: "a".repeat(40) },
          base: { ref: "main", sha: "b".repeat(40) },
          html_url: "https://forge.example.test/team/app/pulls/7",
        }),
      )
      .mockResolvedValueOnce(
        Response.json({
          definitions: {
            MergePullRequestOption: {
              properties: { head_commit_id: { type: "string" } },
            },
          },
        }),
      )
      .mockResolvedValueOnce(new Response(null, { status: 200 }));

    const provider = createGitForgeProvider(
      "forgejo",
      "https://forge.example.test",
      "secret-token",
      request,
    );

    await provider.createBranch("team/app", {
      name: "feat/x",
      fromRef: "main",
    });
    expect(
      await provider.getFileContent("team/app", "src/hello.ts", "feat/x"),
    ).toBeNull();
    await provider.writeFileContent("team/app", {
      path: "src/hello.ts",
      branch: "feat/x",
      content: "hello",
      message: "add",
    });
    expect(
      await provider.getFileContent("team/app", "src/hello.ts", "feat/x"),
    ).toEqual({ sha: "abc", content: "hello" });
    await provider.deleteFileContent("team/app", {
      path: "src/hello.ts",
      branch: "feat/x",
      sha: "abc",
      message: "del",
    });
    expect(
      await provider.createPullRequest("team/app", {
        title: "Add hello",
        body: "Body",
        head: "feat/x",
        base: "main",
      }),
    ).toEqual({
      number: 7,
      url: "https://forge.example.test/team/app/pulls/7",
    });
    expect(await provider.getPullRequest("team/app", 7)).toMatchObject({
      number: 7,
      title: "Add hello",
      headRef: "feat/x",
      baseRef: "main",
    });
    await provider.mergePullRequest("team/app", 7, {
      expectedHeadRevision: "a".repeat(40),
      strategy: "squash",
      deleteBranch: true,
    });

    expect(
      request.mock.calls.map(
        ([url, init]) => `${init?.method ?? "GET"} ${url}`,
      ),
    ).toEqual([
      "POST https://forge.example.test/api/v1/repos/team/app/branches",
      "GET https://forge.example.test/api/v1/repos/team/app/contents/src/hello.ts?ref=feat%2Fx",
      "POST https://forge.example.test/api/v1/repos/team/app/contents/src/hello.ts",
      "GET https://forge.example.test/api/v1/repos/team/app/contents/src/hello.ts?ref=feat%2Fx",
      "DELETE https://forge.example.test/api/v1/repos/team/app/contents/src/hello.ts",
      "POST https://forge.example.test/api/v1/repos/team/app/pulls",
      "GET https://forge.example.test/api/v1/repos/team/app/pulls/7",
      "GET https://forge.example.test/swagger.v1.json",
      "POST https://forge.example.test/api/v1/repos/team/app/pulls/7/merge",
    ]);
  });

  it("leaves merging to the host without an advertised head precondition", async () => {
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValue(Response.json({ definitions: {} }));
    const provider = createGitForgeProvider(
      "forgejo",
      "https://forge.example.test",
      "token",
      request,
    );
    await expect(
      provider.mergePullRequest("team/app", 7, {
        strategy: "merge",
        expectedHeadRevision: "a".repeat(40),
      }),
    ).rejects.toMatchObject({ status: 501 });
    expect(request).toHaveBeenCalledTimes(1);
    expect(request.mock.calls[0]?.[1]?.method).toBe("GET");
  });

  it("throws GitForgeRequestError with HTTP status on failed repo requests", async () => {
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response("branch exists", { status: 409 }));
    const provider = createGitForgeProvider(
      "forgejo",
      "https://forge.example.test",
      "secret-token",
      request,
    );

    await expect(
      provider.createBranch("team/app", { name: "main", fromRef: "main" }),
    ).rejects.toEqual(
      expect.objectContaining({
        name: "GitForgeRequestError",
        status: 409,
        bodySnippet: "branch exists",
      }),
    );
    await expect(
      provider.createBranch("team/app", { name: "main", fromRef: "main" }),
    ).rejects.toBeInstanceOf(GitForgeRequestError);
  });
});
