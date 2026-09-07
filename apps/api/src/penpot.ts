import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { and, asc, desc, eq, sql } from "drizzle-orm";
import { recordAudit } from "@concord/audit";
import { getSessionUser, loadWorkspaceAccess, sessionCookieName } from "@concord/auth";
import { addPenpotSourceSchema, idSchema, penpotConnectionSchema, penpotSnapshotSchema, penpotSourceSchema, savePenpotConnectionSchema } from "@concord/contracts";
import { createDatabase, jobOutbox, penpotConnections, penpotSnapshots, penpotSources, penpotWebhookDeliveries } from "@concord/database";
import { encryptRepositoryCredential } from "@concord/git";
import type { PenpotProvider } from "@concord/penpot";

type Database = ReturnType<typeof createDatabase>["db"];
type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];
export type PenpotApiOptions = { encryptionKey: string; publicApiUrl: string; providerFactory?: (baseUrl: string, token: string) => PenpotProvider };
class PenpotHttpError extends Error {
  constructor(public statusCode: number, public errorCode: string, message = "Penpot could not complete the request") { super(message); }
}

export function registerPenpotRoutes(app: FastifyInstance, db: Database, options: PenpotApiOptions) {
  async function queueSource(tx: Transaction, source: typeof penpotSources.$inferSelect, connectionGeneration: number) {
    await tx.insert(jobOutbox).values({ queue: "penpot-synchronize", payload: { sourceId: source.id, generation: source.generation, connectionGeneration, operationId: crypto.randomUUID() } });
  }
  function publicSource(source: typeof penpotSources.$inferSelect) {
    return penpotSourceSchema.parse({ id: source.id, fileId: source.fileId, name: source.name, status: source.status === "current" && (!source.synchronizedAt || source.synchronizedAt.getTime() <= Date.now() - 300_000) ? "stale" : source.status, errorCode: source.errorCode, sourceUrl: source.sourceUrl, synchronizedAt: source.synchronizedAt?.toISOString() ?? null, currentSnapshotId: source.currentSnapshotId });
  }
  async function authorize(request: FastifyRequest, reply: FastifyReply, write = false) {
    const user = await getSessionUser(db, request.cookies[sessionCookieName]);
    if (!user) { await reply.code(401).send({ error: { code: "unauthorized", message: "Sign in to continue", requestId: request.id } }); return null; }
    const workspaceId = idSchema.parse((request.params as { workspaceId: string }).workspaceId);
    const access = await loadWorkspaceAccess(db, user.id, workspaceId);
    if (!access) throw new PenpotHttpError(404, "not_found", "Workspace was not found");
    if (!access.capabilities.includes("design")) throw new PenpotHttpError(403, "capability_disabled", "Design capability is disabled");
    if (write && access.role !== "owner") throw new PenpotHttpError(403, "role_forbidden", "Only workspace owners can manage Penpot");
    return { workspaceId, userId: user.id };
  }
  function publicConnection(connection: typeof penpotConnections.$inferSelect) {
    return penpotConnectionSchema.parse({ id: connection.id, baseUrl: connection.baseUrl, account: { id: connection.accountId, name: connection.accountName }, status: connection.status, errorCode: connection.errorCode, credentialConfigured: true });
  }
  async function testCredential(body: unknown) {
    const input = savePenpotConnectionSchema.parse(body);
    if (!options.providerFactory) throw new PenpotHttpError(503, "penpot_unavailable");
    try { return { input, account: await options.providerFactory(input.baseUrl, input.token).testConnection() }; }
    catch (error) {
      const code = error instanceof Error && "code" in error && ["penpot_credential_revoked", "penpot_rate_limited", "penpot_unavailable", "penpot_invalid_response"].includes(String(error.code)) ? String(error.code) : "penpot_unavailable";
      throw new PenpotHttpError(code === "penpot_rate_limited" ? 429 : 502, code);
    }
  }
  const base = "/api/workspaces/:workspaceId/penpot";
  app.post(`${base}/test`, async (request, reply) => {
    if (!await authorize(request, reply, true)) return;
    return { account: (await testCredential(request.body)).account };
  });
  app.put(base, async (request, reply) => {
    const access = await authorize(request, reply, true);
    if (!access) return;
    const { input, account } = await testCredential(request.body);
    return db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`penpot:${access.workspaceId}`}, 0))`);
      const [existing] = await tx.select().from(penpotConnections).where(eq(penpotConnections.workspaceId, access.workspaceId)).for("update");
      const sameInstance = existing && new URL(existing.baseUrl).href.replace(/\/+$/, "") === input.baseUrl;
      const sourceGeneration = sameInstance ? existing.sourceGeneration : (existing?.sourceGeneration ?? 0) + 1;
      const values = { workspaceId: access.workspaceId, baseUrl: input.baseUrl, apiTokenEncrypted: encryptRepositoryCredential({ token: input.token }, options.encryptionKey), accountId: account.id, accountName: account.name, status: "current" as const, errorCode: null, generation: (existing?.generation ?? 0) + 1, sourceGeneration, webhookSecretHash: null, updatedAt: new Date() };
      const [connection] = existing ? await tx.update(penpotConnections).set(values).where(eq(penpotConnections.id, existing.id)).returning() : await tx.insert(penpotConnections).values(values).returning();
      const sources = await tx.update(penpotSources).set({ status: "stale", errorCode: null, generation: sql`${penpotSources.generation} + 1`, attempts: 0, leaseId: null, leaseExpiresAt: null, nextPollAt: new Date(Date.now() + 300_000) }).where(eq(penpotSources.connectionId, connection!.id)).returning();
      for (const source of sources) await queueSource(tx, source, connection!.generation);
      await recordAudit(tx, { workspaceId: access.workspaceId, actorId: access.userId, action: "penpot.connection_saved", targetType: "penpot_connection", targetId: connection!.id, requestId: request.id, outcome: "succeeded" });
      return { connection: publicConnection(connection!) };
    });
  });
  app.get(base, async (request, reply) => {
    const access = await authorize(request, reply);
    if (!access) return;
    const [connection] = await db.select().from(penpotConnections).where(eq(penpotConnections.workspaceId, access.workspaceId));
    return { connection: connection ? publicConnection(connection) : null };
  });
  app.get(`${base}/sources`, async (request, reply) => {
    const access = await authorize(request, reply);
    if (!access) return;
    const sources = await db.select({ source: penpotSources }).from(penpotSources).innerJoin(penpotConnections, eq(penpotConnections.id, penpotSources.connectionId)).where(eq(penpotConnections.workspaceId, access.workspaceId)).orderBy(asc(penpotSources.createdAt));
    return { sources: sources.map(({ source }) => publicSource(source)) };
  });
  for (const refresh of [false, true]) app.post(refresh ? `${base}/sources/:sourceId/synchronize` : `${base}/sources`, async (request, reply) => {
    const access = await authorize(request, reply, true);
    if (!access) return;
    const fileId = refresh ? null : addPenpotSourceSchema.parse(request.body).fileId;
    const sourceId = refresh ? idSchema.parse((request.params as { sourceId: string }).sourceId) : null;
    const result = await db.transaction(async (tx) => {
      const [connection] = await tx.select().from(penpotConnections).where(eq(penpotConnections.workspaceId, access.workspaceId)).for("update");
      if (!connection) throw new PenpotHttpError(404, "not_found", "Penpot connection was not found");
      const [existing] = await tx.select().from(penpotSources).where(and(eq(penpotSources.connectionId, connection.id), sourceId ? eq(penpotSources.id, sourceId) : eq(penpotSources.fileId, fileId!))).for("update");
      if (refresh && !existing) throw new PenpotHttpError(404, "not_found", "Penpot source was not found");
      const [source] = existing ? await tx.update(penpotSources).set({ generation: existing.generation + 1, status: "stale", errorCode: null, attempts: 0, leaseId: null, leaseExpiresAt: null, nextPollAt: new Date(Date.now() + 300_000) }).where(eq(penpotSources.id, existing.id)).returning() : await tx.insert(penpotSources).values({ connectionId: connection.id, fileId: fileId!, name: fileId! }).returning();
      await queueSource(tx, source!, connection.generation);
      await recordAudit(tx, { workspaceId: access.workspaceId, actorId: access.userId, action: "penpot.synchronization_requested", targetType: "penpot_source", targetId: source!.id, requestId: request.id, outcome: "succeeded" });
      return { source: publicSource(source!) };
    });
    return reply.code(202).send(result);
  });
  app.get(`${base}/sources/:sourceId/snapshots`, async (request, reply) => {
    const access = await authorize(request, reply);
    if (!access) return;
    const sourceId = idSchema.parse((request.params as { sourceId: string }).sourceId);
    const [source] = await db.select({ id: penpotSources.id }).from(penpotSources).innerJoin(penpotConnections, eq(penpotConnections.id, penpotSources.connectionId)).where(and(eq(penpotSources.id, sourceId), eq(penpotConnections.workspaceId, access.workspaceId)));
    if (!source) throw new PenpotHttpError(404, "not_found", "Penpot source was not found");
    const snapshots = await db.select().from(penpotSnapshots).where(eq(penpotSnapshots.sourceId, sourceId)).orderBy(desc(penpotSnapshots.createdAt));
    return { snapshots: snapshots.map((snapshot) => penpotSnapshotSchema.parse({ ...snapshot, createdAt: snapshot.createdAt.toISOString() })) };
  });
  app.post(`${base}/webhook`, async (request, reply) => {
    const access = await authorize(request, reply, true);
    if (!access) return;
    const secret = randomBytes(32).toString("base64url");
    return db.transaction(async (tx) => {
      const [connection] = await tx.update(penpotConnections).set({ webhookSecretHash: createHash("sha256").update(secret).digest("hex"), updatedAt: new Date() }).where(eq(penpotConnections.workspaceId, access.workspaceId)).returning();
      if (!connection) throw new PenpotHttpError(404, "not_found", "Penpot connection was not found");
      await recordAudit(tx, { workspaceId: access.workspaceId, actorId: access.userId, action: "penpot.webhook_rotated", targetType: "penpot_connection", targetId: connection.id, requestId: request.id, outcome: "succeeded" });
      reply.header("Cache-Control", "no-store");
      return { url: `${options.publicApiUrl}/api/webhooks/penpot/${connection.webhookId}/${secret}` };
    });
  });
  app.route({ method: ["HEAD", "POST"], url: "/api/webhooks/penpot/:webhookId/:secret", handler: async (request, reply) => {
    const params = request.params as { webhookId: string; secret: string };
    if (!idSchema.safeParse(params.webhookId).success) throw new PenpotHttpError(401, "unauthorized", "Invalid callback credential");
    await db.transaction(async (tx) => {
      const [connection] = await tx.select().from(penpotConnections).where(eq(penpotConnections.webhookId, params.webhookId)).for("update");
      const supplied = createHash("sha256").update(params.secret).digest();
      const expected = Buffer.from(connection?.webhookSecretHash ?? "0".repeat(64), "hex");
      if (!timingSafeEqual(supplied, expected) || !connection?.webhookSecretHash) throw new PenpotHttpError(401, "unauthorized", "Invalid callback credential");
      if (request.method === "HEAD") return;
      const rawBody = request.rawBody;
      if (!rawBody) throw new PenpotHttpError(400, "penpot_invalid_webhook_payload", "A JSON webhook body is required");
      const [delivery] = await tx.insert(penpotWebhookDeliveries).values({ connectionId: connection.id, connectionGeneration: connection.generation, checksum: createHash("sha256").update(rawBody).digest("hex"), rawBody: rawBody.toString("utf8") }).onConflictDoNothing().returning();
      if (!delivery) return;
      // Fence in-flight reads as soon as the notification is durable, before its job runs.
      const event = request.body as { name?: unknown; props?: { id?: unknown } } | null;
      if (event?.name === "update-file" && idSchema.safeParse(event.props?.id).success) {
        await tx.update(penpotSources).set({ status: "stale", generation: sql`${penpotSources.generation} + 1`, attempts: 0, leaseId: null, leaseExpiresAt: null }).where(and(eq(penpotSources.connectionId, connection.id), eq(penpotSources.fileId, String(event.props!.id))));
      }
      await tx.insert(jobOutbox).values({ queue: "penpot-webhook", payload: { deliveryId: delivery.id } });
      await recordAudit(tx, { workspaceId: connection.workspaceId, actorId: null, action: "penpot.webhook_received", targetType: "penpot_webhook_delivery", targetId: delivery.id, requestId: request.id, outcome: "succeeded" });
    });
    return reply.code(204).send();
  } });
}
