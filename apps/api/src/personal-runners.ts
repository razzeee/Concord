import { createHash, createPublicKey, randomBytes, verify } from "node:crypto";
import { recordAudit } from "@concord/audit";
import { loadWorkspaceAccess } from "@concord/auth";
import {
  personalRunners as runners,
  organizations,
  organizationMemberships,
  workspaceOwners,
  workspaces,
  interactiveThreads as threads,
  workspaceSchedules as schedules,
  workspaceScheduleRuns as runs,
  personalRunnerGrants as grants,
  personalRunnerPreferences as preferences,
  users,
  type createDatabase,
} from "@concord/database";
import {
  and,
  eq,
  exists,
  gt,
  isNull,
  isNotNull,
  lt,
  or,
  sql,
  inArray,
} from "drizzle-orm";
import { canManageOrganization, decideWorkspaceAction } from "@concord/policy";
import {
  type pairRunnerSchema,
  type RunnerSettings,
  defaultRunnerSettings,
  type confirmRunnerSchema,
  ACTIVE_SCHEDULE_RUN_STATUSES,
  type organizationRunnerAccessSchema,
  runnerPulseSchema,
  type runnerLeaseSchema,
} from "@concord/contracts";
import type { FastifyInstance } from "fastify";
import { WebSocketServer, type WebSocket } from "ws";
import type { z } from "zod";
import { exchangeRunnerTurn } from "./runner-turns.js";
import { capacityBlock } from "./runner-capacity.js";

type Database = ReturnType<typeof createDatabase>["db"];
type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];
async function managedOrganizations(tx: Transaction, userId: string) {
  const rows = await tx
    .select({
      id: organizations.id,
      name: organizations.name,
      role: organizationMemberships.role,
    })
    .from(organizationMemberships)
    .innerJoin(
      organizations,
      eq(organizations.id, organizationMemberships.organizationId),
    )
    .where(
      and(
        eq(organizationMemberships.userId, userId),
        eq(organizations.suspended, false),
      ),
    )
    .for("share");
  return rows.filter((row) => canManageOrganization(row.role));
}
function digest(code: string) {
  return createHash("sha256").update(code).digest("hex");
}
export function authentic(key: string, message: unknown[], signature: string) {
  const publicKey = createPublicKey({
    format: "jwk",
    key: { kty: "OKP", crv: "Ed25519", x: key },
  });
  return verify(
    null,
    Buffer.from(JSON.stringify(message)),
    publicKey,
    Buffer.from(signature, "base64url"),
  );
}
export async function beginPairing(
  db: Database,
  { name, key, signature }: z.infer<typeof pairRunnerSchema>,
) {
  if (!authentic(key, ["pair", name, key], signature)) return;
  const code = randomBytes(16).toString("hex");
  await db
    .delete(runners)
    .where(
      and(isNotNull(runners.pairingHash), lt(runners.expiresAt, new Date())),
    );
  const [runner] = await db
    .insert(runners)
    .values({
      name,
      publicKey: key,
      pairingHash: digest(code),
      expiresAt: new Date(Date.now() + 300000),
    })
    .onConflictDoNothing()
    .returning({ id: runners.id });
  return runner && { id: runner.id, code };
}

export async function confirmPairing(
  db: Database,
  actorId: string,
  requestId: string,
  { code, organizationId }: z.infer<typeof confirmRunnerSchema>,
) {
  return db.transaction(async (tx) => {
    if (
      organizationId &&
      !(await managedOrganizations(tx, actorId)).some(
        (o) => o.id === organizationId,
      )
    )
      return false;
    const [runner] = await tx
      .update(runners)
      .set({
        ownerId: organizationId ? null : actorId,
        organizationId,
        pairingHash: null,
      })
      .where(
        and(
          eq(runners.pairingHash, digest(code)),
          isNull(runners.organizationId),
          isNull(runners.ownerId),
          gt(runners.expiresAt, new Date()),
        ),
      )
      .returning({ id: runners.id });
    if (!runner) return false;
    await recordAudit(tx, {
      workspaceId: null,
      actorId,
      requestId,
      targetType: organizationId ? "organization_runner" : "personal_runner",
      targetId: runner.id,
      action: "runner.paired",
      outcome: "succeeded",
      metadata: { organizationId },
    });
    return true;
  });
}

