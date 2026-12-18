import { recordAudit } from "@concord/audit";
import { sharedDisplayNameSchema } from "@concord/contracts";
import {
  type createDatabase,
  personalRunnerGrants as grants,
  personalRunnerPreferences as preferences,
  personalRunners as runners,
  users,
  organizations,
  workspaceOwners,
  workspaceMemberships,
} from "@concord/database";
import { and, eq, isNull, or, sql, gt } from "drizzle-orm";
import { authentic } from "./personal-runners.js";
import {
  capacityBlock,
  requireCapacity,
  reserve,
  release,
} from "./runner-capacity.js";
import type {
  finishRunnerWorktreeSchema,
  claimRunnerWorktreeSchema,
  personalRunnerGrantSchema,
  personalRunnerPreferenceSchema,
} from "@concord/contracts";
import type { z } from "zod";

type Database = ReturnType<typeof createDatabase>["db"];
type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];

function eligible(
  db: Database | Transaction,
  workspaceId: string,
  actorId: string,
) {
  return db
    .selectDistinct({
      id: runners.id,
      name: runners.name,
      owner: sql<string>`coalesce(${organizations.name},${users.name})`,
      worktree: runners.worktree,
      model: runners.model,
      settings: runners.settings,
      reservations: runners.reservations,
      connectionId: runners.connectionId,
      organizationId: runners.organizationId,
      online: sql<boolean>`${runners.connectionId} is not null and ${runners.expiresAt} > clock_timestamp()`,
    })
    .from(grants)
    .innerJoin(runners, eq(grants.runnerId, runners.id))
    .leftJoin(users, eq(users.id, runners.ownerId))
    .leftJoin(organizations, eq(organizations.id, runners.organizationId))
    .leftJoin(
      workspaceOwners,
      eq(workspaceOwners.workspaceId, grants.workspaceId),
    )
    .where(
      and(
        eq(grants.workspaceId, workspaceId),
        or(
          eq(runners.ownerId, users.id),
          eq(runners.organizationId, workspaceOwners.organizationId),
        ),
        or(isNull(grants.userId), eq(grants.userId, actorId)),
        isNull(users.deactivatedAt),
        isNull(runners.revokedAt),
      ),
    )
    .orderBy(runners.name, runners.id);
}

export async function runnerChoices(
  db: Database,
  workspaceId: string,
  actorId: string,
) {
  const owned = await db
    .select({
      id: grants.id,
      runnerId: grants.runnerId,
      memberName: users.name,
    })
    .from(grants)
    .innerJoin(runners, eq(runners.id, grants.runnerId))
    .leftJoin(users, eq(users.id, grants.userId))
    .where(
      and(
        eq(grants.workspaceId, workspaceId),
        eq(runners.ownerId, actorId),
        isNull(runners.revokedAt),
      ),
    )
    .orderBy(users.name, grants.id);
  const choices = await eligible(db, workspaceId, actorId);
  const available = choices.map(
    ({ id, name, owner, worktree, online, organizationId }) => ({
      id,
      name,
      owner: organizationId ? owner : sharedDisplayNameSchema.parse(owner),
      worktree,
      online,
    }),
  );
  const preferred = await preferredRunner(db, workspaceId, actorId);
  const selected = choices.find((r) => r.id === preferred);
  const blocked = !preferred
    ? null
    : !selected
      ? "access"
      : !selected.online
        ? "offline"
        : !selected.worktree
          ? "capability"
          : capacityBlock(selected, "worktree");
  return { grants: owned, available, preferred, blocked };
}

export async function preferredRunner(
  db: Database,
  workspaceId: string,
  actorId: string,
) {
  const [saved] = await db
    .select({ runnerId: preferences.runnerId })
    .from(preferences)
    .where(
      and(
        eq(preferences.workspaceId, workspaceId),
        eq(preferences.userId, actorId),
      ),
    );
  return saved?.runnerId ?? null;
}

