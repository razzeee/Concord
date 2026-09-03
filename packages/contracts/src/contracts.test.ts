import { describe, expect, it } from "vitest";
import { addWorkspaceMemberSchema, contextDraftPathSchema, contextDraftPublicationJobSchema, createWorkspaceSchema, forgejoConnectionSchema, forgejoConnectionStatusSchema, forgejoErrorCodeSchema, forgejoRepositorySelectionSchema, forgejoRepositorySummarySchema, forgejoWebhookDeliveryDedupeKey, forgejoWebhookDeliveryKeySchema, forgejoWebhookDeliveryStatusSchema, forgejoWebhookJobSchema, saveForgejoConnectionSchema, repositoryConnectionSchema, repositorySynchronizationJobSchema, resolveContextDraftSchema, testForgejoConnectionSchema, workspaceJobSchema, workspaceRoleSchema } from "./index.js";

describe("workspace contract", () => {
  it("requires the core capability", () => {
    const result = createWorkspaceSchema.safeParse({
      name: "Concord",
      slug: "concord",
      capabilities: ["product"],
    });
    expect(result.success).toBe(false);
  });

  it("rejects duplicate capabilities", () => {
    expect(createWorkspaceSchema.safeParse({ name: "Concord", slug: "concord", capabilities: ["core", "core"] }).success).toBe(false);
  });

  it("defines every workspace role", () => {
    expect(workspaceRoleSchema.options).toEqual(["owner", "product_contributor", "designer", "engineer", "reviewer", "viewer"]);
  });

  it("normalizes member email addresses", () => {
    expect(addWorkspaceMemberSchema.parse({ email: " Member@Example.com ", role: "viewer" }).email).toBe("member@example.com");
  });

  it("requires the requesting user in workspace jobs", () => {
    expect(workspaceJobSchema.safeParse({ workspaceId: crypto.randomUUID(), operationId: crypto.randomUUID(), action: "workspace.setup" }).success).toBe(false);
    expect(workspaceJobSchema.safeParse({ workspaceId: crypto.randomUUID(), operationId: crypto.randomUUID(), requestedByUserId: crypto.randomUUID(), action: "product.use" }).success).toBe(false);
  });

  it("keeps repository credentials out of public connections and queued jobs", () => {
    const connection = {
      id: crypto.randomUUID(),
      workspaceId: crypto.randomUUID(),
      kind: "context",
      url: "https://git.example/context.git",
      ref: "main",
      status: "never_synchronized",
      revision: null,
      sourceTimestamp: null,
      synchronizedAt: null,
      errorCode: null,
      provider: null,
    };
    expect(repositoryConnectionSchema.parse(connection)).toEqual(connection);
    expect(repositoryConnectionSchema.safeParse({ ...connection, credential: { token: "secret" } }).success).toBe(false);

    const job = {
      workspaceId: connection.workspaceId,
      connectionId: connection.id,
      generation: 1,
      operationId: crypto.randomUUID(),
      requestedByUserId: crypto.randomUUID(),
      action: "repositories.manage",
    };
    expect(repositorySynchronizationJobSchema.parse(job)).toEqual(job);
    expect(repositorySynchronizationJobSchema.safeParse({ ...job, credential: { token: "secret" } }).success).toBe(false);
  });

  it("requires nullable provider metadata on repository connections", () => {
    const connection = {
      id: crypto.randomUUID(),
      workspaceId: crypto.randomUUID(),
      kind: "context",
      url: "https://forge.example.test/team/context.git",
      ref: "main",
      status: "current",
      revision: "a".repeat(40),
      sourceTimestamp: "2026-09-03T12:00:00.000Z",
      synchronizedAt: "2026-09-03T12:01:00.000Z",
      errorCode: null,
      provider: {
        type: "forgejo",
        connectionId: crypto.randomUUID(),
        externalRepositoryId: 84,
        fullName: "team/context",
        defaultBranch: "main",
      },
    };

    expect(repositoryConnectionSchema.parse(connection)).toEqual(connection);
    const { provider: _, ...withoutProvider } = connection;
    expect(repositoryConnectionSchema.safeParse(withoutProvider).success).toBe(false);
  });

  it("defines strict accessible repository summaries and context/application selections", () => {
    const repository = { externalRepositoryId: 84, fullName: "team/context", defaultBranch: "main" };
    expect(forgejoRepositorySummarySchema.parse(repository)).toEqual(repository);
    expect(forgejoRepositorySummarySchema.safeParse({ ...repository, token: "secret-token" }).success).toBe(false);
    expect(forgejoRepositorySelectionSchema.parse({ kind: "context", externalRepositoryId: 84 })).toEqual({ kind: "context", externalRepositoryId: 84 });
    expect(forgejoRepositorySelectionSchema.parse({ kind: "primary_application", externalRepositoryId: 85 })).toEqual({ kind: "primary_application", externalRepositoryId: 85 });
    expect(forgejoRepositorySelectionSchema.safeParse({ kind: "other", externalRepositoryId: 84 }).success).toBe(false);
  });

  it("allows only canonical, traversal-safe draft paths and reference-only publication jobs", () => {
    expect(contextDraftPathSchema.parse("context/product/features/checkout.md")).toBe("context/product/features/checkout.md");
    expect(contextDraftPathSchema.safeParse("context/product/features/../../../outside.md").success).toBe(false);
    const job = { workspaceId: crypto.randomUUID(), draftId: crypto.randomUUID(), operationId: crypto.randomUUID(), requestedByUserId: crypto.randomUUID(), action: "product.use" };
    expect(contextDraftPublicationJobSchema.parse(job)).toEqual(job);
    expect(contextDraftPublicationJobSchema.safeParse({ ...job, content: "must remain in the draft record" }).success).toBe(false);
  });

  it("accepts only an explicit target revision and artifact for conflict resolution", () => {
    const artifact = { id: "feature-payments", type: "feature", title: "Payments", status: "active", owners: ["product@example.com"], capabilities: ["product"], relationships: [], markdown: "Resolved.\n" };
    const input = { targetRevision: "a".repeat(40), artifact };
    expect(resolveContextDraftSchema.parse(input)).toEqual(input);
    expect(resolveContextDraftSchema.safeParse({ ...input, conflicts: [], publicationOperationId: crypto.randomUUID() }).success).toBe(false);
  });
});

