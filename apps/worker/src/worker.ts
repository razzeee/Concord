import { PgBoss } from "pg-boss";
import { and, asc, eq, isNull } from "drizzle-orm";
import { createDatabase, jobOutbox, sessionEvents } from "@concord/database";

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("DATABASE_URL is required");
const boss = new PgBoss(databaseUrl);
const { db, pool } = createDatabase(databaseUrl);

await boss.start();
await boss.createQueue("workspace-created");
await boss.work<{ workspaceId: string }>("workspace-created", async (jobs) => {
  const job = jobs[0];
  if (!job) return;
  await db.insert(sessionEvents).values({ workspaceId: job.data.workspaceId, type: "workspace.ready", operationKey: job.id, payload: { jobId: job.id } }).onConflictDoNothing({ target: sessionEvents.operationKey });
});

async function dispatchOutbox() {
  const pending = await db.select().from(jobOutbox).where(isNull(jobOutbox.dispatchedAt)).orderBy(asc(jobOutbox.createdAt)).limit(20);
  for (const item of pending) {
    await boss.send(item.queue, item.payload, { singletonKey: item.id });
    await db.update(jobOutbox).set({ dispatchedAt: new Date() }).where(and(eq(jobOutbox.id, item.id), isNull(jobOutbox.dispatchedAt)));
  }
}
await dispatchOutbox();
const outboxInterval = setInterval(() => void dispatchOutbox(), 1000);

async function shutdown() {
  clearInterval(outboxInterval);
  await boss.stop({ graceful: true });
  await pool.end();
}
process.on("SIGTERM", () => void shutdown());
process.on("SIGINT", () => void shutdown());