export async function runnerConnection(
  db: Database,
  workspaceId: string,
  actorId: string,
  runnerId: string,
  model: string,
  authorizeExisting = false,
) {
  const selected = (await eligible(db, workspaceId, actorId)).find(
    (r) => r.id === runnerId,
  );
  if (
    !selected?.online ||
    !selected.worktree ||
    selected.model !== model ||
    !selected.connectionId
  )
    return null;
  const [grant] = await db
    .select({ id: grants.id })
    .from(grants)
    .where(
      and(
        eq(grants.workspaceId, workspaceId),
        eq(grants.runnerId, runnerId),
        or(isNull(grants.userId), eq(grants.userId, actorId)),
      ),
    )
    .orderBy(grants.id)
    .limit(1);
  if (grant && !authorizeExisting) requireCapacity(selected, "turn");
  return (
    grant && {
      connectionId: selected.connectionId,
      grantId: grant.id,
      personal: !selected.organizationId,
    }
  );
}

async function canPrepare(
  tx: Transaction,
  workspaceId: string,
  actorId: string,
  id: string,
) {
  return (await eligible(tx, workspaceId, actorId)).some(
    (r) => r.id === id && r.online && r.worktree,
  );
}

export async function requestWorktree(
  tx: Transaction,
  workspaceId: string,
  actorId: string,
  runnerId: string,
  requestId: string,
) {
  if (!(await canPrepare(tx, workspaceId, actorId, runnerId))) return;
  const [runner] = await tx
    .select()
    .from(runners)
    .where(eq(runners.id, runnerId));
  if (!runner) return;
  requireCapacity(runner, "worktree");
  const threadId = crypto.randomUUID();
  const [saved] = await tx
    .update(preferences)
    .set({ threadId, expiresAt: new Date(Date.now() + 300000) })
    .where(
      and(
        eq(preferences.runnerId, runnerId),
        eq(preferences.workspaceId, workspaceId),
        eq(preferences.userId, actorId),
      ),
    )
    .returning();
  if (!saved) return;
  await recordAudit(tx, {
    workspaceId,
    actorId,
    requestId,
    targetType: "personal_runner",
    targetId: runnerId,
    action: "runner.worktree_requested",
    outcome: "succeeded",
    metadata: { threadId },
  });
  return { threadId };
}

export async function claimWorktree(
  tx: Transaction,
  {
    id,
    threadId,
    signature,
    attemptId,
  }: z.infer<typeof claimRunnerWorktreeSchema>,
  requestId: string,
  authorize: (actorId: string, workspaceId: string) => Promise<unknown>,
) {
  const [pending] = await tx
    .select({
      actorId: preferences.userId,
      workspaceId: preferences.workspaceId,
      key: runners.publicKey,
    })
    .from(preferences)
    .innerJoin(runners, eq(preferences.runnerId, runners.id))
    .where(
      and(
        eq(runners.id, id),
        eq(preferences.threadId, threadId),
        gt(preferences.expiresAt, new Date()),
      ),
    );
  if (
    !pending ||
    !authentic(
      pending.key,
      attemptId
        ? ["reserve", id, threadId, attemptId]
        : ["worktree", id, threadId],
      signature,
    )
  )
    return false;
  const { actorId, workspaceId } = pending;
  await authorize(actorId, workspaceId);
  const [claimed] = await tx
    .update(preferences)
    .set({ threadId: null, expiresAt: null })
    .where(
      and(
        eq(preferences.runnerId, id),
        eq(preferences.threadId, threadId),
        gt(preferences.expiresAt, new Date()),
      ),
    )
    .returning();
  if (!claimed || !(await canPrepare(tx, workspaceId, actorId, id)))
    return false;
  if (
    !(await reserve(tx, id, `${threadId}:${attemptId}`, {
      kind: "worktree",
      tracked: !!attemptId,
    }))
  )
    return false;
  await recordAudit(tx, {
    workspaceId,
    actorId,
    requestId,
    targetType: "personal_runner",
    targetId: id,
    action: "runner.worktree_claimed",
    outcome: "succeeded",
    metadata: { threadId, attemptId },
  });
  return true;
}

