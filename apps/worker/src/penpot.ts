import { createHash } from "node:crypto";
import { and, asc, eq, gt, lte } from "drizzle-orm";
import { recordAudit } from "@concord/audit";
import {
  idSchema,
  penpotSynchronizationJobSchema,
  type PenpotSynchronizationJob,
} from "@concord/contracts";
import {
  createDatabase,
  jobOutbox,
  penpotConnections,
  penpotSnapshots,
  penpotSources,
  penpotWebhookDeliveries,
  workspaces,
  workspaceAvailable,
} from "@concord/database";
import type { PgBoss } from "pg-boss";
import { decryptRepositoryCredential } from "@concord/git";
import type { PenpotProvider, PenpotSnapshot } from "@concord/penpot";
import { createPenpotQueues } from "./queue-bootstrap.js";
import { work } from "./work.js";

type Database = ReturnType<typeof createDatabase>["db"];
export type PenpotDocumentStorage = {
  put(key: string, document: string): Promise<void>;
  retention?:
    | {
        expired(cutoff: Date): AsyncIterable<{ key: string; etag: string }>;
        remove(key: string, etag: string): Promise<void>;
      }
    | undefined;
};
export type PenpotWorkerOptions = {
  encryptionKey: string;
  providerFactory(baseUrl: string, token: string): PenpotProvider;
  storage: PenpotDocumentStorage;
};
class SynchronizationError extends Error {
  constructor(public code: string) {
    super(code);
  }
}
const leaseMilliseconds = 90_000;

function parsePenpotWebhookEvent(
  rawBody: string,
): { name?: unknown; props?: { id?: unknown } } | null {
  try {
    return JSON.parse(rawBody) as {
      name?: unknown;
      props?: { id?: unknown };
    };
  } catch {
    return null;
  }
}

export async function reconcilePenpotSources(db: Database) {
  const due = await db
    .select({ id: penpotSources.id, connectionId: penpotSources.connectionId })
    .from(penpotSources)
    .innerJoin(
      penpotConnections,
      eq(penpotConnections.id, penpotSources.connectionId),
    )
    .where(
      and(
        lte(penpotSources.nextPollAt, new Date()),
        workspaceAvailable(penpotConnections.workspaceId),
      ),
    )
    .orderBy(asc(penpotSources.nextPollAt))
    .limit(100);
  for (const item of due)
    await db.transaction(async (tx) => {
      const [connection] = await tx
        .select()
        .from(penpotConnections)
        .where(eq(penpotConnections.id, item.connectionId))
        .for("update");
      if (!connection) return;
      const [workspace] = await tx
        .select({ archivedAt: workspaces.archivedAt })
        .from(workspaces)
        .where(
          and(
            eq(workspaces.id, connection.workspaceId),
            workspaceAvailable(workspaces.id),
          ),
        )
        .limit(1);
      if (!workspace) return;
      const [source] = await tx
        .select()
        .from(penpotSources)
        .where(
          and(
            eq(penpotSources.id, item.id),
            lte(penpotSources.nextPollAt, new Date()),
          ),
        )
        .for("update");
      if (!source) return;
      await tx
        .update(penpotSources)
        .set({ nextPollAt: new Date(Date.now() + 300_000) })
        .where(eq(penpotSources.id, source.id));
      if (workspace.archivedAt) return;
      if (source.leaseExpiresAt && source.leaseExpiresAt.getTime() > Date.now())
        return;
      const startNewGeneration =
        source.synchronizedGeneration === source.generation ||
        source.attempts >= 3;
      const generation = source.generation + (startNewGeneration ? 1 : 0);
      await tx
        .update(penpotSources)
        .set({
          generation,
          attempts: startNewGeneration ? 0 : source.attempts,
          status: "stale",
          leaseId: null,
          leaseExpiresAt: null,
        })
        .where(eq(penpotSources.id, source.id));
      const operationId = crypto.randomUUID();
      await tx.insert(jobOutbox).values({
        queue: "penpot-synchronize",
        payload: {
          sourceId: source.id,
          generation,
          connectionGeneration: connection.generation,
          operationId,
        },
      });
      await recordAudit(tx, {
        workspaceId: connection.workspaceId,
        actorId: null,
        action: "penpot.reconciliation_requested",
        targetType: "penpot_source",
        targetId: source.id,
        requestId: operationId,
        outcome: "succeeded",
      });
    });
}

