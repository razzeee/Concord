import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { eq, sql } from "drizzle-orm";
import { auditEvents, contextDrafts, createDatabase, jobOutbox, migrateDatabase, repositoryConnections, repositoryRevisions, sessionEvents, users, workspaceMemberships, workspaces } from "@concord/database";
import { encryptRepositoryCredential, RepositoryPublicationError, type RepositoryDraftPublisher, type RepositoryResolver } from "@concord/git";
import { dispatchOutbox, processContextDraftPublication, processRepositorySynchronization, processWorkspaceCreated, startWorker } from "./service.js";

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
      await database.db.execute(sql`delete from pgboss.job where name in ('workspace-created', 'repository-synchronize')`);
    } catch (error) {
      if (!(error instanceof Error && "cause" in error && (error.cause as { code?: string } | undefined)?.code === "42P01")) throw error;
    }
    await database.db.execute(sql`truncate table context_drafts, repository_revisions, repository_connections, job_outbox, session_events, audit_events, workspace_memberships, workspaces, sessions, users restart identity cascade`);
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
