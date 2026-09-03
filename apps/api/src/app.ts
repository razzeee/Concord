import cookie from "@fastify/cookie";
import cors from "@fastify/cors";
import Fastify, { type FastifyReply, type FastifyRequest } from "fastify";
import { and, asc, desc, eq, gt, isNull, sql } from "drizzle-orm";
import { recordAudit } from "@concord/audit";
import { authenticatePassword, createSession, getSessionUser, loadWorkspaceAccess, revokeSession, sessionCookieName } from "@concord/auth";
import { addWorkspaceMemberSchema, artifactCollectionSchema, artifactDetailSchema, changeWorkspaceMemberRoleSchema, createWorkspaceSchema, idSchema, loginSchema, repositoryKindSchema, saveRepositoryConnectionSchema, workspaceModuleSchema, type Capability, type WorkspaceAction, type WorkspaceRole } from "@concord/contracts";
import { parseContextSnapshot } from "@concord/context";
import { createDatabase, jobOutbox, loginAttempts, repositoryConnections, repositoryRevisions, sessionEvents, users, workspaceMemberships, workspaces } from "@concord/database";
import { decryptRepositoryCredential, encryptRepositoryCredential, type RepositorySnapshotReader } from "@concord/git";
import { decideWorkspaceAction, getWorkspaceActions } from "@concord/policy";

export type AppOptions = {
  databaseUrl: string;
  webOrigin: string;
  cookieSecure: boolean;
  repositoryEncryptionKey: string;
  repositorySnapshotReader?: RepositorySnapshotReader;
  logger?: boolean;
};

class HttpError extends Error {
  constructor(public statusCode: number, public errorCode: string, message: string) {
    super(message);
  }
}

type Database = ReturnType<typeof createDatabase>["db"];
type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];
type SqlExecutor = Database | Transaction;

async function authorizeWorkspace(executor: SqlExecutor, userId: string, workspaceId: string, action: WorkspaceAction) {
  if (!idSchema.safeParse(workspaceId).success) throw new HttpError(400, "invalid_workspace_id", "Workspace ID is invalid");
  const access = await loadWorkspaceAccess(executor, userId, workspaceId);
  if (!access) throw new HttpError(404, "not_found", "Workspace was not found");
  const decision = decideWorkspaceAction(access.role, access.capabilities, action);
  if (decision.outcome !== "allow") throw new HttpError(403, decision.reason, "You do not have permission to perform this action");
  return access;
}