export async function changeOrganizationRunnerAccess(
  db: Database,
  actorId: string,
  requestId: string,
  runnerId: string,
  { workspaceId, grantId }: z.infer<typeof organizationRunnerAccessSchema>,
) {
  return db.transaction(async (tx) => {
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtext(lower(${workspaceId})))`,
    );
    const managed = await managedOrganizations(tx, actorId);
    const [owned] = await tx
      .select({ organizationId: runners.organizationId })
      .from(runners)
      .innerJoin(
        workspaceOwners,
        eq(workspaceOwners.organizationId, runners.organizationId),
      )
      .innerJoin(workspaces, eq(workspaces.id, workspaceOwners.workspaceId))
      .where(
        and(
          eq(runners.id, runnerId),
          eq(workspaces.id, workspaceId),
          eq(workspaces.suspended, false),
          isNull(runners.revokedAt),
          grantId ? undefined : isNull(workspaces.archivedAt),
          inArray(
            runners.organizationId,
            managed.map((o) => o.id),
          ),
        ),
      )
      .for("share");
    if (!owned) return false;
    if (grantId) {
      const [removed] = await tx
        .delete(grants)
        .where(
          and(
            eq(grants.id, grantId),
            eq(grants.runnerId, runnerId),
            eq(grants.workspaceId, workspaceId),
          ),
        )
        .returning();
      if (!removed) return false;
      await tx
        .update(preferences)
        .set({ threadId: null, expiresAt: null })
        .where(
          and(
            eq(preferences.runnerId, runnerId),
            eq(preferences.workspaceId, workspaceId),
          ),
        );
    } else {
      await tx
        .insert(grants)
        .values({ workspaceId, runnerId })
        .onConflictDoNothing();
    }
    await recordAudit(tx, {
      workspaceId,
      actorId,
      requestId,
      targetType: "organization_runner",
      targetId: runnerId,
      action: grantId ? "runner.access_revoked" : "runner.access_granted",
      outcome: "succeeded",
      metadata: owned,
    });
    return true;
  });
}

async function affectedSchedules(
  tx: Transaction,
  userId: string,
  grantIds: string[],
) {
  const names = new Map<string, string[]>();
  if (!grantIds.length) return names;
  const active = await tx
    .selectDistinct({
      grantId: grants.id,
      workspaceId: grants.workspaceId,
      id: schedules.id,
      name: schedules.name,
    })
    .from(grants)
    .innerJoin(
      threads,
      and(
        eq(threads.personalRunnerId, grants.runnerId),
        eq(threads.workspaceId, grants.workspaceId),
      ),
    )
    .innerJoin(
      runs,
      and(
        eq(runs.threadId, threads.id),
        eq(runs.id, threads.scheduleRunId),
        eq(runs.workspaceId, grants.workspaceId),
      ),
    )
    .innerJoin(
      schedules,
      and(
        eq(schedules.id, runs.scheduleId),
        eq(schedules.id, threads.scheduleId),
        eq(schedules.workspaceId, grants.workspaceId),
      ),
    )
    .where(
      and(
        inArray(grants.id, grantIds),
        inArray(runs.status, [...ACTIVE_SCHEDULE_RUN_STATUSES]),
      ),
    )
    .orderBy(schedules.name);
  for (const workspaceId of new Set(active.map((a) => a.workspaceId))) {
    const access = await loadWorkspaceAccess(tx, userId, workspaceId);
    if (
      !access ||
      decideWorkspaceAction(
        access.roles,
        access.capabilities,
        "workspace.view",
        access.archived,
      ).outcome !== "allow"
    )
      continue;
    for (const row of active.filter((a) => a.workspaceId === workspaceId)) {
      names.set(row.grantId, [...(names.get(row.grantId) ?? []), row.name]);
    }
  }
  return names;
}

export async function changeRunnerLimits(
  db: Database,
  actorId: string,
  requestId: string,
  id: string,
  { limits, revision }: RunnerSettings,
) {
  return db.transaction(async (tx) => {
    const managed = await managedOrganizations(tx, actorId);
    const [runner] = await tx
      .select()
      .from(runners)
      .where(
        and(
          eq(runners.id, id),
          isNull(runners.revokedAt),
          or(
            eq(runners.ownerId, actorId),
            inArray(
              runners.organizationId,
              managed.map((o) => o.id),
            ),
          ),
        ),
      )
      .for("update");
    if (!runner) return "missing";
    if ((runner.settings?.revision ?? 0) !== revision) return "conflict";
    await tx
      .update(runners)
      .set({ settings: { limits, revision: revision + 1 } })
      .where(eq(runners.id, id));
    await recordAudit(tx, {
      workspaceId: null,
      actorId,
      requestId,
      targetType: runner.organizationId
        ? "organization_runner"
        : "personal_runner",
      targetId: id,
      action: "runner.limits_changed",
      outcome: "succeeded",
      metadata: {
        limits,
        revision: revision + 1,
        organizationId: runner.organizationId,
      },
    });
    return "saved";
  });
}

export async function listPersonalRunners(db: Database, userId: string) {
  return db.transaction(async (tx) => {
    const managed = await managedOrganizations(tx, userId);
    const rows = await tx
      .select()
      .from(runners)
      .where(
        or(
          eq(runners.ownerId, userId),
          inArray(
            runners.organizationId,
            managed.map((o) => o.id),
          ),
        ),
      )
      .orderBy(runners.name, runners.id);
    const access = await tx
      .select({
        runnerId: runners.id,
        id: workspaces.id,
        name: workspaces.name,
        grantId: grants.id,
      })
      .from(runners)
      .innerJoin(
        workspaceOwners,
        eq(workspaceOwners.organizationId, runners.organizationId),
      )
      .innerJoin(workspaces, eq(workspaces.id, workspaceOwners.workspaceId))
      .leftJoin(
        grants,
        and(
          eq(grants.workspaceId, workspaces.id),
          eq(grants.runnerId, runners.id),
        ),
      )
      .where(
        and(
          inArray(
            runners.organizationId,
            managed.map((o) => o.id),
          ),
          isNull(runners.revokedAt),
          eq(workspaces.suspended, false),
          or(isNull(workspaces.archivedAt), isNotNull(grants.id)),
        ),
      )
      .orderBy(workspaces.name, workspaces.id);
    const affected = await affectedSchedules(
      tx,
      userId,
      access.flatMap((w) => (w.grantId ? [w.grantId] : [])),
    );
    return rows.map(
      ({
        id,
        name,
        revokedAt,
        expiresAt,
        transport,
        organizationId,
        settings,
        reservations,
        failures,
      }) => ({
        id,
        name,
        capacity: revokedAt
          ? undefined
          : {
              ...(settings ?? defaultRunnerSettings),
              active: Object.values(reservations),
              failures,
              blocked: capacityBlock({ settings, reservations }, "worktree"),
            },
        organization: organizationId
          ? {
              id: organizationId,
              name: managed.find((o) => o.id === organizationId)!.name,
              workspaces: access
                .filter((w) => w.runnerId === id)
                .map(({ id, name, grantId }) => ({
                  id,
                  name,
                  grantId,
                  schedules: grantId ? (affected.get(grantId) ?? []) : [],
                })),
            }
          : undefined,
        state: revokedAt
          ? "revoked"
          : transport && expiresAt.getTime() > Date.now()
            ? transport
            : "offline",
      }),
    );
  });
}

function active(db: Database) {
  return and(
    isNull(runners.revokedAt),
    or(
      isNotNull(runners.organizationId),
      exists(
        db
          .select({ id: users.id })
          .from(users)
          .where(
            and(eq(users.id, runners.ownerId), isNull(users.deactivatedAt)),
          ),
      ),
    ),
  );
}

export async function connectRunner(
  db: Database,
  {
    id,
    connectionId,
    at,
    signature,
    worktree,
    model,
    result,
    journals,
  }: z.infer<typeof runnerPulseSchema>,
  transport: "websocket" | "https",
): Promise<z.infer<typeof runnerLeaseSchema> | undefined> {
  if (Math.abs(Date.now() - at) > 30000) return;
  const [runner] = await db.select().from(runners).where(eq(runners.id, id));
  if (
    !runner ||
    runner.revokedAt ||
    !authentic(
      runner.publicKey,
      [
        transport,
        id,
        connectionId,
        at,
        ...(worktree ? ["worktree"] : []),
        ...(model ? [model, result ?? null] : []),
        ...(journals ? [journals] : []),
      ],
      signature,
    )
  )
    return;
  if (result && !model) return;
  if (!runner.ownerId && !runner.organizationId) {
    const [pending] = await db
      .update(runners)
      .set({ lastSignedAt: at })
      .where(
        and(
          eq(runners.id, id),
          isNull(runners.ownerId),
          isNull(runners.organizationId),
          gt(runners.expiresAt, new Date()),
          lt(runners.lastSignedAt, at),
        ),
      )
      .returning({ id: runners.id });
    if (pending) return { state: "pending" };
  }
  const next = connectionId ?? crypto.randomUUID();
  const [updated] = await db
    .update(runners)
    .set({
      connectionId: next,
      worktree: worktree ?? false,
      model: model ?? null,
      journals: journals ?? null,
      transport,
      lastSignedAt: at,
      expiresAt: new Date(Date.now() + 30000),
    })
    .where(
      and(
        eq(runners.id, id),
        active(db),
        lt(runners.lastSignedAt, at),
        connectionId
          ? and(
              eq(runners.connectionId, connectionId),
              eq(runners.transport, transport),
              gt(runners.expiresAt, new Date()),
            )
          : undefined,
      ),
    )
    .returning({ id: runners.id });
  if (!updated) return;
  const exchange = await exchangeRunnerTurn(
    db,
    id,
    next,
    model,
    result,
    journals,
  );
  return {
    state: "connected",
    connectionId: next,
    acceptsWorktree: true,
    acceptsTurns: true,
    ...exchange,
  };
}

export async function hasPersonalRunnerLease(
  db: Database,
  actorId: string,
  id: string,
  connectionId: string,
) {
  const [runner] = await db
    .select({ id: runners.id })
    .from(runners)
    .where(
      and(
        active(db),
        eq(runners.id, id),
        eq(runners.ownerId, actorId),
        eq(runners.connectionId, connectionId),
        gt(runners.expiresAt, new Date()),
      ),
    );
  return Boolean(runner);
}

export async function revokeRunner(
  db: Database,
  actorId: string,
  requestId: string,
  id: string,
) {
  return db.transaction(async (tx) => {
    const managed = await managedOrganizations(tx, actorId);
    const [runner] = await tx
      .update(runners)
      .set({ revokedAt: new Date(), connectionId: null, transport: null })
      .where(
        and(
          eq(runners.id, id),
          or(
            eq(runners.ownerId, actorId),
            inArray(
              runners.organizationId,
              managed.map((o) => o.id),
            ),
          ),
          isNull(runners.revokedAt),
        ),
      )
      .returning({ id: runners.id, organizationId: runners.organizationId });
    if (!runner) return false;
    await recordAudit(tx, {
      workspaceId: null,
      actorId,
      requestId,
      targetType: runner.organizationId
        ? "organization_runner"
        : "personal_runner",
      targetId: id,
      action: "runner.revoked",
      outcome: "succeeded",
      metadata: runner.organizationId
        ? { organizationId: runner.organizationId }
        : {},
    });
    return true;
  });
}

export function registerRunnerSockets(app: FastifyInstance, db: Database) {
  const server = new WebSocketServer({ noServer: true, maxPayload: 400000 });
  const connected = new Map<string, WebSocket>();
  const sessions = new Set<Promise<void>>();
  function disconnect(id: string) {
    connected.get(id)?.close(4003);
    connected.delete(id);
  }
  app.server.on("upgrade", (request, socket, head) => {
    if (
      request.url !== "/api/runner-devices/socket" ||
      request.headers.origin ||
      server.clients.size >= 1024
    ) {
      socket.destroy();
      return;
    }
    server.handleUpgrade(request, socket, head, (ws) => {
      let session: { id: string; connectionId: string } | undefined;
      let busy = false;
      let finish!: () => void;
      const closed = new Promise<void>((resolve) => {
        finish = resolve;
      });
      sessions.add(closed);
      const timeout = setTimeout(() => ws.terminate(), 30000);
      ws.on("error", () => ws.terminate());
      async function release() {
        clearTimeout(timeout);
        if (busy) return;
        try {
          if (!session) return;
          const { id, connectionId } = session;
          if (connected.get(id) === ws) connected.delete(id);
          const { sql, params } = db
            .update(runners)
            .set({ connectionId: null, transport: null })
            .where(
              and(eq(runners.id, id), eq(runners.connectionId, connectionId)),
            )
            .toSQL();
          const releaseQuery = {
            text: sql,
            values: params,
            query_timeout: 2000,
          };
          await db.$client.query(releaseQuery);
        } catch {
          app.log.error("Could not release the Personal runner connection");
        } finally {
          sessions.delete(closed);
          finish();
        }
      }
      ws.on("close", release);
      ws.on("message", async (data) => {
        if (busy) return ws.terminate();
        busy = true;
        try {
          const pulse = runnerPulseSchema.parse(JSON.parse(data.toString()));
          if (
            pulse.connectionId !== (session?.connectionId ?? null) ||
            (session && session.id !== pulse.id)
          )
            return ws.close(4003);
          const lease = await connectRunner(db, pulse, "websocket");
          if (!lease) return ws.close(4003);
          if (lease.state === "connected" && !session) {
            session = { id: pulse.id, connectionId: lease.connectionId };
            if (ws.readyState !== ws.OPEN) return;
            disconnect(pulse.id);
            connected.set(pulse.id, ws);
          }
          ws.send(JSON.stringify(lease));
          timeout.refresh();
        } catch {
          ws.terminate();
        } finally {
          busy = false;
          if (ws.readyState === ws.CLOSED) await release();
        }
      });
    });
  });
  app.addHook("preClose", async () => {
    for (const ws of server.clients) ws.terminate();
    server.close();
    await Promise.all(sessions);
  });
  return disconnect;
}
