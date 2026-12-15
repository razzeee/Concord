import crypto from "node:crypto";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import type { createDatabase } from "@concord/database";
import {
  applyScheduleRunOutcome,
  gitForgeConnections,
  repositoryConnections,
  workspaceAgentProfiles,
  workspaceScheduleRuns,
  workspaceSchedules,
  workspaces,
  workspaceAvailable,
} from "@concord/database";
import { ACTIVE_SCHEDULE_RUN_STATUSES } from "@concord/contracts";
import {
  computeNextRunTimes,
  evaluateDowntimeRecovery,
} from "@concord/agents/schedule-timing";

type Db = ReturnType<typeof createDatabase>["db"];

export interface SweepDueSchedulesOptions {
  now?: Date;
  dispatchRun: (runId: string) => Promise<void>;
}

export interface SweepDueSchedulesResult {
  claimed: number;
  dispatched: string[];
  skipped: number;
  missed: number;
  failed: number;
}

function nextFutureRecurringTick(
  cronExpression: string | null,
  timezone: string,
  now: Date,
): Date | null {
  if (!cronExpression) return null;
  const next = computeNextRunTimes(
    { triggerKind: "recurring", cronExpression, timezone },
    now,
    1,
  );
  return next[0] ?? null;
}

async function recordFailureAndMaybeAutoPause(
  tx: Parameters<Parameters<Db["transaction"]>[0]>[0],
  schedule: typeof workspaceSchedules.$inferSelect,
  scheduledFor: Date,
  reason: string,
  now: Date,
) {
  const runId = crypto.randomUUID();
  await tx.insert(workspaceScheduleRuns).values({
    id: runId,
    workspaceId: schedule.workspaceId,
    scheduleId: schedule.id,
    triggerSource: "scheduled",
    scheduledFor,
    status: "failed",
    statusReason: reason,
    startedAt: now,
    finishedAt: now,
    createdAt: now,
    updatedAt: now,
  });

  const nextFailures = schedule.consecutiveFailures + 1;
  const shouldAutoPause = nextFailures >= 3;
  const nextRunAt =
    schedule.triggerKind === "recurring" && !shouldAutoPause
      ? nextFutureRecurringTick(schedule.cronExpression, schedule.timezone, now)
      : null;

  await tx
    .update(workspaceSchedules)
    .set({
      consecutiveFailures: nextFailures,
      status:
        schedule.triggerKind === "once"
          ? "completed"
          : shouldAutoPause
            ? "paused"
            : "active",
      pauseReason: shouldAutoPause
        ? "Auto-paused after 3 consecutive failures"
        : schedule.pauseReason,
      nextRunAt,
      lastRunAt: now,
      updatedAt: now,
    })
    .where(eq(workspaceSchedules.id, schedule.id));
}

