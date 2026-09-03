import { describe, expect, it, vi } from "vitest";
import type { RepositoryCredential } from "@concord/contracts";
import {
  createForgejoProvider,
  decryptRepositoryCredential,
  encryptRepositoryCredential,
  ForgejoError,
  normalizeForgejoBranchEvent,
  normalizeForgejoPushEvent,
  verifyForgejoWebhook,
} from "./index.js";

describe("createForgejoProvider", () => {
  it("tests a connection with a normalized base URL and safe request options", async () => {
    const request = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ id: 42, login: "octo" }));

    const provider = createForgejoProvider("https://forge.example.test/git/", "secret-token", request);

    await expect(provider.testConnection()).resolves.toEqual({ id: 42, username: "octo" });
    expect(request).toHaveBeenCalledOnce();
    const [url, init] = request.mock.calls[0]!;
    expect(url.toString()).toBe("https://forge.example.test/git/api/v1/user");
    expect(init).toMatchObject({
      method: "GET",
      redirect: "error",
      headers: { accept: "application/json", authorization: "token secret-token" },
    });
    expect(init?.signal).toBeInstanceOf(AbortSignal);
  });

  it("rejects credentials embedded in the base URL", () => {
    expect(() => createForgejoProvider("https://user:password@forge.example.test", "token"))
      .toThrow("Forgejo base URL must not contain credentials");
  });

  it("lists all accessible repositories across Forgejo pages", async () => {
    const firstPage = Array.from({ length: 50 }, (_, index) => ({
      id: index + 1,
      full_name: `team/repository-${index + 1}`,
      clone_url: `https://forge.example.test/team/repository-${index + 1}.git`,
      default_branch: "main",
      permissions: { pull: true, push: index === 0, admin: false },
    }));
    const lastRepository = {
      id: 51,
      full_name: "team/repository-51",
      clone_url: "https://forge.example.test/team/repository-51.git",
      default_branch: "trunk",
      permissions: { pull: true, push: true, admin: true },
    };
    const request = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json(firstPage))
      .mockResolvedValueOnce(Response.json([lastRepository]));

    const repositories = await createForgejoProvider("https://forge.example.test", "token", request).listRepositories();

    expect(repositories).toHaveLength(51);
    expect(repositories[0]).toEqual({
      id: 1,
      fullName: "team/repository-1",
      cloneUrl: "https://forge.example.test/team/repository-1.git",
      defaultBranch: "main",
      permissions: { push: true, admin: false },
    });
    expect(repositories[50]).toEqual({
      id: 51,
      fullName: "team/repository-51",
      cloneUrl: "https://forge.example.test/team/repository-51.git",
      defaultBranch: "trunk",
      permissions: { push: true, admin: true },
    });
    expect(request.mock.calls.map(([url]) => url.toString())).toEqual([
      "https://forge.example.test/api/v1/user/repos?limit=50&page=1",
      "https://forge.example.test/api/v1/user/repos?limit=50&page=2",
    ]);
  });

  it.each([
    [401, "forgejo_credential_revoked"],
    [403, "forgejo_credential_revoked"],
    [503, "forgejo_unavailable"],
  ] as const)("classifies HTTP %i without exposing secrets", async (status, code) => {
    const request = vi.fn<typeof fetch>().mockResolvedValue(new Response("private response details", { status }));
    const promise = createForgejoProvider("https://forge.example.test", "secret-token", request).testConnection();

    const error = await promise.catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ForgejoError);
    expect(error).toMatchObject({ code });
    expect(String(error)).not.toContain("secret-token");
    expect(String(error)).not.toContain("private response details");
  });

  it("reports a rate-limit retry time", async () => {
    const request = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, {
      status: 429,
      headers: { "retry-after": "Thu, 03 Sep 2026 12:30:00 GMT" },
    }));

    const error = await createForgejoProvider("https://forge.example.test", "token", request)
      .testConnection()
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ForgejoError);
    if (!(error instanceof ForgejoError)) throw new Error("Expected ForgejoError");
    expect(error).toMatchObject({ code: "forgejo_rate_limited" });
    expect(error.retryAt).toEqual(new Date("2026-09-03T12:30:00.000Z"));
  });

  it("classifies network failures as unavailable", async () => {
    const request = vi.fn<typeof fetch>().mockRejectedValue(new Error("connect ECONNREFUSED secret-token"));

    const error = await createForgejoProvider("https://forge.example.test", "secret-token", request)
      .listRepositories()
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ForgejoError);
    expect(error).toMatchObject({ code: "forgejo_unavailable" });
    expect(String(error)).not.toContain("secret-token");
  });

  it("updates an active Forgejo-compatible repository webhook found on a later page", async () => {
    const firstPage = Array.from({ length: 50 }, (_, index) => ({
      id: index + 1,
      type: "forgejo",
      active: true,
      config: { url: `https://callbacks.example.test/other-${index + 1}` },
    }));
    const request = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json(firstPage))
      .mockResolvedValueOnce(Response.json([
        { id: 72, type: "gitea", active: true, config: { url: "https://concord.example.test/webhooks/forgejo" } },
      ]))
      .mockResolvedValueOnce(Response.json({ id: 72 }));

    const result = await createForgejoProvider("https://forge.example.test", "secret-token", request)
      .ensureRepositoryWebhook({
        fullName: "product team/context repo",
        callbackUrl: "https://concord.example.test/webhooks/forgejo",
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
          url: "https://concord.example.test/webhooks/forgejo",
          content_type: "json",
          secret: "webhook-secret",
        },
        events: ["push", "create", "delete"],
      }),
    });
  });

  it("creates a repository webhook when no active matching callback exists", async () => {
    const request = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json([
        { id: 5, type: "slack", active: true, config: { url: "https://concord.example.test/webhooks/forgejo" } },
        { id: 6, type: "forgejo", active: false, config: { url: "https://concord.example.test/webhooks/forgejo" } },
      ]))
      .mockResolvedValueOnce(Response.json({ id: 91 }, { status: 201 }));

    const result = await createForgejoProvider("https://forge.example.test", "token", request)
      .ensureRepositoryWebhook({ fullName: "team/context", callbackUrl: "https://concord.example.test/hook", secret: "secret" });

    expect(result).toEqual({ id: 91 });
    expect(request.mock.calls[1]?.[0].toString()).toBe("https://forge.example.test/api/v1/repos/team/context/hooks");
    expect(request.mock.calls[1]?.[1]).toMatchObject({
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        type: "forgejo",
        active: true,
        config: { url: "https://concord.example.test/hook", content_type: "json", secret: "secret" },
        events: ["push", "create", "delete"],
      }),
    });
  });

  it("reuses the created callback on retry instead of posting a duplicate", async () => {
    const created = { id: 17, type: "forgejo", active: true, config: { url: "https://concord.example.test/hook" } };
    const request = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json([]))
      .mockResolvedValueOnce(Response.json(created, { status: 201 }))
      .mockResolvedValueOnce(Response.json([created]))
      .mockResolvedValueOnce(Response.json({ id: 17 }));
    const provider = createForgejoProvider("https://forge.example.test", "token", request);
    const input = { fullName: "team/context", callbackUrl: "https://concord.example.test/hook", secret: "rotated-secret" };

    await expect(provider.ensureRepositoryWebhook(input)).resolves.toEqual({ id: 17 });
    await expect(provider.ensureRepositoryWebhook(input)).resolves.toEqual({ id: 17 });

    expect(request.mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(1);
    expect(request.mock.calls.filter(([, init]) => init?.method === "PATCH")).toHaveLength(1);
  });

  it.each(["team", "team/repository/extra", "/repository", "team/", "../repository", "team/.."])(
    "rejects invalid repository full name %s before making a request",
    async (fullName) => {
      const request = vi.fn<typeof fetch>();
      const provider = createForgejoProvider("https://forge.example.test", "token", request);

      await expect(provider.ensureRepositoryWebhook({ fullName, callbackUrl: "https://concord.example.test/hook", secret: "secret" }))
        .rejects.toThrow("Invalid Forgejo repository full name");
      expect(request).not.toHaveBeenCalled();
    },
  );

  it.each([
    [403, "forgejo_credential_revoked"],
    [429, "forgejo_rate_limited"],
    [500, "forgejo_unavailable"],
  ] as const)("classifies repository webhook HTTP %i without exposing the response", async (status, code) => {
    const request = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json([]))
      .mockResolvedValueOnce(new Response("private Forgejo error", { status }));

    const error = await createForgejoProvider("https://forge.example.test", "token", request)
      .ensureRepositoryWebhook({ fullName: "team/context", callbackUrl: "https://concord.example.test/hook", secret: "secret" })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ForgejoError);
    expect(error).toMatchObject({ code });
    expect(String(error)).not.toContain("private Forgejo error");
    expect(request.mock.calls[1]?.[1]?.method).toBe("POST");
  });
});

