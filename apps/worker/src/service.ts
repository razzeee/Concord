import Fastify from "fastify";
import { PgBoss } from "pg-boss";
import { and, asc, eq, isNull } from "drizzle-orm";
import { recordAudit } from "@concord/audit";
import { createDatabase, jobOutbox, sessionEvents } from "@concord/database";

type Database = ReturnType<typeof createDatabase>["db"];
type WorkspaceCreatedJob = { workspaceId: string; operationId: string };
type JobSender = {
  send(name: string, data: object, options: { singletonKey: string }): Promise<string | null>;
};

export async function recordWorkspaceReady(db: Database, data: WorkspaceCreatedJob, jobId: string) {
  await db.transaction(async (tx) => {
    const inserted = await tx.insert(sessionEvents).values({
      workspaceId: data.workspaceId,
      type: "workspace.ready",
      operationKey: `workspace-created:${data.operationId}`,
      payload: { jobId, operationId: data.operationId },
    }).onConflictDoNothing({ target: sessionEvents.operationKey }).returning({ id: sessionEvents.id });
    if (inserted.length === 0) return;
    await recordAudit(tx, {
      workspaceId: data.workspaceId,
      action: "workspace.ready",
      targetType: "workspace",
      targetId: data.workspaceId,
      requestId: jobId,
      outcome: "succeeded",
      metadata: { operationId: data.operationId },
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
  await boss.work<WorkspaceCreatedJob>("workspace-created", async (jobs) => {
    const job = jobs[0];
    if (job) await recordWorkspaceReady(db, job.data, job.id);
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
