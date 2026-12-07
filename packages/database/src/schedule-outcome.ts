import { eq } from "drizzle-orm";
import type { ScheduleRunOutcome } from "@concord/contracts";
import type { createDatabase } from "./index.js";
import { workspaceSchedules } from "./schema.js";

type Db = ReturnType<typeof createDatabase>["db"];

export async function applyScheduleRunOutcome(
  tx: Parameters<Parameters<Db["transaction"]>[0]>[0],
  scheduleId: string,
  outcome: ScheduleRunOutcome,
  now: Date,
) {
  const [schedule] = await tx
    .select()
    .from(workspaceSchedules)
    .where(eq(workspaceSchedules.id, scheduleId))
    .for("update")
    .limit(1);
  if (!schedule) return;

  const changes: Partial<typeof workspaceSchedules.$inferInsert> = {};
  if (outcome === "failed") {
    changes.consecutiveFailures = schedule.consecutiveFailures + 1;
    if (
      schedule.status === "active" &&
      schedule.triggerKind === "recurring" &&
      changes.consecutiveFailures >= 3
    ) {
      changes.status = "paused";
      changes.pauseReason = "Auto-paused after 3 consecutive failures";
      changes.nextRunAt = null;
    }
  } else if (outcome === "completed") {
    changes.consecutiveFailures = 0;
  }

  if (schedule.status === "active" && schedule.triggerKind === "once") {
    changes.status = "completed";
    changes.nextRunAt = null;
  } else if (outcome === "cancelled") {
    return;
  }

  await tx
    .update(workspaceSchedules)
    .set({ ...changes, updatedAt: now })
    .where(eq(workspaceSchedules.id, scheduleId));
}