export async function processPenpotWebhookDelivery(
  db: Database,
  deliveryId: string,
  jobId: string,
) {
  idSchema.parse(deliveryId);
  const [candidate] = await db
    .select()
    .from(penpotWebhookDeliveries)
    .where(eq(penpotWebhookDeliveries.id, deliveryId));
  if (!candidate) return;
  await db.transaction(async (tx) => {
    const [connection] = await tx
      .select()
      .from(penpotConnections)
      .where(eq(penpotConnections.id, candidate.connectionId))
      .for("update");
    const [delivery] = await tx
      .select()
      .from(penpotWebhookDeliveries)
      .where(eq(penpotWebhookDeliveries.id, deliveryId))
      .for("update");
    if (!connection || !delivery || delivery.processedAt) return;
    const [workspace] = await tx
      .select({ archivedAt: workspaces.archivedAt })
      .from(workspaces)
      .where(
        and(
          eq(workspaces.id, connection.workspaceId),
          workspaceAvailable(workspaces.id),
        ),
      )
      .limit(1);
    const event = parsePenpotWebhookEvent(delivery.rawBody);
    let queued = false;
    if (
      workspace &&
      !workspace.archivedAt &&
      connection.generation === delivery.connectionGeneration &&
      event?.name === "update-file" &&
      idSchema.safeParse(event.props?.id).success
    ) {
      const [source] = await tx
        .select()
        .from(penpotSources)
        .where(
          and(
            eq(penpotSources.connectionId, connection.id),
            eq(penpotSources.fileId, String(event.props!.id)),
          ),
        )
        .for("update");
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
        queued = true;
      }
    }
    await tx
      .update(penpotWebhookDeliveries)
      .set({ processedAt: new Date() })
      .where(eq(penpotWebhookDeliveries.id, delivery.id));
    await recordAudit(tx, {
      workspaceId: connection.workspaceId,
      actorId: null,
      action: "penpot.webhook_processed",
      targetType: "penpot_webhook_delivery",
      targetId: delivery.id,
      requestId: jobId,
      outcome: queued ? "succeeded" : "ignored",
    });
  });
}

export async function cleanupPenpotDocuments(
  db: Database,
  retention: NonNullable<PenpotDocumentStorage["retention"]>,
) {
  for await (const { key, etag } of retention.expired(
    new Date(Date.now() - 30 * 86400_000),
  )) {
    const parts = key.split("/");
    if (
      parts.length !== 4 ||
      parts[0] !== "penpot" ||
      !idSchema.safeParse(parts[1]).success ||
      !idSchema.safeParse(parts[2]).success ||
      !/^[a-f0-9]{64}\.json$/.test(parts[3]!)
    )
      continue;
    await db.transaction(async (tx) => {
      const [source] = await tx
        .select({ leaseExpiresAt: penpotSources.leaseExpiresAt })
        .from(penpotSources)
        .innerJoin(
          penpotConnections,
          eq(penpotSources.connectionId, penpotConnections.id),
        )
        .where(
          and(
            eq(penpotConnections.workspaceId, parts[1]!),
            eq(penpotSources.id, parts[2]!),
          ),
        )
        .for("update", { of: penpotSources });
      if (source?.leaseExpiresAt && source.leaseExpiresAt > new Date()) return;
      const [snapshot] = await tx
        .select({ id: penpotSnapshots.id })
        .from(penpotSnapshots)
        .where(eq(penpotSnapshots.documentKey, key))
        .limit(1);
      if (!snapshot) await retention.remove(key, etag);
    });
  }
}

