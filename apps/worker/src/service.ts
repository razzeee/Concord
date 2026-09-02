import Fastify from "fastify";
import { PgBoss } from "pg-boss";
import { and, asc, eq, isNull, sql } from "drizzle-orm";
import { recordAudit } from "@concord/audit";
import { loadWorkspaceAccess } from "@concord/auth";
import { workspaceJobSchema, type WorkspaceJob } from "@concord/contracts";
import { createDatabase, jobOutbox, sessionEvents } from "@concord/database";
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

export async function startWorker(databaseUrl: string, port: number) {
  const boss = new PgBoss(databaseUrl);
  const { db, pool } = createDatabase(databaseUrl);
  await boss.start();
  await boss.createQueue("workspace-created");
  await boss.work<WorkspaceJob>("workspace-created", async (jobs) => {
    const job = jobs[0];
    if (job) await processWorkspaceCreated(db, job.data, job.id);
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