describe("verifyForgejoWebhook", () => {
  it("verifies the raw request bytes against a sha256 HMAC", () => {
    const digest = "1cc8b99a4e55c34536b989e54720ed379fd864526bd428fa3246fcdc1540dc3e";

    expect(verifyForgejoWebhook('{"ref":"refs/heads/main"}', digest, "webhook-secret")).toBe(true);
    expect(verifyForgejoWebhook('{"ref":"refs/heads/main"}', `sha256=${digest}`, "webhook-secret")).toBe(true);
    expect(verifyForgejoWebhook(new TextEncoder().encode('{"ref":"refs/heads/dev"}'), digest, "webhook-secret")).toBe(false);
  });

  it.each([
    null,
    "",
    "md5=1cc8b99a4e55c34536b989e54720ed379fd864526bd428fa3246fcdc1540dc3e",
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
    expect(normalizeForgejoPushEvent({ ...payload, deleted: true, head_commit: null })).toMatchObject({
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
    { ...payload, head_commit: { timestamp: "not-a-date" }, repository: { id: 42, updated_at: "also-not-a-date" } },
  ])("rejects malformed payload %#", (invalidPayload) => {
    expect(() => normalizeForgejoPushEvent(invalidPayload)).toThrow("Invalid Forgejo push event");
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
    expect(() => normalizeForgejoBranchEvent(invalidPayload, false)).toThrow("Invalid Forgejo branch event");
  });
});

describe("decryptRepositoryCredential", () => {
  const key = Buffer.alloc(32, 7).toString("base64");

  it("returns a schema-valid stored credential", () => {
    const encrypted = encryptRepositoryCredential({ username: "git", token: "secret" }, key);

    expect(decryptRepositoryCredential(encrypted, key)).toEqual({ username: "git", token: "secret" });
  });

  it("rejects authenticated stored JSON that is not a repository credential", () => {
    const malformed = { username: "git", token: "", unexpected: true } as unknown as RepositoryCredential;
    const encrypted = encryptRepositoryCredential(malformed, key);

    expect(() => decryptRepositoryCredential(encrypted, key)).toThrow();
  });
});