describe("Forgejo connection contract", () => {
  it("normalizes strict save and test input", () => {
    const input = { baseUrl: " https://forge.example.test/git/// ", token: "secret-token" };

    expect(saveForgejoConnectionSchema.parse(input)).toEqual({ baseUrl: "https://forge.example.test/git", token: "secret-token" });
    expect(testForgejoConnectionSchema.parse(input)).toEqual({ baseUrl: "https://forge.example.test/git", token: "secret-token" });
    expect(saveForgejoConnectionSchema.safeParse({ ...input, webhookSecret: "must-be-generated-server-side" }).success).toBe(false);
    expect(saveForgejoConnectionSchema.safeParse({ baseUrl: "https://user:password@forge.example.test", token: "secret-token" }).success).toBe(false);
    expect(saveForgejoConnectionSchema.safeParse({ baseUrl: "https://forge.example.test?token=secret", token: "secret-token" }).success).toBe(false);
  });

  it("exposes credential state without exposing either secret", () => {
    const connection = {
      id: crypto.randomUUID(),
      workspaceId: crypto.randomUUID(),
      baseUrl: "https://forge.example.test",
      account: { id: 42, username: "octo" },
      status: "current",
      errorCode: null,
      credentialConfigured: true,
      generation: 1,
      createdAt: "2026-09-03T12:00:00.000Z",
      updatedAt: "2026-09-03T12:00:00.000Z",
    };

    expect(forgejoConnectionSchema.parse(connection)).toEqual(connection);
    expect(forgejoConnectionSchema.safeParse({ ...connection, token: "secret-token" }).success).toBe(false);
    expect(forgejoConnectionSchema.safeParse({ ...connection, webhookSecret: "webhook-secret" }).success).toBe(false);
    expect(forgejoConnectionSchema.safeParse({ ...connection, apiTokenEncrypted: "ciphertext" }).success).toBe(false);
    expect(forgejoConnectionSchema.safeParse({ ...connection, webhookSecretEncrypted: "ciphertext" }).success).toBe(false);
  });

  it("defines stable provider status and error values", () => {
    expect(forgejoConnectionStatusSchema.options).toEqual(["current", "unavailable"]);
    expect(forgejoErrorCodeSchema.options).toEqual([
      "forgejo_credential_revoked",
      "forgejo_rate_limited",
      "forgejo_unavailable",
      "forgejo_invalid_webhook_signature",
      "forgejo_invalid_webhook_payload",
    ]);
    expect(forgejoWebhookDeliveryStatusSchema.options).toEqual(["pending", "processed", "ignored", "failed"]);
  });

  it("scopes delivery deduplication to a connection and queues references only", () => {
    const connectionId = crypto.randomUUID();
    const delivery = { connectionId, deliveryId: "delivery-123" };

    expect(forgejoWebhookDeliveryKeySchema.parse(delivery)).toEqual(delivery);
    expect(forgejoWebhookDeliveryDedupeKey(delivery)).toBe(`${connectionId}:delivery-123`);
    expect(forgejoWebhookDeliveryDedupeKey({ ...delivery, connectionId: crypto.randomUUID() })).not.toBe(forgejoWebhookDeliveryDedupeKey(delivery));
    expect(forgejoWebhookDeliveryDedupeKey({ ...delivery, deliveryId: "delivery-124" })).not.toBe(forgejoWebhookDeliveryDedupeKey(delivery));
    expect(forgejoWebhookJobSchema.parse(delivery)).toEqual(delivery);
    expect(forgejoWebhookJobSchema.safeParse({ ...delivery, rawBody: "{\"token\":\"secret\"}" }).success).toBe(false);
    expect(forgejoWebhookJobSchema.safeParse({ ...delivery, checksum: "a".repeat(64) }).success).toBe(false);
    expect(forgejoWebhookJobSchema.safeParse({ deliveryId: delivery.deliveryId }).success).toBe(false);
  });
});
