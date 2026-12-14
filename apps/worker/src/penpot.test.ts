import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from "vitest";
import { eq, sql } from "drizzle-orm";
import { createHash } from "node:crypto";
import {
  auditEvents,
  createDatabase,
  jobOutbox,
  migrateDatabase,
  penpotConnections,
  penpotSnapshots,
  penpotSources,
  penpotWebhookDeliveries,
  workspaces,
} from "@concord/database";
import { encryptRepositoryCredential } from "@concord/git";
import type { PenpotProvider, PenpotSnapshot } from "@concord/penpot";
import {
  cleanupPenpotDocuments,
  processPenpotSynchronization,
  processPenpotWebhookDelivery,
  reconcilePenpotSources,
  type PenpotWorkerOptions,
} from "./penpot.js";
import { startWorker } from "./service.js";

const url = process.env.TEST_DATABASE_URL;
describe.skipIf(!url)("Penpot worker durability", () => {
  const database = createDatabase(url ?? "postgres://unused@localhost/unused");
  const encryptionKey = Buffer.alloc(32, 8).toString("base64");
  const fileId = "22222222-2222-4222-8222-222222222222";
  let sourceId: string;
  let connectionId: string;
  let snapshot: PenpotSnapshot;
  let documents: Map<string, string>;
  let provider: PenpotProvider;
  let options: PenpotWorkerOptions;
  beforeAll(() => migrateDatabase(url!));
  beforeEach(async () => {
    await database.db.execute(
      sql`do $$ begin if to_regclass('pgboss.job') is not null then delete from pgboss.job where name like 'penpot-%'; end if; end $$`,
    );
    await database.db.execute(
      sql`truncate workspaces, users, job_outbox, audit_events restart identity cascade`,
    );
    const [workspace] = await database.db
      .insert(workspaces)
      .values({
        name: "Design",
        slug: "design",
        capabilities: ["core", "design"],
      })
      .returning();
    const [connection] = await database.db
      .insert(penpotConnections)
      .values({
        workspaceId: workspace!.id,
        baseUrl: "https://penpot.test",
        apiTokenEncrypted: encryptRepositoryCredential(
          { token: "secret" },
          encryptionKey,
        ),
        accountId: "11111111-1111-4111-8111-111111111111",
        accountName: "Designer",
      })
      .returning();
    connectionId = connection!.id;
    sourceId = (
      await database.db
        .insert(penpotSources)
        .values({ connectionId, fileId, name: fileId })
        .returning()
    )[0]!.id;
    snapshot = {
      fileId,
      name: "Checkout",
      revision: 4,
      version: 1,
      sourceModifiedAt: "2026-09-01T12:00:00.000Z",
      sourceUrl: "https://penpot.test/#/workspace",
      checksum: "a".repeat(64),
      objects: [
        {
          id: fileId,
          kind: "file",
          name: "Checkout",
          pageId: null,
          sourceUrl: "https://penpot.test/#/workspace",
        },
      ],
      document: { data: { large: "immutable design document" } },
    };
    documents = new Map();
    provider = {
      testConnection: async () => ({
        id: "11111111-1111-4111-8111-111111111111",
        name: "Designer",
      }),
      readFile: vi.fn(async () => snapshot),
      listSnapshots: vi.fn(async () => []),
      readSnapshot: vi.fn(async () => snapshot),
    };
    options = {
      encryptionKey,
      providerFactory: vi.fn((_baseUrl, token) => {
        expect(token).toBe("secret");
        return provider;
      }),
      storage: {
        put: vi.fn(async (key, document) => {
          documents.set(key, document);
        }),
      },
    };
  });
  afterAll(() => database.pool.end());
  function job(generation = 1) {
    return {
      sourceId,
      generation,
      connectionGeneration: 1,
      operationId: crypto.randomUUID(),
    };
  }

  test("expired documents survive while referenced and are removed after workspace purge", async () => {
    await processPenpotSynchronization(database.db, job(), "first", options);
    const [key] = documents.keys();
    const retention = {
      async *expired() {
        yield { key: key!, etag: "original" };
      },
      remove: vi.fn(async () => {}),
    };
    await cleanupPenpotDocuments(database.db, retention);
    expect(retention.remove).not.toHaveBeenCalled();
    await database.db
      .execute(sql`insert into workspace_deletions(workspace_id,deleted_at)
      select id, now()-interval '31 days' from workspaces where slug='design'`);
    await database.db.execute(sql`select purge_deleted_workspaces()`);
    await cleanupPenpotDocuments(database.db, retention);
    expect(retention.remove).toHaveBeenCalledWith(key, "original");
  });

  test("reconciliation retains history, reuses identical revisions, and rejects conflicting checksums", async () => {
    const historicalId = "33333333-3333-4333-8333-333333333333";
    provider.listSnapshots = vi.fn(async () => [
      { id: historicalId, label: "Before checkout", revision: 2 },
    ]);
    provider.readSnapshot = vi.fn(async () => ({
      ...snapshot,
      revision: 2,
      version: 0,
      checksum: "b".repeat(64),
      document: { data: "historical" },
    }));
    await processPenpotSynchronization(database.db, job(), "first", options);
    expect(await database.db.select().from(penpotSnapshots)).toHaveLength(2);
    expect(
      (await database.db.select().from(penpotSnapshots)).find(
        (item) => item.externalSnapshotId === historicalId,
      )!.sourceRevision,
    ).toBe(JSON.stringify([2, 0, historicalId]));
    const initial = (await database.db.select().from(penpotSources))[0]!;
    await database.db
      .update(penpotSources)
      .set({ generation: 2, attempts: 0, status: "stale" })
      .where(eq(penpotSources.id, sourceId));
    await processPenpotSynchronization(database.db, job(2), "poll", options);
    expect(await database.db.select().from(penpotSnapshots)).toHaveLength(2);
    expect(options.storage.put).toHaveBeenCalledTimes(2);
    expect(provider.readSnapshot).toHaveBeenCalledTimes(1);
    snapshot = {
      ...snapshot,
      checksum: "c".repeat(64),
      document: { data: "conflict" },
    };
    await database.db
      .update(penpotSources)
      .set({ generation: 3, attempts: 0, status: "stale" })
      .where(eq(penpotSources.id, sourceId));
    await processPenpotSynchronization(
      database.db,
      job(3),
      "conflict",
      options,
    );
    expect((await database.db.select().from(penpotSources))[0]).toMatchObject({
      status: "failed",
      errorCode: "penpot_revision_conflict",
      currentSnapshotId: initial.currentSnapshotId,
    });
    expect(await database.db.select().from(penpotSnapshots)).toHaveLength(2);
  });

  test("polling durably schedules due sources once and webhook replay does not queue twice", async () => {
    await database.db
      .update(penpotSources)
      .set({ nextPollAt: new Date(0) })
      .where(eq(penpotSources.id, sourceId));
    await Promise.all([
      reconcilePenpotSources(database.db),
      reconcilePenpotSources(database.db),
    ]);
    expect(await database.db.select().from(jobOutbox)).toHaveLength(1);
    expect((await database.db.select().from(penpotSources))[0]).toMatchObject({
      generation: 1,
      status: "stale",
    });
    const [delivery] = await database.db
      .insert(penpotWebhookDeliveries)
      .values({
        connectionId,
        connectionGeneration: 1,
        checksum: "e".repeat(64),
        rawBody: JSON.stringify({ name: "update-file", props: { id: fileId } }),
      })
      .returning();
    await processPenpotWebhookDelivery(database.db, delivery!.id, "webhook");
    await processPenpotWebhookDelivery(
      database.db,
      delivery!.id,
      "replayed-webhook",
    );
    expect(await database.db.select().from(jobOutbox)).toHaveLength(2);
    expect(
      (await database.db.select().from(penpotWebhookDeliveries))[0]!
        .processedAt,
    ).toBeInstanceOf(Date);
  });

  test("an import crossing a poll interval completes once without being invalidated", async () => {
    const input = job();
    provider.readFile = vi.fn(async () => {
      await database.db
        .update(penpotSources)
        .set({
          nextPollAt: new Date(0),
          leaseExpiresAt: new Date(Date.now() + 10_000),
        })
        .where(eq(penpotSources.id, sourceId));
      await reconcilePenpotSources(database.db);
      await processPenpotSynchronization(
        database.db,
        input,
        "duplicate-while-active",
        options,
      );
      return snapshot;
    });
    provider.listSnapshots = vi.fn(async () => {
      const [source] = await database.db.select().from(penpotSources);
      expect(source!.leaseExpiresAt!.getTime()).toBeGreaterThan(
        Date.now() + 60_000,
      );
      return [];
    });
    await processPenpotSynchronization(
      database.db,
      input,
      "slow-import",
      options,
    );
    await processPenpotSynchronization(
      database.db,
      input,
      "redelivery",
      options,
    );
    const snapshots = await database.db.select().from(penpotSnapshots);
    expect(snapshots).toHaveLength(1);
    const saved = snapshots[0]!;
    expect(saved).toMatchObject({
      checksum: snapshot.checksum,
      externalSnapshotId: null,
      objects: snapshot.objects,
    });
    expect(saved).not.toHaveProperty("document");
    const stored = documents.get(saved.documentKey)!;
    expect(JSON.parse(stored)).toEqual(snapshot.document);
    expect(createHash("sha256").update(stored).digest("hex")).toBe(
      saved.documentChecksum,
    );
    expect((await database.db.select().from(penpotSources))[0]).toMatchObject({
      name: "Checkout",
      errorCode: null,
      currentSnapshotId: saved.id,
      generation: 1,
      synchronizedGeneration: 1,
      status: "current",
    });
    expect(provider.readFile).toHaveBeenCalledTimes(1);
    expect(
      await database.db
        .select()
        .from(auditEvents)
        .where(eq(auditEvents.action, "penpot.synchronized")),
    ).toHaveLength(1);
  });

  test("polling redrives queued and expired-lease work without making backlog jobs obsolete", async () => {
    for (let poll = 0; poll < 2; poll++) {
      await database.db
        .update(penpotSources)
        .set({ nextPollAt: new Date(0) })
        .where(eq(penpotSources.id, sourceId));
      await reconcilePenpotSources(database.db);
    }
    const queued = await database.db.select().from(jobOutbox);
    expect(queued).toHaveLength(2);
    expect(queued.map((item) => item.payload.generation)).toEqual([1, 1]);
    // A process died after claiming work, before it could commit or clear its lease.
    await database.db
      .update(penpotSources)
      .set({
        leaseId: crypto.randomUUID(),
        leaseExpiresAt: new Date(0),
        attempts: 1,
        nextPollAt: new Date(0),
      })
      .where(eq(penpotSources.id, sourceId));
    await reconcilePenpotSources(database.db);
    await processPenpotSynchronization(
      database.db,
      queued[0]!.payload as ReturnType<typeof job>,
      "oldest-backlog-job",
      options,
    );
    await processPenpotSynchronization(
      database.db,
      queued[1]!.payload as ReturnType<typeof job>,
      "backlog-duplicate",
      options,
    );
    expect((await database.db.select().from(penpotSources))[0]).toMatchObject({
      generation: 1,
      synchronizedGeneration: 1,
      status: "current",
      attempts: 2,
      leaseId: null,
      leaseExpiresAt: null,
    });
    expect(provider.readFile).toHaveBeenCalledTimes(1);
  });

  test("a recovered lease fences late completion even within the same source generation", async () => {
    provider.readFile = vi.fn(async () => {
      const old = snapshot;
      await database.db
        .update(penpotSources)
        .set({ leaseExpiresAt: new Date(0), nextPollAt: new Date(0) })
        .where(eq(penpotSources.id, sourceId));
      await reconcilePenpotSources(database.db);
      snapshot = {
        ...snapshot,
        revision: 5,
        checksum: "c".repeat(64),
        name: "Recovered",
      };
      provider.readFile = vi.fn(async () => snapshot);
      await processPenpotSynchronization(
        database.db,
        job(),
        "recovered-lease",
        options,
      );
      return old;
    });
    await processPenpotSynchronization(
      database.db,
      job(),
      "expired-reader",
      options,
    );
    expect((await database.db.select().from(penpotSources))[0]).toMatchObject({
      generation: 1,
      status: "current",
      name: "Recovered",
      leaseId: null,
    });
    expect(await database.db.select().from(penpotSnapshots)).toHaveLength(1);
    expect(
      await database.db
        .select()
        .from(auditEvents)
        .where(eq(auditEvents.action, "penpot.synchronized")),
    ).toHaveLength(1);
  });

  test("a provider response cannot move the current source backwards to an older revision", async () => {
    await processPenpotSynchronization(database.db, job(), "initial", options);
    const initial = (await database.db.select().from(penpotSources))[0]!;
    snapshot = { ...snapshot, revision: 3, checksum: "d".repeat(64) };
    await database.db
      .update(penpotSources)
      .set({ generation: 2, attempts: 0, status: "stale" })
      .where(eq(penpotSources.id, sourceId));
    await processPenpotSynchronization(
      database.db,
      job(2),
      "old-response",
      options,
    );
    expect((await database.db.select().from(penpotSources))[0]).toMatchObject({
      status: "failed",
      errorCode: "penpot_revision_conflict",
      currentSnapshotId: initial.currentSnapshotId,
    });
    expect(await database.db.select().from(penpotSnapshots)).toHaveLength(1);
  });

  test("credential and account rotation on the same instance reuses current and historical snapshot IDs", async () => {
    const historicalId = "33333333-3333-4333-8333-333333333333";
    provider.listSnapshots = vi.fn(async () => [
      { id: historicalId, label: "Before checkout", revision: 2 },
    ]);
    provider.readSnapshot = vi.fn(async () => ({
      ...snapshot,
      revision: 2,
      version: 0,
      checksum: "b".repeat(64),
    }));
    await processPenpotSynchronization(database.db, job(), "initial", options);
    const ids = (await database.db.select().from(penpotSnapshots))
      .map((item) => item.id)
      .sort();
    const currentId = (await database.db.select().from(penpotSources))[0]!
      .currentSnapshotId;
    await database.db
      .update(penpotConnections)
      .set({ generation: 2, accountId: "44444444-4444-4444-8444-444444444444" })
      .where(eq(penpotConnections.id, connectionId));
    await database.db
      .update(penpotSources)
      .set({ generation: 2, attempts: 0, status: "stale" })
      .where(eq(penpotSources.id, sourceId));
    await processPenpotSynchronization(
      database.db,
      { ...job(2), connectionGeneration: 2 },
      "rotated",
      options,
    );
    expect(
      (await database.db.select().from(penpotSnapshots))
        .map((item) => item.id)
        .sort(),
    ).toEqual(ids);
    expect((await database.db.select().from(penpotSources))[0]).toMatchObject({
      status: "current",
      currentSnapshotId: currentId,
    });
    expect(provider.readSnapshot).toHaveBeenCalledTimes(1);
  });

  test.each(["checksum", "older revision"])(
    "credential rotation does not bypass a retained %s guard",
    async (conflict) => {
      await processPenpotSynchronization(
        database.db,
        job(),
        "initial",
        options,
      );
      const currentId = (await database.db.select().from(penpotSources))[0]!
        .currentSnapshotId;
      await database.db
        .update(penpotConnections)
        .set({ generation: 2 })
        .where(eq(penpotConnections.id, connectionId));
      await database.db
        .update(penpotSources)
        .set({ generation: 2, attempts: 0, status: "stale" })
        .where(eq(penpotSources.id, sourceId));
      snapshot = {
        ...snapshot,
        checksum: "c".repeat(64),
        revision: conflict === "checksum" ? 4 : 3,
      };
      await processPenpotSynchronization(
        database.db,
        { ...job(2), connectionGeneration: 2 },
        "rotated-conflict",
        options,
      );
      expect((await database.db.select().from(penpotSources))[0]).toMatchObject(
        {
          status: "failed",
          errorCode: "penpot_revision_conflict",
          currentSnapshotId: currentId,
        },
      );
      expect(await database.db.select().from(penpotSnapshots)).toHaveLength(1);
    },
  );

  test("instance replacement retains old evidence but starts an independent revision history", async () => {
    await processPenpotSynchronization(
      database.db,
      job(),
      "first-instance",
      options,
    );
    const oldId = (await database.db.select().from(penpotSources))[0]!
      .currentSnapshotId;
    await database.db
      .update(penpotConnections)
      .set({
        baseUrl: "https://replacement.test",
        generation: 2,
        sourceGeneration: 2,
      })
      .where(eq(penpotConnections.id, connectionId));
    await database.db
      .update(penpotSources)
      .set({ generation: 2, attempts: 0, status: "stale" })
      .where(eq(penpotSources.id, sourceId));
    snapshot = {
      ...snapshot,
      revision: 1,
      checksum: "c".repeat(64),
      sourceUrl: "https://replacement.test/#/workspace",
    };
    await processPenpotSynchronization(
      database.db,
      { ...job(2), connectionGeneration: 2 },
      "replacement-instance",
      options,
    );
    const current = (await database.db.select().from(penpotSources))[0]!;
    expect(current.status).toBe("current");
    expect(current.currentSnapshotId).not.toBe(oldId);
    expect(await database.db.select().from(penpotSnapshots)).toHaveLength(2);
    expect(
      (
        await database.db
          .select()
          .from(penpotSnapshots)
          .where(eq(penpotSnapshots.id, oldId!))
      )[0],
    ).toMatchObject({ sourceGeneration: 1, checksum: "a".repeat(64) });
    await database.db
      .update(penpotSources)
      .set({ generation: 3, attempts: 0 })
      .where(eq(penpotSources.id, sourceId));
    snapshot = { ...snapshot, revision: 0 };
    await processPenpotSynchronization(
      database.db,
      { ...job(3), connectionGeneration: 2 },
      "replacement-regression",
      options,
    );
    expect((await database.db.select().from(penpotSources))[0]).toMatchObject({
      status: "failed",
      errorCode: "penpot_revision_conflict",
      currentSnapshotId: current.currentSnapshotId,
    });
  });

  test("a changed historical listing revision fails without downloading or overwriting retained history", async () => {
    const historicalId = "33333333-3333-4333-8333-333333333333";
    provider.listSnapshots = vi.fn(async () => [
      { id: historicalId, label: "Retained", revision: 2 },
    ]);
    provider.readSnapshot = vi.fn(async () => ({
      ...snapshot,
      revision: 2,
      version: 0,
      checksum: "b".repeat(64),
    }));
    await processPenpotSynchronization(database.db, job(), "initial", options);
    await database.db
      .update(penpotSources)
      .set({ generation: 2, attempts: 0 })
      .where(eq(penpotSources.id, sourceId));
    provider.listSnapshots = vi.fn(async () => [
      { id: historicalId, label: "Changed", revision: 3 },
    ]);
    await processPenpotSynchronization(
      database.db,
      job(2),
      "changed-listing",
      options,
    );
    expect(provider.readSnapshot).toHaveBeenCalledTimes(1);
    expect((await database.db.select().from(penpotSources))[0]).toMatchObject({
      status: "failed",
      errorCode: "penpot_revision_conflict",
    });
    expect(await database.db.select().from(penpotSnapshots)).toHaveLength(2);
  });

  test("retry failures are bounded and sanitized while previously imported evidence remains readable", async () => {
    await processPenpotSynchronization(database.db, job(), "initial", options);
    const initial = (await database.db.select().from(penpotSources))[0]!;
    await database.db
      .update(penpotSources)
      .set({ generation: 2, attempts: 0 })
      .where(eq(penpotSources.id, sourceId));
    provider.readFile = vi.fn(async () => {
      throw new Error("Authorization: Token secret provider body");
    });
    const retry = job(2);
    await expect(
      processPenpotSynchronization(database.db, retry, "retry-1", options),
    ).rejects.toThrow(/^penpot_unavailable$/);
    await expect(
      processPenpotSynchronization(database.db, retry, "retry-2", options),
    ).rejects.toThrow(/^penpot_unavailable$/);
    await processPenpotSynchronization(database.db, retry, "retry-3", options);
    await processPenpotSynchronization(
      database.db,
      retry,
      "duplicate-exhausted",
      options,
    );
    expect(provider.readFile).toHaveBeenCalledTimes(3);
    expect((await database.db.select().from(penpotSources))[0]).toMatchObject({
      status: "failed",
      attempts: 3,
      currentSnapshotId: initial.currentSnapshotId,
      errorCode: "penpot_unavailable",
    });
    expect(await database.db.select().from(penpotSnapshots)).toHaveLength(1);
    expect(
      JSON.stringify(await database.db.select().from(auditEvents)),
    ).not.toContain("Token secret");
  });

  test.each(["credentials", "invalidation"])(
    "late success and failure cannot undo a newer %s generation",
    async (change) => {
      provider.readFile = vi.fn(async () => {
        if (change === "credentials")
          await database.db
            .update(penpotConnections)
            .set({ generation: 2 })
            .where(eq(penpotConnections.id, connectionId));
        else
          await database.db
            .update(penpotSources)
            .set({ generation: 2 })
            .where(eq(penpotSources.id, sourceId));
        return snapshot;
      });
      await processPenpotSynchronization(
        database.db,
        job(),
        "late-success",
        options,
      );
      expect(await database.db.select().from(penpotSnapshots)).toHaveLength(0);
      expect((await database.db.select().from(penpotSources))[0]!.status).toBe(
        "stale",
      );
      await database.db
        .update(penpotConnections)
        .set({ generation: 1 })
        .where(eq(penpotConnections.id, connectionId));
      await database.db
        .update(penpotSources)
        .set({ generation: 1, attempts: 0 })
        .where(eq(penpotSources.id, sourceId));
      provider.readFile = vi.fn(async () => {
        if (change === "credentials")
          await database.db
            .update(penpotConnections)
            .set({ generation: 2 })
            .where(eq(penpotConnections.id, connectionId));
        else
          await database.db
            .update(penpotSources)
            .set({ generation: 2 })
            .where(eq(penpotSources.id, sourceId));
        throw new Error("secret old request failed");
      });
      await processPenpotSynchronization(
        database.db,
        job(),
        "late-failure",
        options,
      );
      expect((await database.db.select().from(penpotSources))[0]).toMatchObject(
        { status: "stale", errorCode: null },
      );
      expect(await database.db.select().from(auditEvents)).toHaveLength(0);
    },
  );

  test("a failed audit rolls back snapshot publication and the same durable job can recover", async () => {
    await database.db.execute(
      sql`create or replace function fail_penpot_success_audit() returns trigger language plpgsql as $$ begin if NEW.action = 'penpot.synchronized' then raise exception 'injected audit failure'; end if; return NEW; end $$`,
    );
    await database.db.execute(
      sql`create trigger fail_penpot_success_audit before insert on audit_events for each row execute function fail_penpot_success_audit()`,
    );
    const input = job();
    try {
      await expect(
        processPenpotSynchronization(
          database.db,
          input,
          "rolled-back",
          options,
        ),
      ).rejects.toThrow("penpot_unavailable");
      expect(await database.db.select().from(penpotSnapshots)).toHaveLength(0);
      expect(
        (await database.db.select().from(penpotSources))[0]!.currentSnapshotId,
      ).toBeNull();
    } finally {
      await database.db.execute(
        sql`drop trigger fail_penpot_success_audit on audit_events`,
      );
      await database.db.execute(sql`drop function fail_penpot_success_audit()`);
    }
    await processPenpotSynchronization(
      database.db,
      input,
      "recovered",
      options,
    );
    expect(await database.db.select().from(penpotSnapshots)).toHaveLength(1);
    expect((await database.db.select().from(penpotSources))[0]!.status).toBe(
      "current",
    );
  });

  test("object storage failure never publishes a dangling document reference", async () => {
    options.storage.put = vi.fn(async () => {
      throw new Error("Internal storage details must not escape");
    });
    await expect(
      processPenpotSynchronization(
        database.db,
        job(),
        "storage-failure",
        options,
      ),
    ).rejects.toThrow(/^penpot_storage_unavailable$/);
    expect(await database.db.select().from(penpotSnapshots)).toHaveLength(0);
    expect((await database.db.select().from(penpotSources))[0]).toMatchObject({
      status: "unavailable",
      errorCode: "penpot_storage_unavailable",
      currentSnapshotId: null,
    });
  });

  test("renaming a file retains a new full revision identity without erasing the old name", async () => {
    await processPenpotSynchronization(database.db, job(), "initial", options);
    snapshot = {
      ...snapshot,
      name: "Checkout renamed",
      checksum: "d".repeat(64),
    };
    await database.db
      .update(penpotSources)
      .set({ generation: 2, attempts: 0, status: "stale" })
      .where(eq(penpotSources.id, sourceId));
    await processPenpotSynchronization(database.db, job(2), "rename", options);
    expect(await database.db.select().from(penpotSnapshots)).toHaveLength(2);
    expect((await database.db.select().from(penpotSources))[0]).toMatchObject({
      name: "Checkout renamed",
      status: "current",
    });
  });

  test("real worker boot and restart reconcile overdue sources through pg-boss and the outbox", async () => {
    await database.db
      .update(penpotSources)
      .set({ nextPollAt: new Date(0) })
      .where(eq(penpotSources.id, sourceId));
    const bootOptions = {
      encryptionKey,
      resolver: async () => {
        throw new Error("unused");
      },
      penpot: options,
    };
    let stop = await startWorker(url!, 0, bootOptions);
    try {
      await vi.waitFor(
        async () => {
          expect(
            (await database.db.select().from(penpotSources))[0]!.status,
          ).toBe("current");
        },
        { timeout: 10_000, interval: 100 },
      );
      await stop();
      await database.db
        .update(penpotSources)
        .set({ nextPollAt: new Date(0) })
        .where(eq(penpotSources.id, sourceId));
      stop = await startWorker(url!, 0, bootOptions);
      await vi.waitFor(
        async () => {
          expect(
            (await database.db.select().from(penpotSources))[0],
          ).toMatchObject({
            status: "current",
            generation: 2,
            synchronizedGeneration: 2,
          });
        },
        { timeout: 10_000, interval: 100 },
      );
      expect(await database.db.select().from(penpotSnapshots)).toHaveLength(1);
    } finally {
      await stop();
    }
  }, 30_000);
});
