import { createHash, createPublicKey, randomBytes, verify } from "node:crypto";
import { recordAudit } from "@concord/audit";
import {
  personalRunners as runners,
  users,
  type createDatabase,
} from "@concord/database";
import { and, eq, exists, gt, isNull, lt } from "drizzle-orm";
import {
  type pairRunnerSchema,
  runnerPulseSchema,
  type runnerLeaseSchema,
} from "@concord/contracts";
import type { FastifyInstance } from "fastify";
import { WebSocketServer, type WebSocket } from "ws";
import type { z } from "zod";
import { exchangeRunnerTurn } from "./runner-turns.js";

type Database = ReturnType<typeof createDatabase>["db"];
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
    .where(and(isNull(runners.ownerId), lt(runners.expiresAt, new Date())));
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
  code: string,
) {
  return db.transaction(async (tx) => {
    const [runner] = await tx
      .update(runners)
      .set({ ownerId: actorId, pairingHash: null })
      .where(
        and(
          eq(runners.pairingHash, digest(code)),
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
      targetType: "personal_runner",
      targetId: runner.id,
      action: "runner.paired",
      outcome: "succeeded",
      metadata: {},
    });
    return true;
  });
}

export async function listPersonalRunners(db: Database, userId: string) {
  const rows = await db
    .select()
    .from(runners)
    .where(eq(runners.ownerId, userId))
    .orderBy(runners.name, runners.id);
  return rows.map(({ id, name, revokedAt, expiresAt, transport }) => ({
    id,
    name,
    state: revokedAt
      ? "revoked"
      : transport && expiresAt.getTime() > Date.now()
        ? transport
        : "offline",
  }));
}

function active(db: Database) {
  return and(
    isNull(runners.revokedAt),
    exists(
      db
        .select({ id: users.id })
        .from(users)
        .where(and(eq(users.id, runners.ownerId), isNull(users.deactivatedAt))),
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
      ],
      signature,
    )
  )
    return;
  if (result && !model) return;
  if (!runner.ownerId) {
    const [pending] = await db
      .update(runners)
      .set({ lastSignedAt: at })
      .where(
        and(
          eq(runners.id, id),
          isNull(runners.ownerId),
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
  const exchange = await exchangeRunnerTurn(db, id, next, model, result);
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
    const [runner] = await tx
      .update(runners)
      .set({ revokedAt: new Date(), connectionId: null, transport: null })
      .where(
        and(
          eq(runners.id, id),
          eq(runners.ownerId, actorId),
          isNull(runners.revokedAt),
        ),
      )
      .returning({ id: runners.id });
    if (!runner) return false;
    await recordAudit(tx, {
      workspaceId: null,
      actorId,
      requestId,
      targetType: "personal_runner",
      targetId: id,
      action: "runner.revoked",
      outcome: "succeeded",
      metadata: {},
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