export async function finishWorktree(
  tx: Transaction,
  {
    id,
    threadId,
    attemptId,
    success,
    signature,
  }: z.infer<typeof finishRunnerWorktreeSchema>,
) {
  const [runner] = await tx
    .select({ key: runners.publicKey })
    .from(runners)
    .where(and(eq(runners.id, id), isNull(runners.revokedAt)));
  if (
    !runner ||
    !authentic(
      runner.key,
      ["finish", id, threadId, attemptId, success],
      signature,
    )
  )
    return false;
  if (!success)
    await tx
      .update(preferences)
      .set({ threadId: null, expiresAt: null })
      .where(
        and(eq(preferences.runnerId, id), eq(preferences.threadId, threadId)),
      );
  await release(tx, id, `${threadId}:${attemptId}`, "worktree", success);
  return true;
}

export async function changeRunnerAccess(
  tx: Transaction,
  workspaceId: string,
  actorId: string,
  requestId: string,
  change:
    | z.infer<typeof personalRunnerGrantSchema>
    | { grantId: string }
    | z.infer<typeof personalRunnerPreferenceSchema>,
) {
  let action: string;
  let targetId: string;
  let memberId: string | null = null;
  if ("grantId" in change) {
    const [removed] = await tx
      .delete(grants)
      .where(
        and(
          eq(grants.id, change.grantId),
          eq(grants.workspaceId, workspaceId),
          sql`${grants.runnerId} in (select id from personal_runners where owner_id=${actorId})`,
        ),
      )
      .returning();
    if (!removed) return false;
    targetId = removed.runnerId;
    memberId = removed.userId;
    await tx
      .update(preferences)
      .set({ threadId: null, expiresAt: null })
      .where(
        and(
          eq(preferences.workspaceId, workspaceId),
          eq(preferences.runnerId, targetId),
          memberId ? eq(preferences.userId, memberId) : undefined,
        ),
      );
    action = "runner.access_revoked";
  } else if ("email" in change) {
    const [owned] = await tx
      .select()
      .from(runners)
      .where(
        and(
          eq(runners.id, change.runnerId),
          eq(runners.ownerId, actorId),
          isNull(runners.revokedAt),
        ),
      )
      .for("share");
    if (!owned) return false;
    if (change.email !== null) {
      const [member] = await tx
        .select({ id: users.id })
        .from(users)
        .innerJoin(
          workspaceMemberships,
          eq(users.id, workspaceMemberships.userId),
        )
        .where(
          and(
            eq(workspaceMemberships.workspaceId, workspaceId),
            sql`lower(${users.email})=lower(${change.email})`,
            isNull(users.deactivatedAt),
          ),
        )
        .for("share");
      if (!member) return false;
      memberId = member.id;
    }
    await tx
      .insert(grants)
      .values({ workspaceId, runnerId: owned.id, userId: memberId })
      .onConflictDoNothing();
    targetId = owned.id;
    action = "runner.access_granted";
  } else if (change.runnerId) {
    const runnerId = change.runnerId;
    if (!(await canPrepare(tx, workspaceId, actorId, runnerId))) return false;
    await tx
      .insert(preferences)
      .values({ workspaceId, userId: actorId, runnerId })
      .onConflictDoUpdate({
        target: [preferences.workspaceId, preferences.userId],
        set: { runnerId, threadId: null, expiresAt: null },
      });
    targetId = runnerId;
    action = "runner.preferred";
  } else {
    const [removed] = await tx
      .delete(preferences)
      .where(
        and(
          eq(preferences.workspaceId, workspaceId),
          eq(preferences.userId, actorId),
        ),
      )
      .returning();
    if (!removed) return true;
    targetId = removed.runnerId;
    action = "runner.preference_cleared";
  }
  await recordAudit(tx, {
    workspaceId,
    actorId,
    requestId,
    targetType: "personal_runner",
    targetId,
    action,
    outcome: "succeeded",
    metadata: { memberId },
  });
  return true;
}