export async function registerPenpotWorkers(
  boss: PgBoss,
  db: Database,
  options?: PenpotWorkerOptions,
) {
  await createPenpotQueues(boss);
  const retention = options?.storage.retention;
  if (retention) {
    await work(boss, "penpot-document-cleanup", () =>
      cleanupPenpotDocuments(db, retention),
    );
    await boss.schedule("penpot-document-cleanup", "15 * * * *");
  }
  await work<PenpotSynchronizationJob>(
    boss,
    "penpot-synchronize",
    async (jobs) => {
      for (const job of jobs) {
        if (!options) throw new SynchronizationError("penpot_unavailable");
        await processPenpotSynchronization(db, job.data, job.id, options);
      }
    },
  );
  await work<{ deliveryId: string }>(boss, "penpot-webhook", async (jobs) => {
    for (const job of jobs)
      await processPenpotWebhookDelivery(db, job.data.deliveryId, job.id);
  });
  await work(boss, "penpot-poll", async () => {
    await reconcilePenpotSources(db);
  });
  await boss.schedule("penpot-poll", "* * * * *");
  await reconcilePenpotSources(db);
}

export async function processPenpotSynchronization(
  db: Database,
  input: PenpotSynchronizationJob,
  jobId: string,
  options: PenpotWorkerOptions,
) {
  const data = penpotSynchronizationJobSchema.parse(input);
  const leaseId = crypto.randomUUID();
  const [candidate] = await db
    .select({ source: penpotSources, connection: penpotConnections })
    .from(penpotSources)
    .innerJoin(
      penpotConnections,
      eq(penpotConnections.id, penpotSources.connectionId),
    )
    .where(eq(penpotSources.id, data.sourceId));
  if (!candidate) return;
  const prepared = await db.transaction(async (tx) => {
    const [connection] = await tx
      .select()
      .from(penpotConnections)
      .where(eq(penpotConnections.id, candidate.connection.id))
      .for("update");
    const [source] = await tx
      .select()
      .from(penpotSources)
      .where(eq(penpotSources.id, data.sourceId))
      .for("update");
    if (
      !connection ||
      !source ||
      connection.generation !== data.connectionGeneration ||
      source.generation !== data.generation ||
      source.synchronizedGeneration === data.generation ||
      source.attempts >= 3
    )
      return null;
    const [workspace] = await tx
      .select({ archivedAt: workspaces.archivedAt })
      .from(workspaces)
      .where(
        and(
          eq(workspaces.id, connection.workspaceId),
          workspaceAvailable(workspaces.id),
        ),
      )
      .limit(1);
    if (!workspace || workspace.archivedAt) return null;
    if (source.leaseExpiresAt && source.leaseExpiresAt.getTime() > Date.now())
      return null;
    const attempt = source.attempts + 1;
    await tx
      .update(penpotSources)
      .set({
        attempts: attempt,
        leaseId,
        leaseExpiresAt: new Date(Date.now() + leaseMilliseconds),
      })
      .where(eq(penpotSources.id, source.id));
    return { connection, source, attempt };
  });
  if (!prepared) return;
  async function heartbeat() {
    const renewed = await db
      .update(penpotSources)
      .set({ leaseExpiresAt: new Date(Date.now() + leaseMilliseconds) })
      .where(
        and(
          eq(penpotSources.id, data.sourceId),
          eq(penpotSources.generation, data.generation),
          eq(penpotSources.leaseId, leaseId),
          gt(penpotSources.leaseExpiresAt, new Date()),
        ),
      )
      .returning({ id: penpotSources.id });
    if (!renewed.length) throw new SynchronizationError("penpot_superseded");
  }
  try {
    const token = decryptRepositoryCredential(
      prepared.connection.apiTokenEncrypted,
      options.encryptionKey,
    ).token;
    const provider = options.providerFactory(
      prepared.connection.baseUrl,
      token,
    );
    const snapshot = await provider.readFile(prepared.source.fileId);
    await heartbeat();
    const history = await provider.listSnapshots(prepared.source.fileId);
    await heartbeat();
    const imported: (typeof penpotSnapshots.$inferInsert)[] = [];
    async function store(
      value: PenpotSnapshot,
      externalSnapshotId: string | null,
    ) {
      if (value.fileId !== prepared!.source.fileId)
        throw new SynchronizationError("penpot_invalid_response");
      const sourceRevision = externalSnapshotId
        ? JSON.stringify([value.revision, 0, externalSnapshotId])
        : JSON.stringify([
            value.revision,
            value.version,
            value.sourceModifiedAt,
            value.name,
          ]);
      const [retained] = await db
        .select()
        .from(penpotSnapshots)
        .where(
          and(
            eq(penpotSnapshots.sourceId, prepared!.source.id),
            eq(
              penpotSnapshots.sourceGeneration,
              prepared!.connection.sourceGeneration,
            ),
            externalSnapshotId
              ? eq(penpotSnapshots.externalSnapshotId, externalSnapshotId)
              : eq(penpotSnapshots.sourceRevision, sourceRevision),
          ),
        );
      if (retained) {
        if (
          retained.checksum !== value.checksum ||
          retained.sourceRevision !== sourceRevision
        )
          throw new SynchronizationError("penpot_revision_conflict");
        imported.push(retained);
        return;
      }
      const document = JSON.stringify(value.document);
      const documentChecksum = createHash("sha256")
        .update(document)
        .digest("hex");
      const documentKey = `penpot/${prepared!.connection.workspaceId}/${prepared!.source.id}/${documentChecksum}.json`;
      try {
        await options.storage.put(documentKey, document);
      } catch {
        throw new SynchronizationError("penpot_storage_unavailable");
      }
      await heartbeat();
      imported.push({
        sourceId: prepared!.source.id,
        sourceGeneration: prepared!.connection.sourceGeneration,
        sourceRevision,
        externalSnapshotId,
        checksum: value.checksum,
        sourceUrl: value.sourceUrl,
        sourceModifiedAt: new Date(value.sourceModifiedAt),
        objects: value.objects,
        documentKey,
        documentChecksum,
        documentBytes: Buffer.byteLength(document),
      });
    }
    await store(snapshot, null);
    for (const item of history) {
      await heartbeat();
      const [retained] = await db
        .select()
        .from(penpotSnapshots)
        .where(
          and(
            eq(penpotSnapshots.sourceId, data.sourceId),
            eq(
              penpotSnapshots.sourceGeneration,
              prepared.connection.sourceGeneration,
            ),
            eq(penpotSnapshots.externalSnapshotId, item.id),
          ),
        );
      if (retained) {
        if (
          retained.sourceRevision !==
          JSON.stringify([item.revision, 0, item.id])
        )
          throw new SynchronizationError("penpot_revision_conflict");
        continue;
      }
      const historical = await provider.readSnapshot(
        prepared.source.fileId,
        item.id,
      );
      await heartbeat();
      if (historical.revision !== item.revision)
        throw new SynchronizationError("penpot_invalid_response");
      await store(historical, item.id);
    }
    await db.transaction(async (tx) => {
      const [connection] = await tx
        .select()
        .from(penpotConnections)
        .where(eq(penpotConnections.id, prepared.connection.id))
        .for("update");
      const [source] = await tx
        .select()
        .from(penpotSources)
        .where(eq(penpotSources.id, data.sourceId))
        .for("update");
      if (
        !connection ||
        !source ||
        connection.generation !== data.connectionGeneration ||
        source.generation !== data.generation ||
        source.synchronizedGeneration === data.generation ||
        source.leaseId !== leaseId ||
        !source.leaseExpiresAt ||
        source.leaseExpiresAt.getTime() <= Date.now()
      )
        return;
      if (source.currentSnapshotId) {
        const [current] = await tx
          .select()
          .from(penpotSnapshots)
          .where(
            and(
              eq(penpotSnapshots.id, source.currentSnapshotId),
              eq(penpotSnapshots.sourceGeneration, connection.sourceGeneration),
            ),
          );
        if (current) {
          const [revision, version, modifiedAt] = JSON.parse(
            current.sourceRevision,
          ) as [number, number, string, string];
          if (
            snapshot.revision < revision ||
            (snapshot.revision === revision &&
              (snapshot.version < version ||
                Date.parse(snapshot.sourceModifiedAt) < Date.parse(modifiedAt)))
          )
            throw new SynchronizationError("penpot_revision_conflict");
        }
      }
      let currentSnapshotId: string | undefined;
      for (const value of imported) {
        const [existing] = await tx
          .select()
          .from(penpotSnapshots)
          .where(
            and(
              eq(penpotSnapshots.sourceId, source.id),
              eq(penpotSnapshots.sourceGeneration, connection.sourceGeneration),
              value.externalSnapshotId
                ? eq(
                    penpotSnapshots.externalSnapshotId,
                    value.externalSnapshotId,
                  )
                : eq(penpotSnapshots.sourceRevision, value.sourceRevision),
            ),
          );
        if (
          existing &&
          (existing.checksum !== value.checksum ||
            existing.sourceRevision !== value.sourceRevision)
        )
          throw new SynchronizationError("penpot_revision_conflict");
        const retained =
          existing ??
          (await tx.insert(penpotSnapshots).values(value).returning())[0]!;
        if (!value.externalSnapshotId) currentSnapshotId = retained.id;
      }
      await tx
        .update(penpotSources)
        .set({
          name: snapshot.name,
          status: "current",
          errorCode: null,
          sourceUrl: snapshot.sourceUrl,
          currentSnapshotId: currentSnapshotId!,
          synchronizedAt: new Date(),
          synchronizedGeneration: data.generation,
        })
        .where(eq(penpotSources.id, source.id));
      await tx
        .update(penpotConnections)
        .set({ status: "current", errorCode: null, updatedAt: new Date() })
        .where(eq(penpotConnections.id, connection.id));
      await recordAudit(tx, {
        workspaceId: connection.workspaceId,
        actorId: null,
        action: "penpot.synchronized",
        targetType: "penpot_source",
        targetId: source.id,
        requestId: jobId,
        outcome: "succeeded",
        metadata: {
          generation: data.generation,
          snapshotId: currentSnapshotId,
        },
      });
    });
  } catch (error) {
    const code =
      error instanceof Error &&
      "code" in error &&
      [
        "penpot_credential_revoked",
        "penpot_rate_limited",
        "penpot_unavailable",
        "penpot_invalid_response",
        "penpot_revision_conflict",
        "penpot_storage_unavailable",
      ].includes(String(error.code))
        ? String(error.code)
        : "penpot_unavailable";
    const retry = await db.transaction(async (tx) => {
      const [connection] = await tx
        .select()
        .from(penpotConnections)
        .where(eq(penpotConnections.id, prepared.connection.id))
        .for("update");
      const [source] = await tx
        .select()
        .from(penpotSources)
        .where(eq(penpotSources.id, data.sourceId))
        .for("update");
      if (
        !connection ||
        !source ||
        connection.generation !== data.connectionGeneration ||
        source.generation !== data.generation ||
        source.synchronizedGeneration === data.generation ||
        source.leaseId !== leaseId ||
        !source.leaseExpiresAt ||
        source.leaseExpiresAt.getTime() <= Date.now()
      )
        return false;
      const terminal =
        [
          "penpot_revision_conflict",
          "penpot_invalid_response",
          "penpot_credential_revoked",
        ].includes(code) || prepared.attempt >= 3;
      await tx
        .update(penpotSources)
        .set({
          status:
            terminal && code !== "penpot_credential_revoked"
              ? "failed"
              : "unavailable",
          errorCode: code,
          attempts: terminal ? 3 : prepared.attempt,
        })
        .where(eq(penpotSources.id, source.id));
      if (
        [
          "penpot_credential_revoked",
          "penpot_rate_limited",
          "penpot_unavailable",
        ].includes(code)
      )
        await tx
          .update(penpotConnections)
          .set({
            status: "unavailable",
            errorCode: code,
            updatedAt: new Date(),
          })
          .where(eq(penpotConnections.id, connection.id));
      await recordAudit(tx, {
        workspaceId: connection.workspaceId,
        actorId: null,
        action: "penpot.synchronization_failed",
        targetType: "penpot_source",
        targetId: source.id,
        requestId: jobId,
        outcome: "failed",
        metadata: {
          generation: data.generation,
          attempt: prepared.attempt,
          errorCode: code,
        },
      });
      return !terminal;
    });
    if (retry) throw new SynchronizationError(code);
  } finally {
    await db
      .update(penpotSources)
      .set({ leaseId: null, leaseExpiresAt: null })
      .where(
        and(
          eq(penpotSources.id, data.sourceId),
          eq(penpotSources.leaseId, leaseId),
        ),
      );
  }
}
