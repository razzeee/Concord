import Fastify from "fastify";
import { PgBoss } from "pg-boss";
import { and, asc, eq, isNull, sql } from "drizzle-orm";
import { recordAudit } from "@concord/audit";
import { loadWorkspaceAccess } from "@concord/auth";
import { repositorySynchronizationJobSchema, workspaceJobSchema, type RepositorySynchronizationJob, type WorkspaceJob } from "@concord/contracts";
import { createDatabase, jobOutbox, repositoryConnections, repositoryRevisions, sessionEvents } from "@concord/database";
import { decryptRepositoryCredential, type RepositoryResolver } from "@concord/git";
import { decideWorkspaceAction } from "@concord/policy";

type Database = ReturnType<typeof createDatabase>["db"];
type JobSender = {
  send(name: string, data: object, options: { singletonKey: string }): Promise<string | null>;
};

export async function processWorkspaceCreated(db: Database, input: WorkspaceJob, jobId: string) {
  const data = workspaceJobSchema.parse(input);
  await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${data.workspaceId}))`);
    const access = await loadWorkspaceAccess(tx, data.requestedByUserId, data.workspaceId, { forUpdate: true });
    const decision = decideWorkspaceAction(access?.role ?? null, access?.capabilities ?? [], data.action);
    const allowed = decision.outcome === "allow";
    const inserted = await tx.insert(sessionEvents).values({
      workspaceId: data.workspaceId,
      type: allowed ? "workspace.ready" : "workspace.setup_denied",
      operationKey: `workspace-created:${data.operationId}`,
      payload: allowed ? { jobId, operationId: data.operationId } : { jobId, operationId: data.operationId, reason: decision.reason },
    }).onConflictDoNothing({ target: sessionEvents.operationKey }).returning({ id: sessionEvents.id });
    if (inserted.length === 0) return;
    await recordAudit(tx, {
      workspaceId: data.workspaceId,
      actorId: data.requestedByUserId,
      action: allowed ? "workspace.ready" : data.action,
      targetType: "workspace",
      targetId: data.workspaceId,
      requestId: jobId,
      outcome: allowed ? "succeeded" : "denied",
      metadata: allowed ? { operationId: data.operationId } : { operationId: data.operationId, reason: decision.reason },
    });
  });
}

export async function processRepositorySynchronization(db: Database, input: RepositorySynchronizationJob, jobId: string, resolver: RepositoryResolver, encryptionKey: string) {
  const data = repositorySynchronizationJobSchema.parse(input);
  const operationKey = `repository-synchronize:${data.operationId}`;
  const connectionLock = `repository:${data.connectionId}`;
  const connection = await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${connectionLock}))`);
    const [completed] = await tx.select({ id: sessionEvents.id }).from(sessionEvents).where(eq(sessionEvents.operationKey, operationKey)).limit(1);
    if (completed) return null;
    const access = await loadWorkspaceAccess(tx, data.requestedByUserId, data.workspaceId, { forUpdate: true });
    const decision = decideWorkspaceAction(access?.role ?? null, access?.capabilities ?? [], data.action);
    const [current] = await tx.select().from(repositoryConnections).where(and(eq(repositoryConnections.id, data.connectionId), eq(repositoryConnections.workspaceId, data.workspaceId), isNull(repositoryConnections.deletedAt))).limit(1);
    if (decision.outcome === "allow" && current?.generation === data.generation) return current;
    const reason = decision.outcome === "allow" ? "superseded" : decision.reason;
    await tx.insert(sessionEvents).values({ workspaceId: data.workspaceId, type: "repository.synchronization_denied", operationKey, payload: { connectionId: data.connectionId, operationId: data.operationId, reason } }).onConflictDoNothing({ target: sessionEvents.operationKey });
    await recordAudit(tx, { workspaceId: data.workspaceId, actorId: data.requestedByUserId, action: data.action, targetType: "repository", targetId: data.connectionId, requestId: jobId, outcome: "denied", metadata: { operationId: data.operationId, reason } });
    return null;
  });
  if (!connection) return;

  let resolved: Awaited<ReturnType<RepositoryResolver>> | null = null;
  const candidate = connection.pendingUrl && connection.pendingRef ? {
    url: connection.pendingUrl,
    ref: connection.pendingRef,
    credentialEncrypted: connection.pendingCredentialEncrypted,
  } : connection.url && connection.ref ? {
    url: connection.url,
    ref: connection.ref,
    credentialEncrypted: connection.credentialEncrypted,
  } : null;
  try {
    if (!candidate) throw new Error("Repository connection has no source");
    resolved = await resolver({
      url: candidate.url,
      ref: candidate.ref,
      credential: candidate.credentialEncrypted ? decryptRepositoryCredential(candidate.credentialEncrypted, encryptionKey) : undefined,
    });
  } catch {
    resolved = null;
  }

  await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${connectionLock}))`);
    const [completed] = await tx.select({ id: sessionEvents.id }).from(sessionEvents).where(eq(sessionEvents.operationKey, operationKey)).limit(1);
    if (completed) return;
    const access = await loadWorkspaceAccess(tx, data.requestedByUserId, data.workspaceId, { forUpdate: true });
    const decision = decideWorkspaceAction(access?.role ?? null, access?.capabilities ?? [], data.action);
    const [current] = await tx.select().from(repositoryConnections).where(and(eq(repositoryConnections.id, data.connectionId), eq(repositoryConnections.workspaceId, data.workspaceId), isNull(repositoryConnections.deletedAt))).limit(1);
    if (decision.outcome !== "allow" || current?.generation !== data.generation) {
      const reason = decision.outcome === "allow" ? "superseded" : decision.reason;
      await tx.insert(sessionEvents).values({ workspaceId: data.workspaceId, type: "repository.synchronization_denied", operationKey, payload: { connectionId: data.connectionId, operationId: data.operationId, reason } });
      await recordAudit(tx, { workspaceId: data.workspaceId, actorId: data.requestedByUserId, action: data.action, targetType: "repository", targetId: data.connectionId, requestId: jobId, outcome: "denied", metadata: { operationId: data.operationId, reason } });
      return;
    }
    const synchronizedAt = new Date();
    if (resolved) {
      const synchronizedUrl = current.pendingUrl ?? current.url;
      const synchronizedRef = current.pendingRef ?? current.ref;
      if (!synchronizedUrl || !synchronizedRef) throw new Error("Repository connection has no source");
      const sourceTimestamp = new Date(resolved.sourceTimestamp);
      await tx.insert(repositoryRevisions).values({ connectionId: current.id, operationId: data.operationId, revision: resolved.revision, url: synchronizedUrl, ref: synchronizedRef, sourceTimestamp, synchronizedAt }).onConflictDoNothing({ target: repositoryRevisions.operationId });
      await tx.update(repositoryConnections).set({ url: synchronizedUrl, ref: synchronizedRef, credentialEncrypted: current.pendingUrl ? current.pendingCredentialEncrypted : current.credentialEncrypted, pendingUrl: null, pendingRef: null, pendingCredentialEncrypted: null, status: "current", currentRevision: resolved.revision, sourceTimestamp, synchronizedAt, errorCode: null, updatedAt: synchronizedAt }).where(eq(repositoryConnections.id, current.id));
      await tx.insert(sessionEvents).values({ workspaceId: data.workspaceId, type: "repository.synchronized", operationKey, payload: { connectionId: current.id, kind: current.kind, operationId: data.operationId, revision: resolved.revision, sourceTimestamp: resolved.sourceTimestamp } });
      await recordAudit(tx, { workspaceId: data.workspaceId, actorId: data.requestedByUserId, action: current.synchronizedAt ? "repository.synchronized" : "repository.registered", targetType: "repository", targetId: current.id, requestId: jobId, outcome: "succeeded", metadata: { operationId: data.operationId, kind: current.kind, revision: resolved.revision } });
    } else {
      const rejectedUpdate = Boolean(current.pendingUrl && current.url);
      await tx.update(repositoryConnections).set({ pendingUrl: rejectedUpdate ? null : current.pendingUrl, pendingRef: rejectedUpdate ? null : current.pendingRef, pendingCredentialEncrypted: rejectedUpdate ? null : current.pendingCredentialEncrypted, status: rejectedUpdate ? "current" : "unavailable", errorCode: "repository_unavailable", updatedAt: synchronizedAt }).where(eq(repositoryConnections.id, current.id));
      await tx.insert(sessionEvents).values({ workspaceId: data.workspaceId, type: "repository.unavailable", operationKey, payload: { connectionId: current.id, kind: current.kind, operationId: data.operationId, errorCode: "repository_unavailable" } });
      await recordAudit(tx, { workspaceId: data.workspaceId, actorId: data.requestedByUserId, action: "repository.synchronization_failed", targetType: "repository", targetId: current.id, requestId: jobId, outcome: "failed", metadata: { operationId: data.operationId, kind: current.kind, errorCode: "repository_unavailable" } });
    }
  });
}

export async function dispatchOutbox(db: Database, sender: JobSender) {
  const pending = await db.select().from(jobOutbox).where(isNull(jobOutbox.dispatchedAt)).orderBy(asc(jobOutbox.createdAt)).limit(20);
  for (const item of pending) {
    await sender.send(item.queue, item.payload, { singletonKey: item.id });
    await db.update(jobOutbox).set({ dispatchedAt: new Date() }).where(and(eq(jobOutbox.id, item.id), isNull(jobOutbox.dispatchedAt)));
  }
}

async function createHealthServer(port: number, checkReady: () => Promise<void>) {
  const app = Fastify({ logger: false });
  app.get("/health/ready", async (_request, reply) => {
    try {
      await checkReady();
      return { status: "ok", service: "worker" };
    } catch {
      return reply.code(503).send({ status: "degraded", service: "worker" });
    }
  });
  await app.listen({ port, host: "0.0.0.0" });
  return app;
}

export async function startWorker(databaseUrl: string, port: number, repositoryOptions?: { resolver: RepositoryResolver; encryptionKey: string }) {
  const boss = new PgBoss(databaseUrl);
  const { db, pool } = createDatabase(databaseUrl);
  await boss.start();
  await boss.createQueue("workspace-created");
  await boss.createQueue("repository-synchronize");
  await boss.work<WorkspaceJob>("workspace-created", async (jobs) => {
    const job = jobs[0];
    if (job) await processWorkspaceCreated(db, job.data, job.id);
  });
  await boss.work<RepositorySynchronizationJob>("repository-synchronize", async (jobs) => {
    const job = jobs[0];
    if (job) {
      if (!repositoryOptions) throw new Error("Repository worker configuration is required");
      await processRepositorySynchronization(db, job.data, job.id, repositoryOptions.resolver, repositoryOptions.encryptionKey);
    }
  });
  await dispatchOutbox(db, boss);
  let dispatchError: unknown;
  const healthServer = await createHealthServer(port, async () => {
    if (dispatchError) throw dispatchError;
    await db.select({ id: jobOutbox.id }).from(jobOutbox).limit(1);
  });
  let dispatching = false;
  const outboxInterval = setInterval(() => {
    if (dispatching) return;
    dispatching = true;
    void dispatchOutbox(db, boss)
      .then(() => { dispatchError = undefined; })
      .catch((error) => { dispatchError = error; console.error(error); })
      .finally(() => { dispatching = false; });
  }, 1000);

  return async () => {
    clearInterval(outboxInterval);
    await healthServer.close();
    await boss.stop({ graceful: true });
    await pool.end();
  };
}
