import Fastify from "fastify";
import { PgBoss } from "pg-boss";
import { and, asc, eq, isNull, sql } from "drizzle-orm";
import { recordAudit } from "@concord/audit";
import { loadWorkspaceAccess } from "@concord/auth";
import { contextDraftPublicationJobSchema, forgejoWebhookJobSchema, repositorySynchronizationJobSchema, workspaceJobSchema, type Capability, type ContextDraftPublicationJob, type ForgejoErrorCode, type ForgejoWebhookJob, type RepositorySynchronizationJob, type WorkspaceJob } from "@concord/contracts";
import { validateContextDraft } from "@concord/context";
import { contextDrafts, createDatabase, forgejoConnections, forgejoWebhookDeliveries, jobOutbox, repositoryConnections, repositoryRevisions, sessionEvents, users } from "@concord/database";
import { decryptRepositoryCredential, ForgejoError, normalizeForgejoBranchEvent, normalizeForgejoPushEvent, RepositoryPublicationError, type RepositoryDraftPublisher, type RepositoryResolver, type RepositorySnapshotReader } from "@concord/git";
import { decideWorkspaceAction } from "@concord/policy";

type Database = ReturnType<typeof createDatabase>["db"];
type JobSender = {
  send(name: string, data: object, options: { singletonKey: string }): Promise<string | null>;
};
const forgejoWebhookRetryLimit = 2;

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

