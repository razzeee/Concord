import {
  type createDatabase,
  interactiveThreads,
  workbenchWatches,
} from "@concord/database";
import { and, eq, inArray, isNull, isNotNull, sql } from "drizzle-orm";
import { recordAudit } from "@concord/audit";
import { accessChanged } from "./workbench-followups.js";

type Transaction = Parameters<
  Parameters<ReturnType<typeof createDatabase>["db"]["transaction"]>[0]
>[0];

export async function revokeWorkspaceAccess(
  tx: Transaction,
  workspaceId: string,
  userId: string,
  actorId: string,
) {
  await tx.execute(sql`
    delete from workspace_invitations
    where workspace_id=${workspaceId} and invited_by=${userId}`);
  await tx.execute(sql`
    delete from personal_git_accounts where workspace_id=${workspaceId} and user_id=${userId}`);
  await tx.execute(sql`
    update workspace_access_tokens set revoked_at=now(), revoked_by_user_id=${actorId}
    where workspace_id=${workspaceId} and user_id=${userId} and revoked_at is null`);
  await tx.execute(sql`
    update mcp_tokens set revoked_at=now()
    where workspace_id=${workspaceId} and user_id=${userId} and revoked_at is null`);
  await tx.execute(sql`
    update workbench_command_grants set revoked_at=now(), revoked_by_user_id=${actorId}
    where workspace_id=${workspaceId} and granted_by_user_id=${userId} and revoked_at is null`);
  const stopped = await tx
    .update(workbenchWatches)
    .set({ outcome: accessChanged, nextCheckAt: null })
    .where(
      and(
        eq(workbenchWatches.actorId, userId),
        isNull(workbenchWatches.deliveredAt),
        isNotNull(workbenchWatches.nextCheckAt),
        inArray(
          workbenchWatches.threadId,
          tx
            .select({ id: interactiveThreads.id })
            .from(interactiveThreads)
            .where(eq(interactiveThreads.workspaceId, workspaceId)),
        ),
      ),
    )
    .returning({ id: workbenchWatches.id });
  for (const { id } of stopped) {
    await recordAudit(tx, {
      workspaceId,
      actorId: userId,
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
    where workspace_id=${workspaceId} and created_by_user_id=${userId} and status='active'`);
  await tx.execute(sql`
    update workspace_imports set cancel_requested_at=now()
    where workspace_id=${workspaceId} and created_by_user_id=${userId}
      and status in ('queued','running') and cancel_requested_at is null`);
  await tx.execute(sql`
    with stopped as (
      update analysis_sessions set cancellation_requested_at=now(),
        cancellation_requested_by_user_id=${actorId}, cancellation_reason='Workspace access changed',
        status=case when status='running' then status else 'cancelled' end,
        completed_at=case when status='running' then null else now() end, updated_at=now()
      where workspace_id=${workspaceId} and requested_by_user_id=${userId}
        and status in ('queued','running','waiting_for_approval') and cancellation_requested_at is null
      returning id,status,attempt_count
    )
    update analysis_session_attempts a set status='cancelled', completed_at=now(), updated_at=now()
    from stopped s where a.analysis_session_id=s.id and a.attempt_number=s.attempt_count and s.status='cancelled'`);
}
