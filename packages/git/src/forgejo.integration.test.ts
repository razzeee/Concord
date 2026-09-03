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
    expect(names).toContain(process.env.FORGEJO_APPLICATION_REPOSITORY_FULL_NAME);
    expect(names).not.toContain(process.env.FORGEJO_OTHER_PRIVATE_REPOSITORY_FULL_NAME);
    expect(repositories.find((repository) => repository.fullName === process.env.FORGEJO_CONTEXT_REPOSITORY_FULL_NAME))
      .toMatchObject({
        id: Number(process.env.FORGEJO_CONTEXT_REPOSITORY_ID),
        defaultBranch: "main",
        permissions: { push: true, admin: true },
      });
  });

  it("creates one webhook and updates it on retry", async () => {
    const methods: string[] = [];
    const provider = createForgejoProvider(url!, token!, async (input, init) => {
      methods.push(init?.method ?? "GET");
      return fetch(input, init);
    });
    const callbackUrl = "http://api:4100/webhooks/forgejo/integration-test";
    const input = {
      fullName: process.env.FORGEJO_CONTEXT_REPOSITORY_FULL_NAME!,
      callbackUrl,
      secret: "first-integration-secret",
    };

    const created = await provider.ensureRepositoryWebhook(input);
    const updated = await provider.ensureRepositoryWebhook({ ...input, secret: "rotated-integration-secret" });

    expect(updated).toEqual(created);
    expect(methods.filter((method) => method === "POST")).toHaveLength(1);
    expect(methods.filter((method) => method === "PATCH")).toHaveLength(1);
    const response = await fetch(new URL(
      `/api/v1/repos/${input.fullName}/hooks`,
      url,
    ), { headers: { authorization: `token ${token}` } });
    expect(response.ok).toBe(true);
    const hooks = await response.json() as Array<{ id: number; active: boolean; config: { url: string }; events: string[] }>;
    expect(hooks.filter((hook) => hook.config.url === callbackUrl)).toEqual([
      expect.objectContaining({ id: created.id, active: true }),
    ]);
  });

  it("classifies an actually revoked credential", async () => {
    const revokedToken = process.env.FORGEJO_REVOKED_TEST_TOKEN;
    if (!revokedToken) throw new Error("FORGEJO_REVOKED_TEST_TOKEN is required");

    const error = await createForgejoProvider(url!, revokedToken).testConnection().catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ForgejoError);
    expect(error).toMatchObject({ code: "forgejo_credential_revoked" });
  });
});