export async function createApp(options: AppOptions) {
  const { db, pool } = createDatabase(options.databaseUrl);
  const app = Fastify({ logger: options.logger ?? true, genReqId: () => crypto.randomUUID() });

  await app.register(cookie);
  await app.register(cors, { origin: options.webOrigin, credentials: true });

  app.addHook("onRequest", async (request, reply) => {
    const origin = request.headers.origin;
    if (origin && origin !== options.webOrigin) {
      return reply.code(403).send({ error: { code: "invalid_origin", message: "Request origin is not allowed", requestId: request.id } });
    }
  });

  app.setErrorHandler((error, request, reply) => {
    request.log.error(error);
    const knownError = error instanceof Error ? error : new Error("Unknown request error");
    const cause = "cause" in knownError && typeof knownError.cause === "object" && knownError.cause ? knownError.cause : null;
    const databaseCode = "code" in knownError ? knownError.code : cause && "code" in cause ? cause.code : undefined;
    const status = knownError.name === "ZodError" || databaseCode === "22P02" ? 400
      : databaseCode === "23505" ? 409
      : "statusCode" in knownError && typeof knownError.statusCode === "number" ? knownError.statusCode
      : 500;
    const code = "errorCode" in knownError && typeof knownError.errorCode === "string" ? knownError.errorCode
      : status === 500 ? "internal_error"
      : status === 409 ? "conflict"
      : "request_error";
    const message = status === 500 ? "The request could not be completed"
      : databaseCode === "23505" ? "The requested resource already exists"
      : knownError.message;
    reply.code(status).send({ error: { code, message, requestId: request.id } });
  });

  async function requireUser(request: FastifyRequest, reply: FastifyReply) {
    const user = await getSessionUser(db, request.cookies[sessionCookieName]);
    if (!user) {
      await reply.code(401).send({ error: { code: "unauthorized", message: "Sign in to continue", requestId: request.id } });
      return null;
    }
    return user;
  }

  function publicRepository(connection: typeof repositoryConnections.$inferSelect) {
    return {
      id: connection.id,
      workspaceId: connection.workspaceId,
      kind: connection.kind,
      url: connection.pendingUrl ?? connection.url ?? "",
      ref: connection.pendingRef ?? connection.ref ?? "",
      status: connection.status,
      revision: connection.currentRevision,
      sourceTimestamp: connection.sourceTimestamp?.toISOString() ?? null,
      synchronizedAt: connection.synchronizedAt?.toISOString() ?? null,
      errorCode: connection.errorCode,
    };
  }

  async function contextSnapshot(userId: string, workspaceId: string) {
    const access = await authorizeWorkspace(db, userId, workspaceId, "workspace.view");
    const [connection] = await db.select().from(repositoryConnections).where(and(
      eq(repositoryConnections.workspaceId, workspaceId),
      eq(repositoryConnections.kind, "context"),
      isNull(repositoryConnections.deletedAt),
    )).limit(1);
    if (!connection?.url || !connection.currentRevision) throw new HttpError(409, "context_not_synchronized", "Synchronize a context repository before browsing artifacts");
    if (!options.repositorySnapshotReader) throw new HttpError(503, "repository_reader_unavailable", "Artifact browsing is temporarily unavailable");
    const credential = connection.credentialEncrypted ? decryptRepositoryCredential(connection.credentialEncrypted, options.repositoryEncryptionKey) : undefined;
    let snapshot;
    try {
      snapshot = await options.repositorySnapshotReader({ url: connection.url, revision: connection.currentRevision, credential });
    } catch {
      throw new HttpError(502, "repository_snapshot_unavailable", "The pinned context revision could not be read");
    }
    if (snapshot.revision !== connection.currentRevision) throw new HttpError(502, "revision_mismatch", "The repository returned a different revision");
    return {
      revision: connection.currentRevision,
      sourceStatus: connection.status,
      sourceErrorCode: connection.errorCode,
      artifacts: parseContextSnapshot(snapshot.files, access.capabilities as Capability[]).artifacts,
    };
  }

  app.get("/health/live", async () => ({ status: "ok", service: "api" }));
  app.get("/health/ready", async (_request, reply) => {
    try {
      await db.select({ id: workspaces.id }).from(workspaces).limit(1);
      return { status: "ok", service: "api" };
    } catch {
      return reply.code(503).send({ status: "degraded", service: "api" });
    }
  });

  app.post("/api/auth/login", async (request, reply) => {
    const input = loginSchema.parse(request.body);
    const attemptKey = `${request.ip}:${input.email.toLowerCase()}`;
    const [attempt] = await db.select().from(loginAttempts).where(eq(loginAttempts.key, attemptKey)).limit(1);
    if (attempt?.blockedUntil && attempt.blockedUntil > new Date()) {
      return reply.code(429).send({ error: { code: "login_throttled", message: "Too many sign-in attempts. Try again later", requestId: request.id } });
    }
    const user = await authenticatePassword(db, input.email, input.password);
    if (!user) {
      await db.insert(loginAttempts).values({ key: attemptKey, failures: 1 })
        .onConflictDoUpdate({ target: loginAttempts.key, set: {
          failures: sql`${loginAttempts.failures} + 1`,
          blockedUntil: sql`case when ${loginAttempts.failures} + 1 >= 5 then now() + interval '15 minutes' else null end`,
          updatedAt: new Date(),
        } });
      return reply.code(401).send({ error: { code: "invalid_credentials", message: "Email or password is incorrect", requestId: request.id } });
    }
    await db.delete(loginAttempts).where(eq(loginAttempts.key, attemptKey));
    await revokeSession(db, request.cookies[sessionCookieName]);
    const session = await createSession(db, user.id);
    reply.setCookie(sessionCookieName, session.token, { httpOnly: true, secure: options.cookieSecure, sameSite: "lax", path: "/", expires: session.expiresAt });
    return { user: { id: user.id, email: user.email, name: user.name, isAdministrator: user.isAdministrator } };
  });

  app.post("/api/auth/logout", async (request, reply) => {
    await revokeSession(db, request.cookies[sessionCookieName]);
    reply.clearCookie(sessionCookieName, { path: "/" });
    return reply.code(204).send();
  });

  app.get("/api/session", async (request, reply) => {
    const user = await requireUser(request, reply);
    return user ? { user } : undefined;
  });

  app.get("/api/workspaces", async (request, reply) => {
    const user = await requireUser(request, reply);
    if (!user) return;
    const rows = await db.select({
      id: workspaces.id,
      name: workspaces.name,
      slug: workspaces.slug,
      capabilities: workspaces.capabilities,
      role: workspaceMemberships.role,
      createdAt: workspaces.createdAt,
    }).from(workspaces).innerJoin(workspaceMemberships, eq(workspaceMemberships.workspaceId, workspaces.id))
      .where(eq(workspaceMemberships.userId, user.id)).orderBy(asc(workspaces.name));
    return rows.map((row) => ({ ...row, actions: getWorkspaceActions(row.role, row.capabilities as Capability[]), createdAt: row.createdAt.toISOString() }));
  });

  app.post("/api/workspaces", async (request, reply) => {
    const user = await requireUser(request, reply);
    if (!user) return;
    const input = createWorkspaceSchema.parse(request.body);
    const workspace = await db.transaction(async (tx) => {
      const [created] = await tx.insert(workspaces).values(input).returning();
      if (!created) throw new Error("Workspace was not created");
      const operationId = crypto.randomUUID();
      await tx.insert(workspaceMemberships).values({ workspaceId: created.id, userId: user.id, role: "owner" });
      await recordAudit(tx, { workspaceId: created.id, actorId: user.id, action: "workspace.created", targetType: "workspace", targetId: created.id, requestId: request.id, outcome: "succeeded", metadata: { capabilities: input.capabilities } });
      await tx.insert(sessionEvents).values({ workspaceId: created.id, type: "workspace.created", payload: { name: created.name, actorId: user.id } });
      await tx.insert(jobOutbox).values({ id: operationId, queue: "workspace-created", payload: { workspaceId: created.id, operationId, requestedByUserId: user.id, action: "workspace.setup" } });
      return created;
    });
    return reply.code(201).send({ ...workspace, role: "owner", actions: getWorkspaceActions("owner", workspace.capabilities as Capability[]), createdAt: workspace.createdAt.toISOString() });
  });

  app.get("/api/workspaces/:workspaceId/members", async (request, reply) => {
    const user = await requireUser(request, reply);
    if (!user) return;
    const { workspaceId } = request.params as { workspaceId: string };
    await authorizeWorkspace(db, user.id, workspaceId, "members.manage");
    return db.select({ id: users.id, email: users.email, name: users.name, role: workspaceMemberships.role })
      .from(workspaceMemberships).innerJoin(users, eq(users.id, workspaceMemberships.userId))
      .where(eq(workspaceMemberships.workspaceId, workspaceId)).orderBy(asc(users.name), asc(users.email));
  });

  app.post("/api/workspaces/:workspaceId/members", async (request, reply) => {
    const user = await requireUser(request, reply);
    if (!user) return;
    const { workspaceId } = request.params as { workspaceId: string };
    const input = addWorkspaceMemberSchema.parse(request.body);
    const member = await db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${workspaceId}))`);
      await authorizeWorkspace(tx, user.id, workspaceId, "members.manage");
      const [target] = await tx.select({ id: users.id, email: users.email, name: users.name }).from(users)
        .where(eq(sql`lower(${users.email})`, input.email)).limit(1);
      if (!target) throw new HttpError(404, "user_not_found", "No local account has that email address");
      await tx.insert(workspaceMemberships).values({ workspaceId, userId: target.id, role: input.role });
      await recordAudit(tx, { workspaceId, actorId: user.id, action: "workspace.member_added", targetType: "user", targetId: target.id, requestId: request.id, outcome: "succeeded", metadata: { newRole: input.role } });
      return { ...target, role: input.role };
    });
    return reply.code(201).send(member);
  });

  app.patch("/api/workspaces/:workspaceId/members/:memberId", async (request, reply) => {
    const user = await requireUser(request, reply);
    if (!user) return;
    const { workspaceId, memberId } = request.params as { workspaceId: string; memberId: string };
    if (!idSchema.safeParse(memberId).success) throw new HttpError(400, "invalid_user_id", "User ID is invalid");
    const input = changeWorkspaceMemberRoleSchema.parse(request.body);
    const member = await db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${workspaceId}))`);
      await authorizeWorkspace(tx, user.id, workspaceId, "members.manage");
      const [current] = await tx.select({ id: users.id, email: users.email, name: users.name, role: workspaceMemberships.role })
        .from(workspaceMemberships).innerJoin(users, eq(users.id, workspaceMemberships.userId))
        .where(and(eq(workspaceMemberships.workspaceId, workspaceId), eq(workspaceMemberships.userId, memberId))).limit(1);
      if (!current) throw new HttpError(404, "member_not_found", "Workspace member was not found");
      if (current.role === input.role) return current;
      if (current.role === "owner" && input.role !== "owner") {
        const owners = await tx.execute<{ count: string }>(sql`select count(*)::text as count from ${workspaceMemberships} where ${workspaceMemberships.workspaceId} = ${workspaceId} and ${workspaceMemberships.role} = 'owner'`);
        if (Number(owners.rows[0]?.count) <= 1) throw new HttpError(409, "last_owner", "A workspace must retain at least one owner");
      }
      await tx.update(workspaceMemberships).set({ role: input.role }).where(and(eq(workspaceMemberships.workspaceId, workspaceId), eq(workspaceMemberships.userId, memberId)));
      await recordAudit(tx, { workspaceId, actorId: user.id, action: "workspace.member_role_changed", targetType: "user", targetId: memberId, requestId: request.id, outcome: "succeeded", metadata: { oldRole: current.role, newRole: input.role } });
      return { id: current.id, email: current.email, name: current.name, role: input.role };
    });
    return member;
  });

  app.delete("/api/workspaces/:workspaceId/members/:memberId", async (request, reply) => {
    const user = await requireUser(request, reply);
    if (!user) return;
    const { workspaceId, memberId } = request.params as { workspaceId: string; memberId: string };
    if (!idSchema.safeParse(memberId).success) throw new HttpError(400, "invalid_user_id", "User ID is invalid");
    await db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${workspaceId}))`);
      await authorizeWorkspace(tx, user.id, workspaceId, "members.manage");
      const [current] = await tx.select({ role: workspaceMemberships.role }).from(workspaceMemberships)
        .where(and(eq(workspaceMemberships.workspaceId, workspaceId), eq(workspaceMemberships.userId, memberId))).limit(1);
      if (!current) throw new HttpError(404, "member_not_found", "Workspace member was not found");
      if (current.role === "owner") {
        const owners = await tx.execute<{ count: string }>(sql`select count(*)::text as count from ${workspaceMemberships} where ${workspaceMemberships.workspaceId} = ${workspaceId} and ${workspaceMemberships.role} = 'owner'`);
        if (Number(owners.rows[0]?.count) <= 1) throw new HttpError(409, "last_owner", "A workspace must retain at least one owner");
      }
      await tx.delete(workspaceMemberships).where(and(eq(workspaceMemberships.workspaceId, workspaceId), eq(workspaceMemberships.userId, memberId)));
      await recordAudit(tx, { workspaceId, actorId: user.id, action: "workspace.member_removed", targetType: "user", targetId: memberId, requestId: request.id, outcome: "succeeded", metadata: { oldRole: current.role } });
    });
    return reply.code(204).send();
  });

  app.get("/api/workspaces/:workspaceId/modules/:module", async (request, reply) => {
    const user = await requireUser(request, reply);
    if (!user) return;
    const { workspaceId, module } = request.params as { workspaceId: string; module: string };
    const parsedModule = workspaceModuleSchema.parse(module);
    const action = `${parsedModule}.use` as WorkspaceAction;
    await authorizeWorkspace(db, user.id, workspaceId, action);
    return { module: parsedModule, status: "available" };
  });

  app.get("/api/workspaces/:workspaceId/repositories", async (request, reply) => {
    const user = await requireUser(request, reply);
    if (!user) return;
    const { workspaceId } = request.params as { workspaceId: string };
    await authorizeWorkspace(db, user.id, workspaceId, "workspace.view");
    const rows = await db.select().from(repositoryConnections).where(and(eq(repositoryConnections.workspaceId, workspaceId), isNull(repositoryConnections.deletedAt))).orderBy(asc(repositoryConnections.kind));
    return rows.map(publicRepository);
  });

  app.get("/api/workspaces/:workspaceId/artifacts", async (request, reply) => {
    const user = await requireUser(request, reply);
    if (!user) return;
    const { workspaceId } = request.params as { workspaceId: string };
    return artifactCollectionSchema.parse(await contextSnapshot(user.id, workspaceId));
  });

  app.get("/api/workspaces/:workspaceId/artifact", async (request, reply) => {
    const user = await requireUser(request, reply);
    if (!user) return;
    const { workspaceId } = request.params as { workspaceId: string };
    const path = (request.query as { path?: unknown }).path;
    if (typeof path !== "string" || !path) throw new HttpError(400, "invalid_artifact_path", "Artifact path is required");
    const snapshot = await contextSnapshot(user.id, workspaceId);
    const artifact = snapshot.artifacts.find((candidate) => candidate.path === path);
    if (!artifact) throw new HttpError(404, "artifact_not_found", "Artifact was not found in the pinned revision");
    return artifactDetailSchema.parse({ revision: snapshot.revision, sourceStatus: snapshot.sourceStatus, sourceErrorCode: snapshot.sourceErrorCode, artifact });
  });

  app.put("/api/workspaces/:workspaceId/repositories/:kind", async (request, reply) => {
    const user = await requireUser(request, reply);
    if (!user) return;
    const { workspaceId, kind: rawKind } = request.params as { workspaceId: string; kind: string };
    const kind = repositoryKindSchema.parse(rawKind);
    const input = saveRepositoryConnectionSchema.parse(request.body);
    const connection = await db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`${workspaceId}:repository:${kind}`}))`);
      await authorizeWorkspace(tx, user.id, workspaceId, "repositories.manage");
      const [existing] = await tx.select().from(repositoryConnections).where(and(eq(repositoryConnections.workspaceId, workspaceId), eq(repositoryConnections.kind, kind))).limit(1);
      const reusableCredential = existing?.pendingUrl === input.url ? existing.pendingCredentialEncrypted
        : existing?.url === input.url ? existing.credentialEncrypted
        : null;
      const pendingCredentialEncrypted = input.credential ? encryptRepositoryCredential(input.credential, options.repositoryEncryptionKey)
        : input.clearCredential ? null
        : reusableCredential;
      const generation = (existing?.generation ?? 0) + 1;
      const values = {
        workspaceId,
        kind,
        url: existing?.url ?? null,
        ref: existing?.ref ?? null,
        credentialEncrypted: existing?.credentialEncrypted ?? null,
        pendingUrl: input.url,
        pendingRef: input.ref,
        pendingCredentialEncrypted,
        generation,
        status: existing?.currentRevision ? "stale" as const : "never_synchronized" as const,
        currentRevision: existing?.currentRevision ?? null,
        sourceTimestamp: existing?.sourceTimestamp ?? null,
        synchronizedAt: existing?.synchronizedAt ?? null,
        errorCode: null,
        deletedAt: null,
        updatedAt: new Date(),
      };
      const [saved] = existing
        ? await tx.update(repositoryConnections).set(values).where(eq(repositoryConnections.id, existing.id)).returning()
        : await tx.insert(repositoryConnections).values(values).returning();
      if (!saved) throw new Error("Repository connection was not saved");
      const operationId = crypto.randomUUID();
      await recordAudit(tx, { workspaceId, actorId: user.id, action: existing && !existing.deletedAt ? "repository.update_requested" : "repository.registration_requested", targetType: "repository", targetId: saved.id, requestId: request.id, outcome: "succeeded", metadata: { kind, url: input.url, ref: input.ref, generation } });
      await tx.insert(sessionEvents).values({ workspaceId, type: "repository.synchronization_requested", payload: { connectionId: saved.id, kind, generation } });
      await tx.insert(jobOutbox).values({ id: operationId, queue: "repository-synchronize", payload: { workspaceId, connectionId: saved.id, generation, operationId, requestedByUserId: user.id, action: "repositories.manage" } });
      return saved;
    });
    return reply.code(202).send(publicRepository(connection));
  });

  app.get("/api/workspaces/:workspaceId/repositories/:kind/revisions", async (request, reply) => {
    const user = await requireUser(request, reply);
    if (!user) return;
    const { workspaceId, kind: rawKind } = request.params as { workspaceId: string; kind: string };
    const kind = repositoryKindSchema.parse(rawKind);
    await authorizeWorkspace(db, user.id, workspaceId, "workspace.view");
    const [connection] = await db.select({ id: repositoryConnections.id }).from(repositoryConnections).where(and(eq(repositoryConnections.workspaceId, workspaceId), eq(repositoryConnections.kind, kind))).limit(1);
    if (!connection) throw new HttpError(404, "repository_not_found", "Repository connection was not found");
    const revisions = await db.select().from(repositoryRevisions).where(eq(repositoryRevisions.connectionId, connection.id)).orderBy(desc(repositoryRevisions.synchronizedAt));
    return revisions.map((revision) => ({ id: revision.id, connectionId: revision.connectionId, revision: revision.revision, url: revision.url, ref: revision.ref, sourceTimestamp: revision.sourceTimestamp.toISOString(), synchronizedAt: revision.synchronizedAt.toISOString() }));
  });

  app.post("/api/workspaces/:workspaceId/repositories/:kind/synchronize", async (request, reply) => {
    const user = await requireUser(request, reply);
    if (!user) return;
    const { workspaceId, kind: rawKind } = request.params as { workspaceId: string; kind: string };
    const kind = repositoryKindSchema.parse(rawKind);
    const connection = await db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`${workspaceId}:repository:${kind}`}))`);
      await authorizeWorkspace(tx, user.id, workspaceId, "repositories.manage");
      const [current] = await tx.select().from(repositoryConnections).where(and(eq(repositoryConnections.workspaceId, workspaceId), eq(repositoryConnections.kind, kind), isNull(repositoryConnections.deletedAt))).limit(1);
      if (!current) throw new HttpError(404, "repository_not_found", "Repository connection was not found");
      const operationId = crypto.randomUUID();
      const status = current.currentRevision ? "stale" as const : "never_synchronized" as const;
      const generation = current.generation + 1;
      const [updated] = await tx.update(repositoryConnections).set({ status, generation, errorCode: null, updatedAt: new Date() }).where(eq(repositoryConnections.id, current.id)).returning();
      await tx.insert(jobOutbox).values({ id: operationId, queue: "repository-synchronize", payload: { workspaceId, connectionId: current.id, generation, operationId, requestedByUserId: user.id, action: "repositories.manage" } });
      await recordAudit(tx, { workspaceId, actorId: user.id, action: "repository.synchronization_requested", targetType: "repository", targetId: current.id, requestId: request.id, outcome: "succeeded", metadata: { kind, generation } });
      return updated!;
    });
    return reply.code(202).send(publicRepository(connection));
  });

  app.delete("/api/workspaces/:workspaceId/repositories/:kind", async (request, reply) => {
    const user = await requireUser(request, reply);
    if (!user) return;
    const { workspaceId, kind: rawKind } = request.params as { workspaceId: string; kind: string };
    const kind = repositoryKindSchema.parse(rawKind);
    await db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`${workspaceId}:repository:${kind}`}))`);
      await authorizeWorkspace(tx, user.id, workspaceId, "repositories.manage");
      const [connection] = await tx.update(repositoryConnections).set({ credentialEncrypted: null, pendingCredentialEncrypted: null, pendingUrl: null, pendingRef: null, deletedAt: new Date(), generation: sql`${repositoryConnections.generation} + 1`, updatedAt: new Date() }).where(and(eq(repositoryConnections.workspaceId, workspaceId), eq(repositoryConnections.kind, kind), isNull(repositoryConnections.deletedAt))).returning();
      if (!connection) throw new HttpError(404, "repository_not_found", "Repository connection was not found");
      await recordAudit(tx, { workspaceId, actorId: user.id, action: "repository.removed", targetType: "repository", targetId: connection.id, requestId: request.id, outcome: "succeeded", metadata: { kind } });
    });
    return reply.code(204).send();
  });

  app.get("/api/workspaces/:workspaceId/events", async (request, reply) => {
    const user = await requireUser(request, reply);
    if (!user) return;
    const { workspaceId } = request.params as { workspaceId: string };
    await authorizeWorkspace(db, user.id, workspaceId, "workspace.view");

    const lastEventId = Number(request.headers["last-event-id"] ?? 0);
    if (!Number.isSafeInteger(lastEventId) || lastEventId < 0) {
      return reply.code(400).send({ error: { code: "invalid_event_id", message: "Last-Event-ID must be a non-negative integer", requestId: request.id } });
    }
    reply.hijack();
    reply.raw.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache, no-transform", Connection: "keep-alive" });
    let cursor = lastEventId;
    let interval: NodeJS.Timeout | undefined;
    let heartbeat: NodeJS.Timeout | undefined;
    const stopStream = () => {
      if (interval) clearInterval(interval);
      if (heartbeat) clearInterval(heartbeat);
      if (!reply.raw.writableEnded) reply.raw.end();
    };
    const writeEvents = async () => {
      return db.transaction(async (tx) => {
        await tx.execute(sql`select pg_advisory_xact_lock_shared(hashtext(${workspaceId}))`);
        const access = await loadWorkspaceAccess(tx, user.id, workspaceId);
        if (!access || decideWorkspaceAction(access.role, access.capabilities, "workspace.view").outcome !== "allow") return false;
        const events = await tx.select().from(sessionEvents).where(and(eq(sessionEvents.workspaceId, workspaceId), gt(sessionEvents.id, cursor))).orderBy(asc(sessionEvents.id)).limit(100);
        for (const event of events) {
          cursor = event.id;
          reply.raw.write(`id: ${event.id}\nevent: ${event.type}\ndata: ${JSON.stringify({ ...event, createdAt: event.createdAt.toISOString() })}\n\n`);
        }
        return true;
      });
    };
    if (!await writeEvents()) return stopStream();
    let writing = false;
    interval = setInterval(() => {
      if (writing) return;
      writing = true;
      void writeEvents().then((allowed) => { if (!allowed) stopStream(); }).catch((error) => request.log.error(error)).finally(() => { writing = false; });
    }, 1000);
    heartbeat = setInterval(() => reply.raw.write(": keepalive\n\n"), 15_000);
    request.raw.on("close", stopStream);
  });

  app.addHook("onClose", async () => pool.end());
  return app;
}
