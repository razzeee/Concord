import { randomUUID } from "node:crypto";
import { recordAudit } from "@werkli/audit";
import type { changeFederationPauseSchema } from "@werkli/contracts";
import {
  type createDatabase,
  federationPauses as pauses,
  remoteReplies,
  remoteWorkspaceFollows,
  workspaceFollows,
  users,
} from "@werkli/database";
import { and, eq, isNull, or, sql } from "drizzle-orm";

type Database = ReturnType<typeof createDatabase>["db"];
type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];

export async function pauseStatus(tx: Transaction, workspaceId: string | null) {
  await tx.execute(
    sql`select pg_advisory_xact_lock_shared(hashtext('federation_pauses'))`,
  );
  const rows = await tx
    .select({
      workspaceId: pauses.workspaceId,
      version: pauses.version,
      paused: pauses.paused,
      name: users.name,
    })
    .from(pauses)
    .leftJoin(users, eq(users.id, pauses.changedBy))
    .where(
      or(
        isNull(pauses.workspaceId),
        workspaceId ? eq(pauses.workspaceId, workspaceId) : undefined,
      ),
    );
  const installation = rows.find((row) => !row.workspaceId);
  const local = rows.find((row) => row.workspaceId === workspaceId);
  const installationPaused = installation?.paused ?? false;
  return {
    paused: installationPaused || !!local?.paused,
    installationPaused,
    version: `${installation?.version ?? ""}:${local?.version ?? ""}`,
    changedBy: local?.name ?? null,
  };
}

export async function changePause(
  tx: Transaction,
  workspaceId: string | null,
  change: ReturnType<typeof changeFederationPauseSchema.parse>,
  actorId: string,
  requestId: string,
) {
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtext('federation_pauses'))`,
  );
  const current = await pauseStatus(tx, workspaceId);
  if (
    current.version !== change.previous ||
    current.paused === change.paused ||
    (workspaceId && current.installationPaused)
  )
    return false;
  const values = {
    paused: change.paused,
    changedBy: actorId,
    version: randomUUID(),
  };
  await tx
    .insert(pauses)
    .values({ ...values, workspaceId })
    .onConflictDoUpdate({ target: pauses.workspaceId, set: values });
  if (change.paused) {
    await tx.execute(sql`
      update story_reply_deliveries d set status = 'cancelled'
      from story_comments c where d.comment_id = c.id
        and d.status in ('pending','retrying')
        and (${workspaceId}::uuid is null or c.workspace_id = ${workspaceId})
    `);
    await tx.execute(sql`
      update story_deliveries d set status = 'skipped'
      from workspace_follows f where d.follow_id = f.id
        and d.status in ('pending','retrying')
        and (${workspaceId}::uuid is null or f.workspace_id = ${workspaceId})
    `);
    await tx
      .update(workspaceFollows)
      .set({ acceptanceCancelled: true })
      .where(
        and(
          eq(workspaceFollows.active, true),
          eq(workspaceFollows.accepted, false),
          workspaceId
            ? eq(workspaceFollows.workspaceId, workspaceId)
            : undefined,
        ),
      );
    if (!workspaceId) {
      await tx
        .update(remoteReplies)
        .set({ delivery: "failed" })
        .where(eq(remoteReplies.delivery, "queued"));
      await tx
        .update(remoteWorkspaceFollows)
        .set({ delivery: "failed", changedAt: new Date() })
        .where(
          and(
            eq(remoteWorkspaceFollows.delivery, "queued"),
            eq(remoteWorkspaceFollows.status, "pending"),
          ),
        );
    }
  }
  await recordAudit(tx, {
    workspaceId,
    actorId,
    requestId,
    outcome: "succeeded",
    action: change.paused ? "federation.paused" : "federation.resumed",
    targetType: "federation_pause",
    targetId: workspaceId ?? "installation",
    metadata: {},
  });
  return true;
}
