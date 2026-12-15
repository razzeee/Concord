import { designLinkArtifactId } from "@concord/penpot/design-context";
import { lockActiveAccount } from "./account-lock.js";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import {
  or,
  isNull,
  isNotNull,
  and,
  arrayContained,
  asc,
  desc,
  eq,
  inArray,
  sql,
} from "drizzle-orm";
import { recordAudit } from "@concord/audit";
import {
  getSessionUser,
  loadWorkspaceAccess,
  sessionCookieName,
} from "@concord/auth";
import {
  addPenpotSourceSchema,
  idSchema,
  parsePenpotReviewTarget,
  penpotConnectionSchema,
  penpotLinkedArtifactSchema,
  type PenpotLinkedArtifact,
  penpotSnapshotSchema,
  penpotSourceSchema,
  provisionUserPenpotSchema,
  savePenpotConnectionSchema,
  userPenpotAccountSchema,
} from "@concord/contracts";
import {
  contextIndexRuns,
  createDatabase,
  indexedContextArtifacts,
  indexedContextRelationships,
  jobOutbox,
  penpotConnections,
  penpotSnapshots,
  penpotSources,
  penpotWebhookDeliveries,
  repositoryConnections,
  storyDesignLinks,
  userPenpotAccounts,
  workspaces,
  workspaceAvailable,
} from "@concord/database";
import {
  decryptRepositoryCredential,
  encryptRepositoryCredential,
} from "@concord/git";
import {
  inviteUserToPenpotTeam,
  provisionPenpotUser,
  provisionWorkspacePenpotProject,
  type PenpotProvider,
} from "@concord/penpot";
import { decideWorkspaceAction } from "@concord/policy";

type Database = ReturnType<typeof createDatabase>["db"];
type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];
export type PenpotApiOptions = {
  encryptionKey: string;
  publicApiUrl: string;
  providerFactory?:
    ((baseUrl: string, token: string) => PenpotProvider) | undefined;
};
class PenpotHttpError extends Error {
  constructor(
    public statusCode: number,
    public errorCode: string,
    message = "Penpot could not complete the request",
  ) {
    super(message);
  }
}

