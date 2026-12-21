import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { createForgejoProvider, ForgejoError } from "./forgejo.js";

const url = process.env.FORGEJO_TEST_URL;
const token = process.env.FORGEJO_TEST_TOKEN;
const integration = url && token ? describe : describe.skip;

integration("Forgejo provider integration", () => {
  it("identifies the credential and lists only its accessible private repositories", async () => {
    const provider = createForgejoProvider(url!, token!);
    await expect(provider.testConnection()).resolves.toMatchObject({
      username: process.env.FORGEJO_TEST_USERNAME,
    });

    const repositories = await provider.listRepositories();
    const names = repositories.map((repository) => repository.fullName);

    expect(names).toContain(process.env.FORGEJO_CONTEXT_REPOSITORY_FULL_NAME);
    expect(names).toContain(
      process.env.FORGEJO_APPLICATION_REPOSITORY_FULL_NAME,
    );
    expect(names).not.toContain(
      process.env.FORGEJO_OTHER_PRIVATE_REPOSITORY_FULL_NAME,
    );
    expect(
      repositories.find(
        (repository) =>
          repository.fullName ===
          process.env.FORGEJO_CONTEXT_REPOSITORY_FULL_NAME,
      ),
    ).toMatchObject({
      id: Number(process.env.FORGEJO_CONTEXT_REPOSITORY_ID),
      defaultBranch: "main",
      permissions: { push: true, admin: true },
    });
  });

  it("creates and recovers one initialized workspace repository", async () => {
    const provider = createForgejoProvider(url!, token!);
    const name = `concord-integration-${randomUUID().slice(0, 8)}`;
    const input = { name, marker: `concord-integration:${name}` };

    const created = await provider.ensureWorkspaceRepository(input);
    const recovered = await provider.ensureWorkspaceRepository(input);

    expect(created).toMatchObject({
      fullName: `${process.env.FORGEJO_TEST_USERNAME}/${name}`,
      defaultBranch: "main",
      permissions: { push: true, admin: true },
    });
    expect(created.revision).toMatch(/^[0-9a-f]{40,64}$/);
    expect(new Date(created.sourceTimestamp).toISOString()).toBe(
      created.sourceTimestamp,
    );
    expect(recovered).toEqual(created);
  });

  it("creates one webhook and updates it on retry", async () => {
    const methods: string[] = [];
    const provider = createForgejoProvider(
      url!,
      token!,
      async (input, init) => {
        methods.push(init?.method ?? "GET");
        return fetch(input, init);
      },
    );
    const callbackUrl = "http://api:4100/webhooks/forgejo/integration-test";
    const input = {
      fullName: process.env.FORGEJO_CONTEXT_REPOSITORY_FULL_NAME!,
      callbackUrl,
      secret: "first-integration-secret",
    };

    const created = await provider.ensureRepositoryWebhook(input);
    const updated = await provider.ensureRepositoryWebhook({
      ...input,
      secret: "rotated-integration-secret",
    });

    expect(updated).toEqual(created);
    expect(methods.filter((method) => method === "POST")).toHaveLength(1);
    expect(methods.filter((method) => method === "PATCH")).toHaveLength(2);
    const response = await fetch(
      new URL(`/api/v1/repos/${input.fullName}/hooks`, url),
      { headers: { authorization: `token ${token}` } },
    );
    expect(response.ok).toBe(true);
    const hooks = (await response.json()) as Array<{
      id: number;
      active: boolean;
      config: { url: string };
      events: string[];
    }>;
    expect(hooks.filter((hook) => hook.config.url === callbackUrl)).toEqual([
      expect.objectContaining({
        id: created.id,
        active: true,
        events: expect.arrayContaining([
          "push",
          "create",
          "delete",
          "pull_request",
          "pull_request_review_approved",
          "pull_request_review_rejected",
        ]),
      }),
    ]);
  });

  it("recovers one pull request to a protected branch after a lost reply and after merge", async () => {
    const fullName = process.env.FORGEJO_CONTEXT_REPOSITORY_FULL_NAME!;
    const operationId = `integration-${randomUUID()}`;
    const head = `concord/${operationId}`;
    const base = `review-${operationId}`;
    const api = async (
      method: "GET" | "POST",
      path: string,
      body?: unknown,
    ) => {
      const response = await fetch(
        new URL(`/api/v1/repos/${fullName}/${path}`, url),
        {
          method,
          headers: {
            authorization: `token ${token}`,
            ...(body === undefined
              ? {}
              : { "content-type": "application/json" }),
          },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        },
      );
      if (!response.ok) {
        throw new Error(
          `Forgejo ${method} ${path} failed (${response.status}): ${await response.text()}`,
        );
      }
      return response;
    };

    await api("POST", "branches", {
      new_branch_name: base,
      old_branch_name: "main",
    });
    await api("POST", "branch_protections", {
      rule_name: base,
      enable_push: false,
    });
    expect(await (await api("GET", `branches/${base}`)).json()).toMatchObject({
      protected: true,
      effective_branch_protection_name: base,
    });
    await api("POST", "branches", {
      new_branch_name: head,
      old_branch_name: base,
    });
    await api("POST", `contents/ticket-08-${operationId}.md`, {
      branch: head,
      message: `Exercise pull request integration ${operationId}`,
      content: Buffer.from(
        "Live Forgejo pull request integration coverage.\n",
      ).toString("base64"),
    });

    const providerMethods: string[] = [];
    let dropped = false;
    const provider = createForgejoProvider(
      url!,
      token!,
      async (input, init) => {
        providerMethods.push(init?.method ?? "GET");
        const response = await fetch(input, init);
        if (init?.method === "POST" && response.ok && !dropped) {
          dropped = true;
          await response.body?.cancel();
          throw new Error("Lost Forgejo reply");
        }
        return response;
      },
    );
    const input = {
      fullName,
      title: `Ticket 08 integration ${operationId}`,
      body: "Created by the Werkli Forgejo integration test.",
      head,
      base,
      operationId,
    };

    await expect(provider.ensurePullRequest(input)).rejects.toMatchObject({
      code: "git_forge_unavailable",
    });
    expect(dropped).toBe(true);
    const created = await provider.ensurePullRequest(input);
    const retried = await provider.ensurePullRequest(input);

    expect(retried).toEqual(created);
    expect(created).toMatchObject({
      state: "open",
      merged: false,
      mergeRevision: null,
      head: { ref: head },
      base: { ref: base },
    });
    expect(providerMethods.filter((method) => method === "POST")).toHaveLength(
      1,
    );

    const matchingPullRequests: unknown[] = [];
    for (let page = 1; ; page += 1) {
      const pullRequests: unknown = await (
        await api("GET", `pulls?state=all&limit=50&page=${page}`)
      ).json();
      if (!Array.isArray(pullRequests))
        throw new Error("Forgejo returned an invalid pull request list");
      matchingPullRequests.push(
        ...pullRequests.filter((pullRequest) => {
          if (typeof pullRequest !== "object" || pullRequest === null)
            return false;
          const value = pullRequest as Record<string, unknown>;
          const pullHead = value.head as Record<string, unknown> | undefined;
          const pullBase = value.base as Record<string, unknown> | undefined;
          return (
            pullHead?.ref === head &&
            pullBase?.ref === base &&
            typeof value.body === "string" &&
            value.body.includes(`<!-- werkli-operation:${operationId} -->`)
          );
        }),
      );
      if (pullRequests.length < 50) break;
    }
    expect(matchingPullRequests).toEqual([
      expect.objectContaining({ id: created.id, number: created.number }),
    ]);

    await expect
      .poll(async () => (await api("GET", `pulls/${created.number}`)).json(), {
        timeout: 10_000,
      })
      .toMatchObject({ mergeable: true });
    await api("POST", `pulls/${created.number}/merge`, { Do: "merge" });
    const recovered = await createForgejoProvider(
      url!,
      token!,
    ).ensurePullRequest(input);

    expect(recovered).toMatchObject({
      id: created.id,
      number: created.number,
      state: "closed",
      merged: true,
      head: created.head,
      mergeRevision: expect.stringMatching(/^[0-9a-f]{40,64}$/),
    });
  }, 30_000);

  it("classifies an actually revoked credential", async () => {
    const revokedToken = process.env.FORGEJO_REVOKED_TEST_TOKEN;
    if (!revokedToken)
      throw new Error("FORGEJO_REVOKED_TEST_TOKEN is required");

    const error = await createForgejoProvider(url!, revokedToken)
      .testConnection()
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ForgejoError);
    expect(error).toMatchObject({ code: "git_forge_credential_revoked" });
  });
});
