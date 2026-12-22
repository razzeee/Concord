import { isIP } from "node:net";
import { and, desc, eq, isNull, or, sql } from "drizzle-orm";
import { recordAudit } from "@werkli/audit";
import {
  auditEvents as events,
  type createDatabase,
  federationBlocks as blocks,
  workspaceFollows as follows,
  users,
} from "@werkli/database";
import type { changeFederationBlockSchema } from "@werkli/contracts";

type Database = ReturnType<typeof createDatabase>["db"];
type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];
type Change = ReturnType<typeof changeFederationBlockSchema.parse>;

export function blockTarget(kind: Change["kind"], raw: string) {
  if (/[\s\\?#\p{Cc}]/u.test(raw) || raw.length > 2048) return null;
  const domain = kind === "domain";
  if (domain && /[:/%@]/.test(raw)) return null;
  if (!domain && !/^https:\/\/[^/@]+(?:\/|$)/i.test(raw)) return null;
  const url = URL.parse(domain ? `https://${raw}` : raw);
  if (
    !url ||
    url.port ||
    isIP(url.hostname) ||
    !url.hostname.includes(".") ||
    url.hostname.length > 253 ||
    url.hostname
      .split(".")
      .some((part) => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(part))
  )
    return null;
  const target = domain ? url.hostname : url.href;
  return target.length <= 2048 ? target : null;
}

function scope(workspaceId: string | null) {
  return workspaceId
    ? eq(blocks.workspaceId, workspaceId)
    : isNull(blocks.workspaceId);
}

export async function peerBlocked(
  db: Pick<Database, "select">,
  workspaceId: string | null,
  actor: string,
) {
  const target = blockTarget("actor", actor);
  if (!target) return true;
  const [match] = await db
    .select({ id: blocks.id })
    .from(blocks)
    .where(
      and(
        workspaceId ? or(scope(null), scope(workspaceId)) : scope(null),
        or(
          and(eq(blocks.kind, "actor"), eq(blocks.target, target)),
          and(
            eq(blocks.kind, "domain"),
            eq(blocks.target, new URL(target).hostname),
          ),
        ),
      ),
    )
    .limit(1);
  return !!match;
}

const installation = eq(events.targetType, "installation_federation_block");
function auditScope(workspaceId: string | null) {
  return workspaceId
    ? and(
        eq(events.targetType, "workspace_federation_block"),
        eq(events.workspaceId, workspaceId),
      )
    : installation;
}

async function version(tx: Transaction, workspaceId: string | null) {
  const [latest] = await tx
    .select({ id: events.id })
    .from(events)
    .where(or(installation, auditScope(workspaceId)))
    .orderBy(desc(events.id))
    .limit(1);
  return latest?.id ?? 0;
}

export async function changeBlock(
  tx: Transaction,
  workspaceId: string | null,
  change: Change,
  actorId: string,
  requestId: string,
) {
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtext('federation_blocks'))`,
  );
  if (change.previous !== (await version(tx, workspaceId))) return false;
  const { kind, target, blocked, reason } = change;
  const rows = blocked
    ? await tx
        .insert(blocks)
        .values({ workspaceId, kind, target })
        .onConflictDoNothing()
        .returning()
    : await tx
        .delete(blocks)
        .where(
          and(
            scope(workspaceId),
            eq(blocks.kind, kind),
            eq(blocks.target, target),
          ),
        )
        .returning();
  if (!rows.length) return false;
  if (blocked)
    await tx
      .update(follows)
      .set({ active: false })
      .where(
        and(
          eq(follows.active, true),
          workspaceId ? eq(follows.workspaceId, workspaceId) : undefined,
          kind === "actor"
            ? eq(follows.actor, target)
            : sql`split_part(${follows.actor}, '/', 3) = ${target}`,
        ),
      );
  await recordAudit(tx, {
    workspaceId,
    actorId,
    requestId,
    outcome: "succeeded",
    action: blocked ? "federation.blocked" : "federation.unblocked",
    targetType: workspaceId
      ? "workspace_federation_block"
      : "installation_federation_block",
    targetId: target,
    metadata: { kind, reason },
  });
  return true;
}

export async function blockStatus(tx: Transaction, workspaceId: string | null) {
  await tx.execute(
    sql`select pg_advisory_xact_lock_shared(hashtext('federation_blocks'))`,
  );
  const active = await tx
    .select({
      scope: sql<string>`case when ${blocks.workspaceId} is null then 'installation' else 'workspace' end`,
      kind: blocks.kind,
      target: blocks.target,
    })
    .from(blocks)
    .where(or(scope(null), scope(workspaceId)))
    .orderBy(blocks.target, blocks.workspaceId);
  const history = await tx
    .select({
      actorId: events.actorId,
      name: users.name,
      target: events.targetId,
      reason: sql<string>`${events.metadata}->>'reason'`,
      kind: sql<string>`${events.metadata}->>'kind'`,
      blocked: sql<boolean>`${events.action} = 'federation.blocked'`,
      at: events.createdAt,
    })
    .from(events)
    .leftJoin(users, eq(users.id, events.actorId))
    .where(auditScope(workspaceId))
    .orderBy(desc(events.id))
    .limit(50);
  return {
    version: await version(tx, workspaceId),
    active,
    history: history.map((row) => ({ ...row, at: row.at.toISOString() })),
  };
}