export function registerPenpotRoutes(
  app: FastifyInstance,
  db: Database,
  options: PenpotApiOptions,
) {
  async function queueSource(
    tx: Transaction,
    source: typeof penpotSources.$inferSelect,
    connectionGeneration: number,
  ) {
    await tx.insert(jobOutbox).values({
      queue: "penpot-synchronize",
      payload: {
        sourceId: source.id,
        generation: source.generation,
        connectionGeneration,
        operationId: crypto.randomUUID(),
      },
    });
  }
  function publicSource(source: typeof penpotSources.$inferSelect) {
    return penpotSourceSchema.parse({
      id: source.id,
      fileId: source.fileId,
      name: source.name,
      status:
        source.status === "current" &&
        (!source.synchronizedAt ||
          source.synchronizedAt.getTime() <= Date.now() - 300_000)
          ? "stale"
          : source.status,
      errorCode: source.errorCode,
      sourceUrl: source.sourceUrl,
      synchronizedAt: source.synchronizedAt?.toISOString() ?? null,
      currentSnapshotId: source.currentSnapshotId,
    });
  }
  async function authorize(
    request: FastifyRequest,
    reply: FastifyReply,
    write = false,
  ) {
    const user = await getSessionUser(db, request.cookies[sessionCookieName]);
    if (!user) {
      await reply.code(401).send({
        error: {
          code: "unauthorized",
          message: "Sign in to continue",
          requestId: request.id,
        },
      });
      return null;
    }
    const workspaceId = idSchema.parse(
      (request.params as { workspaceId: string }).workspaceId,
    );
    const access = await loadWorkspaceAccess(db, user.id, workspaceId);
    if (!access)
      throw new PenpotHttpError(404, "not_found", "Workspace was not found");
    if (!access.capabilities.includes("design"))
      throw new PenpotHttpError(
        403,
        "capability_disabled",
        "Design capability is disabled",
      );
    if (
      write &&
      decideWorkspaceAction(
        access.roles,
        access.capabilities,
        "workspace.setup",
      ).outcome !== "allow"
    ) {
      throw new PenpotHttpError(
        403,
        "role_forbidden",
        "Only workspace admins can manage Penpot",
      );
    }
    if (write && access.archived) {
      throw new PenpotHttpError(
        403,
        "workspace_archived",
        "This workspace is archived. Restore it before making changes.",
      );
    }
    if (request.validationError) throw request.validationError;
    return {
      workspaceId,
      userId: user.id,
      user,
      capabilities: access.capabilities,
    };
  }
  function publicConnection(connection: typeof penpotConnections.$inferSelect) {
    return penpotConnectionSchema.parse({
      id: connection.id,
      baseUrl: connection.baseUrl,
      account: { id: connection.accountId, name: connection.accountName },
      status: connection.status,
      errorCode: connection.errorCode,
      credentialConfigured: true,
    });
  }
  async function testCredential(body: unknown) {
    const input = savePenpotConnectionSchema.parse(body);
    if (!options.providerFactory)
      throw new PenpotHttpError(503, "penpot_unavailable");
    try {
      return {
        input,
        account: await options
          .providerFactory(input.baseUrl, input.token)
          .testConnection(),
      };
    } catch (error) {
      const code =
        error instanceof Error &&
        "code" in error &&
        [
          "penpot_credential_revoked",
          "penpot_rate_limited",
          "penpot_unavailable",
          "penpot_invalid_response",
        ].includes(String(error.code))
          ? String(error.code)
          : "penpot_unavailable";
      throw new PenpotHttpError(
        code === "penpot_rate_limited" ? 429 : 502,
        code,
      );
    }
  }
  const base = "/api/workspaces/:workspaceId/penpot";
  app.post(`${base}/test`, async (request, reply) => {
    if (!(await authorize(request, reply, true))) return;
    return { account: (await testCredential(request.body)).account };
  });
  app.post(`${base}/built-in`, async (request, reply) => {
    const access = await authorize(request, reply, true);
    if (!access) return;
    const connection = await connectBuiltInPenpotForWorkspace(db, {
      workspaceId: access.workspaceId,
      user: access.user,
      encryptionKey: options.encryptionKey,
      providerFactory: options.providerFactory,
      requestId: request.id,
      overwriteExisting: true,
    });
    return { connection: publicConnection(connection) };
  });
  app.put(base, async (request, reply) => {
    const access = await authorize(request, reply, true);
    if (!access) return;
    const { input, account } = await testCredential(request.body);
    return db.transaction(async (tx) => {
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtextextended(${`penpot:${access.workspaceId}`}, 0))`,
      );
      const [existing] = await tx
        .select()
        .from(penpotConnections)
        .where(eq(penpotConnections.workspaceId, access.workspaceId))
        .for("update");
      const sameInstance =
        existing &&
        new URL(existing.baseUrl).href.replace(/\/+$/, "") === input.baseUrl;
      const sourceGeneration = sameInstance
        ? existing.sourceGeneration
        : (existing?.sourceGeneration ?? 0) + 1;
      const values = {
        workspaceId: access.workspaceId,
        baseUrl: input.baseUrl,
        apiTokenEncrypted: encryptRepositoryCredential(
          { token: input.token },
          options.encryptionKey,
        ),
        accountId: account.id,
        accountName: account.name,
        status: "current" as const,
        errorCode: null,
        generation: (existing?.generation ?? 0) + 1,
        sourceGeneration,
        webhookSecretHash: null,
        updatedAt: new Date(),
      };
      const [connection] = existing
        ? await tx
            .update(penpotConnections)
            .set(values)
            .where(eq(penpotConnections.id, existing.id))
            .returning()
        : await tx.insert(penpotConnections).values(values).returning();
      const sources = await tx
        .update(penpotSources)
        .set({
          status: "stale",
          errorCode: null,
          generation: sql`${penpotSources.generation} + 1`,
          attempts: 0,
          leaseId: null,
          leaseExpiresAt: null,
          nextPollAt: new Date(Date.now() + 300_000),
        })
        .where(eq(penpotSources.connectionId, connection!.id))
        .returning();
      for (const source of sources)
        await queueSource(tx, source, connection!.generation);
      await recordAudit(tx, {
        workspaceId: access.workspaceId,
        actorId: access.userId,
        action: "penpot.connection_saved",
        targetType: "penpot_connection",
        targetId: connection!.id,
        requestId: request.id,
        outcome: "succeeded",
      });
      return { connection: publicConnection(connection!) };
    });
  });
  app.get(base, async (request, reply) => {
    const access = await authorize(request, reply);
    if (!access) return;
    const [connection] = await db
      .select()
      .from(penpotConnections)
      .where(eq(penpotConnections.workspaceId, access.workspaceId));
    return { connection: connection ? publicConnection(connection) : null };
  });
  app.delete(base, async (request, reply) => {
    const access = await authorize(request, reply, true);
    if (!access) return;
    await db.transaction(async (tx) => {
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtextextended(${`penpot:${access.workspaceId}`}, 0))`,
      );
      const [removed] = await tx
        .delete(penpotConnections)
        .where(eq(penpotConnections.workspaceId, access.workspaceId))
        .returning({
          id: penpotConnections.id,
          baseUrl: penpotConnections.baseUrl,
        });
      if (removed) {
        await recordAudit(tx, {
          workspaceId: access.workspaceId,
          actorId: access.userId,
          action: "penpot.connection_disconnected",
          targetType: "penpot_connection",
          targetId: removed.id,
          requestId: request.id,
          outcome: "succeeded",
          metadata: { baseUrl: removed.baseUrl },
        });
      }
    });
    return reply.code(204).send();
  });
  app.get(`${base}/sources`, async (request, reply) => {
    const access = await authorize(request, reply);
    if (!access) return;
    const sources = await db
      .select({ source: penpotSources })
      .from(penpotSources)
      .innerJoin(
        penpotConnections,
        eq(penpotConnections.id, penpotSources.connectionId),
      )
      .where(eq(penpotConnections.workspaceId, access.workspaceId))
      .orderBy(asc(penpotSources.createdAt));
    return { sources: sources.map(({ source }) => publicSource(source)) };
  });
  app.delete(`${base}/sources/:sourceId`, async (request, reply) => {
    const access = await authorize(request, reply, true);
    if (!access) return;
    const sourceId = idSchema.parse(
      (request.params as { sourceId: string }).sourceId,
    );
    await db.transaction(async (tx) => {
      const [connection] = await tx
        .select({ id: penpotConnections.id })
        .from(penpotConnections)
        .where(eq(penpotConnections.workspaceId, access.workspaceId))
        .for("update");
      if (!connection) {
        throw new PenpotHttpError(
          404,
          "not_found",
          "Penpot connection was not found",
        );
      }
      const [removed] = await tx
        .delete(penpotSources)
        .where(
          and(
            eq(penpotSources.id, sourceId),
            eq(penpotSources.connectionId, connection.id),
          ),
        )
        .returning({ id: penpotSources.id, fileId: penpotSources.fileId });
      if (!removed) {
        throw new PenpotHttpError(
          404,
          "not_found",
          "Penpot source was not found",
        );
      }
      await recordAudit(tx, {
        workspaceId: access.workspaceId,
        actorId: access.userId,
        action: "penpot.source_removed",
        targetType: "penpot_source",
        targetId: removed.id,
        requestId: request.id,
        outcome: "succeeded",
        metadata: { fileId: removed.fileId },
      });
    });
    return reply.code(204).send();
  });
  for (const refresh of [false, true])
    app.post(
      refresh ? `${base}/sources/:sourceId/synchronize` : `${base}/sources`,
      async (request, reply) => {
        const access = await authorize(request, reply, true);
        if (!access) return;
        const fileId = refresh
          ? null
          : addPenpotSourceSchema.parse(request.body).fileId;
        const sourceId = refresh
          ? idSchema.parse((request.params as { sourceId: string }).sourceId)
          : null;
        const result = await db.transaction(async (tx) => {
          const [connection] = await tx
            .select()
            .from(penpotConnections)
            .where(eq(penpotConnections.workspaceId, access.workspaceId))
            .for("update");
          if (!connection)
            throw new PenpotHttpError(
              404,
              "not_found",
              "Penpot connection was not found",
            );
          const [existing] = await tx
            .select()
            .from(penpotSources)
            .where(
              and(
                eq(penpotSources.connectionId, connection.id),
                sourceId
                  ? eq(penpotSources.id, sourceId)
                  : eq(penpotSources.fileId, fileId!),
              ),
            )
            .for("update");
          if (refresh && !existing)
            throw new PenpotHttpError(
              404,
              "not_found",
              "Penpot source was not found",
            );
          const [source] = existing
            ? await tx
                .update(penpotSources)
                .set({
                  generation: existing.generation + 1,
                  status: "stale",
                  errorCode: null,
                  attempts: 0,
                  leaseId: null,
                  leaseExpiresAt: null,
                  nextPollAt: new Date(Date.now() + 300_000),
                })
                .where(eq(penpotSources.id, existing.id))
                .returning()
            : await tx
                .insert(penpotSources)
                .values({
                  connectionId: connection.id,
                  fileId: fileId!,
                  name: fileId!,
                })
                .returning();
          await queueSource(tx, source!, connection.generation);
          await recordAudit(tx, {
            workspaceId: access.workspaceId,
            actorId: access.userId,
            action: "penpot.synchronization_requested",
            targetType: "penpot_source",
            targetId: source!.id,
            requestId: request.id,
            outcome: "succeeded",
          });
          return { source: publicSource(source!) };
        });
        return reply.code(202).send(result);
      },
    );
  app.get(`${base}/sources/:sourceId/snapshots`, async (request, reply) => {
    const access = await authorize(request, reply);
    if (!access) return;
    const sourceId = idSchema.parse(
      (request.params as { sourceId: string }).sourceId,
    );
    const [row] = await db
      .select({
        source: penpotSources,
        connectionStatus: penpotConnections.status,
      })
      .from(penpotSources)
      .innerJoin(
        penpotConnections,
        eq(penpotConnections.id, penpotSources.connectionId),
      )
      .where(
        and(
          eq(penpotSources.id, sourceId),
          eq(penpotConnections.workspaceId, access.workspaceId),
        ),
      );
    if (!row)
      throw new PenpotHttpError(
        404,
        "not_found",
        "Penpot source was not found",
      );
    const [snapshots, directLinks, currentArtifacts] = await Promise.all([
      db
        .select()
        .from(penpotSnapshots)
        .where(eq(penpotSnapshots.sourceId, sourceId))
        .orderBy(desc(penpotSnapshots.createdAt)),
      db
        .select({
          objectId: storyDesignLinks.penpotObjectId,
          snapshotId: storyDesignLinks.pinnedSnapshotId,
          storyArtifactId: designLinkArtifactId(db, access.workspaceId),
        })
        .from(storyDesignLinks)
        .where(
          and(
            or(
              isNull(storyDesignLinks.mockupSourceGeneration),
              isNotNull(storyDesignLinks.pinnedSnapshotId),
            ),
            eq(storyDesignLinks.workspaceId, access.workspaceId),
            eq(storyDesignLinks.penpotSourceId, sourceId),
          ),
        ),
      db
        .select({
          id: indexedContextArtifacts.id,
          stableId: indexedContextArtifacts.stableId,
          path: indexedContextArtifacts.path,
          title: indexedContextArtifacts.title,
          type: indexedContextArtifacts.type,
        })
        .from(contextIndexRuns)
        .innerJoin(
          repositoryConnections,
          eq(contextIndexRuns.connectionId, repositoryConnections.id),
        )
        .innerJoin(
          indexedContextArtifacts,
          eq(indexedContextArtifacts.runId, contextIndexRuns.id),
        )
        .where(
          and(
            eq(contextIndexRuns.workspaceId, access.workspaceId),
            eq(contextIndexRuns.current, true),
            eq(
              contextIndexRuns.revision,
              repositoryConnections.currentRevision,
            ),
            eq(repositoryConnections.status, "current"),
            eq(indexedContextArtifacts.authoritative, true),
            arrayContained(
              indexedContextArtifacts.capabilities,
              access.capabilities,
            ),
          ),
        ),
    ]);

    const artifactByStableId = new Map(
      currentArtifacts
        .filter((a): a is typeof a & { stableId: string } =>
          Boolean(a.stableId),
        )
        .map((a) => [a.stableId, a]),
    );
    const artifactByRowId = new Map(currentArtifacts.map((a) => [a.id, a]));
    const linkedMap = new Map<string, PenpotLinkedArtifact>();

    function addLinkedArtifact(
      artifact: (typeof currentArtifacts)[number] | undefined,
      pin: Pick<PenpotLinkedArtifact, "snapshotId" | "objectId">,
      source: PenpotLinkedArtifact["source"],
    ) {
      if (!artifact?.stableId) return;
      const key = JSON.stringify([pin.snapshotId, pin.objectId, artifact.path]);
      if (linkedMap.has(key)) return;
      linkedMap.set(
        key,
        penpotLinkedArtifactSchema.parse({
          objectId: pin.objectId,
          snapshotId: pin.snapshotId,
          artifactId: artifact.stableId,
          path: artifact.path,
          title: artifact.title ?? artifact.path,
          type: artifact.type ?? "document",
          source,
        }),
      );
    }

    for (const link of directLinks) {
      addLinkedArtifact(
        artifactByStableId.get(link.storyArtifactId),
        link,
        "confirmed",
      );
    }

    if (currentArtifacts.length > 0 && snapshots.length > 0) {
      const snapshotIds = new Set(snapshots.map((s) => s.id));
      const reviewedRels = await db
        .select({
          sourceArtifactId: indexedContextRelationships.sourceArtifactId,
          target: indexedContextRelationships.target,
        })
        .from(indexedContextRelationships)
        .where(
          and(
            inArray(
              indexedContextRelationships.sourceArtifactId,
              currentArtifacts.map((a) => a.id),
            ),
            eq(indexedContextRelationships.type, "represented-by"),
          ),
        );
      for (const rel of reviewedRels) {
        const parsed = parsePenpotReviewTarget(rel.target);
        if (!parsed || !snapshotIds.has(parsed.snapshotId)) continue;
        addLinkedArtifact(
          artifactByRowId.get(rel.sourceArtifactId),
          parsed,
          "reviewed",
        );
      }
    }

    return {
      sourceStatus:
        row.connectionStatus === "current"
          ? publicSource(row.source).status
          : "unavailable",
      snapshots: snapshots.map((snapshot) =>
        penpotSnapshotSchema.parse({
          ...snapshot,
          createdAt: snapshot.createdAt.toISOString(),
        }),
      ),
      linkedArtifacts: Array.from(linkedMap.values()),
    };
  });
  app.post(`${base}/webhook`, async (request, reply) => {
    const access = await authorize(request, reply, true);
    if (!access) return;
    const secret = randomBytes(32).toString("base64url");
    return db.transaction(async (tx) => {
      const [connection] = await tx
        .update(penpotConnections)
        .set({
          webhookSecretHash: createHash("sha256").update(secret).digest("hex"),
          updatedAt: new Date(),
        })
        .where(eq(penpotConnections.workspaceId, access.workspaceId))
        .returning();
      if (!connection)
        throw new PenpotHttpError(
          404,
          "not_found",
          "Penpot connection was not found",
        );
      await recordAudit(tx, {
        workspaceId: access.workspaceId,
        actorId: access.userId,
        action: "penpot.webhook_rotated",
        targetType: "penpot_connection",
        targetId: connection.id,
        requestId: request.id,
        outcome: "succeeded",
      });
      reply.header("Cache-Control", "no-store");
      return {
        url: `${options.publicApiUrl}/api/webhooks/penpot/${connection.webhookId}/${secret}`,
      };
    });
  });
  for (const method of ["HEAD", "POST"] as const)
    app.route({
      method,
      config: { swagger: { exposeHeadRoute: true } },
      url: "/api/webhooks/penpot/:webhookId/:secret",
      handler: async (request, reply) => {
        const params = request.params as { webhookId: string; secret: string };
        if (!idSchema.safeParse(params.webhookId).success)
          throw new PenpotHttpError(
            401,
            "unauthorized",
            "Invalid callback credential",
          );
        await db.transaction(async (tx) => {
          const [connection] = await tx
            .select()
            .from(penpotConnections)
            .where(
              and(
                eq(penpotConnections.webhookId, params.webhookId),
                workspaceAvailable(penpotConnections.workspaceId),
              ),
            )
            .for("update");
          const supplied = createHash("sha256").update(params.secret).digest();
          const expected = Buffer.from(
            connection?.webhookSecretHash ?? "0".repeat(64),
            "hex",
          );
          if (
            !timingSafeEqual(supplied, expected) ||
            !connection?.webhookSecretHash
          )
            throw new PenpotHttpError(
              401,
              "unauthorized",
              "Invalid callback credential",
            );
          if (request.method === "HEAD") return;
          const rawBody = request.rawBody;
          if (!rawBody)
            throw new PenpotHttpError(
              400,
              "penpot_invalid_webhook_payload",
              "A JSON webhook body is required",
            );
          const [delivery] = await tx
            .insert(penpotWebhookDeliveries)
            .values({
              connectionId: connection.id,
              connectionGeneration: connection.generation,
              checksum: createHash("sha256").update(rawBody).digest("hex"),
              rawBody: rawBody.toString("utf8"),
            })
            .onConflictDoNothing()
            .returning();
          if (!delivery) return;
          // Fence in-flight reads as soon as the notification is durable, before its job runs.
          const event = request.body as {
            name?: unknown;
            props?: { id?: unknown };
          } | null;
          if (
            event?.name === "update-file" &&
            idSchema.safeParse(event.props?.id).success
          ) {
            await tx
              .update(penpotSources)
              .set({
                status: "stale",
                generation: sql`${penpotSources.generation} + 1`,
                attempts: 0,
                leaseId: null,
                leaseExpiresAt: null,
              })
              .where(
                and(
                  eq(penpotSources.connectionId, connection.id),
                  eq(penpotSources.fileId, String(event.props!.id)),
                ),
              );
          }
          await tx.insert(jobOutbox).values({
            queue: "penpot-webhook",
            payload: { deliveryId: delivery.id },
          });
          await recordAudit(tx, {
            workspaceId: connection.workspaceId,
            actorId: null,
            action: "penpot.webhook_received",
            targetType: "penpot_webhook_delivery",
            targetId: delivery.id,
            requestId: request.id,
            outcome: "succeeded",
          });
        });
        return reply.code(204).send();
      },
    });

  function publicUserPenpotAccount(
    row: typeof userPenpotAccounts.$inferSelect,
  ) {
    let hasPassword = false;
    if (row.credentialEncrypted) {
      try {
        const decrypted = decryptRepositoryCredential(
          row.credentialEncrypted,
          options.encryptionKey,
        );
        hasPassword = Boolean(
          decrypted.username && decrypted.username !== "penpot-pat",
        );
      } catch {
        hasPassword = false;
      }
    }
    return userPenpotAccountSchema.parse({
      userId: row.userId,
      baseUrl: row.baseUrl,
      penpotProfileId: row.penpotProfileId,
      penpotEmail: row.penpotEmail,
      penpotFullname: row.penpotFullname,
      status: row.status,
      errorMessage: row.errorMessage,
      hasPassword,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    });
  }

  async function resolveDefaultPenpotBaseUrl(
    workspaceId?: string,
  ): Promise<string | null> {
    if (workspaceId) {
      const [wsConn] = await db
        .select({ baseUrl: penpotConnections.baseUrl })
        .from(penpotConnections)
        .where(eq(penpotConnections.workspaceId, workspaceId))
        .limit(1);
      if (wsConn?.baseUrl) return wsConn.baseUrl;
    }
    if (process.env.PENPOT_BASE_URL) {
      return process.env.PENPOT_BASE_URL.replace(/\/+$/, "");
    }
    const [anyConn] = await db
      .select({ baseUrl: penpotConnections.baseUrl })
      .from(penpotConnections)
      .limit(1);
    return anyConn?.baseUrl ?? null;
  }

  app.get("/api/account/penpot", async (request, reply) => {
    const user = await getSessionUser(db, request.cookies[sessionCookieName]);
    if (!user)
      return reply.code(401).send({
        error: {
          code: "unauthorized",
          message: "Sign in to continue",
          requestId: request.id,
        },
      });
    const query = request.query as { workspaceId?: string };
    const workspaceId =
      query.workspaceId && idSchema.safeParse(query.workspaceId).success
        ? query.workspaceId
        : undefined;
    const [existing] = await db
      .select()
      .from(userPenpotAccounts)
      .where(eq(userPenpotAccounts.userId, user.id))
      .limit(1);
    const defaultBaseUrl = await resolveDefaultPenpotBaseUrl(workspaceId);
    return {
      account: existing ? publicUserPenpotAccount(existing) : null,
      defaultBaseUrl,
    };
  });

  app.post("/api/account/penpot/provision", async (request, reply) => {
    const user = await getSessionUser(db, request.cookies[sessionCookieName]);
    if (!user)
      return reply.code(401).send({
        error: {
          code: "unauthorized",
          message: "Sign in to continue",
          requestId: request.id,
        },
      });
    const body = provisionUserPenpotSchema.parse(request.body ?? {});
    const query = request.query as { workspaceId?: string };
    const workspaceId =
      query.workspaceId === undefined
        ? undefined
        : idSchema.parse(query.workspaceId);
    const access = workspaceId
      ? await loadWorkspaceAccess(db, user.id, workspaceId)
      : null;
    if (workspaceId && !access)
      throw new PenpotHttpError(404, "not_found", "Workspace was not found");
    if (access && !access.capabilities.includes("design"))
      throw new PenpotHttpError(
        403,
        "capability_disabled",
        "Design capability is disabled",
      );
    const baseUrl =
      body.baseUrl ?? (await resolveDefaultPenpotBaseUrl(workspaceId));
    if (!baseUrl)
      throw new PenpotHttpError(
        400,
        "penpot_unavailable",
        "No Penpot instance URL is configured.",
      );
    const { account, teamAccess } = await ensureUserPenpotCounterpart(
      db,
      user,
      baseUrl,
      options.encryptionKey,
      workspaceId,
    );
    const credential = decryptRepositoryCredential(
      account.credentialEncrypted!,
      options.encryptionKey,
    );
    reply.header("Cache-Control", "no-store");
    return {
      account: publicUserPenpotAccount(account),
      teamAccess,
      credentials:
        credential.username && credential.username !== "penpot-pat"
          ? {
              email: account.penpotEmail,
              password: credential.username,
              baseUrl: account.baseUrl,
            }
          : null,
    };
  });

  app.put("/api/account/penpot", async (request, reply) => {
    const user = await getSessionUser(db, request.cookies[sessionCookieName]);
    if (!user)
      return reply.code(401).send({
        error: {
          code: "unauthorized",
          message: "Sign in to continue",
          requestId: request.id,
        },
      });
    const { input, account } = await testCredential(request.body);
    const credentialEncrypted = encryptRepositoryCredential(
      { username: "penpot-pat", token: input.token },
      options.encryptionKey,
    );
    const now = new Date();
    const [saved] = await db.transaction(async (tx) => {
      await lockActiveAccount(tx, user.id);
      return tx
        .insert(userPenpotAccounts)
        .values({
          userId: user.id,
          baseUrl: input.baseUrl,
          penpotProfileId: account.id,
          penpotEmail: user.email,
          penpotFullname: account.name || user.name,
          credentialEncrypted,
          status: "active",
          errorMessage: null,
          createdAt: now,
          updatedAt: now,
        })
        .onConflictDoUpdate({
          target: userPenpotAccounts.userId,
          set: {
            baseUrl: input.baseUrl,
            penpotProfileId: account.id,
            penpotEmail: user.email,
            penpotFullname: account.name || user.name,
            credentialEncrypted,
            status: "active",
            errorMessage: null,
            updatedAt: now,
          },
        })
        .returning();
    });
    return { account: publicUserPenpotAccount(saved!) };
  });

  app.post("/api/account/penpot/credentials", async (request, reply) => {
    const user = await getSessionUser(db, request.cookies[sessionCookieName]);
    if (!user)
      return reply.code(401).send({
        error: {
          code: "unauthorized",
          message: "Sign in to continue",
          requestId: request.id,
        },
      });
    const [existing] = await db
      .select()
      .from(userPenpotAccounts)
      .where(eq(userPenpotAccounts.userId, user.id))
      .limit(1);
    if (!existing || !existing.credentialEncrypted) {
      throw new PenpotHttpError(
        404,
        "not_found",
        "No provisioned Penpot account found for this user.",
      );
    }
    reply.header("Cache-Control", "no-store");
    const decrypted = decryptRepositoryCredential(
      existing.credentialEncrypted,
      options.encryptionKey,
    );
    return {
      email: existing.penpotEmail,
      password:
        decrypted.username && decrypted.username !== "penpot-pat"
          ? decrypted.username
          : null,
      baseUrl: existing.baseUrl,
    };
  });
}

