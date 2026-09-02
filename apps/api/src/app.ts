import cookie from "@fastify/cookie";
import cors from "@fastify/cors";
import Fastify, { type FastifyReply, type FastifyRequest } from "fastify";
import { and, asc, eq, gt, sql } from "drizzle-orm";
import { recordAudit } from "@concord/audit";
import { authenticatePassword, createSession, getSessionUser, revokeSession, sessionCookieName } from "@concord/auth";
import { createWorkspaceSchema, loginSchema } from "@concord/contracts";
import { createDatabase, jobOutbox, loginAttempts, sessionEvents, workspaceMemberships, workspaces } from "@concord/database";

export type AppOptions = {
  databaseUrl: string;
  webOrigin: string;
  cookieSecure: boolean;
  logger?: boolean;
};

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
    const status = "statusCode" in knownError && typeof knownError.statusCode === "number" ? knownError.statusCode : 500;
    reply.code(status).send({ error: { code: status === 500 ? "internal_error" : "request_error", message: status === 500 ? "The request could not be completed" : knownError.message, requestId: request.id } });
  });

  async function requireUser(request: FastifyRequest, reply: FastifyReply) {
    const user = await getSessionUser(db, request.cookies[sessionCookieName]);
    if (!user) {
      await reply.code(401).send({ error: { code: "unauthorized", message: "Sign in to continue", requestId: request.id } });
      return null;
    }
    return user;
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
    return { user: { id: user.id, email: user.email, name: user.name } };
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
      createdAt: workspaces.createdAt,
    }).from(workspaces).innerJoin(workspaceMemberships, eq(workspaceMemberships.workspaceId, workspaces.id))
      .where(eq(workspaceMemberships.userId, user.id)).orderBy(asc(workspaces.name));
    return rows.map((row) => ({ ...row, createdAt: row.createdAt.toISOString() }));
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
      await tx.insert(jobOutbox).values({ id: operationId, queue: "workspace-created", payload: { workspaceId: created.id, operationId } });
      return created;
    });
    return reply.code(201).send({ ...workspace, createdAt: workspace.createdAt.toISOString() });
  });

  app.get("/api/workspaces/:workspaceId/events", async (request, reply) => {
    const user = await requireUser(request, reply);
    if (!user) return;
    const { workspaceId } = request.params as { workspaceId: string };
    const membership = await db.select({ userId: workspaceMemberships.userId }).from(workspaceMemberships)
      .where(and(eq(workspaceMemberships.workspaceId, workspaceId), eq(workspaceMemberships.userId, user.id))).limit(1);
    if (!membership[0]) return reply.code(404).send({ error: { code: "not_found", message: "Workspace was not found", requestId: request.id } });

    const lastEventId = Number(request.headers["last-event-id"] ?? 0);
    if (!Number.isSafeInteger(lastEventId) || lastEventId < 0) {
      return reply.code(400).send({ error: { code: "invalid_event_id", message: "Last-Event-ID must be a non-negative integer", requestId: request.id } });
    }
    reply.hijack();
    reply.raw.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache, no-transform", Connection: "keep-alive" });
    let cursor = lastEventId;
    const writeEvents = async () => {
      const events = await db.select().from(sessionEvents).where(and(eq(sessionEvents.workspaceId, workspaceId), gt(sessionEvents.id, cursor))).orderBy(asc(sessionEvents.id)).limit(100);
      for (const event of events) {
        cursor = event.id;
        reply.raw.write(`id: ${event.id}\nevent: ${event.type}\ndata: ${JSON.stringify({ ...event, createdAt: event.createdAt.toISOString() })}\n\n`);
      }
    };
    await writeEvents();
    let writing = false;
    const interval = setInterval(() => {
      if (writing) return;
      writing = true;
      void writeEvents().catch((error) => request.log.error(error)).finally(() => { writing = false; });
    }, 1000);
    const heartbeat = setInterval(() => reply.raw.write(": keepalive\n\n"), 15_000);
    request.raw.on("close", () => { clearInterval(interval); clearInterval(heartbeat); });
  });

  app.addHook("onClose", async () => pool.end());
  return app;
}