export async function sweepDueSchedules(
  db: Db,
  options: SweepDueSchedulesOptions,
): Promise<SweepDueSchedulesResult> {
  const now = options.now ?? new Date();
  const toDispatch = await db
    .select({
      runId: workspaceScheduleRuns.id,
    })
    .from(workspaceScheduleRuns)
    .where(eq(workspaceScheduleRuns.status, "queued"))
    .orderBy(workspaceScheduleRuns.createdAt)
    .limit(50);
  let claimed = 0;
  let skipped = 0;
  let missed = 0;
  let failed = 0;

  await db.transaction(async (tx) => {
    const lockedIdsResult = await tx.execute(sql`
      SELECT id FROM workspace_schedules
      WHERE status = 'active' AND next_run_at IS NOT NULL AND next_run_at <= ${now}
        AND trigger_kind IN ('once', 'recurring')
      ORDER BY next_run_at ASC
      LIMIT 50
      FOR UPDATE SKIP LOCKED
    `);

    const lockedIds = (lockedIdsResult.rows as Array<{ id: string }>).map(
      (r) => r.id,
    );
    if (lockedIds.length === 0) return;

    const schedules = await tx
      .select()
      .from(workspaceSchedules)
      .where(inArray(workspaceSchedules.id, lockedIds));

    claimed = schedules.length;

    for (const schedule of schedules) {
      const scheduledFor = schedule.nextRunAt ?? now;

      const [workspace] = await tx
        .select()
        .from(workspaces)
        .where(
          and(
            eq(workspaces.id, schedule.workspaceId),
            workspaceAvailable(workspaces.id),
          ),
        )
        .limit(1);
      if (!workspace || workspace.archivedAt !== null) {
        await recordFailureAndMaybeAutoPause(
          tx,
          schedule,
          scheduledFor,
          "Workspace is archived.",
          now,
        );
        failed += 1;
        continue;
      }

      const recovery =
        schedule.triggerKind === "once"
          ? evaluateDowntimeRecovery(
              {
                triggerKind: "once",
                runAt: schedule.runAt ?? scheduledFor,
                timezone: schedule.timezone,
                scheduledFor,
              },
              now,
            )
          : evaluateDowntimeRecovery(
              {
                triggerKind: "recurring",
                cronExpression: schedule.cronExpression ?? "",
                timezone: schedule.timezone,
                scheduledFor,
              },
              now,
            );

      if (
        recovery.action === "missed" ||
        recovery.action === "advance_only_missed_recurring"
      ) {
        await tx.insert(workspaceScheduleRuns).values({
          id: crypto.randomUUID(),
          workspaceId: schedule.workspaceId,
          scheduleId: schedule.id,
          triggerSource: "scheduled",
          scheduledFor,
          status: "missed",
          statusReason:
            recovery.action === "missed"
              ? recovery.reason
              : "Missed during downtime. The Schedule will resume at its next regular time.",
          finishedAt: now,
          createdAt: now,
          updatedAt: now,
        });
        await tx
          .update(workspaceSchedules)
          .set({
            status: recovery.action === "missed" ? "completed" : "active",
            nextRunAt: recovery.action === "missed" ? null : recovery.nextRunAt,
            updatedAt: now,
          })
          .where(eq(workspaceSchedules.id, schedule.id));
        missed += 1;
        continue;
      }

      const [activeRun] = await tx
        .select({ id: workspaceScheduleRuns.id })
        .from(workspaceScheduleRuns)
        .where(
          and(
            eq(workspaceScheduleRuns.scheduleId, schedule.id),
            inArray(workspaceScheduleRuns.status, ACTIVE_SCHEDULE_RUN_STATUSES),
          ),
        )
        .limit(1);

      if (activeRun) {
        await tx.insert(workspaceScheduleRuns).values({
          id: crypto.randomUUID(),
          workspaceId: schedule.workspaceId,
          scheduleId: schedule.id,
          triggerSource: "scheduled",
          scheduledFor,
          status: "skipped",
          statusReason:
            "Skipped because a previous run is still active or waiting for attention.",
          finishedAt: now,
          createdAt: now,
          updatedAt: now,
        });
        await tx
          .update(workspaceSchedules)
          .set({
            status: schedule.triggerKind === "once" ? "completed" : "active",
            nextRunAt:
              schedule.triggerKind === "once" ? null : recovery.nextRunAt,
            updatedAt: now,
          })
          .where(eq(workspaceSchedules.id, schedule.id));
        skipped += 1;
        continue;
      }

      if (!schedule.agentProfileId) {
        await recordFailureAndMaybeAutoPause(
          tx,
          schedule,
          scheduledFor,
          "Configured workspace bot profile was deleted.",
          now,
        );
        failed += 1;
        continue;
      }

      const [profile] = await tx
        .select()
        .from(workspaceAgentProfiles)
        .where(
          and(
            eq(workspaceAgentProfiles.id, schedule.agentProfileId),
            eq(workspaceAgentProfiles.workspaceId, schedule.workspaceId),
          ),
        )
        .limit(1);

      if (!profile || profile.scope !== "workspace_bot" || !profile.enabled) {
        const reason = !profile
          ? "Configured workspace bot profile was deleted."
          : profile.scope !== "workspace_bot"
            ? "Configured agent profile is not a shared workspace bot."
            : "Configured workspace bot profile is disabled.";
        await recordFailureAndMaybeAutoPause(
          tx,
          schedule,
          scheduledFor,
          reason,
          now,
        );
        failed += 1;
        continue;
      }

      const [repo] = await tx
        .select({
          id: repositoryConnections.id,
          gitForgeConnectionId: repositoryConnections.gitForgeConnectionId,
          fullName: repositoryConnections.fullName,
        })
        .from(repositoryConnections)
        .where(
          and(
            eq(repositoryConnections.workspaceId, schedule.workspaceId),
            eq(repositoryConnections.kind, "primary_application"),
            isNull(repositoryConnections.deletedAt),
          ),
        )
        .limit(1);

      let hasForgejo = false;
      if (repo?.gitForgeConnectionId && repo.fullName) {
        const [forgejo] = await tx
          .select({ id: gitForgeConnections.id })
          .from(gitForgeConnections)
          .where(
            and(
              eq(gitForgeConnections.id, repo.gitForgeConnectionId),
              eq(gitForgeConnections.workspaceId, schedule.workspaceId),
            ),
          )
          .limit(1);
        hasForgejo = Boolean(forgejo);
      }

      if (!hasForgejo) {
        await recordFailureAndMaybeAutoPause(
          tx,
          schedule,
          scheduledFor,
          "Primary application Git forge repository is not connected.",
          now,
        );
        failed += 1;
        continue;
      }

      const runId = crypto.randomUUID();
      await tx.insert(workspaceScheduleRuns).values({
        id: runId,
        workspaceId: schedule.workspaceId,
        scheduleId: schedule.id,
        triggerSource: "scheduled",
        scheduledFor,
        status: "queued",
        createdAt: now,
        updatedAt: now,
      });

      await tx
        .update(workspaceSchedules)
        .set({
          nextRunAt:
            schedule.triggerKind === "once" ? null : recovery.nextRunAt,
          lastRunAt: now,
          updatedAt: now,
        })
        .where(eq(workspaceSchedules.id, schedule.id));

      toDispatch.push({ runId });
    }
  });

  const dispatched: string[] = [];
  for (const item of toDispatch) {
    try {
      await options.dispatchRun(item.runId);
      dispatched.push(item.runId);
    } catch (error) {
      const reason =
        error instanceof Error
          ? error.message.slice(0, 500)
          : "Failed to dispatch scheduled run to API server.";
      await db.transaction(async (tx) => {
        const [run] = await tx
          .select()
          .from(workspaceScheduleRuns)
          .where(
            and(
              eq(workspaceScheduleRuns.id, item.runId),
              eq(workspaceScheduleRuns.status, "queued"),
            ),
          )
          .for("update")
          .limit(1);
        if (!run || run.threadId) return;

        await tx
          .update(workspaceScheduleRuns)
          .set({
            status: "failed",
            statusReason: reason,
            finishedAt: now,
            updatedAt: now,
          })
          .where(eq(workspaceScheduleRuns.id, run.id));

        if (run.triggerSource !== "webhook")
          await applyScheduleRunOutcome(tx, run.scheduleId, "failed", now);
      });
      failed += 1;
    }
  }

  return { claimed, dispatched, skipped, missed, failed };
}

export function createHttpScheduleRunDispatcher(
  apiBaseUrl: string,
  internalToken: string,
): (runId: string) => Promise<void> {
  const base = apiBaseUrl.replace(/\/+$/, "");
  return async (runId: string) => {
    const response = await fetch(
      `${base}/api/internal/schedules/runs/${runId}/execute`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${internalToken}`,
          "Content-Type": "application/json",
        },
        body: "{}",
      },
    );
    if (!response.ok) {
      const text = await response.text().catch(() => "");
      throw new Error(
        `API schedule dispatch failed (${response.status}): ${text.slice(0, 200)}`,
      );
    }
  };
}
