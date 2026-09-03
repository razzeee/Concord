import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { eq, sql } from "drizzle-orm";
import { auditEvents, contextDrafts, createDatabase, forgejoConnections, forgejoWebhookDeliveries, jobOutbox, migrateDatabase, repositoryConnections, repositoryRevisions, sessionEvents, users, workspaceMemberships, workspaces } from "@concord/database";
import { encryptRepositoryCredential, ForgejoError, RepositoryPublicationError, type RepositoryDraftPublisher, type RepositoryResolver } from "@concord/git";
import { dispatchOutbox, processContextDraftPublication, processForgejoWebhookDelivery, processRepositorySynchronization, processWorkspaceCreated, startWorker } from "./service.js";

const databaseUrl = process.env.TEST_DATABASE_URL;
const integration = databaseUrl ? describe : describe.skip;

integration("workspace worker durability", () => {
  const database = createDatabase(databaseUrl ?? "postgres://unused:unused@127.0.0.1:1/unused");
  let workspaceId: string;
  let userId: string;
  const encryptionKey = Buffer.alloc(32, 9).toString("base64");

  beforeAll(() => migrateDatabase(databaseUrl!));
  beforeEach(async () => {
    try {
      await database.db.execute(sql`delete from pgboss.job where name in ('workspace-created', 'repository-synchronize', 'context-draft-publish', 'forgejo-webhook')`);
    } catch (error) {
      if (!(error instanceof Error && "cause" in error && (error.cause as { code?: string } | undefined)?.code === "42P01")) throw error;
    }
    await database.db.execute(sql`truncate table context_drafts, repository_revisions, forgejo_webhook_deliveries, repository_connections, forgejo_connections, job_outbox, session_events, audit_events, workspace_memberships, workspaces, sessions, users restart identity cascade`);
    const [user] = await database.db.insert(users).values({ email: "worker@example.com", name: "Worker", passwordHash: "unused" }).returning();
    const [workspace] = await database.db.insert(workspaces).values({ name: "Worker", slug: "worker", capabilities: ["core"] }).returning();
    await database.db.insert(workspaceMemberships).values({ workspaceId: workspace!.id, userId: user!.id, role: "owner" });
    workspaceId = workspace!.id;
    userId = user!.id;
  });
  afterAll(() => database.pool.end());

  test("successful outbox dispatch is not sent twice", async () => {
    const operationId = crypto.randomUUID();
    const payload = { workspaceId, operationId, requestedByUserId: userId, action: "workspace.setup" };
    await database.db.insert(jobOutbox).values({ id: operationId, queue: "workspace-created", payload });
    const sender = { send: vi.fn(async () => "job-id") };

    await dispatchOutbox(database.db, sender);
    await dispatchOutbox(database.db, sender);

    expect(sender.send).toHaveBeenCalledOnce();
    expect(sender.send).toHaveBeenCalledWith("workspace-created", payload, { singletonKey: operationId });
    const [outbox] = await database.db.select().from(jobOutbox).where(eq(jobOutbox.id, operationId));
    expect(outbox?.dispatchedAt).toBeInstanceOf(Date);
  });

  test("job retries produce one visible result per outbox operation", async () => {
    const data = { workspaceId, operationId: crypto.randomUUID(), requestedByUserId: userId, action: "workspace.setup" as const };
    await processWorkspaceCreated(database.db, data, "first-job-id");
    await processWorkspaceCreated(database.db, data, "retry-job-id");

    const events = await database.db.select().from(sessionEvents).where(eq(sessionEvents.workspaceId, workspaceId));
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ type: "workspace.ready", operationKey: `workspace-created:${data.operationId}`, payload: { jobId: "first-job-id", operationId: data.operationId } });
    expect(await database.db.select().from(auditEvents).where(eq(auditEvents.workspaceId, workspaceId))).toMatchObject([{ action: "workspace.ready", outcome: "succeeded" }]);
  });

  test("a crash after send can redispatch without duplicating the visible result", async () => {
    const operationId = crypto.randomUUID();
    const payload = { workspaceId, operationId, requestedByUserId: userId, action: "workspace.setup" };
    await database.db.insert(jobOutbox).values({ id: operationId, queue: "workspace-created", payload });
    const sentJobIds = ["first-job-id", "redispatched-job-id"];
    const sender = { send: vi.fn(async () => sentJobIds.shift() ?? null) };

    await dispatchOutbox(database.db, sender);
    await database.db.update(jobOutbox).set({ dispatchedAt: null }).where(eq(jobOutbox.id, operationId));
    await dispatchOutbox(database.db, sender);
    const data = { workspaceId, operationId, requestedByUserId: userId, action: "workspace.setup" as const };
    await processWorkspaceCreated(database.db, data, "first-job-id");
    await processWorkspaceCreated(database.db, data, "redispatched-job-id");

    expect(sender.send).toHaveBeenCalledTimes(2);
    expect(await database.db.select().from(sessionEvents).where(eq(sessionEvents.operationKey, `workspace-created:${operationId}`))).toHaveLength(1);
    expect(await database.db.select().from(auditEvents).where(eq(auditEvents.workspaceId, workspaceId))).toHaveLength(1);
  });

  test("pg-boss dispatches an outbox operation to one visible result", async () => {
    const operationId = crypto.randomUUID();
    await database.db.insert(jobOutbox).values({ id: operationId, queue: "workspace-created", payload: { workspaceId, operationId, requestedByUserId: userId, action: "workspace.setup" } });
    const stop = await startWorker(databaseUrl!, 0);
    try {
      await expect.poll(async () => {
        const events = await database.db.select().from(sessionEvents).where(eq(sessionEvents.operationKey, `workspace-created:${operationId}`));
        return events.length;
      }, { timeout: 15_000 }).toBe(1);
      const [outbox] = await database.db.select().from(jobOutbox).where(eq(jobOutbox.id, operationId));
      expect(outbox?.dispatchedAt).toBeInstanceOf(Date);
    } finally {
      await stop();
    }
  });

  test("queued work denies a user whose role changed after enqueue", async () => {
    const operationId = crypto.randomUUID();
    await database.db.insert(jobOutbox).values({ id: operationId, queue: "workspace-created", payload: { workspaceId, operationId, requestedByUserId: userId, action: "workspace.setup" } });
    await database.db.update(workspaceMemberships).set({ role: "viewer" }).where(eq(workspaceMemberships.userId, userId));

    const stop = await startWorker(databaseUrl!, 0);
    try {
      await expect.poll(async () => {
        const [event] = await database.db.select().from(sessionEvents).where(eq(sessionEvents.operationKey, `workspace-created:${operationId}`));
        return event;
      }, { timeout: 15_000 }).toMatchObject({ type: "workspace.setup_denied", payload: { reason: "role_forbidden" } });
      expect(await database.db.select().from(auditEvents).where(eq(auditEvents.workspaceId, workspaceId))).toMatchObject([{ action: "workspace.setup", actorId: userId, outcome: "denied" }]);
    } finally {
      await stop();
    }
  });

  test("repository synchronization records one exact revision without exposing its credential", async () => {
    const secret = "worker-repository-secret";
    const [connection] = await database.db.insert(repositoryConnections).values({
      workspaceId,
      kind: "context",
      url: "https://git.example/context.git",
      ref: "main",
      credentialEncrypted: encryptRepositoryCredential({ token: secret }, encryptionKey),
    }).returning();
    const operationId = crypto.randomUUID();
    const data = { workspaceId, connectionId: connection!.id, generation: 1, operationId, requestedByUserId: userId, action: "repositories.manage" as const };
    const resolver = vi.fn<RepositoryResolver>(async () => ({ revision: "a".repeat(40), sourceTimestamp: "2026-09-03T10:30:00.000Z" }));

    await processRepositorySynchronization(database.db, data, "first-job", resolver, encryptionKey);
    await processRepositorySynchronization(database.db, data, "retry-job", resolver, encryptionKey);

    expect(resolver).toHaveBeenCalledOnce();
    expect(resolver.mock.calls[0]?.[0]).toMatchObject({ credential: { token: secret } });
    expect(await database.db.select().from(repositoryRevisions)).toMatchObject([{ operationId, revision: "a".repeat(40), sourceTimestamp: new Date("2026-09-03T10:30:00.000Z") }]);
    expect(await database.db.select().from(repositoryConnections)).toMatchObject([{ status: "current", currentRevision: "a".repeat(40), errorCode: null }]);
    const events = await database.db.select().from(sessionEvents).where(eq(sessionEvents.operationKey, `repository-synchronize:${operationId}`));
    expect(events).toHaveLength(1);
    expect(JSON.stringify(events)).not.toContain(secret);
    expect(JSON.stringify(await database.db.select().from(auditEvents))).not.toContain(secret);
  });

  test("repository synchronization preserves its last revision when access becomes unavailable", async () => {
    const [connection] = await database.db.insert(repositoryConnections).values({ workspaceId, kind: "primary_application", url: "https://git.example/app.git", ref: "main", status: "current", currentRevision: "b".repeat(40), sourceTimestamp: new Date("2026-09-02T10:00:00.000Z"), synchronizedAt: new Date("2026-09-02T10:01:00.000Z") }).returning();
    const data = { workspaceId, connectionId: connection!.id, generation: 1, operationId: crypto.randomUUID(), requestedByUserId: userId, action: "repositories.manage" as const };

    await processRepositorySynchronization(database.db, data, "failed-job", async () => { throw new Error("remote included a secret"); }, encryptionKey);

    expect(await database.db.select().from(repositoryConnections)).toMatchObject([{ status: "unavailable", currentRevision: "b".repeat(40), errorCode: "repository_unavailable" }]);
    expect(JSON.stringify(await database.db.select().from(sessionEvents))).not.toContain("remote included a secret");
  });

  test("an inaccessible update does not replace the verified repository", async () => {
    const [connection] = await database.db.insert(repositoryConnections).values({
      workspaceId,
      kind: "context",
      url: "https://git.example/verified.git",
      ref: "main",
      status: "stale",
      currentRevision: "c".repeat(40),
      sourceTimestamp: new Date("2026-09-01T10:00:00.000Z"),
      synchronizedAt: new Date("2026-09-01T10:01:00.000Z"),
      pendingUrl: "https://git.example/unavailable.git",
      pendingRef: "main",
      generation: 2,
    }).returning();
    const data = { workspaceId, connectionId: connection!.id, generation: 2, operationId: crypto.randomUUID(), requestedByUserId: userId, action: "repositories.manage" as const };

    await processRepositorySynchronization(database.db, data, "failed-update", async () => { throw new Error("unavailable"); }, encryptionKey);

    expect(await database.db.select().from(repositoryConnections)).toMatchObject([{
      url: "https://git.example/verified.git",
      ref: "main",
      currentRevision: "c".repeat(40),
      pendingUrl: null,
      pendingRef: null,
      status: "current",
      errorCode: "repository_unavailable",
    }]);
  });

  async function createForgejoDelivery(options: { deliveryId?: string; event?: string; repositoryId?: number; ref?: string; after?: string; deleted?: boolean } = {}) {
    const token = "forgejo-api-secret";
    const [forgejoConnection] = await database.db.insert(forgejoConnections).values({
      workspaceId,
      baseUrl: "https://forge.example.test",
      apiTokenEncrypted: encryptRepositoryCredential({ token }, encryptionKey),
      webhookSecretEncrypted: encryptRepositoryCredential({ token: "webhook-secret" }, encryptionKey),
      accountId: 42,
      accountUsername: "worker",
    }).returning();
    const [repository] = await database.db.insert(repositoryConnections).values({
      workspaceId,
      forgejoConnectionId: forgejoConnection!.id,
      externalRepositoryId: 84,
      fullName: "worker/context",
      defaultBranch: "main",
      kind: "context",
      url: "https://forge.example.test/worker/context.git",
      ref: "main",
    }).returning();
    const after = options.after ?? "a".repeat(40);
    const rawBody = JSON.stringify({
      ref: options.ref ?? "refs/heads/main",
      before: "0".repeat(40),
      after,
      deleted: options.deleted ?? false,
      repository: { id: options.repositoryId ?? 84, updated_at: "2026-09-03T10:30:00.000Z" },
      head_commit: options.deleted ? null : { timestamp: "2026-09-03T10:30:00.000Z" },
      secret: "payload-secret",
    });
    const [delivery] = await database.db.insert(forgejoWebhookDeliveries).values({
      connectionId: forgejoConnection!.id,
      deliveryId: options.deliveryId ?? crypto.randomUUID(),
      event: options.event ?? "push",
      rawBody,
      checksum: "f".repeat(64),
    }).returning();
    return { after, delivery: delivery!, forgejoConnection: forgejoConnection!, repository: repository!, token };
  }

  test("Forgejo push resolves and records the exact webhook revision once", async () => {
    const fixture = await createForgejoDelivery();
    const resolver = vi.fn<RepositoryResolver>(async ({ ref }) => ({ revision: ref, sourceTimestamp: "2026-09-03T10:30:00.000Z" }));
    const job = { connectionId: fixture.forgejoConnection.id, deliveryId: fixture.delivery.deliveryId };

    await processForgejoWebhookDelivery(database.db, job, "forgejo-job", resolver, encryptionKey);
    await processForgejoWebhookDelivery(database.db, job, "duplicate-job", resolver, encryptionKey);

    expect(resolver).toHaveBeenCalledOnce();
    expect(resolver).toHaveBeenCalledWith({ url: fixture.repository.url, ref: fixture.after, credential: { token: fixture.token } });
    expect(await database.db.select().from(repositoryRevisions)).toMatchObject([{ operationId: fixture.delivery.id, connectionId: fixture.repository.id, revision: fixture.after, ref: "main" }]);
    expect(await database.db.select().from(repositoryConnections)).toMatchObject([{ status: "current", currentRevision: fixture.after, errorCode: null }]);
    expect(await database.db.select().from(forgejoConnections)).toMatchObject([{ status: "current", errorCode: null }]);
    expect(await database.db.select().from(forgejoWebhookDeliveries)).toMatchObject([{ status: "processed", attempts: 1, errorCode: null, processedAt: expect.any(Date) }]);
    expect(await database.db.select().from(sessionEvents).where(eq(sessionEvents.operationKey, `forgejo-webhook:${fixture.delivery.id}:result`))).toHaveLength(1);
    expect(await database.db.select().from(auditEvents).where(eq(auditEvents.action, "forgejo.webhook_processed"))).toHaveLength(1);
  });

  test("ignores an exact revision resolved after its Forgejo source is reconfigured", async () => {
    const fixture = await createForgejoDelivery();
    let releaseResolver!: () => void;
    let resolverStarted!: () => void;
    const resolverGate = new Promise<void>((resolve) => { releaseResolver = resolve; });
    const started = new Promise<void>((resolve) => { resolverStarted = resolve; });
    const resolver = vi.fn<RepositoryResolver>(async () => {
      resolverStarted();
      await resolverGate;
      return { revision: fixture.after, sourceTimestamp: "2026-09-03T10:30:00.000Z" };
    });
    const processing = processForgejoWebhookDelivery(database.db, { connectionId: fixture.forgejoConnection.id, deliveryId: fixture.delivery.deliveryId }, "superseded-job", resolver, encryptionKey);
    await started;
    await database.db.update(forgejoConnections).set({ generation: 2, baseUrl: "https://replacement.example.test" }).where(eq(forgejoConnections.id, fixture.forgejoConnection.id));
    await database.db.update(repositoryConnections).set({
      generation: 2,
      externalRepositoryId: 85,
      fullName: "worker/replacement",
      defaultBranch: "trunk",
      url: "https://replacement.example.test/worker/replacement.git",
      ref: "trunk",
      status: "current",
      currentRevision: "c".repeat(40),
      errorCode: null,
    }).where(eq(repositoryConnections.id, fixture.repository.id));
    releaseResolver();

    await expect(processing).resolves.toBeUndefined();

    expect(resolver).toHaveBeenCalledOnce();
    expect(await database.db.select().from(repositoryRevisions)).toHaveLength(0);
    expect(await database.db.select().from(repositoryConnections)).toMatchObject([{ generation: 2, externalRepositoryId: 85, defaultBranch: "trunk", status: "current", currentRevision: "c".repeat(40), errorCode: null }]);
    expect(await database.db.select().from(forgejoConnections)).toMatchObject([{ generation: 2, status: "current", errorCode: null }]);
    expect(await database.db.select().from(forgejoWebhookDeliveries)).toMatchObject([{ status: "ignored", attempts: 1, errorCode: null, processedAt: expect.any(Date) }]);
    expect(await database.db.select().from(sessionEvents)).toMatchObject([{ type: "forgejo.webhook_ignored", payload: expect.objectContaining({ reason: "superseded" }) }]);
    expect(await database.db.select().from(auditEvents)).toMatchObject([{ action: "forgejo.webhook_ignored", metadata: expect.objectContaining({ reason: "superseded" }) }]);
  });

  test.each([
    ["unselected repository", { repositoryId: 999 }],
    ["unselected branch", { ref: "refs/heads/feature" }],
  ])("ignores a push for an %s", async (_name, options) => {
    const fixture = await createForgejoDelivery(options);
    const resolver = vi.fn<RepositoryResolver>();

    await processForgejoWebhookDelivery(database.db, { connectionId: fixture.forgejoConnection.id, deliveryId: fixture.delivery.deliveryId }, "ignored-job", resolver, encryptionKey);
    await processForgejoWebhookDelivery(database.db, { connectionId: fixture.forgejoConnection.id, deliveryId: fixture.delivery.deliveryId }, "ignored-duplicate", resolver, encryptionKey);

    expect(resolver).not.toHaveBeenCalled();
    expect(await database.db.select().from(forgejoWebhookDeliveries)).toMatchObject([{ status: "ignored", attempts: 1, processedAt: expect.any(Date) }]);
    expect(await database.db.select().from(sessionEvents)).toMatchObject([{ type: "forgejo.webhook_ignored", payload: expect.not.objectContaining({ rawBody: expect.anything() }) }]);
    expect(await database.db.select().from(auditEvents)).toHaveLength(1);
  });

  test("a selected branch deletion marks the source stale without resolving", async () => {
    const fixture = await createForgejoDelivery({ deleted: true, after: "0".repeat(40) });
    await database.db.update(repositoryConnections).set({ status: "current", currentRevision: "b".repeat(40) }).where(eq(repositoryConnections.id, fixture.repository.id));
    await database.db.update(forgejoConnections).set({ status: "unavailable", errorCode: "forgejo_credential_revoked" }).where(eq(forgejoConnections.id, fixture.forgejoConnection.id));
    const resolver = vi.fn<RepositoryResolver>();

    await processForgejoWebhookDelivery(database.db, { connectionId: fixture.forgejoConnection.id, deliveryId: fixture.delivery.deliveryId }, "deleted-job", resolver, encryptionKey);

    expect(resolver).not.toHaveBeenCalled();
    expect(await database.db.select().from(repositoryConnections)).toMatchObject([{ status: "stale", currentRevision: "b".repeat(40), errorCode: "repository_branch_deleted" }]);
    expect(await database.db.select().from(forgejoConnections)).toMatchObject([{ status: "unavailable", errorCode: "forgejo_credential_revoked" }]);
    expect(await database.db.select().from(forgejoWebhookDeliveries)).toMatchObject([{ status: "processed", attempts: 1 }]);
  });

  test.each([
    ["create", false],
    ["delete", true],
  ] as const)("processes a selected Forgejo branch %s event", async (event, deleted) => {
    const fixture = await createForgejoDelivery({ event });
    const revision = "d".repeat(40);
    await database.db.update(forgejoWebhookDeliveries).set({ rawBody: JSON.stringify({
      ref: "main",
      ref_type: "branch",
      ...(deleted ? {} : { sha: revision }),
      repository: { id: 84, updated_at: "2026-09-03T10:30:00.000Z" },
    }) }).where(eq(forgejoWebhookDeliveries.id, fixture.delivery.id));
    await database.db.update(repositoryConnections).set({ status: "current", currentRevision: "b".repeat(40) }).where(eq(repositoryConnections.id, fixture.repository.id));
    const resolver = vi.fn<RepositoryResolver>(async ({ ref }) => ({ revision: ref, sourceTimestamp: "2026-09-03T10:30:00.000Z" }));

    await processForgejoWebhookDelivery(database.db, { connectionId: fixture.forgejoConnection.id, deliveryId: fixture.delivery.deliveryId }, `branch-${event}`, resolver, encryptionKey);

    if (deleted) {
      expect(resolver).not.toHaveBeenCalled();
      expect(await database.db.select().from(repositoryConnections)).toMatchObject([{ status: "stale", currentRevision: "b".repeat(40), errorCode: "repository_branch_deleted" }]);
    } else {
      expect(resolver).toHaveBeenCalledWith(expect.objectContaining({ ref: revision }));
      expect(await database.db.select().from(repositoryConnections)).toMatchObject([{ status: "current", currentRevision: revision, errorCode: null }]);
    }
    expect(await database.db.select().from(forgejoWebhookDeliveries)).toMatchObject([{ status: "processed", attempts: 1 }]);
  });

  test("a transient Forgejo resolution failure remains pending and succeeds on retry without leaking secrets", async () => {
    const fixture = await createForgejoDelivery();
    await database.db.update(repositoryConnections).set({ status: "current", currentRevision: "b".repeat(40) }).where(eq(repositoryConnections.id, fixture.repository.id));
    const resolver = vi.fn<RepositoryResolver>()
      .mockRejectedValueOnce(new Error(`remote rejected ${fixture.token} and payload-secret`))
      .mockResolvedValueOnce({ revision: fixture.after, sourceTimestamp: "2026-09-03T10:30:00.000Z" });
    const job = { connectionId: fixture.forgejoConnection.id, deliveryId: fixture.delivery.deliveryId };

    await expect(processForgejoWebhookDelivery(database.db, job, "failed-job", resolver, encryptionKey)).rejects.toThrow();
    expect(await database.db.select().from(repositoryConnections)).toMatchObject([{ status: "stale", currentRevision: "b".repeat(40), errorCode: "forgejo_unavailable" }]);
    expect(await database.db.select().from(forgejoConnections)).toMatchObject([{ status: "unavailable", errorCode: "forgejo_unavailable" }]);
    expect(await database.db.select().from(forgejoWebhookDeliveries)).toMatchObject([{ status: "pending", attempts: 1, errorCode: "forgejo_unavailable", processedAt: null }]);

    await processForgejoWebhookDelivery(database.db, job, "retry-job", resolver, encryptionKey);

    expect(resolver).toHaveBeenCalledTimes(2);
    expect(await database.db.select().from(repositoryRevisions)).toMatchObject([{ operationId: fixture.delivery.id, revision: fixture.after }]);
    expect(await database.db.select().from(forgejoWebhookDeliveries)).toMatchObject([{ status: "processed", attempts: 2, errorCode: null }]);
    const visibleRecords = JSON.stringify({ events: await database.db.select().from(sessionEvents), audits: await database.db.select().from(auditEvents) });
    expect(visibleRecords).not.toContain(fixture.token);
    expect(visibleRecords).not.toContain("payload-secret");
  });

  test("an exhausted Forgejo delivery retains its final attempt and error", async () => {
    const fixture = await createForgejoDelivery();
    const resolver = vi.fn<RepositoryResolver>(async () => { throw new ForgejoError("forgejo_unavailable"); });
    const job = { connectionId: fixture.forgejoConnection.id, deliveryId: fixture.delivery.deliveryId };

    await expect(processForgejoWebhookDelivery(database.db, job, "attempt-1", resolver, encryptionKey)).rejects.toThrow();
    await expect(processForgejoWebhookDelivery(database.db, job, "attempt-2", resolver, encryptionKey)).rejects.toThrow();
    await expect(processForgejoWebhookDelivery(database.db, job, "attempt-3", resolver, encryptionKey)).resolves.toBeUndefined();

    expect(resolver).toHaveBeenCalledTimes(3);
    expect(await database.db.select().from(forgejoWebhookDeliveries)).toMatchObject([{ status: "failed", attempts: 3, errorCode: "forgejo_unavailable", processedAt: expect.any(Date) }]);
    expect(await database.db.select().from(sessionEvents).where(eq(sessionEvents.operationKey, `forgejo-webhook:${fixture.delivery.id}:result`))).toMatchObject([{ type: "forgejo.webhook_failed", payload: expect.objectContaining({ reason: "retries_exhausted", attempt: 3 }) }]);
  });

  test("draft publication records one runner commit, read-back, revision, event, and audit after retry", async () => {
    await database.db.update(workspaces).set({ capabilities: ["core", "product"] }).where(eq(workspaces.id, workspaceId));
    const baseRevision = "d".repeat(40);
    const publishedRevision = "e".repeat(40);
    const path = "context/product/features/payments.md";
    const content = "---\nid: feature-payments\ntype: feature\ntitle: Payments\nstatus: active\nowners: [product@example.com]\ncapabilities: [product]\nrelationships: []\n---\nPublished.\n";
    const [connection] = await database.db.insert(repositoryConnections).values({ workspaceId, kind: "context", url: "https://git.example/context.git", ref: "main", status: "current", currentRevision: baseRevision }).returning();
    const operationId = crypto.randomUUID();
    const [draft] = await database.db.insert(contextDrafts).values({ workspaceId, connectionId: connection!.id, createdByUserId: userId, path, baseRevision, baseContent: content.replace("Published.", "Base."), artifact: { id: "feature-payments", type: "feature", title: "Payments", status: "active", owners: ["product@example.com"], capabilities: ["product"], relationships: [], markdown: "Published.\n" }, renderedMarkdown: content, status: "publishing", publicationOperationId: operationId, publishRequestedAt: new Date("2026-09-03T09:00:00.000Z") }).returning();
    const data = { workspaceId, draftId: draft!.id, operationId, requestedByUserId: userId, action: "product.use" as const };
    const publisher = vi.fn<RepositoryDraftPublisher>(async (input) => ({ branch: `concord/drafts/${input.draftId}`, revision: publishedRevision, path, content }));
    const reader = vi.fn(async () => ({ revision: baseRevision, files: [
      { path, content: draft!.baseContent! },
      { path: "context/product/features/legacy.md", content: "This unrelated legacy artifact is not canonical yet.\n" },
    ] }));

    await processContextDraftPublication(database.db, data, "first-job", reader, publisher, encryptionKey);
    await processContextDraftPublication(database.db, data, "retry-job", reader, publisher, encryptionKey);

    expect(publisher).toHaveBeenCalledOnce();
    expect(publisher.mock.calls[0]?.[0]).toMatchObject({ revision: baseRevision, authoredAt: "2026-09-03T09:00:00.000Z", content });
    expect(await database.db.select().from(contextDrafts)).toMatchObject([{ status: "published", branch: `concord/drafts/${draft!.id}`, publishedRevision, publishedMarkdown: content }]);
    expect(await database.db.select().from(repositoryRevisions)).toMatchObject([{ operationId, revision: publishedRevision, ref: `concord/drafts/${draft!.id}` }]);
    expect(await database.db.select().from(sessionEvents).where(eq(sessionEvents.operationKey, `context-draft-publish:${operationId}`))).toHaveLength(1);
    expect(await database.db.select().from(auditEvents).where(eq(auditEvents.action, "context_draft.published"))).toMatchObject([{ metadata: expect.objectContaining({ revision: publishedRevision }) }]);
  });

  test("draft publication records a stale base without calling Git again", async () => {
    await database.db.update(workspaces).set({ capabilities: ["core", "product"] }).where(eq(workspaces.id, workspaceId));
    const baseRevision = "d".repeat(40);
    const [connection] = await database.db.insert(repositoryConnections).values({ workspaceId, kind: "context", url: "https://git.example/context.git", ref: "main", status: "current", currentRevision: baseRevision }).returning();
    const operationId = crypto.randomUUID();
    const path = "context/product/features/payments.md";
    const content = "---\nid: feature-payments\ntype: feature\ntitle: Payments\nstatus: active\nowners: [product@example.com]\ncapabilities: [product]\nrelationships: []\n---\nPublished.\n";
    const baseContent = content.replace("Published.", "Base.");
    const [draft] = await database.db.insert(contextDrafts).values({ workspaceId, connectionId: connection!.id, createdByUserId: userId, path, baseRevision, baseContent, artifact: { id: "feature-payments", type: "feature", title: "Payments", status: "active", owners: ["product@example.com"], capabilities: ["product"], relationships: [], markdown: "Published.\n" }, renderedMarkdown: content, status: "publishing", publicationOperationId: operationId, publishRequestedAt: new Date() }).returning();
    const publisher = vi.fn<RepositoryDraftPublisher>(async () => { throw new RepositoryPublicationError("stale_base"); });
    const data = { workspaceId, draftId: draft!.id, operationId, requestedByUserId: userId, action: "product.use" as const };

    await processContextDraftPublication(database.db, data, "stale-job", async () => ({ revision: baseRevision, files: [{ path, content: baseContent }] }), publisher, encryptionKey);
    await processContextDraftPublication(database.db, data, "retry-job", async () => ({ revision: baseRevision, files: [{ path, content: baseContent }] }), publisher, encryptionKey);

    expect(publisher).toHaveBeenCalledOnce();
    expect(await database.db.select().from(contextDrafts)).toMatchObject([{ status: "stale", publishedRevision: null }]);
    expect(await database.db.select().from(sessionEvents).where(eq(sessionEvents.operationKey, `context-draft-publish:${operationId}`))).toMatchObject([{ type: "context_draft.stale" }]);
  });

  test("queued publication rechecks the recorded revision before calling Git", async () => {
    await database.db.update(workspaces).set({ capabilities: ["core", "product"] }).where(eq(workspaces.id, workspaceId));
    const baseRevision = "f".repeat(40);
    const [connection] = await database.db.insert(repositoryConnections).values({ workspaceId, kind: "context", url: "https://git.example/reconfigured-context.git", ref: "main", generation: 2, status: "current", currentRevision: baseRevision }).returning();
    const operationId = crypto.randomUUID();
    const path = "context/product/features/payments.md";
    const content = "---\nid: feature-payments\ntype: feature\ntitle: Payments\nstatus: active\nowners: [product@example.com]\ncapabilities: [product]\nrelationships: []\n---\nPublished.\n";
    const [draft] = await database.db.insert(contextDrafts).values({ workspaceId, connectionId: connection!.id, createdByUserId: userId, path, baseRevision, baseContent: content.replace("Published.", "Base."), artifact: { id: "feature-payments", type: "feature", title: "Payments", status: "active", owners: ["product@example.com"], capabilities: ["product"], relationships: [], markdown: "Published.\n" }, renderedMarkdown: content, status: "publishing", publicationOperationId: operationId, publishRequestedAt: new Date() }).returning();
    const publisher = vi.fn<RepositoryDraftPublisher>();

    await processContextDraftPublication(database.db, { workspaceId, draftId: draft!.id, operationId, requestedByUserId: userId, action: "product.use" }, "stale-recorded-job", vi.fn(), publisher, encryptionKey);

    expect(publisher).not.toHaveBeenCalled();
    expect(await database.db.select().from(contextDrafts)).toMatchObject([{ status: "stale", publicationOperationId: operationId }]);
    expect(await database.db.select().from(sessionEvents).where(eq(sessionEvents.operationKey, `context-draft-publish:${operationId}`))).toMatchObject([{ type: "context_draft.stale" }]);
  });
});
