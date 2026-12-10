import { createServer, type Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  createGitForgeProvider,
  getGitForgeWebhookAdapter,
  gitHttpUsername,
} from "@concord/git";
import { forgeDelivery } from "./delivery.js";

describe("GitLab v4 mock HTTP server integration", () => {
  let server: Server;
  let baseUrl: string;
  const calls: Array<{
    method: string;
    url: string;
    token: string | undefined;
  }> = [];
  const headSha = "a".repeat(40);
  const baseSha = "b".repeat(40);
  const squashSha = "c".repeat(40);
  let nextHookId = 100;
  const hooks: Array<{ id: number; url: string; token?: string | undefined }> =
    [];

  beforeAll(async () => {
    server = createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
      const raw = Buffer.concat(chunks).toString("utf8");
      const body = raw ? (JSON.parse(raw) as Record<string, unknown>) : null;
      const url = req.url ?? "";
      const method = req.method ?? "GET";
      const token =
        typeof req.headers["private-token"] === "string"
          ? req.headers["private-token"]
          : undefined;
      calls.push({ method, url, token });

      const send = (status: number, payload: unknown) => {
        res.writeHead(status, { "content-type": "application/json" });
        res.end(JSON.stringify(payload));
      };

      if (token !== "glpat-valid") {
        return send(401, { message: "401 Unauthorized" });
      }
      if (method === "GET" && url === "/gitlab/api/v4/user") {
        return send(200, { id: 42, username: "selfhosted-bot" });
      }
      if (
        method === "GET" &&
        url.startsWith("/gitlab/api/v4/projects?membership=true&archived=false")
      ) {
        return send(200, [
          {
            id: 701,
            path_with_namespace: "acme/platform/context",
            http_url_to_repo:
              "https://external-proxy.acme.test/gitlab/acme/platform/context.git",
            default_branch: "main",
            permissions: {
              project_access: { access_level: 40 },
              group_access: null,
            },
          },
        ]);
      }
      if (
        method === "GET" &&
        url.startsWith(
          "/gitlab/api/v4/projects/acme%2Fplatform%2Fcontext/hooks",
        )
      ) {
        return send(200, hooks);
      }
      if (
        method === "POST" &&
        url === "/gitlab/api/v4/projects/acme%2Fplatform%2Fcontext/hooks"
      ) {
        const hook = {
          id: ++nextHookId,
          url: String(body?.url ?? ""),
          token: typeof body?.token === "string" ? body.token : undefined,
        };
        hooks.push(hook);
        return send(201, hook);
      }
      if (
        method === "GET" &&
        url.startsWith(
          "/gitlab/api/v4/projects/acme%2Fplatform%2Fcontext/merge_requests?state=all",
        )
      ) {
        return send(200, []);
      }
      if (
        method === "POST" &&
        url ===
          "/gitlab/api/v4/projects/acme%2Fplatform%2Fcontext/merge_requests"
      ) {
        return send(201, {
          id: 5001,
          iid: 9,
          title: body?.title ?? "",
          description: body?.description ?? "",
          state: "opened",
          source_branch: body?.source_branch ?? "concord/draft",
          target_branch: body?.target_branch ?? "main",
          web_url:
            "https://external-proxy.acme.test/gitlab/acme/platform/context/-/merge_requests/9",
          diff_refs: { head_sha: headSha, base_sha: baseSha },
          merge_commit_sha: null,
          created_at: "2026-12-04T12:00:00Z",
          updated_at: "2026-12-04T12:00:00Z",
        });
      }
      if (
        method === "GET" &&
        url.startsWith(
          "/gitlab/api/v4/projects/acme%2Fplatform%2Fcontext/merge_requests/9/diffs",
        )
      ) {
        return send(200, [
          {
            old_path: "context/product/story.md",
            new_path: "context/product/story.md",
            new_file: false,
            deleted_file: false,
            renamed_file: false,
            diff: "@@ -1 +1,2 @@\n # Story\n+Added acceptance criteria\n",
          },
        ]);
      }
      if (
        method === "GET" &&
        url.startsWith(
          `/gitlab/api/v4/projects/acme%2Fplatform%2Fcontext/pipelines?sha=${headSha}`,
        )
      ) {
        return send(200, [{ id: 88, status: "success" }]);
      }
      if (
        method === "PUT" &&
        url ===
          "/gitlab/api/v4/projects/acme%2Fplatform%2Fcontext/merge_requests/9/merge"
      ) {
        if (body?.sha !== headSha)
          return send(409, { message: "Head changed" });
        return send(200, { id: 5001, iid: 9, state: "merged" });
      }
      return send(404, { message: "Not found" });
    });

    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", () => resolve()),
    );
    const address = server.address();
    if (!address || typeof address === "string") {
      throw new Error("Mock GitLab server failed to bind");
    }
    baseUrl = `http://127.0.0.1:${address.port}/gitlab`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it("exercises sub-path self-hosted GitLab repos, webhooks, MRs, diffs, CI status, and webhook adapter", async () => {
    const provider = createGitForgeProvider("gitlab", baseUrl, "glpat-valid");

    const account = await provider.testConnection();
    expect(account).toEqual({ id: 42, username: "selfhosted-bot" });
    expect(gitHttpUsername("gitlab", account.username)).toBe("oauth2");

    const repos = await provider.listRepositories();
    expect(repos).toEqual([
      {
        id: 701,
        fullName: "acme/platform/context",
        cloneUrl: `${baseUrl}/acme/platform/context.git`,
        defaultBranch: "main",
        permissions: { push: true, admin: true },
      },
    ]);

    const hook = await provider.ensureRepositoryWebhook({
      fullName: "acme/platform/context",
      callbackUrl: "https://concord.example/api/webhooks/git-forge/wh-1",
      secret: "wh-secret-123",
    });
    expect(hook.id).toBeGreaterThan(100);
    expect(hooks[0]).toMatchObject({
      url: "https://concord.example/api/webhooks/git-forge/wh-1",
      token: "wh-secret-123",
    });

    const mr = await provider.ensurePullRequest({
      fullName: "acme/platform/context",
      title: "Concord context review: Story",
      body: "Review draft",
      head: "concord/draft-1",
      base: "main",
      operationId: "op-99",
    });
    expect(mr).toMatchObject({
      id: 5001,
      number: 9,
      state: "open",
      merged: false,
      url: "https://external-proxy.acme.test/gitlab/acme/platform/context/-/merge_requests/9",
    });

    const delivery = forgeDelivery(
      "gitlab",
      baseUrl,
      "acme/platform/context",
      "glpat-valid",
    );
    const diff = await delivery.pullRequestDiff(9);
    expect(diff.changedFiles).toEqual([
      {
        path: "context/product/story.md",
        status: "M",
        additions: 1,
        deletions: 0,
      },
    ]);
    expect(await delivery.commitStatus(headSha)).toBe("success");

    await expect(
      provider.mergePullRequest("acme/platform/context", 9, {
        strategy: "merge",
        expectedHeadRevision: baseSha,
      }),
    ).rejects.toMatchObject({ status: 409 });
    await provider.mergePullRequest("acme/platform/context", 9, {
      expectedHeadRevision: headSha,
      strategy: "squash",
      deleteBranch: true,
    });

    const adapter = getGitForgeWebhookAdapter("gitlab");
    const squashBody = JSON.stringify({
      user: { username: "reviewer" },
      project: { id: 701 },
      object_attributes: {
        id: 5001,
        iid: 9,
        action: "merge",
        state: "merged",
        url: mr.url,
        source_branch: "concord/draft-1",
        target_branch: "main",
        last_commit: { id: headSha },
        merge_commit_sha: null,
        squash_commit_sha: squashSha,
        updated_at: "2026-12-04T12:10:00Z",
      },
    });
    const headers = adapter.extractHeaders(
      {
        "x-gitlab-event": "Merge Request Hook",
        "x-gitlab-event-uuid": "evt-merge-1",
        "x-gitlab-token": "wh-secret-123",
      },
      squashBody,
    );
    expect(headers).toEqual({
      deliveryId: "evt-merge-1",
      event: "Merge Request Hook",
      signature: "wh-secret-123",
    });
    expect(
      adapter.verifySignature(squashBody, headers?.signature, "wh-secret-123"),
    ).toBe(true);
    const parsed = JSON.parse(squashBody) as unknown;
    expect(adapter.classifyEvent(headers!.event, parsed)).toBe("pull_request");
    expect(adapter.normalizePullRequestEvent(parsed)).toMatchObject({
      repositoryId: 701,
      action: "closed",
      pullRequest: {
        id: 5001,
        number: 9,
        merged: true,
        mergeRevision: squashSha,
      },
    });
  });
});
