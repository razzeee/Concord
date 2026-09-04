import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { and, eq, sql } from "drizzle-orm";
import { applicationIndexRuns, auditEvents, contextDrafts, contextIndexRuns, contextReviews, createDatabase, forgejoConnections, forgejoWebhookDeliveries, indexedApplicationFiles, indexedApplicationSymbols, indexedContextArtifacts, indexedContextLinks, indexedContextRelationships, jobOutbox, migrateDatabase, repositoryConnections, repositoryRevisions, sessionEvents, users, workspaceMemberships, workspaceProvisioning, workspaces } from "@concord/database";
import { decryptRepositoryCredential, encryptRepositoryCredential, ForgejoError, RepositoryPublicationError, type ApplicationRepositorySnapshotReader, type ForgejoProvider, type RepositoryDraftPublisher, type RepositoryResolver, type RepositorySnapshotReader } from "@concord/git";
import { dispatchOutbox, processApplicationIndex, processContextDraftPublication, processContextIndex, processContextReviewOpening, processForgejoWebhookDelivery, processRepositorySynchronization, processWorkspaceCreated, startWorker } from "./service.js";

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
      await database.db.execute(sql`delete from pgboss.job where name in ('workspace-created', 'repository-synchronize', 'context-draft-publish', 'context-review-open', 'context-reindex', 'application-reindex', 'forgejo-webhook')`);
    } catch (error) {
      if (!(error instanceof Error && "cause" in error && (error.cause as { code?: string } | undefined)?.code === "42P01")) throw error;
    }
    await database.db.execute(sql`truncate table indexed_application_symbols, indexed_application_files, application_index_runs, indexed_context_relationships, indexed_context_links, indexed_context_artifacts, context_index_runs, context_reviews, context_drafts, repository_revisions, forgejo_webhook_deliveries, repository_connections, workspace_provisioning, forgejo_connections, job_outbox, session_events, audit_events, workspace_memberships, workspaces, sessions, users restart identity cascade`);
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

  test.each(["context-reindex", "application-reindex"])("outbox dispatch does not acknowledge a %s payload changed while sending", async (queue) => {
    const operationId = crypto.randomUUID();
    const payload = { workspaceId, connectionId: crypto.randomUUID(), generation: 1, revision: "a".repeat(40), operationId };
    await database.db.insert(jobOutbox).values({ id: operationId, queue, payload });
    const sender = { send: vi.fn(async () => {
      await database.db.update(jobOutbox).set({ payload: { ...payload, generation: 2 }, dispatchedAt: null }).where(eq(jobOutbox.id, operationId));
      return "job-id";
    }) };

    await dispatchOutbox(database.db, sender);

    expect(sender.send).toHaveBeenCalledWith(queue, payload, { singletonKey: `${operationId}:1` });
    expect(await database.db.select().from(jobOutbox).where(eq(jobOutbox.id, operationId))).toMatchObject([{ payload: { generation: 2 }, dispatchedAt: null }]);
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

  test("workspace setup provisions two managed sources with exact revisions and no exposed service credential", async () => {
    const token = "platform-service-secret";
    const operationId = crypto.randomUUID();
    const ensureWorkspaceRepository = vi.fn<ForgejoProvider["ensureWorkspaceRepository"]>(async ({ name }) => ({
      id: name.endsWith("-context") ? 101 : 102,
      fullName: `concord/${name}`,
      cloneUrl: `https://forge.example.test/concord/${name}.git`,
      defaultBranch: "main",
      permissions: { push: true, admin: true },
      revision: name.endsWith("-context") ? "a".repeat(40) : "b".repeat(40),
      sourceTimestamp: "2026-09-04T10:15:00.000Z",
    }));
    const ensureRepositoryWebhook = vi.fn<ForgejoProvider["ensureRepositoryWebhook"]>(async ({ fullName }) => ({ id: fullName.endsWith("-context") ? 201 : 202 }));
    const provider: ForgejoProvider = {
      testConnection: async () => ({ id: 42, username: "concord" }),
      listRepositories: async () => [],
      ensureWorkspaceRepository,
      ensureRepositoryWebhook,
      ensurePullRequest: async () => { throw new Error("not used"); },
    };
    const data = { workspaceId, operationId, requestedByUserId: userId, action: "workspace.setup" as const };

    await processWorkspaceCreated(database.db, data, "provision-job", {
      baseUrl: "https://forge.example.test",
      token,
      publicApiUrl: "https://api.example.test",
      encryptionKey,
      providerFactory: () => provider,
    });
    await processWorkspaceCreated(database.db, data, "duplicate-job", {
      baseUrl: "https://forge.example.test",
      token,
      publicApiUrl: "https://api.example.test",
      encryptionKey,
      providerFactory: () => provider,
    });

    expect(ensureWorkspaceRepository).toHaveBeenCalledTimes(2);
    expect(ensureRepositoryWebhook).toHaveBeenCalledTimes(2);
    expect(await database.db.select().from(workspaceProvisioning)).toMatchObject([{ status: "ready", step: "ready", attempts: 1, errorCode: null }]);
    expect(await database.db.select().from(forgejoConnections)).toMatchObject([{ managed: true, accountUsername: "concord", status: "current" }]);
    expect(await database.db.select().from(repositoryConnections)).toMatchObject([
      { kind: "context", managed: true, status: "current", currentRevision: "a".repeat(40) },
      { kind: "primary_application", managed: true, status: "current", currentRevision: "b".repeat(40) },
    ]);
    expect(await database.db.select().from(repositoryRevisions)).toHaveLength(2);
    expect(await database.db.select().from(jobOutbox)).toEqual(expect.arrayContaining([
      expect.objectContaining({ queue: "context-reindex", payload: { workspaceId, connectionId: expect.any(String), generation: 1, revision: "a".repeat(40), operationId: expect.any(String) } }),
      expect.objectContaining({ queue: "application-reindex", payload: { workspaceId, connectionId: expect.any(String), generation: 1, revision: "b".repeat(40), operationId: expect.any(String) } }),
    ]));
    const visible = JSON.stringify({ events: await database.db.select().from(sessionEvents), audits: await database.db.select().from(auditEvents) });
    expect(visible).not.toContain(token);
    expect(await database.db.select().from(sessionEvents).where(eq(sessionEvents.operationKey, `workspace-created:${operationId}`))).toMatchObject([{ type: "workspace.ready" }]);
  });

  test("workspace provisioning resumes after a partial external failure without duplicating its completed source", async () => {
    const operationId = crypto.randomUUID();
    let applicationAttempts = 0;
    const ensureWorkspaceRepository = vi.fn<ForgejoProvider["ensureWorkspaceRepository"]>(async ({ name }) => {
      if (name.endsWith("-application") && applicationAttempts++ === 0) throw new ForgejoError("forgejo_unavailable");
      return {
        id: name.endsWith("-context") ? 101 : 102,
        fullName: `concord/${name}`,
        cloneUrl: `https://forge.example.test/concord/${name}.git`,
        defaultBranch: "main",
        permissions: { push: true, admin: true },
        revision: name.endsWith("-context") ? "a".repeat(40) : "b".repeat(40),
        sourceTimestamp: "2026-09-04T10:15:00.000Z",
      };
    });
    const provider: ForgejoProvider = {
      testConnection: async () => ({ id: 42, username: "concord" }),
      listRepositories: async () => [],
      ensureWorkspaceRepository,
      ensureRepositoryWebhook: async () => ({ id: 201 }),
      ensurePullRequest: async () => { throw new Error("not used"); },
    };
    const data = { workspaceId, operationId, requestedByUserId: userId, action: "workspace.setup" as const };
    const options = { baseUrl: "https://forge.example.test", token: "revoked-service-token", publicApiUrl: "https://api.example.test", encryptionKey, providerFactory: () => provider };

    await expect(processWorkspaceCreated(database.db, data, "failed-job", options)).rejects.toMatchObject({ code: "forgejo_unavailable" });
    expect(await database.db.select().from(workspaceProvisioning)).toMatchObject([{ status: "failed", step: "context_repository_ready", attempts: 1, errorCode: "forgejo_unavailable" }]);
    expect(await database.db.select().from(repositoryConnections)).toMatchObject([{ kind: "context", status: "current" }]);

    await processWorkspaceCreated(database.db, data, "retry-job", { ...options, token: "replacement-service-token" });

    expect(ensureWorkspaceRepository.mock.calls.filter(([input]) => input.name.endsWith("-context"))).toHaveLength(1);
    expect(ensureWorkspaceRepository.mock.calls.filter(([input]) => input.name.endsWith("-application"))).toHaveLength(2);
    expect(await database.db.select().from(repositoryConnections)).toHaveLength(2);
    expect(await database.db.select().from(repositoryRevisions)).toHaveLength(2);
    expect(await database.db.select().from(workspaceProvisioning)).toMatchObject([{ status: "ready", attempts: 2 }]);
    const sources = await database.db.select().from(repositoryConnections);
    expect(sources.map((source) => decryptRepositoryCredential(source.credentialEncrypted!, encryptionKey).token)).toEqual(["replacement-service-token", "replacement-service-token"]);
  });

  test.each([
    "credential",
    "context_repository",
    "context_webhook",
    "application_repository",
    "application_webhook",
  ])("workspace provisioning recovers after the %s external effect fails", async (failedEffect) => {
    const operationId = crypto.randomUUID();
    let failurePending = true;
    const failOnce = (effect: string) => {
      if (failurePending && effect === failedEffect) {
        failurePending = false;
        throw new ForgejoError(effect === "credential" ? "forgejo_credential_revoked" : "forgejo_unavailable");
      }
    };
    const provider: ForgejoProvider = {
      testConnection: async () => { failOnce("credential"); return { id: 42, username: "concord" }; },
      listRepositories: async () => [],
      ensureWorkspaceRepository: async ({ name }) => {
        const repositoryKind = name.endsWith("-context") ? "context" : "application";
        failOnce(`${repositoryKind}_repository`);
        return { id: repositoryKind === "context" ? 101 : 102, fullName: `concord/${name}`, cloneUrl: `https://forge.example.test/concord/${name}.git`, defaultBranch: "main", permissions: { push: true, admin: true }, revision: repositoryKind === "context" ? "a".repeat(40) : "b".repeat(40), sourceTimestamp: "2026-09-04T10:15:00.000Z" };
      },
      ensureRepositoryWebhook: async ({ fullName }) => { failOnce(`${fullName.endsWith("-context") ? "context" : "application"}_webhook`); return { id: 201 }; },
      ensurePullRequest: async () => { throw new Error("not used"); },
    };
    const data = { workspaceId, operationId, requestedByUserId: userId, action: "workspace.setup" as const };
    const options = { baseUrl: "https://forge.example.test", token: "service-token", publicApiUrl: "https://api.example.test", encryptionKey, providerFactory: () => provider };

    await expect(processWorkspaceCreated(database.db, data, "failed-job", options)).rejects.toBeInstanceOf(ForgejoError);
    await processWorkspaceCreated(database.db, data, "retry-job", options);

    expect(await database.db.select().from(workspaceProvisioning)).toMatchObject([{ status: "ready", attempts: 2, errorCode: null }]);
    expect(await database.db.select().from(repositoryConnections)).toHaveLength(2);
    expect(await database.db.select().from(repositoryRevisions)).toHaveLength(2);
  });

  test("concurrent workspace provisioning keeps deterministic sources isolated", async () => {
    const [otherWorkspace] = await database.db.insert(workspaces).values({ name: "Other", slug: "other", capabilities: ["core"] }).returning();
    await database.db.insert(workspaceMemberships).values({ workspaceId: otherWorkspace!.id, userId, role: "owner" });
    let repositoryId = 100;
    const names: string[] = [];
    const provider: ForgejoProvider = {
      testConnection: async () => ({ id: 42, username: "concord" }),
      listRepositories: async () => [],
      ensureWorkspaceRepository: async ({ name }) => {
        names.push(name);
        return { id: ++repositoryId, fullName: `concord/${name}`, cloneUrl: `https://forge.example.test/concord/${name}.git`, defaultBranch: "main", permissions: { push: true, admin: true }, revision: "a".repeat(40), sourceTimestamp: "2026-09-04T10:15:00.000Z" };
      },
      ensureRepositoryWebhook: async () => ({ id: 201 }),
      ensurePullRequest: async () => { throw new Error("not used"); },
    };
    const options = { baseUrl: "https://forge.example.test", token: "service-token", publicApiUrl: "https://api.example.test", encryptionKey, providerFactory: () => provider };

    await Promise.all([workspaceId, otherWorkspace!.id].map((id) => processWorkspaceCreated(database.db, { workspaceId: id, operationId: crypto.randomUUID(), requestedByUserId: userId, action: "workspace.setup" }, `job-${id}`, options)));

    expect(new Set(names)).toHaveProperty("size", 4);
    expect(await database.db.select().from(repositoryConnections).where(eq(repositoryConnections.workspaceId, workspaceId))).toHaveLength(2);
    expect(await database.db.select().from(repositoryConnections).where(eq(repositoryConnections.workspaceId, otherWorkspace!.id))).toHaveLength(2);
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

  test("pg-boss processes an application reindex outbox job", async () => {
    const revision = "5".repeat(40);
    const [connection] = await database.db.insert(repositoryConnections).values({ workspaceId, kind: "primary_application", url: "https://git.example/app.git", ref: "main", status: "current", currentRevision: revision }).returning();
    await database.db.insert(repositoryRevisions).values({ connectionId: connection!.id, operationId: crypto.randomUUID(), revision, url: connection!.url!, ref: connection!.ref!, sourceTimestamp: new Date() });
    const operationId = crypto.randomUUID();
    await database.db.insert(jobOutbox).values({ id: operationId, queue: "application-reindex", payload: { workspaceId, connectionId: connection!.id, generation: 1, revision, operationId } });
    const coverage = { totalFileCount: 0, indexedFileCount: 0, excludedFileCount: 0, exclusionCounts: { binary: 0, oversized: 0, generated: 0, ignored: 0, policyDenied: 0, symlink: 0 } };
    const stop = await startWorker(databaseUrl!, 0, { resolver: vi.fn(), applicationSnapshotReader: async () => ({ revision, files: [], coverage }), encryptionKey });
    try {
      await expect.poll(async () => (await database.db.select().from(applicationIndexRuns).where(eq(applicationIndexRuns.current, true))).length, { timeout: 15_000 }).toBe(1);
      expect(await database.db.select().from(applicationIndexRuns)).toMatchObject([{ status: "completed", revision }]);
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
    const [reindex] = await database.db.select().from(jobOutbox).where(eq(jobOutbox.queue, "context-reindex"));
    expect(reindex).toMatchObject({ id: expect.any(String), payload: { workspaceId, connectionId: connection!.id, generation: 1, revision: "a".repeat(40), operationId: expect.any(String) } });
    expect(reindex!.payload.operationId).toBe(reindex!.id);
    expect(reindex!.id).not.toBe(operationId);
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

  test("primary application synchronization schedules its exact revision for indexing", async () => {
    const [connection] = await database.db.insert(repositoryConnections).values({ workspaceId, kind: "primary_application", url: "https://git.example/app.git", ref: "main" }).returning();
    const revision = "e".repeat(40);
    const data = { workspaceId, connectionId: connection!.id, generation: 1, operationId: crypto.randomUUID(), requestedByUserId: userId, action: "repositories.manage" as const };

    await processRepositorySynchronization(database.db, data, "application-sync", async () => ({ revision, sourceTimestamp: "2026-09-04T12:00:00.000Z" }), encryptionKey);

    const [reindex] = await database.db.select().from(jobOutbox).where(eq(jobOutbox.queue, "application-reindex"));
    expect(reindex).toMatchObject({ payload: { workspaceId, connectionId: connection!.id, generation: 1, revision, operationId: reindex!.id } });
  });

  test("context indexing reads and atomically persists one exact recorded revision", async () => {
    await database.db.update(workspaces).set({ capabilities: ["core", "product"] }).where(eq(workspaces.id, workspaceId));
    const token = "context-index-secret";
    const revision = "d".repeat(40);
    const [connection] = await database.db.insert(repositoryConnections).values({
      workspaceId,
      kind: "context",
      url: "https://git.example/current-context.git",
      ref: "main",
      credentialEncrypted: encryptRepositoryCredential({ username: "worker", token }, encryptionKey),
      status: "current",
      currentRevision: revision,
    }).returning();
    await database.db.insert(repositoryRevisions).values({
      connectionId: connection!.id,
      operationId: crypto.randomUUID(),
      revision,
      url: "https://git.example/recorded-context.git",
      ref: "refs/heads/main",
      sourceTimestamp: new Date("2026-09-04T10:00:00.000Z"),
    });
    const requirementPath = "context/product/requirements/checkout.md";
    const featurePath = "context/product/features/payments.md";
    const requirement = "---\nid: requirement-checkout\ntype: requirement\ntitle: Checkout\nstatus: approved\nowners:\n  - product@example.com\ncapabilities:\n  - product\nrelationships: []\n---\nCheckout requirement.\n";
    const feature = "---\nid: feature-payments\ntype: feature\ntitle: Payments\nstatus: proposed\nowners:\n  - product@example.com\ncapabilities:\n  - product\nrelationships:\n  - type: implements\n    target: requirement-checkout\n---\n[Checkout](../requirements/checkout.md)\n";
    const reader = vi.fn<RepositorySnapshotReader>(async () => ({ revision, files: [{ path: featurePath, content: feature }, { path: requirementPath, content: requirement }] }));
    const input = { workspaceId, connectionId: connection!.id, generation: connection!.generation, revision, operationId: crypto.randomUUID() };

    await processContextIndex(database.db, input, "index-job", reader, encryptionKey);
    await processContextIndex(database.db, input, "duplicate-job", reader, encryptionKey);

    expect(reader).toHaveBeenCalledOnce();
    expect(reader).toHaveBeenCalledWith({ url: "https://git.example/recorded-context.git", revision, credential: { username: "worker", token } });
    expect(await database.db.select().from(contextIndexRuns)).toMatchObject([{ revision, status: "completed", current: true, attempts: 1, artifactCount: 2, errorCode: null }]);
    const artifacts = await database.db.select().from(indexedContextArtifacts);
    expect(artifacts).toHaveLength(2);
    expect(artifacts).toEqual(expect.arrayContaining([expect.objectContaining({ path: featurePath, stableId: "feature-payments", searchDocument: expect.stringContaining("Payments") })]));
    const featureRow = artifacts.find(({ path }) => path === featurePath)!;
    const requirementRow = artifacts.find(({ path }) => path === requirementPath)!;
    expect(await database.db.select().from(indexedContextLinks)).toMatchObject([{ sourceArtifactId: featureRow.id, resolvedTargetArtifactId: requirementRow.id, kind: "markdown", targetPath: requirementPath }]);
    expect(await database.db.select().from(indexedContextRelationships)).toMatchObject([{ sourceArtifactId: featureRow.id, resolvedTargetArtifactId: requirementRow.id, type: "implements", targetPath: requirementPath }]);
    expect(await database.db.select().from(sessionEvents).where(eq(sessionEvents.type, "context.indexed"))).toMatchObject([{ payload: { connectionId: connection!.id, revision, artifactCount: 2 } }]);
    expect(await database.db.select().from(auditEvents).where(eq(auditEvents.action, "context.indexed"))).toMatchObject([{ requestId: "index-job", outcome: "succeeded", metadata: { revision, artifactCount: 2 } }]);
  });

  test("application indexing reads and persists one exact recorded revision once", async () => {
    const token = "application-index-secret";
    const revision = "6".repeat(40);
    const recordedUrl = "https://git.example/recorded-app.git";
    const [connection] = await database.db.insert(repositoryConnections).values({ workspaceId, kind: "primary_application", url: "https://git.example/current-app.git", ref: "main", credentialEncrypted: encryptRepositoryCredential({ username: "worker", token }, encryptionKey), status: "current", currentRevision: revision }).returning();
    await database.db.insert(repositoryRevisions).values({ connectionId: connection!.id, operationId: crypto.randomUUID(), revision, url: recordedUrl, ref: "refs/heads/main", sourceTimestamp: new Date() });
    const coverage = { totalFileCount: 2, indexedFileCount: 1, excludedFileCount: 1, exclusionCounts: { binary: 1, oversized: 0, generated: 0, ignored: 0, policyDenied: 0, symlink: 0 } };
    const content = "export function checkout(total: number) { return total; }\n";
    const reader = vi.fn<ApplicationRepositorySnapshotReader>(async () => ({ revision, files: [{ path: "src/checkout.ts", content, byteCount: Buffer.byteLength(content), language: "TypeScript" }], coverage }));
    const input = { workspaceId, connectionId: connection!.id, generation: 1, revision, operationId: crypto.randomUUID() };

    await processApplicationIndex(database.db, input, "application-index", reader, encryptionKey);
    await processApplicationIndex(database.db, input, "duplicate-index", reader, encryptionKey);

    expect(reader).toHaveBeenCalledOnce();
    expect(reader).toHaveBeenCalledWith({ url: recordedUrl, revision, isolationKey: connection!.id, credential: { username: "worker", token } });
    expect(await database.db.select().from(applicationIndexRuns)).toMatchObject([{ revision, status: "completed", current: true, attempts: 1, fileCount: 1, symbolCount: 1, coverage, errorCode: null }]);
    const [file] = await database.db.select().from(indexedApplicationFiles);
    expect(file).toMatchObject({ path: "src/checkout.ts", language: "TypeScript", content, byteCount: Buffer.byteLength(content), checksum: expect.stringMatching(/^[0-9a-f]{64}$/), searchDocument: expect.stringContaining("checkout") });
    expect(await database.db.select().from(indexedApplicationSymbols)).toMatchObject([{ runId: file!.runId, fileId: file!.id, name: "checkout", kind: "function", startLine: 1, startColumn: 1, searchDocument: expect.stringContaining("checkout") }]);
    expect(await database.db.select().from(sessionEvents).where(eq(sessionEvents.type, "application.indexed"))).toMatchObject([{ payload: { connectionId: connection!.id, revision, fileCount: 1, symbolCount: 1, coverage } }]);
  });

  test("application indexing retains the current run across sanitized failure and fences stale jobs", async () => {
    const firstRevision = "7".repeat(40);
    const nextRevision = "8".repeat(40);
    const [connection] = await database.db.insert(repositoryConnections).values({ workspaceId, kind: "primary_application", url: "https://git.example/app.git", ref: "main", status: "current", currentRevision: firstRevision }).returning();
    const coverage = { totalFileCount: 0, indexedFileCount: 0, excludedFileCount: 0, exclusionCounts: { binary: 0, oversized: 0, generated: 0, ignored: 0, policyDenied: 0, symlink: 0 } };
    await database.db.insert(repositoryRevisions).values({ connectionId: connection!.id, operationId: crypto.randomUUID(), revision: firstRevision, url: connection!.url!, ref: connection!.ref!, sourceTimestamp: new Date() });
    await processApplicationIndex(database.db, { workspaceId, connectionId: connection!.id, generation: 1, revision: firstRevision, operationId: crypto.randomUUID() }, "first", async () => ({ revision: firstRevision, files: [], coverage }), encryptionKey);
    await database.db.update(repositoryConnections).set({ currentRevision: nextRevision }).where(eq(repositoryConnections.id, connection!.id));
    await database.db.insert(repositoryRevisions).values({ connectionId: connection!.id, operationId: crypto.randomUUID(), revision: nextRevision, url: connection!.url!, ref: connection!.ref!, sourceTimestamp: new Date() });
    const secret = "remote-secret-must-not-persist";
    const nextInput = { workspaceId, connectionId: connection!.id, generation: 1, revision: nextRevision, operationId: crypto.randomUUID() };

    await expect(processApplicationIndex(database.db, nextInput, "failed", async () => { throw new Error(secret); }, encryptionKey)).rejects.toThrow(secret);
    expect(await database.db.select().from(applicationIndexRuns)).toEqual(expect.arrayContaining([
      expect.objectContaining({ revision: firstRevision, status: "completed", current: true }),
      expect.objectContaining({ revision: nextRevision, status: "failed", current: false, attempts: 1, errorCode: "application_index_failed", retryAt: expect.any(Date) }),
    ]));
    expect(JSON.stringify({ runs: await database.db.select().from(applicationIndexRuns), events: await database.db.select().from(sessionEvents), audits: await database.db.select().from(auditEvents) })).not.toContain(secret);

    await processApplicationIndex(database.db, nextInput, "retry", async () => ({ revision: nextRevision, files: [], coverage }), encryptionKey);
    expect(await database.db.select().from(applicationIndexRuns)).toEqual(expect.arrayContaining([
      expect.objectContaining({ revision: firstRevision, current: false }),
      expect.objectContaining({ revision: nextRevision, status: "completed", current: true, attempts: 2 }),
    ]));
    const staleReader = vi.fn<ApplicationRepositorySnapshotReader>();
    await processApplicationIndex(database.db, { ...nextInput, generation: 2, revision: "9".repeat(40) }, "stale", staleReader, encryptionKey);
    await processApplicationIndex(database.db, { ...nextInput, workspaceId: crypto.randomUUID(), revision: "9".repeat(40) }, "cross-workspace", staleReader, encryptionKey);
    expect(staleReader).not.toHaveBeenCalled();
  });

  test("application indexing reactivates a completed revision without rereading its snapshot", async () => {
    const firstRevision = "1".repeat(40);
    const secondRevision = "2".repeat(40);
    const sourceUrl = "https://git.example/app.git";
    const [connection] = await database.db.insert(repositoryConnections).values({ workspaceId, kind: "primary_application", url: sourceUrl, ref: "main", fullName: "team/app", status: "current", currentRevision: firstRevision }).returning();
    await database.db.insert(repositoryRevisions).values([
      { connectionId: connection!.id, operationId: crypto.randomUUID(), revision: firstRevision, url: sourceUrl, ref: "refs/heads/main", sourceTimestamp: new Date() },
      { connectionId: connection!.id, operationId: crypto.randomUUID(), revision: secondRevision, url: sourceUrl, ref: "refs/heads/main", sourceTimestamp: new Date() },
    ]);
    const coverage = { totalFileCount: 0, indexedFileCount: 0, excludedFileCount: 0, exclusionCounts: { binary: 0, oversized: 0, generated: 0, ignored: 0, policyDenied: 0, symlink: 0 } };
    const reader = vi.fn<ApplicationRepositorySnapshotReader>(async ({ revision }) => ({ revision, files: [], coverage }));

    await processApplicationIndex(database.db, { workspaceId, connectionId: connection!.id, generation: 1, revision: firstRevision, operationId: crypto.randomUUID() }, "first", reader, encryptionKey);
    await database.db.update(repositoryConnections).set({ currentRevision: secondRevision }).where(eq(repositoryConnections.id, connection!.id));
    await processApplicationIndex(database.db, { workspaceId, connectionId: connection!.id, generation: 1, revision: secondRevision, operationId: crypto.randomUUID() }, "second", reader, encryptionKey);
    await database.db.update(repositoryConnections).set({ currentRevision: firstRevision }).where(eq(repositoryConnections.id, connection!.id));

    await processApplicationIndex(database.db, { workspaceId, connectionId: connection!.id, generation: 1, revision: firstRevision, operationId: crypto.randomUUID() }, "reactivate", reader, encryptionKey);

    expect(reader).toHaveBeenCalledTimes(2);
    expect(await database.db.select().from(applicationIndexRuns)).toEqual(expect.arrayContaining([
      expect.objectContaining({ revision: firstRevision, status: "completed", current: true, coverage, sourceUrl, sourceRef: "refs/heads/main", sourceFullName: "team/app" }),
      expect.objectContaining({ revision: secondRevision, status: "completed", current: false }),
    ]));
  });

  test("application indexing rebuilds the same revision when its source provenance changes", async () => {
    const revision = "3".repeat(40);
    const firstUrl = "https://git.example/first.git";
    const replacementUrl = "https://git.example/replacement.git";
    const [connection] = await database.db.insert(repositoryConnections).values({ workspaceId, kind: "primary_application", url: firstUrl, ref: "main", status: "current", currentRevision: revision }).returning();
    await database.db.insert(repositoryRevisions).values({ connectionId: connection!.id, operationId: crypto.randomUUID(), revision, url: firstUrl, ref: "refs/heads/main", sourceTimestamp: new Date(1), synchronizedAt: new Date(1) });
    const coverage = { totalFileCount: 0, indexedFileCount: 0, excludedFileCount: 0, exclusionCounts: { binary: 0, oversized: 0, generated: 0, ignored: 0, policyDenied: 0, symlink: 0 } };
    const reader = vi.fn<ApplicationRepositorySnapshotReader>(async ({ revision: requestedRevision }) => ({ revision: requestedRevision, files: [], coverage }));

    await processApplicationIndex(database.db, { workspaceId, connectionId: connection!.id, generation: 1, revision, operationId: crypto.randomUUID() }, "first", reader, encryptionKey);
    await database.db.insert(repositoryRevisions).values({ connectionId: connection!.id, operationId: crypto.randomUUID(), revision, url: firstUrl, ref: "refs/heads/release", sourceGeneration: 2, sourceTimestamp: new Date(2), synchronizedAt: new Date(2) });
    await database.db.update(repositoryConnections).set({ ref: "release", generation: 2, sourceGeneration: 2 }).where(eq(repositoryConnections.id, connection!.id));
    await processApplicationIndex(database.db, { workspaceId, connectionId: connection!.id, generation: 2, revision, operationId: crypto.randomUUID() }, "changed-ref", reader, encryptionKey);

    await database.db.insert(repositoryRevisions).values({ connectionId: connection!.id, operationId: crypto.randomUUID(), revision, url: replacementUrl, ref: "refs/heads/main", sourceGeneration: 3, sourceTimestamp: new Date(3), synchronizedAt: new Date(3) });
    await database.db.update(repositoryConnections).set({ url: replacementUrl, ref: "main", generation: 3, sourceGeneration: 3 }).where(eq(repositoryConnections.id, connection!.id));
    await processApplicationIndex(database.db, { workspaceId, connectionId: connection!.id, generation: 3, revision, operationId: crypto.randomUUID() }, "replacement", reader, encryptionKey);

    expect(reader).toHaveBeenCalledTimes(3);
    expect(await database.db.select().from(applicationIndexRuns)).toEqual(expect.arrayContaining([
      expect.objectContaining({ revision, sourceUrl: firstUrl, sourceRef: "refs/heads/main", current: false }),
      expect.objectContaining({ revision, sourceUrl: firstUrl, sourceRef: "refs/heads/release", current: false }),
      expect.objectContaining({ revision, sourceUrl: replacementUrl, sourceRef: "refs/heads/main", current: true }),
    ]));
  });

  test("application indexing records an interrupted attempt before recovering", async () => {
    const revision = "a".repeat(40);
    const [connection] = await database.db.insert(repositoryConnections).values({ workspaceId, kind: "primary_application", url: "https://git.example/app.git", ref: "main", status: "current", currentRevision: revision }).returning();
    await database.db.insert(repositoryRevisions).values({ connectionId: connection!.id, operationId: crypto.randomUUID(), revision, url: connection!.url!, ref: connection!.ref!, sourceTimestamp: new Date() });
    const coverage = { totalFileCount: 0, indexedFileCount: 0, excludedFileCount: 0, exclusionCounts: { binary: 0, oversized: 0, generated: 0, ignored: 0, policyDenied: 0, symlink: 0 } };
    const input = { workspaceId, connectionId: connection!.id, generation: 1, revision, operationId: crypto.randomUUID() };
    let release!: () => void;
    let started!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const readerStarted = new Promise<void>((resolve) => { started = resolve; });
    const interrupted = processApplicationIndex(database.db, input, "same-job", async () => { started(); await gate; throw new Error("stale failure"); }, encryptionKey);
    await readerStarted;

    await processApplicationIndex(database.db, input, "same-job", async () => ({ revision, files: [], coverage }), encryptionKey);
    release();
    await interrupted;

    expect(await database.db.select().from(applicationIndexRuns)).toEqual(expect.arrayContaining([
      expect.objectContaining({ status: "failed", attempts: 1, current: false, errorCode: "application_index_interrupted" }),
      expect.objectContaining({ status: "completed", attempts: 2, current: true, errorCode: null }),
    ]));
  });

  test("failed and interrupted context indexes retain attempt history and converge on retry", async () => {
    const firstRevision = "a".repeat(40);
    const nextRevision = "b".repeat(40);
    const secret = "do-not-persist-this-error";
    const [connection] = await database.db.insert(repositoryConnections).values({ workspaceId, kind: "context", url: "https://git.example/context.git", ref: "main", status: "current", currentRevision: firstRevision }).returning();
    await database.db.insert(repositoryRevisions).values({ connectionId: connection!.id, operationId: crypto.randomUUID(), revision: firstRevision, url: connection!.url!, ref: connection!.ref!, sourceTimestamp: new Date() });
    const oldPath = "context/product/features/old.md";
    const oldContent = "---\nid: old\ntype: feature\ntitle: Old\nstatus: active\nowners: [owner@example.com]\ncapabilities: [product]\n---\nOld content.\n";
    await database.db.update(workspaces).set({ capabilities: ["core", "product"] }).where(eq(workspaces.id, workspaceId));
    await processContextIndex(database.db, { workspaceId, connectionId: connection!.id, generation: 1, revision: firstRevision, operationId: crypto.randomUUID() }, "first-index", async () => ({ revision: firstRevision, files: [{ path: oldPath, content: oldContent }] }), encryptionKey);
    await database.db.update(repositoryConnections).set({ currentRevision: nextRevision }).where(eq(repositoryConnections.id, connection!.id));
    await database.db.insert(repositoryRevisions).values({ connectionId: connection!.id, operationId: crypto.randomUUID(), revision: nextRevision, url: connection!.url!, ref: connection!.ref!, sourceTimestamp: new Date() });

    await expect(processContextIndex(database.db, { workspaceId, connectionId: connection!.id, generation: 1, revision: nextRevision, operationId: crypto.randomUUID() }, "failed-index", async () => { throw new Error(secret); }, encryptionKey)).rejects.toThrow(secret);

    expect(await database.db.select().from(contextIndexRuns)).toEqual(expect.arrayContaining([
      expect.objectContaining({ revision: firstRevision, status: "completed", current: true }),
      expect.objectContaining({ revision: nextRevision, status: "failed", current: false, attempts: 1, errorCode: "context_index_failed", retryAt: expect.any(Date) }),
    ]));
    const persisted = JSON.stringify({ events: await database.db.select().from(sessionEvents), audits: await database.db.select().from(auditEvents), runs: await database.db.select().from(contextIndexRuns) });
    expect(persisted).not.toContain(secret);

    await processContextIndex(database.db, { workspaceId, connectionId: connection!.id, generation: 1, revision: nextRevision, operationId: crypto.randomUUID() }, "retry-index", async () => ({ revision: nextRevision, files: [] }), encryptionKey);

    expect(await database.db.select().from(contextIndexRuns)).toEqual(expect.arrayContaining([
      expect.objectContaining({ revision: firstRevision, status: "completed", current: false }),
      expect.objectContaining({ revision: nextRevision, status: "failed", current: false, attempts: 1, errorCode: "context_index_failed", retryAt: expect.any(Date) }),
      expect.objectContaining({ revision: nextRevision, status: "completed", current: true, attempts: 2, artifactCount: 0, errorCode: null, retryAt: null }),
    ]));
    const [completedRun] = await database.db.select().from(contextIndexRuns).where(and(eq(contextIndexRuns.revision, nextRevision), eq(contextIndexRuns.status, "completed")));
    expect(await database.db.select().from(indexedContextArtifacts).where(eq(indexedContextArtifacts.runId, completedRun!.id))).toHaveLength(0);

    const interruptedRevision = "c".repeat(40);
    await database.db.update(repositoryConnections).set({ currentRevision: interruptedRevision }).where(eq(repositoryConnections.id, connection!.id));
    await database.db.insert(repositoryRevisions).values({ connectionId: connection!.id, operationId: crypto.randomUUID(), revision: interruptedRevision, url: connection!.url!, ref: connection!.ref!, sourceTimestamp: new Date() });
    let releaseInterruptedReader!: () => void;
    let markInterruptedReaderStarted!: () => void;
    const interruptedReaderStarted = new Promise<void>((resolve) => { markInterruptedReaderStarted = resolve; });
    const interruptedReaderReleased = new Promise<void>((resolve) => { releaseInterruptedReader = resolve; });
    const interruptedInput = { workspaceId, connectionId: connection!.id, generation: 1, revision: interruptedRevision, operationId: crypto.randomUUID() };
    const interruptedAttempt = processContextIndex(database.db, interruptedInput, "interrupted-index", async () => {
      markInterruptedReaderStarted();
      await interruptedReaderReleased;
      throw new Error("stale reader failure");
    }, encryptionKey);
    await interruptedReaderStarted;

    await processContextIndex(database.db, interruptedInput, "interrupted-index", async () => ({ revision: interruptedRevision, files: [] }), encryptionKey);
    releaseInterruptedReader();
    await interruptedAttempt;

    expect(await database.db.select().from(contextIndexRuns).where(eq(contextIndexRuns.revision, interruptedRevision))).toEqual(expect.arrayContaining([
      expect.objectContaining({ status: "failed", current: false, attempts: 1, errorCode: "context_index_interrupted" }),
      expect.objectContaining({ status: "completed", current: true, attempts: 2, errorCode: null }),
    ]));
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
      pendingSourceGeneration: 2,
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
      sourceGeneration: 1,
      pendingSourceGeneration: null,
      status: "current",
      errorCode: "repository_unavailable",
    }]);
  });

  test("a credential refresh during synchronization preserves the pending replacement for retry", async () => {
    const oldCredential = encryptRepositoryCredential({ token: "old" }, encryptionKey);
    const newCredential = encryptRepositoryCredential({ token: "new" }, encryptionKey);
    const [connection] = await database.db.insert(repositoryConnections).values({ workspaceId, kind: "primary_application", url: "https://git.example/verified.git", ref: "main", status: "stale", currentRevision: "c".repeat(40), pendingUrl: "https://git.example/replacement.git", pendingRef: "main", pendingCredentialEncrypted: oldCredential, pendingSourceGeneration: 2, generation: 2 }).returning();
    const data = { workspaceId, connectionId: connection!.id, generation: 2, operationId: crypto.randomUUID(), requestedByUserId: userId, action: "repositories.manage" as const };

    await expect(processRepositorySynchronization(database.db, data, "credential-race", async () => {
      await database.db.update(repositoryConnections).set({ pendingCredentialEncrypted: newCredential }).where(eq(repositoryConnections.id, connection!.id));
      throw new Error("old credential rejected");
    }, encryptionKey)).rejects.toThrow("repository_credentials_changed");

    expect(await database.db.select().from(repositoryConnections)).toMatchObject([{ pendingUrl: "https://git.example/replacement.git", pendingCredentialEncrypted: newCredential, pendingSourceGeneration: 2 }]);
    await processRepositorySynchronization(database.db, data, "credential-race-retry", async () => ({ revision: "d".repeat(40), sourceTimestamp: "2026-09-04T12:00:00.000Z" }), encryptionKey);
    expect(await database.db.select().from(repositoryConnections)).toMatchObject([{ url: "https://git.example/replacement.git", sourceGeneration: 2, pendingUrl: null, pendingCredentialEncrypted: null }]);
  });

  async function createForgejoDelivery(options: { deliveryId?: string; event?: string; repositoryId?: number; ref?: string; before?: string; after?: string; deleted?: boolean; sourceTimestamp?: string; kind?: "context" | "primary_application" } = {}) {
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
      fullName: options.kind === "primary_application" ? "worker/application" : "worker/context",
      defaultBranch: "main",
      kind: options.kind ?? "context",
      url: options.kind === "primary_application" ? "https://forge.example.test/worker/application.git" : "https://forge.example.test/worker/context.git",
      ref: "main",
      credentialEncrypted: encryptRepositoryCredential({ username: "worker", token }, encryptionKey),
    }).returning();
    const after = options.after ?? "a".repeat(40);
    const sourceTimestamp = options.sourceTimestamp ?? "2026-09-03T10:30:00.000Z";
    const rawBody = JSON.stringify({
      ref: options.ref ?? "refs/heads/main",
      before: options.before ?? "0".repeat(40),
      after,
      deleted: options.deleted ?? false,
      repository: { id: options.repositoryId ?? 84, updated_at: sourceTimestamp },
      head_commit: options.deleted ? null : { timestamp: sourceTimestamp },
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

  test("Forgejo push schedules application indexing for a primary application repository", async () => {
    const fixture = await createForgejoDelivery({ kind: "primary_application" });
    await processForgejoWebhookDelivery(database.db, { connectionId: fixture.forgejoConnection.id, deliveryId: fixture.delivery.deliveryId }, "application-push", async ({ ref }) => ({ revision: ref, sourceTimestamp: "2026-09-03T10:30:00.000Z" }), encryptionKey);

    expect(await database.db.select().from(jobOutbox).where(eq(jobOutbox.queue, "application-reindex"))).toMatchObject([{ payload: { workspaceId, connectionId: fixture.repository.id, generation: 1, revision: fixture.after, operationId: expect.any(String) } }]);
  });

  test("a delayed Forgejo push cannot regress a newer repository revision", async () => {
    const baseRevision = "1".repeat(40);
    const newestRevision = "3".repeat(40);
    const fixture = await createForgejoDelivery({ before: baseRevision, after: newestRevision, sourceTimestamp: "2026-09-03T12:00:00.000Z" });
    await database.db.update(repositoryConnections).set({ status: "current", currentRevision: baseRevision, sourceTimestamp: new Date("2026-09-03T10:00:00.000Z") }).where(eq(repositoryConnections.id, fixture.repository.id));
    const resolver = vi.fn<RepositoryResolver>(async ({ ref }) => ({ revision: ref, sourceTimestamp: ref === newestRevision ? "2026-09-03T12:00:00.000Z" : "2026-09-03T11:00:00.000Z" }));
    await processForgejoWebhookDelivery(database.db, { connectionId: fixture.forgejoConnection.id, deliveryId: fixture.delivery.deliveryId }, "newest-push", resolver, encryptionKey);

    const delayedRevision = "2".repeat(40);
    const [delayed] = await database.db.insert(forgejoWebhookDeliveries).values({
      connectionId: fixture.forgejoConnection.id,
      deliveryId: "delayed-push",
      event: "push",
      rawBody: JSON.stringify({ ref: "refs/heads/main", before: baseRevision, after: delayedRevision, repository: { id: 84, updated_at: "2026-09-03T11:00:00.000Z" }, head_commit: { timestamp: "2026-09-03T11:00:00.000Z" } }),
      checksum: "e".repeat(64),
    }).returning();
    await processForgejoWebhookDelivery(database.db, { connectionId: fixture.forgejoConnection.id, deliveryId: delayed!.deliveryId }, "delayed-push", resolver, encryptionKey);

    expect(resolver).toHaveBeenCalledOnce();
    expect(await database.db.select().from(repositoryConnections)).toMatchObject([{ currentRevision: newestRevision, sourceTimestamp: new Date("2026-09-03T12:00:00.000Z") }]);
    expect(await database.db.select().from(forgejoWebhookDeliveries).where(eq(forgejoWebhookDeliveries.id, delayed!.id))).toMatchObject([{ status: "ignored" }]);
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

  test("draft publication reloads authorization immediately before writing to Git", async () => {
    await database.db.update(workspaces).set({ capabilities: ["core", "product"] }).where(eq(workspaces.id, workspaceId));
    const baseRevision = "f".repeat(40);
    const path = "context/product/features/authorization.md";
    const content = "---\nid: feature-authorization\ntype: feature\ntitle: Authorization\nstatus: active\nowners: [product@example.com]\ncapabilities: [product]\nrelationships: []\n---\nProtected.\n";
    const [connection] = await database.db.insert(repositoryConnections).values({ workspaceId, kind: "context", url: "https://git.example/context.git", ref: "main", status: "current", currentRevision: baseRevision }).returning();
    const operationId = crypto.randomUUID();
    const [draft] = await database.db.insert(contextDrafts).values({ workspaceId, connectionId: connection!.id, createdByUserId: userId, path, baseRevision, baseContent: content.replace("Protected.", "Base."), artifact: { id: "feature-authorization", type: "feature", title: "Authorization", status: "active", owners: ["product@example.com"], capabilities: ["product"], relationships: [], markdown: "Protected.\n" }, renderedMarkdown: content, status: "publishing", publicationOperationId: operationId, publishRequestedAt: new Date() }).returning();
    const reader = vi.fn<RepositorySnapshotReader>(async () => {
      await database.db.update(workspaceMemberships).set({ role: "viewer" }).where(eq(workspaceMemberships.userId, userId));
      return { revision: baseRevision, files: [{ path, content: draft!.baseContent! }] };
    });
    const publisher = vi.fn<RepositoryDraftPublisher>();

    await processContextDraftPublication(database.db, { workspaceId, draftId: draft!.id, operationId, requestedByUserId: userId, action: "product.use" }, "authorization-changed", reader, publisher, encryptionKey);

    expect(publisher).not.toHaveBeenCalled();
    expect(await database.db.select().from(contextDrafts)).toMatchObject([{ status: "draft" }]);
    expect(await database.db.select().from(sessionEvents).where(eq(sessionEvents.operationKey, `context-draft-publish:${operationId}`))).toMatchObject([{ type: "context_draft.publication_denied", payload: expect.objectContaining({ reason: "role_forbidden" }) }]);
  });

  async function createReviewPublication() {
    await database.db.update(workspaces).set({ capabilities: ["core", "product"], contextPublicationMode: "forgejo_review" }).where(eq(workspaces.id, workspaceId));
    const token = "review-api-secret";
    const [forgejoConnection] = await database.db.insert(forgejoConnections).values({
      workspaceId,
      baseUrl: "https://forge.example.test",
      apiTokenEncrypted: encryptRepositoryCredential({ token }, encryptionKey),
      webhookSecretEncrypted: encryptRepositoryCredential({ token: "webhook-secret" }, encryptionKey),
      accountId: 42,
      accountUsername: "worker",
      generation: 3,
    }).returning();
    const baseRevision = "1".repeat(40);
    const headRevision = "2".repeat(40);
    const path = "context/product/features/reviewed-payments.md";
    const content = "---\nid: feature-reviewed-payments\ntype: feature\ntitle: Reviewed payments\nstatus: active\nowners: [product@example.com]\ncapabilities: [product]\nrelationships: []\n---\nReviewed.\n";
    const [repository] = await database.db.insert(repositoryConnections).values({
      workspaceId,
      forgejoConnectionId: forgejoConnection!.id,
      externalRepositoryId: 84,
      fullName: "worker/context",
      defaultBranch: "main",
      kind: "context",
      url: "https://forge.example.test/worker/context.git",
      ref: "main",
      credentialEncrypted: encryptRepositoryCredential({ username: "worker", token }, encryptionKey),
      generation: 4,
      status: "current",
      currentRevision: baseRevision,
    }).returning();
    const operationId = crypto.randomUUID();
    const [draft] = await database.db.insert(contextDrafts).values({
      workspaceId,
      connectionId: repository!.id,
      createdByUserId: userId,
      path,
      baseRevision,
      baseGeneration: repository!.generation,
      baseContent: content.replace("Reviewed.", "Base."),
      artifact: { id: "feature-reviewed-payments", type: "feature", title: "Reviewed payments", status: "active", owners: ["product@example.com"], capabilities: ["product"], relationships: [], markdown: "Reviewed.\n" },
      renderedMarkdown: content,
      status: "publishing",
      publicationOperationId: operationId,
      publishRequestedAt: new Date("2026-09-03T09:00:00.000Z"),
    }).returning();
    const publisher = vi.fn<RepositoryDraftPublisher>(async (input) => ({ branch: `concord/drafts/${input.draftId}`, revision: headRevision, path, content }));
    const reader = vi.fn<RepositorySnapshotReader>(async () => ({ revision: baseRevision, files: [{ path, content: draft!.baseContent! }] }));
    const data = { workspaceId, draftId: draft!.id, operationId, requestedByUserId: userId, action: "product.use" as const };
    await processContextDraftPublication(database.db, data, "review-publication", reader, publisher, encryptionKey);
    return { baseRevision, content, data, draft: draft!, forgejoConnection: forgejoConnection!, headRevision, operationId, path, publisher, repository: repository!, token };
  }

  test("Forgejo review publication persists one deterministic branch and stable opening job", async () => {
    const fixture = await createReviewPublication();

    await processContextDraftPublication(database.db, fixture.data, "review-publication-retry", vi.fn(), fixture.publisher, encryptionKey);

    expect(fixture.publisher).toHaveBeenCalledOnce();
    const [review] = await database.db.select().from(contextReviews);
    expect(review).toMatchObject({
      draftId: fixture.draft.id,
      connectionId: fixture.repository.id,
      forgejoConnectionId: fixture.forgejoConnection.id,
      operationId: fixture.operationId,
      generation: 1,
      targetBranch: "main",
      targetRevision: fixture.baseRevision,
      headBranch: `concord/drafts/${fixture.draft.id}`,
      headRevision: fixture.headRevision,
      state: "open",
    });
    expect(await database.db.select().from(contextDrafts)).toMatchObject([{ status: "reviewing", branch: review!.headBranch, publishedRevision: null }]);
    expect(await database.db.select().from(jobOutbox)).toMatchObject([{ id: review!.id, queue: "context-review-open", payload: { workspaceId, draftId: fixture.draft.id, reviewId: review!.id, generation: 1, operationId: fixture.operationId, requestedByUserId: userId, action: "product.use" } }]);
    expect(await database.db.select().from(contextReviews)).toHaveLength(1);
    expect(await database.db.select().from(jobOutbox)).toHaveLength(1);
    expect(await database.db.select().from(sessionEvents).where(eq(sessionEvents.operationKey, `context-draft-publish:${fixture.operationId}`))).toHaveLength(1);
    expect(await database.db.select().from(auditEvents).where(eq(auditEvents.action, "context_draft.review_requested"))).toHaveLength(1);
  });

  test("review opening recovers from a sanitized remote failure without losing branch history or duplicating the pull request", async () => {
    const fixture = await createReviewPublication();
    const [review] = await database.db.select().from(contextReviews);
    const pullRequest = { id: 91, number: 12, url: "https://forge.example.test/worker/context/pulls/12", state: "open" as const, head: { ref: review!.headBranch, revision: fixture.headRevision }, base: { ref: "main", revision: fixture.baseRevision }, merged: false, mergeRevision: null };
    const ensurePullRequest = vi.fn<ForgejoProvider["ensurePullRequest"]>()
      .mockRejectedValueOnce(new Error(`remote leaked ${fixture.token}`))
      .mockResolvedValueOnce(pullRequest);
    const providerFactory = vi.fn((_baseUrl: string, _token: string): ForgejoProvider => ({ testConnection: vi.fn(), listRepositories: vi.fn(), ensureWorkspaceRepository: vi.fn(), ensureRepositoryWebhook: vi.fn(), ensurePullRequest }));
    const job = { workspaceId, draftId: fixture.draft.id, reviewId: review!.id, generation: 1, operationId: fixture.operationId, requestedByUserId: userId, action: "product.use" as const };

    await expect(processContextReviewOpening(database.db, job, "open-failed", providerFactory, encryptionKey)).rejects.toThrow();
    expect(await database.db.select().from(contextReviews)).toMatchObject([{ state: "unavailable", headBranch: review!.headBranch, headRevision: fixture.headRevision, externalPullRequestId: null, errorCode: "forgejo_unavailable", errorMessage: "Forgejo review is temporarily unavailable" }]);
    expect(JSON.stringify(await database.db.select().from(contextReviews))).not.toContain(fixture.token);

    await processContextReviewOpening(database.db, job, "open-retry", providerFactory, encryptionKey);
    await processContextReviewOpening(database.db, job, "open-duplicate", providerFactory, encryptionKey);

    expect(ensurePullRequest).toHaveBeenCalledTimes(2);
    expect(ensurePullRequest.mock.calls[0]?.[0]).toEqual(ensurePullRequest.mock.calls[1]?.[0]);
    expect(ensurePullRequest).toHaveBeenLastCalledWith({
      fullName: "worker/context",
      title: "Concord context review: Reviewed payments",
      body: `Review the Concord context draft at \`${fixture.path}\`.`,
      head: review!.headBranch,
      base: "main",
      operationId: fixture.operationId,
    });
    expect(await database.db.select().from(contextReviews)).toMatchObject([{ state: "open", externalPullRequestId: 91, pullRequestNumber: 12, pullRequestUrl: pullRequest.url, errorCode: null, errorMessage: null }]);
    expect(await database.db.select().from(sessionEvents).where(eq(sessionEvents.operationKey, `context-review-open:${fixture.operationId}`))).toHaveLength(1);
    expect(await database.db.select().from(auditEvents).where(eq(auditEvents.action, "context_review.opened"))).toHaveLength(1);
  });

  test("review opening persists remote identifiers and marks a pull request with an advanced target stale", async () => {
    const fixture = await createReviewPublication();
    const [review] = await database.db.select().from(contextReviews);
    const pullRequest = { id: 91, number: 12, url: "https://forge.example.test/worker/context/pulls/12", state: "open" as const, head: { ref: review!.headBranch, revision: fixture.headRevision }, base: { ref: "main", revision: "3".repeat(40) }, merged: false, mergeRevision: null };
    const ensurePullRequest = vi.fn<ForgejoProvider["ensurePullRequest"]>(async () => pullRequest);
    const providerFactory = vi.fn((_baseUrl: string, _token: string): ForgejoProvider => ({ testConnection: vi.fn(), listRepositories: vi.fn(), ensureWorkspaceRepository: vi.fn(), ensureRepositoryWebhook: vi.fn(), ensurePullRequest }));
    const job = { workspaceId, draftId: fixture.draft.id, reviewId: review!.id, generation: 1, operationId: fixture.operationId, requestedByUserId: userId, action: "product.use" as const };

    await processContextReviewOpening(database.db, job, "open-stale", providerFactory, encryptionKey);

    expect(await database.db.select().from(contextReviews)).toMatchObject([{ state: "stale", externalPullRequestId: 91, pullRequestNumber: 12, pullRequestUrl: pullRequest.url, errorCode: null }]);
    expect(await database.db.select().from(sessionEvents).where(eq(sessionEvents.operationKey, `context-review-open:${fixture.operationId}`))).toMatchObject([{ type: "context_review.stale" }]);
  });

  function pullRequestPayload(input: { action: "opened" | "reopened" | "synchronized" | "closed"; id: number; number: number; headBranch: string; headRevision: string; baseRevision: string; merged?: boolean; mergeRevision?: string | null; sourceTimestamp?: string }) {
    const merged = input.merged ?? false;
    return JSON.stringify({
      action: input.action,
      number: input.number,
      repository: { id: 84 },
      pull_request: {
        id: input.id,
        number: input.number,
        html_url: `https://forge.example.test/worker/context/pulls/${input.number}`,
        state: input.action === "closed" ? "closed" : "open",
        body: "review",
        head: { ref: input.headBranch, sha: input.headRevision },
        base: { ref: "main", sha: input.baseRevision },
        merged,
        merge_commit_sha: input.mergeRevision ?? null,
        updated_at: input.sourceTimestamp ?? "2026-09-03T11:00:00.000Z",
      },
    });
  }

  test("Forgejo review webhooks approve, reject, stale, and close a correlated review without publishing its draft", async () => {
    const fixture = await createReviewPublication();
    const [review] = await database.db.select().from(contextReviews);
    await database.db.update(contextReviews).set({ externalPullRequestId: 91, pullRequestNumber: 12, pullRequestUrl: "https://forge.example.test/worker/context/pulls/12" }).where(eq(contextReviews.id, review!.id));
    const resolver = vi.fn<RepositoryResolver>();
    const events = [
      { deliveryId: "approved", event: "pull_request_approved", rawBody: JSON.stringify({ ...JSON.parse(pullRequestPayload({ action: "opened", id: 91, number: 12, headBranch: review!.headBranch, headRevision: fixture.headRevision, baseRevision: fixture.baseRevision, sourceTimestamp: "2026-09-03T11:00:00.000Z" })), action: "reviewed", review: { type: "approve", content: "Looks good" } }), expected: "approved" },
      { deliveryId: "rejected", event: "pull_request_rejected", rawBody: JSON.stringify({ ...JSON.parse(pullRequestPayload({ action: "opened", id: 91, number: 12, headBranch: review!.headBranch, headRevision: fixture.headRevision, baseRevision: fixture.baseRevision, sourceTimestamp: "2026-09-03T11:01:00.000Z" })), action: "reviewed", review: { type: "reject", content: "Needs work" } }), expected: "open" },
      { deliveryId: "stale", event: "pull_request", rawBody: pullRequestPayload({ action: "synchronized", id: 91, number: 12, headBranch: review!.headBranch, headRevision: "3".repeat(40), baseRevision: fixture.baseRevision, sourceTimestamp: "2026-09-03T11:02:00.000Z" }), expected: "stale" },
      { deliveryId: "closed", event: "pull_request", rawBody: pullRequestPayload({ action: "closed", id: 91, number: 12, headBranch: review!.headBranch, headRevision: "3".repeat(40), baseRevision: fixture.baseRevision, sourceTimestamp: "2026-09-03T11:03:00.000Z" }), expected: "closed" },
    ] as const;

    for (const event of events) {
      await database.db.insert(forgejoWebhookDeliveries).values({ connectionId: fixture.forgejoConnection.id, deliveryId: event.deliveryId, event: event.event, rawBody: event.rawBody, checksum: "a".repeat(64) });
      await processForgejoWebhookDelivery(database.db, { connectionId: fixture.forgejoConnection.id, deliveryId: event.deliveryId }, `job-${event.deliveryId}`, resolver, encryptionKey);
      expect(await database.db.select().from(contextReviews)).toMatchObject([{ state: event.expected }]);
    }

    expect(resolver).not.toHaveBeenCalled();
    expect(await database.db.select().from(contextDrafts)).toMatchObject([{ status: "reviewing", publishedRevision: null, publishedMarkdown: null }]);
  });

  test("a Forgejo review webhook records pull request identifiers when it arrives before review opening persistence", async () => {
    const fixture = await createReviewPublication();
    const [review] = await database.db.select().from(contextReviews);
    const deliveryId = "opened-before-persisted";
    await database.db.insert(forgejoWebhookDeliveries).values({
      connectionId: fixture.forgejoConnection.id,
      deliveryId,
      event: "pull_request",
      rawBody: pullRequestPayload({ action: "opened", id: 91, number: 12, headBranch: review!.headBranch, headRevision: fixture.headRevision, baseRevision: fixture.baseRevision }),
      checksum: "b".repeat(64),
    });

    await processForgejoWebhookDelivery(database.db, { connectionId: fixture.forgejoConnection.id, deliveryId }, "early-webhook", vi.fn(), encryptionKey);

    expect(await database.db.select().from(contextReviews)).toMatchObject([{
      state: "open",
      externalPullRequestId: 91,
      pullRequestNumber: 12,
      pullRequestUrl: "https://forge.example.test/worker/context/pulls/12",
    }]);
    expect(await database.db.select().from(forgejoWebhookDeliveries)).toMatchObject([{ status: "processed" }]);
  });

  test("a delayed Forgejo webhook cannot regress a newer review state", async () => {
    const fixture = await createReviewPublication();
    const [review] = await database.db.select().from(contextReviews);
    await database.db.update(contextReviews).set({ externalPullRequestId: 91, pullRequestNumber: 12, pullRequestUrl: "https://forge.example.test/worker/context/pulls/12" }).where(eq(contextReviews.id, review!.id));
    const approvedPayload = JSON.parse(pullRequestPayload({ action: "opened", id: 91, number: 12, headBranch: review!.headBranch, headRevision: fixture.headRevision, baseRevision: fixture.baseRevision, sourceTimestamp: "2026-09-03T12:00:00.000Z" }));
    approvedPayload.action = "reviewed";
    approvedPayload.review = { type: "approve", content: "Looks good" };
    await database.db.insert(forgejoWebhookDeliveries).values([
      { connectionId: fixture.forgejoConnection.id, deliveryId: "newer-approval", event: "pull_request_approved", rawBody: JSON.stringify(approvedPayload), checksum: "c".repeat(64) },
      { connectionId: fixture.forgejoConnection.id, deliveryId: "older-open", event: "pull_request", rawBody: pullRequestPayload({ action: "opened", id: 91, number: 12, headBranch: review!.headBranch, headRevision: fixture.headRevision, baseRevision: fixture.baseRevision, sourceTimestamp: "2026-09-03T11:00:00.000Z" }), checksum: "d".repeat(64) },
    ]);

    await processForgejoWebhookDelivery(database.db, { connectionId: fixture.forgejoConnection.id, deliveryId: "newer-approval" }, "newer-approval", vi.fn(), encryptionKey);
    await processForgejoWebhookDelivery(database.db, { connectionId: fixture.forgejoConnection.id, deliveryId: "older-open" }, "older-open", vi.fn(), encryptionKey);

    expect(await database.db.select().from(contextReviews)).toMatchObject([{ state: "approved", approvedAt: new Date("2026-09-03T12:00:00.000Z") }]);
    expect(await database.db.select().from(forgejoWebhookDeliveries).where(eq(forgejoWebhookDeliveries.deliveryId, "older-open"))).toMatchObject([{ status: "ignored" }]);
  });

  test.each([
    ["before pull request identifiers are persisted", false],
    ["after pull request identifiers are persisted", true],
  ] as const)("a target push marks an active review stale %s", async (_description, identifiersPersisted) => {
    const fixture = await createReviewPublication();
    const [review] = await database.db.select().from(contextReviews);
    if (identifiersPersisted) await database.db.update(contextReviews).set({ externalPullRequestId: 91, pullRequestNumber: 12, pullRequestUrl: "https://forge.example.test/worker/context/pulls/12" }).where(eq(contextReviews.id, review!.id));
    const nextRevision = "3".repeat(40);
    const pushDeliveryId = identifiersPersisted ? "push-after-pr" : "push-before-pr";
    await database.db.insert(forgejoWebhookDeliveries).values({
      connectionId: fixture.forgejoConnection.id,
      deliveryId: pushDeliveryId,
      event: "push",
      rawBody: JSON.stringify({ ref: "refs/heads/main", before: fixture.baseRevision, after: nextRevision, repository: { id: 84, updated_at: "2026-09-03T11:00:00.000Z" }, head_commit: { timestamp: "2026-09-03T11:00:00.000Z" } }),
      checksum: "6".repeat(64),
    });
    const resolver = vi.fn<RepositoryResolver>(async () => ({ revision: nextRevision, sourceTimestamp: "2026-09-03T11:00:00.000Z" }));

    await processForgejoWebhookDelivery(database.db, { connectionId: fixture.forgejoConnection.id, deliveryId: pushDeliveryId }, pushDeliveryId, resolver, encryptionKey);
    expect(await database.db.select().from(contextReviews)).toMatchObject([{ state: "stale" }]);

    if (!identifiersPersisted) {
      const deliveryId = "opened-after-target-push";
      await database.db.insert(forgejoWebhookDeliveries).values({ connectionId: fixture.forgejoConnection.id, deliveryId, event: "pull_request", rawBody: pullRequestPayload({ action: "opened", id: 91, number: 12, headBranch: review!.headBranch, headRevision: fixture.headRevision, baseRevision: nextRevision }), checksum: "7".repeat(64) });
      await processForgejoWebhookDelivery(database.db, { connectionId: fixture.forgejoConnection.id, deliveryId }, deliveryId, vi.fn(), encryptionKey);
      expect(await database.db.select().from(contextReviews)).toMatchObject([{ state: "stale", externalPullRequestId: 91 }]);
    }
  });

  test("a merged Forgejo review reads the exact merge revision and publishes once", async () => {
    const fixture = await createReviewPublication();
    const [review] = await database.db.select().from(contextReviews);
    await database.db.update(contextReviews).set({ externalPullRequestId: 91, pullRequestNumber: 12, pullRequestUrl: "https://forge.example.test/worker/context/pulls/12" }).where(eq(contextReviews.id, review!.id));
    const mergeRevision = "4".repeat(40);
    const deliveryId = "merged-review";
    await database.db.insert(forgejoWebhookDeliveries).values({ connectionId: fixture.forgejoConnection.id, deliveryId, event: "pull_request", rawBody: pullRequestPayload({ action: "closed", id: 91, number: 12, headBranch: review!.headBranch, headRevision: fixture.headRevision, baseRevision: mergeRevision, merged: true, mergeRevision }), checksum: "b".repeat(64) });
    const reader = vi.fn<RepositorySnapshotReader>(async () => ({ revision: mergeRevision, files: [{ path: fixture.path, content: fixture.content }] }));
    const job = { connectionId: fixture.forgejoConnection.id, deliveryId };

    await processForgejoWebhookDelivery(database.db, job, "merge-job", vi.fn(), encryptionKey, reader);
    expect(reader).not.toHaveBeenCalled();
    expect(await database.db.select().from(forgejoWebhookDeliveries).where(eq(forgejoWebhookDeliveries.deliveryId, deliveryId))).toMatchObject([{ status: "pending" }]);

    const pushDeliveryId = "merge-push";
    await database.db.insert(forgejoWebhookDeliveries).values({
      connectionId: fixture.forgejoConnection.id,
      deliveryId: pushDeliveryId,
      event: "push",
      rawBody: JSON.stringify({
        ref: "refs/heads/main",
        before: fixture.baseRevision,
        after: mergeRevision,
        repository: { id: 84, updated_at: "2026-09-03T11:00:00.000Z" },
        head_commit: { timestamp: "2026-09-03T11:00:00.000Z" },
      }),
      checksum: "c".repeat(64),
    });
    const resolver = vi.fn<RepositoryResolver>(async () => ({ revision: mergeRevision, sourceTimestamp: "2026-09-03T11:00:00.000Z" }));
    await processForgejoWebhookDelivery(database.db, { connectionId: fixture.forgejoConnection.id, deliveryId: pushDeliveryId }, "merge-push-job", resolver, encryptionKey, reader);
    await processForgejoWebhookDelivery(database.db, job, "merge-duplicate", vi.fn(), encryptionKey, reader);

    expect(reader).toHaveBeenCalledOnce();
    expect(reader).toHaveBeenCalledWith({ url: fixture.repository.url, revision: mergeRevision, credential: { username: "worker", token: fixture.token } });
    expect(await database.db.select().from(contextReviews)).toMatchObject([{ state: "merged", mergedRevision: mergeRevision, mergedAt: new Date("2026-09-03T11:00:00.000Z") }]);
    expect(await database.db.select().from(contextDrafts)).toMatchObject([{ status: "published", publishedRevision: mergeRevision, publishedMarkdown: fixture.content }]);
    expect(await database.db.select().from(repositoryConnections)).toMatchObject([{ currentRevision: mergeRevision, status: "current" }]);
    expect(await database.db.select().from(repositoryRevisions)).toMatchObject([{ operationId: expect.any(String), revision: mergeRevision }]);
    expect(await database.db.select().from(jobOutbox)).toEqual(expect.arrayContaining([expect.objectContaining({ queue: "context-reindex", payload: { workspaceId, connectionId: fixture.repository.id, generation: fixture.repository.generation, revision: mergeRevision, operationId: expect.any(String) } })]));
    const [reindex] = await database.db.select().from(jobOutbox).where(eq(jobOutbox.queue, "context-reindex"));
    expect(reindex!.payload.operationId).toBe(reindex!.id);
    expect(await database.db.select().from(repositoryRevisions)).toHaveLength(1);
    expect(await database.db.select().from(jobOutbox)).toHaveLength(2);
  });

  test("a target push durably redispatches an earlier pending merge webhook", async () => {
    const fixture = await createReviewPublication();
    const [review] = await database.db.select().from(contextReviews);
    await database.db.update(contextReviews).set({ externalPullRequestId: 91, pullRequestNumber: 12, pullRequestUrl: "https://forge.example.test/worker/context/pulls/12" }).where(eq(contextReviews.id, review!.id));
    const mergeRevision = "4".repeat(40);
    const deliveryId = "merge-before-push";
    await database.db.insert(forgejoWebhookDeliveries).values({
      connectionId: fixture.forgejoConnection.id,
      deliveryId,
      event: "pull_request",
      rawBody: pullRequestPayload({ action: "closed", id: 91, number: 12, headBranch: review!.headBranch, headRevision: fixture.headRevision, baseRevision: mergeRevision, merged: true, mergeRevision }),
      checksum: "2".repeat(64),
    });
    const [webhookOutbox] = await database.db.insert(jobOutbox).values({
      queue: "forgejo-webhook",
      payload: { connectionId: fixture.forgejoConnection.id, deliveryId },
      dispatchedAt: new Date(),
    }).returning();
    await processForgejoWebhookDelivery(database.db, { connectionId: fixture.forgejoConnection.id, deliveryId }, "merge-before-push", vi.fn(), encryptionKey, vi.fn());

    const pushDeliveryId = "durable-merge-push";
    await database.db.insert(forgejoWebhookDeliveries).values({
      connectionId: fixture.forgejoConnection.id,
      deliveryId: pushDeliveryId,
      event: "push",
      rawBody: JSON.stringify({ ref: "refs/heads/main", before: fixture.baseRevision, after: mergeRevision, repository: { id: 84, updated_at: "2026-09-03T11:00:00.000Z" }, head_commit: { timestamp: "2026-09-03T11:00:00.000Z" } }),
      checksum: "3".repeat(64),
    });
    const resolver = vi.fn<RepositoryResolver>(async () => ({ revision: mergeRevision, sourceTimestamp: "2026-09-03T11:00:00.000Z" }));
    await processForgejoWebhookDelivery(database.db, { connectionId: fixture.forgejoConnection.id, deliveryId: pushDeliveryId }, "durable-merge-push", resolver, encryptionKey);

    expect(await database.db.select().from(jobOutbox).where(eq(jobOutbox.id, webhookOutbox!.id))).toMatchObject([{ dispatchedAt: null }]);
    const reader = vi.fn<RepositorySnapshotReader>(async () => ({ revision: mergeRevision, files: [{ path: fixture.path, content: fixture.content }] }));
    await processForgejoWebhookDelivery(database.db, { connectionId: fixture.forgejoConnection.id, deliveryId }, "redispatched-merge", vi.fn(), encryptionKey, reader);
    expect(await database.db.select().from(contextReviews)).toMatchObject([{ state: "merged", mergedRevision: mergeRevision }]);
  });

  test("a merge whose target push did not start at the reviewed revision stays stale", async () => {
    const fixture = await createReviewPublication();
    const [review] = await database.db.select().from(contextReviews);
    await database.db.update(contextReviews).set({ externalPullRequestId: 91, pullRequestNumber: 12, pullRequestUrl: "https://forge.example.test/worker/context/pulls/12" }).where(eq(contextReviews.id, review!.id));
    const mergeRevision = "4".repeat(40);
    const deliveryId = "stale-merge-review";
    await database.db.insert(forgejoWebhookDeliveries).values({
      connectionId: fixture.forgejoConnection.id,
      deliveryId,
      event: "pull_request",
      rawBody: pullRequestPayload({ action: "closed", id: 91, number: 12, headBranch: review!.headBranch, headRevision: fixture.headRevision, baseRevision: mergeRevision, merged: true, mergeRevision }),
      checksum: "d".repeat(64),
    });
    const reader = vi.fn<RepositorySnapshotReader>();
    await processForgejoWebhookDelivery(database.db, { connectionId: fixture.forgejoConnection.id, deliveryId }, "stale-merge", vi.fn(), encryptionKey, reader);

    const pushDeliveryId = "stale-merge-push";
    await database.db.insert(forgejoWebhookDeliveries).values({
      connectionId: fixture.forgejoConnection.id,
      deliveryId: pushDeliveryId,
      event: "push",
      rawBody: JSON.stringify({
        ref: "refs/heads/main",
        before: "3".repeat(40),
        after: mergeRevision,
        repository: { id: 84, updated_at: "2026-09-03T11:00:00.000Z" },
        head_commit: { timestamp: "2026-09-03T11:00:00.000Z" },
      }),
      checksum: "e".repeat(64),
    });
    const resolver = vi.fn<RepositoryResolver>(async () => ({ revision: mergeRevision, sourceTimestamp: "2026-09-03T11:00:00.000Z" }));
    await processForgejoWebhookDelivery(database.db, { connectionId: fixture.forgejoConnection.id, deliveryId: pushDeliveryId }, "stale-merge-push", resolver, encryptionKey, reader);

    expect(reader).not.toHaveBeenCalled();
    expect(await database.db.select().from(contextReviews)).toMatchObject([{ state: "stale", mergedRevision: null }]);
    expect(await database.db.select().from(contextDrafts)).toMatchObject([{ status: "reviewing", publishedRevision: null }]);
    expect(await database.db.select().from(forgejoWebhookDeliveries).where(eq(forgejoWebhookDeliveries.deliveryId, deliveryId))).toMatchObject([{ status: "processed" }]);
    expect(await database.db.select().from(jobOutbox).where(eq(jobOutbox.queue, "context-reindex"))).toMatchObject([{ payload: { connectionId: fixture.repository.id, revision: mergeRevision } }]);
  });

  test("an exhausted merge read-back records an unavailable review and terminal delivery without leaking the remote error", async () => {
    const fixture = await createReviewPublication();
    const [review] = await database.db.select().from(contextReviews);
    await database.db.update(contextReviews).set({ externalPullRequestId: 91, pullRequestNumber: 12, pullRequestUrl: "https://forge.example.test/worker/context/pulls/12" }).where(eq(contextReviews.id, review!.id));
    const mergeRevision = "4".repeat(40);
    await database.db.insert(forgejoWebhookDeliveries).values({
      connectionId: fixture.forgejoConnection.id,
      deliveryId: "readback-proof",
      event: "push",
      rawBody: JSON.stringify({
        ref: "refs/heads/main",
        before: fixture.baseRevision,
        after: mergeRevision,
        repository: { id: 84, updated_at: "2026-09-03T11:00:00.000Z" },
        head_commit: { timestamp: "2026-09-03T11:00:00.000Z" },
      }),
      checksum: "f".repeat(64),
      status: "processed",
      processedAt: new Date("2026-09-03T11:00:00.000Z"),
    });
    const deliveryId = "readback-failure";
    await database.db.insert(forgejoWebhookDeliveries).values({
      connectionId: fixture.forgejoConnection.id,
      deliveryId,
      event: "pull_request",
      rawBody: pullRequestPayload({ action: "closed", id: 91, number: 12, headBranch: review!.headBranch, headRevision: fixture.headRevision, baseRevision: mergeRevision, merged: true, mergeRevision }),
      checksum: "1".repeat(64),
    });
    const reader = vi.fn<RepositorySnapshotReader>(async () => { throw new Error(`remote leaked ${fixture.token}`); });
    const job = { connectionId: fixture.forgejoConnection.id, deliveryId };

    await expect(processForgejoWebhookDelivery(database.db, job, "readback-1", vi.fn(), encryptionKey, reader)).rejects.toThrow();
    await expect(processForgejoWebhookDelivery(database.db, job, "readback-2", vi.fn(), encryptionKey, reader)).rejects.toThrow();
    await expect(processForgejoWebhookDelivery(database.db, job, "readback-3", vi.fn(), encryptionKey, reader)).resolves.toBeUndefined();

    expect(reader).toHaveBeenCalledTimes(3);
    expect(await database.db.select().from(contextReviews)).toMatchObject([{ state: "unavailable", sourceUpdatedAt: new Date("2026-09-03T11:00:00.000Z"), errorCode: "forgejo_unavailable", errorMessage: "Forgejo review is temporarily unavailable" }]);
    expect(await database.db.select().from(forgejoWebhookDeliveries).where(eq(forgejoWebhookDeliveries.deliveryId, deliveryId))).toMatchObject([{ status: "failed", attempts: 3, errorCode: "forgejo_unavailable", processedAt: expect.any(Date) }]);
    expect(JSON.stringify({ events: await database.db.select().from(sessionEvents), reviews: await database.db.select().from(contextReviews) })).not.toContain(fixture.token);
  });
});