export async function ensureUserPenpotCounterpart(
  db: Database,
  user: { id: string; email: string; name: string },
  baseUrl: string,
  encryptionKey: string,
  workspaceId?: string,
) {
  const instance = baseUrl.replace(/\/+$/, "");
  const account = await db.transaction(async (tx) => {
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${`penpot-user:${user.id}`}, 0))`,
    );
    const [existing] = await tx
      .select()
      .from(userPenpotAccounts)
      .where(eq(userPenpotAccounts.userId, user.id));
    if (existing?.status === "active" && existing.credentialEncrypted) {
      if (existing.baseUrl !== instance)
        throw new PenpotHttpError(
          409,
          "penpot_unavailable",
          "Your counterpart belongs to a different Penpot instance.",
        );
      return existing;
    }
    const result = await provisionPenpotUser({
      baseUrl: instance,
      email: user.email,
      fullname: user.name,
    }).catch(() => null);
    await lockActiveAccount(tx, user.id);
    if (!result) {
      const failure = {
        userId: user.id,
        baseUrl: instance,
        penpotEmail: user.email,
        penpotFullname: user.name,
        status: "error" as const,
        errorMessage:
          "Check that registration is enabled, or link an existing Penpot access token.",
        updatedAt: new Date(),
      };
      const [saved] = await tx
        .insert(userPenpotAccounts)
        .values(failure)
        .onConflictDoUpdate({ target: userPenpotAccounts.userId, set: failure })
        .returning();
      return saved!;
    }
    const values = {
      userId: user.id,
      baseUrl: instance,
      penpotProfileId: result.profileId || null,
      penpotEmail: result.email,
      penpotFullname: result.fullname,
      status: "active" as const,
      errorMessage: null,
      updatedAt: new Date(),
      credentialEncrypted: encryptRepositoryCredential(
        { username: result.password, token: result.token },
        encryptionKey,
      ),
    };
    const [saved] = await tx
      .insert(userPenpotAccounts)
      .values(values)
      .onConflictDoUpdate({ target: userPenpotAccounts.userId, set: values })
      .returning();
    return saved!;
  });
  if (account.status !== "active")
    throw new PenpotHttpError(
      502,
      "penpot_unavailable",
      account.errorMessage ?? "Could not create the Penpot counterpart.",
    );
  if (workspaceId) {
    const access = await loadWorkspaceAccess(db, user.id, workspaceId);
    const [connection] = await db
      .select()
      .from(penpotConnections)
      .where(eq(penpotConnections.workspaceId, workspaceId));
    if (access?.capabilities.includes("design") && connection) {
      if (connection.baseUrl !== instance)
        throw new PenpotHttpError(
          409,
          "penpot_unavailable",
          "Your counterpart belongs to a different Penpot instance.",
        );
      const sources = await db
        .select({
          fileId: penpotSources.fileId,
          sourceUrl: penpotSources.sourceUrl,
        })
        .from(penpotSources)
        .where(eq(penpotSources.connectionId, connection.id));
      try {
        const teamAccess = await inviteUserToPenpotTeam({
          baseUrl: connection.baseUrl,
          sources,
          email: user.email,
          roles: access.roles,
          ownerToken: decryptRepositoryCredential(
            connection.apiTokenEncrypted,
            encryptionKey,
          ).token,
          memberToken: decryptRepositoryCredential(
            account.credentialEncrypted!,
            encryptionKey,
          ).token,
        });
        return { account, teamAccess };
      } catch (err) {
        throw new PenpotHttpError(
          502,
          "penpot_unavailable",
          `Could not join the workspace Penpot team: ${err instanceof Error ? err.message : "Check the connection and retry."}`,
        );
      }
    }
  }
  return { account, teamAccess: false };
}

export async function connectBuiltInPenpotForWorkspace(
  db: Database,
  options: {
    workspaceId: string;
    user: { id: string; email: string; name: string };
    encryptionKey: string;
    providerFactory?:
      ((baseUrl: string, token: string) => PenpotProvider) | undefined;
    requestId: string;
    overwriteExisting?: boolean;
  },
) {
  if (!options.providerFactory)
    throw new PenpotHttpError(
      503,
      "penpot_unavailable",
      "Penpot integration is not configured.",
    );
  let baseUrl = process.env.PENPOT_BASE_URL?.trim().replace(/\/+$/, "") || "";
  if (!baseUrl) {
    const [anyConn] = await db
      .select({ baseUrl: penpotConnections.baseUrl })
      .from(penpotConnections)
      .limit(1);
    baseUrl = anyConn?.baseUrl?.trim().replace(/\/+$/, "") || "";
  }
  if (!baseUrl) {
    throw new PenpotHttpError(
      400,
      "penpot_unavailable",
      "No built-in Penpot instance URL is configured.",
    );
  }

  if (!options.overwriteExisting) {
    const [existing] = await db
      .select()
      .from(penpotConnections)
      .where(eq(penpotConnections.workspaceId, options.workspaceId))
      .limit(1);
    if (existing) return existing;
  }

  let token: string | null = null;

  // 1. Reuse the requesting user's active Penpot counterpart token if it targets this instance.
  const [userAccount] = await db
    .select()
    .from(userPenpotAccounts)
    .where(eq(userPenpotAccounts.userId, options.user.id))
    .limit(1);
  if (
    userAccount?.status === "active" &&
    userAccount.credentialEncrypted &&
    userAccount.baseUrl.replace(/\/+$/, "") === baseUrl
  ) {
    try {
      token = decryptRepositoryCredential(
        userAccount.credentialEncrypted,
        options.encryptionKey,
      ).token;
    } catch {
      token = null;
    }
  }

  // 2. Otherwise try to provision a fresh counterpart for this user on the built-in Penpot instance.
  if (!token) {
    try {
      const { account } = await ensureUserPenpotCounterpart(
        db,
        options.user,
        baseUrl,
        options.encryptionKey,
      );
      if (account.credentialEncrypted) {
        token = decryptRepositoryCredential(
          account.credentialEncrypted,
          options.encryptionKey,
        ).token;
      }
    } catch {
      token = null;
    }
  }

  // 3. Fallback: reuse a healthy existing workspace connection token for the same built-in Penpot instance.
  if (!token) {
    const [existingSameInstance] = await db
      .select()
      .from(penpotConnections)
      .where(
        and(
          eq(penpotConnections.baseUrl, baseUrl),
          eq(penpotConnections.status, "current"),
        ),
      )
      .orderBy(desc(penpotConnections.updatedAt))
      .limit(1);
    if (existingSameInstance) {
      try {
        token = decryptRepositoryCredential(
          existingSameInstance.apiTokenEncrypted,
          options.encryptionKey,
        ).token;
      } catch {
        token = null;
      }
    }
  }

  if (!token) {
    throw new PenpotHttpError(
      502,
      "penpot_unavailable",
      "Could not obtain a token from the built-in Penpot instance. Check that Penpot is running or enter a personal access token manually.",
    );
  }

  let account: { id: string; name: string };
  try {
    account = await options.providerFactory(baseUrl, token).testConnection();
  } catch (error) {
    const code =
      error instanceof Error &&
      "code" in error &&
      [
        "penpot_credential_revoked",
        "penpot_rate_limited",
        "penpot_unavailable",
        "penpot_invalid_response",
      ].includes(String(error.code))
        ? String(error.code)
        : "penpot_unavailable";
    throw new PenpotHttpError(
      code === "penpot_rate_limited" ? 429 : 502,
      code,
      "Could not reach the built-in Penpot instance. Check that the Penpot containers are running.",
    );
  }

  const connection = await db.transaction(async (tx) => {
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${`penpot:${options.workspaceId}`}, 0))`,
    );
    const [existing] = await tx
      .select()
      .from(penpotConnections)
      .where(eq(penpotConnections.workspaceId, options.workspaceId))
      .for("update");
    if (existing && !options.overwriteExisting) return existing;
    const sameInstance =
      existing &&
      new URL(existing.baseUrl).href.replace(/\/+$/, "") === baseUrl;
    const sourceGeneration = sameInstance
      ? existing.sourceGeneration
      : (existing?.sourceGeneration ?? 0) + 1;
    const values = {
      workspaceId: options.workspaceId,
      baseUrl,
      apiTokenEncrypted: encryptRepositoryCredential(
        { token },
        options.encryptionKey,
      ),
      accountId: account.id,
      accountName: account.name,
      status: "current" as const,
      errorCode: null,
      generation: (existing?.generation ?? 0) + 1,
      sourceGeneration,
      webhookSecretHash: null,
      updatedAt: new Date(),
    };
    const [saved] = existing
      ? await tx
          .update(penpotConnections)
          .set(values)
          .where(eq(penpotConnections.id, existing.id))
          .returning()
      : await tx.insert(penpotConnections).values(values).returning();
    const sources = await tx
      .update(penpotSources)
      .set({
        status: "stale",
        errorCode: null,
        generation: sql`${penpotSources.generation} + 1`,
        attempts: 0,
        leaseId: null,
        leaseExpiresAt: null,
        nextPollAt: new Date(Date.now() + 300_000),
      })
      .where(eq(penpotSources.connectionId, saved!.id))
      .returning();
    for (const source of sources) {
      await tx.insert(jobOutbox).values({
        queue: "penpot-synchronize",
        payload: {
          sourceId: source.id,
          generation: source.generation,
          connectionGeneration: saved!.generation,
          operationId: crypto.randomUUID(),
        },
      });
    }
    await recordAudit(tx, {
      workspaceId: options.workspaceId,
      actorId: options.user.id,
      action: "penpot.connection_saved",
      targetType: "penpot_connection",
      targetId: saved!.id,
      requestId: options.requestId,
      outcome: "succeeded",
      metadata: { builtIn: true },
    });
    return saved!;
  });

  // If this workspace has no Penpot design sources yet, create a dedicated project + starter file in Penpot.
  const existingSources = await db
    .select({ id: penpotSources.id })
    .from(penpotSources)
    .where(eq(penpotSources.connectionId, connection.id))
    .limit(1);
  if (existingSources.length === 0) {
    const [ws] = await db
      .select({ name: workspaces.name })
      .from(workspaces)
      .where(eq(workspaces.id, options.workspaceId))
      .limit(1);
    const starterProject = await provisionWorkspacePenpotProject({
      baseUrl,
      token,
      workspaceName: ws?.name ?? "Concord workspace",
    }).catch(() => null);
    if (starterProject) {
      await db.transaction(async (tx) => {
        const [source] = await tx
          .insert(penpotSources)
          .values({
            connectionId: connection.id,
            fileId: starterProject.fileId,
            name: starterProject.fileName,
            sourceUrl: `${baseUrl}/#/workspace?team-id=${starterProject.teamId}&file-id=${starterProject.fileId}`,
          })
          .onConflictDoNothing()
          .returning();
        if (source) {
          await tx.insert(jobOutbox).values({
            queue: "penpot-synchronize",
            payload: {
              sourceId: source.id,
              generation: source.generation,
              connectionGeneration: connection.generation,
              operationId: crypto.randomUUID(),
            },
          });
          await recordAudit(tx, {
            workspaceId: options.workspaceId,
            actorId: options.user.id,
            action: "penpot.synchronization_requested",
            targetType: "penpot_source",
            targetId: source.id,
            requestId: options.requestId,
            outcome: "succeeded",
            metadata: { builtInProjectId: starterProject.projectId },
          });
        }
      });
    }
  }

  return connection;
}
