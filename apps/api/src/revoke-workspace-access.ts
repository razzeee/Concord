import {
  type createDatabase,
  interactiveThreads,
  workspaceScheduleRuns,
  workbenchWatches,
} from "@concord/database";
import { ACTIVE_SCHEDULE_RUN_STATUSES } from "@concord/contracts";
import { and, eq, inArray, isNull, isNotNull, sql } from "drizzle-orm";
import { recordAudit } from "@concord/audit";
import { cancelPendingCommands } from "@concord/commands";
import { requestCommandCancellation } from "@concord/commands/execution";
import { accessChanged } from "./workbench-followups.js";

type Transaction = Parameters<
  Parameters<ReturnType<typeof createDatabase>["db"]["transaction"]>[0]
>[0];

export async function revokeWorkspaceAccess(
  tx: Transaction,
  ...[workspaceId, userId, actorId, suspension]:
    [string | null, string, string] | [string, null, string, "suspension"?]
) {
  const member = userId === null ? sql`true` : sql`user_id=${userId}`;
  const scope =
    workspaceId === null ? sql`true` : sql`workspace_id=${workspaceId}`;
  if (workspaceId !== null)
    await tx.execute(sql`
      delete from workspace_invitations
      where workspace_id=${workspaceId} and ${userId === null ? sql`true` : sql`invited_by=${userId}`}`);
  if (userId !== null)
    await tx.execute(sql`
    delete from personal_git_accounts where ${scope} and user_id=${userId}`);
  const runnerAccess = sql`(${member} or runner_id in (select id from personal_runners where owner_id=${userId}))`;
  await tx.execute(sql`
    delete from personal_runner_grants where ${scope} and ${runnerAccess}`);
  await tx.execute(sql`
    update personal_runner_preferences set thread_id=null,expires_at=null
    where ${scope} and ${runnerAccess}`);
  await tx.execute(sql`
    update workspace_access_tokens set revoked_at=now(), revoked_by_user_id=${actorId}
    where ${scope} and ${member} and revoked_at is null`);
  await tx.execute(sql`
    update mcp_tokens set revoked_at=now()
    where ${scope} and ${member} and revoked_at is null`);
  await tx.execute(sql`
    update workbench_command_grants set revoked_at=now(), revoked_by_user_id=${actorId}
    where ${scope} and ${userId === null ? sql`true` : sql`granted_by_user_id=${userId}`} and revoked_at is null`);
  const stopped = await tx
    .update(workbenchWatches)
    .set({ outcome: accessChanged, nextCheckAt: null })
    .where(
      and(
        userId === null ? undefined : eq(workbenchWatches.actorId, userId),
        isNull(workbenchWatches.deliveredAt),
        isNotNull(workbenchWatches.nextCheckAt),
        workspaceId === null
          ? undefined
          : inArray(
              workbenchWatches.threadId,
              tx
                .select({ id: interactiveThreads.id })
                .from(interactiveThreads)
                .where(eq(interactiveThreads.workspaceId, workspaceId)),
            ),
      ),
    )
    .returning({
      id: workbenchWatches.id,
      workspaceId: sql<string>`(select workspace_id from interactive_threads where id=workbench_watches.thread_id)`,
    });
  for (const { id, workspaceId } of stopped) {
    await recordAudit(tx, {
      workspaceId,
      actorId: userId ?? actorId,
      action: "workbench.notification",
      targetType: "workbench_watch",
      targetId: id,
      requestId: `watch:${id}`,
      outcome: "denied",
    });
  }
  await tx.execute(sql`
    update workspace_schedules set status='paused', pause_reason='Workspace access changed',
      next_run_at=null, updated_at=now()
    where ${scope} and ${userId === null ? sql`true` : sql`created_by_user_id=${userId}`} and status='active'`);
  if (userId === null)
    await tx
      .update(workspaceScheduleRuns)
      .set({
        status: "cancelled",
        statusReason: suspension ? "Workspace suspended" : "Workspace deleted",
        finishedAt: sql`now()`,
        updatedAt: sql`now()`,
      })
      .where(
        and(
          eq(workspaceScheduleRuns.workspaceId, workspaceId),
          inArray(
            workspaceScheduleRuns.status,
            suspension ? [...ACTIVE_SCHEDULE_RUN_STATUSES] : ["queued"],
          ),
        ),
      );
  if (workspaceId === null) {
    await tx.execute(sql`
      update workspace_schedule_runs r set status='cancelled', status_reason='Workspace access changed',
        finished_at=now(), updated_at=now()
      from workspace_schedules s
      where r.schedule_id=s.id and r.status='queued' and (
        s.created_by_user_id=${userId} or r.triggered_by_user_id=${userId}
        or (r.trigger_source='scheduled' and s.updated_by_user_id=${userId})
      )`);
  }
  await tx.execute(sql`
    update workspace_imports set cancel_requested_at=now()
    where ${scope} and ${userId === null ? sql`true` : sql`created_by_user_id=${userId}`}
      and status in ('queued','running') and cancel_requested_at is null`);
  const cancelled = await tx.execute<{
    id: string;
    workspace_id: string;
  }>(sql`
    with stopped as (
      update analysis_sessions set cancellation_requested_at=now(),
        cancellation_requested_by_user_id=${actorId}, cancellation_reason='Workspace access changed',
        status=case when status='running' then status else 'cancelled' end,
        completed_at=case when status='running' then null else now() end, updated_at=now()
      where ${scope} and ${userId === null ? sql`true` : sql`requested_by_user_id=${userId}`}
        and status in ('queued','running','waiting_for_approval') and cancellation_requested_at is null
      returning id,workspace_id,status,attempt_count
    ), attempts as (
      update analysis_session_attempts a set status='cancelled', completed_at=now(), updated_at=now()
      from stopped s where a.analysis_session_id=s.id and a.attempt_number=s.attempt_count and s.status='cancelled'
    )
    select id,workspace_id from stopped where status='cancelled'`);
  if (workspaceId === null || userId === null) {
    const running = await tx.execute<{ id: string; workspace_id: string }>(sql`
      select analysis_session_id as id,workspace_id from command_executions
      where ${scope} and state='running' and cancellation_operation_id is null
        and ${userId === null ? sql`true` : sql`analysis_session_id in (select id from analysis_sessions where requested_by_user_id=${userId})`}`);
    for (const session of running.rows)
      await requestCommandCancellation(
        tx,
        session.workspace_id,
        session.id,
        actorId,
      );
    for (const session of cancelled.rows)
      await cancelPendingCommands(
        tx,
        session.workspace_id,
        session.id,
        actorId,
        `suspension:${session.id}`,
        new Date(),
      );
  }
}
