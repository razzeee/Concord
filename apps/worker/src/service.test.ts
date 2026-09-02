import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { eq, sql } from "drizzle-orm";
import { auditEvents, createDatabase, jobOutbox, migrateDatabase, sessionEvents, users, workspaceMemberships, workspaces } from "@concord/database";
import { dispatchOutbox, recordWorkspaceReady, startWorker } from "./service.js";

const databaseUrl = process.env.TEST_DATABASE_URL;
const integration = databaseUrl ? describe : describe.skip;

integration("workspace worker durability", () => {
  const database = createDatabase(databaseUrl ?? "postgres://unused:unused@127.0.0.1:1/unused");
  let workspaceId: string;

  beforeAll(() => migrateDatabase(databaseUrl!));
  beforeEach(async () => {
    await database.db.execute(sql`truncate table job_outbox, session_events, audit_events, workspace_memberships, workspaces, sessions, users restart identity cascade`);
    const [user] = await database.db.insert(users).values({ email: "worker@example.com", name: "Worker", passwordHash: "unused" }).returning();
    const [workspace] = await database.db.insert(workspaces).values({ name: "Worker", slug: "worker", capabilities: ["core"] }).returning();
    await database.db.insert(workspaceMemberships).values({ workspaceId: workspace!.id, userId: user!.id, role: "owner" });
    workspaceId = workspace!.id;
  });
  afterAll(() => database.pool.end());

  test("successful outbox dispatch is not sent twice", async () => {
    const operationId = crypto.randomUUID();
    await database.db.insert(jobOutbox).values({ id: operationId, queue: "workspace-created", payload: { workspaceId, operationId } });
    const sender = { send: vi.fn(async () => "job-id") };

    await dispatchOutbox(database.db, sender);
    await dispatchOutbox(database.db, sender);

    expect(sender.send).toHaveBeenCalledOnce();
    expect(sender.send).toHaveBeenCalledWith("workspace-created", { workspaceId, operationId }, { singletonKey: operationId });
    const [outbox] = await database.db.select().from(jobOutbox).where(eq(jobOutbox.id, operationId));
    expect(outbox?.dispatchedAt).toBeInstanceOf(Date);
  });

  test("job retries produce one visible result per outbox operation", async () => {
    const data = { workspaceId, operationId: crypto.randomUUID() };
    await recordWorkspaceReady(database.db, data, "first-job-id");
    await recordWorkspaceReady(database.db, data, "retry-job-id");

    const events = await database.db.select().from(sessionEvents).where(eq(sessionEvents.workspaceId, workspaceId));
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ type: "workspace.ready", operationKey: `workspace-created:${data.operationId}`, payload: { jobId: "first-job-id", operationId: data.operationId } });
    expect(await database.db.select().from(auditEvents).where(eq(auditEvents.workspaceId, workspaceId))).toMatchObject([{ action: "workspace.ready", outcome: "succeeded" }]);
  });

  test("a crash after send can redispatch without duplicating the visible result", async () => {
    const operationId = crypto.randomUUID();
    await database.db.insert(jobOutbox).values({ id: operationId, queue: "workspace-created", payload: { workspaceId, operationId } });
    const sentJobIds = ["first-job-id", "redispatched-job-id"];
    const sender = { send: vi.fn(async () => sentJobIds.shift() ?? null) };

    await dispatchOutbox(database.db, sender);
    await database.db.update(jobOutbox).set({ dispatchedAt: null }).where(eq(jobOutbox.id, operationId));
    await dispatchOutbox(database.db, sender);
    await recordWorkspaceReady(database.db, { workspaceId, operationId }, "first-job-id");
    await recordWorkspaceReady(database.db, { workspaceId, operationId }, "redispatched-job-id");

    expect(sender.send).toHaveBeenCalledTimes(2);
    expect(await database.db.select().from(sessionEvents).where(eq(sessionEvents.operationKey, `workspace-created:${operationId}`))).toHaveLength(1);
    expect(await database.db.select().from(auditEvents).where(eq(auditEvents.workspaceId, workspaceId))).toHaveLength(1);
  });

  test("pg-boss dispatches an outbox operation to one visible result", async () => {
    const operationId = crypto.randomUUID();
    await database.db.insert(jobOutbox).values({ id: operationId, queue: "workspace-created", payload: { workspaceId, operationId } });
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
});
