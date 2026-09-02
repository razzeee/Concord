import cookie from "@fastify/cookie";
import cors from "@fastify/cors";
import Fastify, { type FastifyReply, type FastifyRequest } from "fastify";
import { and, asc, eq, gt, sql } from "drizzle-orm";
import { recordAudit } from "@concord/audit";
import { authenticatePassword, createSession, getSessionUser, revokeSession, sessionCookieName } from "@concord/auth";
import { createWorkspaceSchema, loginSchema } from "@concord/contracts";
import { createDatabase, jobOutbox, loginAttempts, sessionEvents, workspaceMemberships, workspaces } from "@concord/database";

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("DATABASE_URL is required");

const { db, pool } = createDatabase(databaseUrl);
const app = Fastify({ logger: true, genReqId: () => crypto.randomUUID() });
const webOrigin = process.env.WEB_ORIGIN ?? "http://localhost:5173";
const cookieSecure = process.env.COOKIE_SECURE !== "false";

await app.register(cookie);
await app.register(cors, { origin: webOrigin, credentials: true });

app.addHook("onRequest", async (request, reply) => {
  if (["GET", "HEAD", "OPTIONS"].includes(request.method)) return;
  const origin = request.headers.origin;
  if (origin && origin !== webOrigin) return reply.code(403).send({ error: { code: "invalid_origin", message: "Request origin is not allowed", requestId: request.id } });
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
    await pool.query("select 1");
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
  reply.setCookie(sessionCookieName, session.token, { httpOnly: true, secure: cookieSecure, sameSite: "lax", path: "/", expires: session.expiresAt });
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
    await tx.insert(workspaceMemberships).values({ workspaceId: created.id, userId: user.id, role: "owner" });
    await recordAudit(tx, { workspaceId: created.id, actorId: user.id, action: "workspace.created", targetType: "workspace", targetId: created.id, requestId: request.id, outcome: "succeeded", metadata: { capabilities: input.capabilities } });
    await tx.insert(sessionEvents).values({ workspaceId: created.id, type: "workspace.created", payload: { name: created.name, actorId: user.id } });
    await tx.insert(jobOutbox).values({ queue: "workspace-created", payload: { workspaceId: created.id } });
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
  reply.hijack();
  reply.raw.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache, no-transform", Connection: "keep-alive" });
  let cursor = Number.isSafeInteger(lastEventId) ? lastEventId : 0;
  const writeEvents = async () => {
    const events = await db.select().from(sessionEvents).where(and(eq(sessionEvents.workspaceId, workspaceId), gt(sessionEvents.id, cursor))).orderBy(asc(sessionEvents.id)).limit(100);
    for (const event of events) {
      cursor = event.id;
      reply.raw.write(`id: ${event.id}\nevent: ${event.type}\ndata: ${JSON.stringify({ ...event, createdAt: event.createdAt.toISOString() })}\n\n`);
    }
  };
  await writeEvents();
  const interval = setInterval(() => void writeEvents(), 1000);
  const heartbeat = setInterval(() => reply.raw.write(": keepalive\n\n"), 15_000);
  request.raw.on("close", () => { clearInterval(interval); clearInterval(heartbeat); });
});

await app.listen({ host: "0.0.0.0", port: Number(process.env.API_PORT ?? 4100) });

async function shutdown() {
  await app.close();
  await pool.end();
}
process.on("SIGTERM", () => void shutdown());
process.on("SIGINT", () => void shutdown());