export async function processForgejoWebhookDelivery(db: Database, input: ForgejoWebhookJob, jobId: string, resolver: RepositoryResolver, encryptionKey: string) {
  const data = forgejoWebhookJobSchema.parse(input);
  const deliveryLock = `forgejo-webhook:${data.connectionId}:${data.deliveryId}`;
  const prepared = await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${deliveryLock}))`);
    const [delivery] = await tx.select().from(forgejoWebhookDeliveries).where(and(eq(forgejoWebhookDeliveries.connectionId, data.connectionId), eq(forgejoWebhookDeliveries.deliveryId, data.deliveryId))).limit(1);
    if (!delivery || delivery.status !== "pending") return null;
    const [connection] = await tx.select().from(forgejoConnections).where(eq(forgejoConnections.id, delivery.connectionId)).limit(1);
    if (!connection) return null;
    const attempt = delivery.attempts + 1;
    await tx.update(forgejoWebhookDeliveries).set({ attempts: attempt, updatedAt: new Date() }).where(eq(forgejoWebhookDeliveries.id, delivery.id));

    const finishWithoutResolution = async (status: "ignored" | "failed", reason: string, errorCode: ForgejoErrorCode | null) => {
      const completedAt = new Date();
      await tx.update(forgejoWebhookDeliveries).set({ status, errorCode, processedAt: completedAt, updatedAt: completedAt }).where(eq(forgejoWebhookDeliveries.id, delivery.id));
      await tx.insert(sessionEvents).values({
        workspaceId: connection.workspaceId,
        type: status === "ignored" ? "forgejo.webhook_ignored" : "forgejo.webhook_failed",
        operationKey: `forgejo-webhook:${delivery.id}:result`,
        payload: { connectionId: connection.id, deliveryId: delivery.deliveryId, attempt, reason, ...(errorCode ? { errorCode } : {}) },
      }).onConflictDoNothing({ target: sessionEvents.operationKey });
      await recordAudit(tx, {
        workspaceId: connection.workspaceId,
        actorId: null,
        action: status === "ignored" ? "forgejo.webhook_ignored" : "forgejo.webhook_failed",
        targetType: "forgejo_webhook_delivery",
        targetId: delivery.id,
        requestId: jobId,
        outcome: status,
        metadata: { connectionId: connection.id, deliveryId: delivery.deliveryId, attempt, reason, ...(errorCode ? { errorCode } : {}) },
      });
    };

    if (!["push", "create", "delete"].includes(delivery.event)) {
      await finishWithoutResolution("ignored", "unsupported_event", null);
      return null;
    }
    let event: ReturnType<typeof normalizeForgejoPushEvent>;
    try {
      const payload = JSON.parse(delivery.rawBody) as unknown;
      event = delivery.event === "push"
        ? normalizeForgejoPushEvent(payload)
        : normalizeForgejoBranchEvent(payload, delivery.event === "delete");
    } catch {
      await finishWithoutResolution("failed", "invalid_payload", "forgejo_invalid_webhook_payload");
      return null;
    }
    const [repository] = await tx.select().from(repositoryConnections).where(and(
      eq(repositoryConnections.forgejoConnectionId, connection.id),
      eq(repositoryConnections.externalRepositoryId, event.repositoryId),
      isNull(repositoryConnections.deletedAt),
    )).limit(1);
    if (!repository || !repository.defaultBranch || event.ref !== `refs/heads/${repository.defaultBranch}` || !repository.url || !repository.ref) {
      await finishWithoutResolution("ignored", repository ? "unsupported_branch" : "unsupported_repository", null);
      return null;
    }
    if (event.deleted) {
      const processedAt = new Date();
      await tx.update(repositoryConnections).set({ status: "stale", errorCode: "repository_branch_deleted", updatedAt: processedAt }).where(eq(repositoryConnections.id, repository.id));
      await tx.update(forgejoWebhookDeliveries).set({ status: "processed", errorCode: null, processedAt, updatedAt: processedAt }).where(eq(forgejoWebhookDeliveries.id, delivery.id));
      await tx.insert(sessionEvents).values({ workspaceId: connection.workspaceId, type: "repository.source_deleted", operationKey: `forgejo-webhook:${delivery.id}:result`, payload: { connectionId: connection.id, deliveryId: delivery.deliveryId, repositoryConnectionId: repository.id, attempt, errorCode: "repository_branch_deleted" } }).onConflictDoNothing({ target: sessionEvents.operationKey });
      await recordAudit(tx, { workspaceId: connection.workspaceId, actorId: null, action: "forgejo.webhook_processed", targetType: "forgejo_webhook_delivery", targetId: delivery.id, requestId: jobId, outcome: "succeeded", metadata: { connectionId: connection.id, deliveryId: delivery.deliveryId, repositoryConnectionId: repository.id, attempt, result: "branch_deleted", errorCode: "repository_branch_deleted" } });
      return null;
    }
    return { attempt, connection, delivery, event, repository };
  });
  if (!prepared) return;
  const selectionIsCurrent = (connection: typeof prepared.connection | undefined, repository: typeof prepared.repository | undefined) => Boolean(
    connection
    && repository
    && connection.generation === prepared.connection.generation
    && repository.generation === prepared.repository.generation
    && repository.forgejoConnectionId === prepared.connection.id
    && repository.externalRepositoryId === prepared.event.repositoryId
    && repository.defaultBranch === prepared.repository.defaultBranch
    && prepared.event.ref === `refs/heads/${repository.defaultBranch}`
    && !repository.deletedAt,
  );

  let resolved: Awaited<ReturnType<RepositoryResolver>>;
  let sourceTimestamp: Date;
  try {
    const credential = decryptRepositoryCredential(prepared.connection.apiTokenEncrypted, encryptionKey);
    resolved = await resolver({ url: prepared.repository.url!, ref: prepared.event.after, credential });
    if (resolved.revision !== prepared.event.after) throw new Error("revision_mismatch");
    sourceTimestamp = new Date(resolved.sourceTimestamp);
    if (!Number.isFinite(sourceTimestamp.getTime())) throw new Error("invalid_source_timestamp");
  } catch (error) {
    const errorCode: ForgejoErrorCode = error instanceof ForgejoError ? error.code : "forgejo_unavailable";
    const shouldRetry = await db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${deliveryLock}))`);
      const [delivery] = await tx.select().from(forgejoWebhookDeliveries).where(eq(forgejoWebhookDeliveries.id, prepared.delivery.id)).limit(1).for("update");
      if (!delivery || delivery.status !== "pending") return false;
      const [connection] = await tx.select().from(forgejoConnections).where(eq(forgejoConnections.id, prepared.connection.id)).limit(1).for("update");
      const [repository] = await tx.select().from(repositoryConnections).where(eq(repositoryConnections.id, prepared.repository.id)).limit(1).for("update");
      const failedAt = new Date();
      if (!selectionIsCurrent(connection, repository)) {
        await tx.update(forgejoWebhookDeliveries).set({ status: "ignored", errorCode: null, processedAt: failedAt, updatedAt: failedAt }).where(eq(forgejoWebhookDeliveries.id, prepared.delivery.id));
        await tx.insert(sessionEvents).values({ workspaceId: prepared.connection.workspaceId, type: "forgejo.webhook_ignored", operationKey: `forgejo-webhook:${prepared.delivery.id}:result`, payload: { connectionId: prepared.connection.id, deliveryId: prepared.delivery.deliveryId, repositoryConnectionId: prepared.repository.id, attempt: prepared.attempt, reason: "superseded" } }).onConflictDoNothing({ target: sessionEvents.operationKey });
        await recordAudit(tx, { workspaceId: prepared.connection.workspaceId, actorId: null, action: "forgejo.webhook_ignored", targetType: "forgejo_webhook_delivery", targetId: prepared.delivery.id, requestId: jobId, outcome: "ignored", metadata: { connectionId: prepared.connection.id, deliveryId: prepared.delivery.deliveryId, repositoryConnectionId: prepared.repository.id, attempt: prepared.attempt, reason: "superseded" } });
        return false;
      }
      await tx.update(repositoryConnections).set({ status: repository!.currentRevision ? "stale" : "unavailable", errorCode, updatedAt: failedAt }).where(eq(repositoryConnections.id, repository!.id));
      await tx.update(forgejoConnections).set({ status: "unavailable", errorCode, updatedAt: failedAt }).where(eq(forgejoConnections.id, connection!.id));
      const exhausted = prepared.attempt > forgejoWebhookRetryLimit;
      await tx.update(forgejoWebhookDeliveries).set({ status: exhausted ? "failed" : "pending", errorCode, processedAt: exhausted ? failedAt : null, updatedAt: failedAt }).where(eq(forgejoWebhookDeliveries.id, prepared.delivery.id));
      await tx.insert(sessionEvents).values({ workspaceId: prepared.connection.workspaceId, type: "repository.unavailable", operationKey: `forgejo-webhook:${prepared.delivery.id}:attempt:${prepared.attempt}`, payload: { connectionId: prepared.connection.id, deliveryId: prepared.delivery.deliveryId, repositoryConnectionId: prepared.repository.id, attempt: prepared.attempt, errorCode } }).onConflictDoNothing({ target: sessionEvents.operationKey });
      await recordAudit(tx, { workspaceId: prepared.connection.workspaceId, actorId: null, action: "forgejo.webhook_processing_failed", targetType: "forgejo_webhook_delivery", targetId: prepared.delivery.id, requestId: jobId, outcome: "failed", metadata: { connectionId: prepared.connection.id, deliveryId: prepared.delivery.deliveryId, repositoryConnectionId: prepared.repository.id, attempt: prepared.attempt, errorCode } });
      if (exhausted) {
        await tx.insert(sessionEvents).values({ workspaceId: prepared.connection.workspaceId, type: "forgejo.webhook_failed", operationKey: `forgejo-webhook:${prepared.delivery.id}:result`, payload: { connectionId: prepared.connection.id, deliveryId: prepared.delivery.deliveryId, repositoryConnectionId: prepared.repository.id, attempt: prepared.attempt, reason: "retries_exhausted", errorCode } }).onConflictDoNothing({ target: sessionEvents.operationKey });
        await recordAudit(tx, { workspaceId: prepared.connection.workspaceId, actorId: null, action: "forgejo.webhook_failed", targetType: "forgejo_webhook_delivery", targetId: prepared.delivery.id, requestId: jobId, outcome: "failed", metadata: { connectionId: prepared.connection.id, deliveryId: prepared.delivery.deliveryId, repositoryConnectionId: prepared.repository.id, attempt: prepared.attempt, reason: "retries_exhausted", errorCode } });
      }
      return !exhausted;
    });
    if (shouldRetry) throw error;
    return;
  }

  await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${deliveryLock}))`);
    const [delivery] = await tx.select().from(forgejoWebhookDeliveries).where(eq(forgejoWebhookDeliveries.id, prepared.delivery.id)).limit(1).for("update");
    if (!delivery || delivery.status !== "pending") return;
    const [connection] = await tx.select().from(forgejoConnections).where(eq(forgejoConnections.id, prepared.connection.id)).limit(1).for("update");
    const [repository] = await tx.select().from(repositoryConnections).where(eq(repositoryConnections.id, prepared.repository.id)).limit(1).for("update");
    const synchronizedAt = new Date();
    if (!selectionIsCurrent(connection, repository)) {
      await tx.update(forgejoWebhookDeliveries).set({ status: "ignored", errorCode: null, processedAt: synchronizedAt, updatedAt: synchronizedAt }).where(eq(forgejoWebhookDeliveries.id, prepared.delivery.id));
      await tx.insert(sessionEvents).values({ workspaceId: prepared.connection.workspaceId, type: "forgejo.webhook_ignored", operationKey: `forgejo-webhook:${prepared.delivery.id}:result`, payload: { connectionId: prepared.connection.id, deliveryId: prepared.delivery.deliveryId, repositoryConnectionId: prepared.repository.id, attempt: prepared.attempt, reason: "superseded" } }).onConflictDoNothing({ target: sessionEvents.operationKey });
      await recordAudit(tx, { workspaceId: prepared.connection.workspaceId, actorId: null, action: "forgejo.webhook_ignored", targetType: "forgejo_webhook_delivery", targetId: prepared.delivery.id, requestId: jobId, outcome: "ignored", metadata: { connectionId: prepared.connection.id, deliveryId: prepared.delivery.deliveryId, repositoryConnectionId: prepared.repository.id, attempt: prepared.attempt, reason: "superseded" } });
      return;
    }
    await tx.insert(repositoryRevisions).values({ connectionId: repository!.id, operationId: prepared.delivery.id, revision: resolved.revision, url: repository!.url!, ref: repository!.ref!, sourceTimestamp, synchronizedAt }).onConflictDoNothing({ target: repositoryRevisions.operationId });
    await tx.update(repositoryConnections).set({ status: "current", currentRevision: resolved.revision, sourceTimestamp, synchronizedAt, errorCode: null, updatedAt: synchronizedAt }).where(eq(repositoryConnections.id, repository!.id));
    await tx.update(forgejoConnections).set({ status: "current", errorCode: null, updatedAt: synchronizedAt }).where(eq(forgejoConnections.id, connection!.id));
    await tx.update(forgejoWebhookDeliveries).set({ status: "processed", errorCode: null, processedAt: synchronizedAt, updatedAt: synchronizedAt }).where(eq(forgejoWebhookDeliveries.id, prepared.delivery.id));
    await tx.insert(sessionEvents).values({ workspaceId: prepared.connection.workspaceId, type: "repository.synchronized", operationKey: `forgejo-webhook:${prepared.delivery.id}:result`, payload: { connectionId: prepared.connection.id, deliveryId: prepared.delivery.deliveryId, repositoryConnectionId: prepared.repository.id, attempt: prepared.attempt, revision: resolved.revision, sourceTimestamp: resolved.sourceTimestamp } }).onConflictDoNothing({ target: sessionEvents.operationKey });
    await recordAudit(tx, { workspaceId: prepared.connection.workspaceId, actorId: null, action: "forgejo.webhook_processed", targetType: "forgejo_webhook_delivery", targetId: prepared.delivery.id, requestId: jobId, outcome: "succeeded", metadata: { connectionId: prepared.connection.id, deliveryId: prepared.delivery.deliveryId, repositoryConnectionId: prepared.repository.id, attempt: prepared.attempt, revision: resolved.revision } });
  });
}

export async function processContextDraftPublication(db: Database, input: ContextDraftPublicationJob, jobId: string, reader: RepositorySnapshotReader, publisher: RepositoryDraftPublisher, encryptionKey: string) {
  const data = contextDraftPublicationJobSchema.parse(input);
  const operationKey = `context-draft-publish:${data.operationId}`;
  const draftLock = `draft:${data.draftId}`;
  const prepared = await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${draftLock}))`);
    const [completed] = await tx.select({ id: sessionEvents.id }).from(sessionEvents).where(eq(sessionEvents.operationKey, operationKey)).limit(1);
    if (completed) return null;
    const access = await loadWorkspaceAccess(tx, data.requestedByUserId, data.workspaceId, { forUpdate: true });
    const decision = decideWorkspaceAction(access?.role ?? null, access?.capabilities ?? [], data.action);
    const [draft] = await tx.select().from(contextDrafts).where(and(eq(contextDrafts.id, data.draftId), eq(contextDrafts.workspaceId, data.workspaceId))).limit(1);
    const [connection] = draft ? await tx.select().from(repositoryConnections).where(eq(repositoryConnections.id, draft.connectionId)).limit(1) : [];
    const [author] = await tx.select({ name: users.name, email: users.email }).from(users).where(eq(users.id, data.requestedByUserId)).limit(1);
    const valid = decision.outcome === "allow" && draft?.status === "publishing" && draft.publicationOperationId === data.operationId && connection?.kind === "context" && !connection.deletedAt && connection.generation === draft.baseGeneration && connection.currentRevision === draft.baseRevision && connection.url && connection.ref && draft.publishRequestedAt && author;
    if (valid) return { draft, connection, author, capabilities: access!.capabilities as Capability[] };
    const reason = decision.outcome !== "allow" ? decision.reason : connection?.currentRevision !== draft?.baseRevision || connection?.generation !== draft?.baseGeneration ? "stale_base" : "superseded";
    if (draft?.publicationOperationId === data.operationId) await tx.update(contextDrafts).set({ status: reason === "stale_base" ? "stale" : "draft", conflictRevision: reason === "stale_base" ? connection?.currentRevision ?? null : draft.conflictRevision, updatedAt: new Date() }).where(eq(contextDrafts.id, draft.id));
    await tx.insert(sessionEvents).values({ workspaceId: data.workspaceId, type: reason === "stale_base" ? "context_draft.stale" : "context_draft.publication_denied", operationKey, payload: { draftId: data.draftId, operationId: data.operationId, reason } }).onConflictDoNothing({ target: sessionEvents.operationKey });
    await recordAudit(tx, { workspaceId: data.workspaceId, actorId: data.requestedByUserId, action: data.action, targetType: "context_draft", targetId: data.draftId, requestId: jobId, outcome: "denied", metadata: { operationId: data.operationId, reason } });
    return null;
  });
  if (!prepared) return;

  const credential = prepared.connection.credentialEncrypted ? decryptRepositoryCredential(prepared.connection.credentialEncrypted, encryptionKey) : undefined;
  const snapshot = await reader({ url: prepared.connection.url!, revision: prepared.draft.baseRevision, credential });
  if (snapshot.revision !== prepared.draft.baseRevision) throw new Error("revision_mismatch");
  const errors = validateContextDraft(snapshot.files, prepared.draft.path, prepared.draft.renderedMarkdown, prepared.capabilities);
  const noChanges = prepared.draft.baseContent === prepared.draft.renderedMarkdown;
  if (errors.length > 0 || noChanges) {
    await db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${draftLock}))`);
      const [completed] = await tx.select({ id: sessionEvents.id }).from(sessionEvents).where(eq(sessionEvents.operationKey, operationKey)).limit(1);
      if (completed) return;
      await tx.update(contextDrafts).set({ status: "draft", updatedAt: new Date() }).where(and(eq(contextDrafts.id, data.draftId), eq(contextDrafts.publicationOperationId, data.operationId)));
      const errorCode = noChanges ? "no_changes" : "validation_failed";
      await tx.insert(sessionEvents).values({ workspaceId: data.workspaceId, type: "context_draft.validation_failed", operationKey, payload: { draftId: data.draftId, operationId: data.operationId, errorCode, errors } });
      await recordAudit(tx, { workspaceId: data.workspaceId, actorId: data.requestedByUserId, action: "context_draft.publication_failed", targetType: "context_draft", targetId: data.draftId, requestId: jobId, outcome: "failed", metadata: { operationId: data.operationId, errorCode } });
    });
    return;
  }

  let result: Awaited<ReturnType<RepositoryDraftPublisher>>;
  try {
    result = await publisher({ url: prepared.connection.url!, ref: prepared.connection.ref!, revision: prepared.draft.baseRevision, credential, draftId: prepared.draft.id, operationId: data.operationId, path: prepared.draft.path, content: prepared.draft.renderedMarkdown, authoredAt: prepared.draft.publishRequestedAt!.toISOString(), authorName: prepared.author.name, authorEmail: prepared.author.email });
  } catch (error) {
    if (!(error instanceof RepositoryPublicationError && error.code === "stale_base")) throw error;
    await db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${draftLock}))`);
      const inserted = await tx.insert(sessionEvents).values({ workspaceId: data.workspaceId, type: "context_draft.stale", operationKey, payload: { draftId: data.draftId, operationId: data.operationId, reason: "stale_base" } }).onConflictDoNothing({ target: sessionEvents.operationKey }).returning({ id: sessionEvents.id });
      if (inserted.length === 0) return;
      await tx.update(contextDrafts).set({ status: "stale", updatedAt: new Date() }).where(and(eq(contextDrafts.id, data.draftId), eq(contextDrafts.publicationOperationId, data.operationId)));
      await recordAudit(tx, { workspaceId: data.workspaceId, actorId: data.requestedByUserId, action: "context_draft.publication_failed", targetType: "context_draft", targetId: data.draftId, requestId: jobId, outcome: "failed", metadata: { operationId: data.operationId, errorCode: "stale_base" } });
    });
    return;
  }
  if (result.path !== prepared.draft.path || result.content !== prepared.draft.renderedMarkdown) throw new Error("published_readback_mismatch");

  await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${draftLock}))`);
    const [completed] = await tx.select({ id: sessionEvents.id }).from(sessionEvents).where(eq(sessionEvents.operationKey, operationKey)).limit(1);
    if (completed) return;
    await tx.insert(repositoryRevisions).values({ connectionId: prepared.connection.id, operationId: data.operationId, revision: result.revision, url: prepared.connection.url!, ref: result.branch, sourceTimestamp: prepared.draft.publishRequestedAt!, synchronizedAt: new Date() }).onConflictDoNothing({ target: repositoryRevisions.operationId });
    await tx.update(contextDrafts).set({ status: "published", branch: result.branch, publishedRevision: result.revision, publishedMarkdown: result.content, updatedAt: new Date() }).where(and(eq(contextDrafts.id, data.draftId), eq(contextDrafts.publicationOperationId, data.operationId)));
    await tx.insert(sessionEvents).values({ workspaceId: data.workspaceId, type: "context_draft.published", operationKey, payload: { draftId: data.draftId, operationId: data.operationId, branch: result.branch, revision: result.revision, path: result.path } });
    await recordAudit(tx, { workspaceId: data.workspaceId, actorId: data.requestedByUserId, action: "context_draft.published", targetType: "context_draft", targetId: data.draftId, requestId: jobId, outcome: "succeeded", metadata: { operationId: data.operationId, branch: result.branch, revision: result.revision, path: result.path } });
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

export async function startWorker(databaseUrl: string, port: number, repositoryOptions?: { resolver: RepositoryResolver; snapshotReader?: RepositorySnapshotReader; draftPublisher?: RepositoryDraftPublisher; encryptionKey: string }) {
  const boss = new PgBoss(databaseUrl);
  const { db, pool } = createDatabase(databaseUrl);
  await boss.start();
  await boss.createQueue("workspace-created");
  await boss.createQueue("repository-synchronize");
  await boss.createQueue("context-draft-publish");
  await boss.createQueue("forgejo-webhook", { retryLimit: forgejoWebhookRetryLimit });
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
  await boss.work<ContextDraftPublicationJob>("context-draft-publish", async (jobs) => {
    const job = jobs[0];
    if (job) {
      if (!repositoryOptions?.snapshotReader || !repositoryOptions.draftPublisher) throw new Error("Draft publication worker configuration is required");
      await processContextDraftPublication(db, job.data, job.id, repositoryOptions.snapshotReader, repositoryOptions.draftPublisher, repositoryOptions.encryptionKey);
    }
  });
  await boss.work<ForgejoWebhookJob>("forgejo-webhook", async (jobs) => {
    const job = jobs[0];
    if (job) {
      if (!repositoryOptions) throw new Error("Repository worker configuration is required");
      await processForgejoWebhookDelivery(db, job.data, job.id, repositoryOptions.resolver, repositoryOptions.encryptionKey);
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
