import { randomUUID } from "node:crypto";
import { createSession, sessionCookieName } from "@werkli/auth";
import {
  contextIndexRuns,
  createDatabase,
  indexedContextArtifacts,
  migrateDatabase,
  repositoryConnections,
  repositoryRevisions,
  users,
  workspaceMemberships,
  workspaces,
} from "@werkli/database";
import { eq, inArray } from "drizzle-orm";
import { expect, test, vi } from "vitest";
import { createApp } from "./app.js";

const databaseUrl = process.env.TEST_DATABASE_URL;

test.skipIf(!databaseUrl)(
  "members share Story Priority across index revisions",
  async ({ onTestFinished }) => {
    await migrateDatabase(databaseUrl!);
    const { db, pool } = createDatabase(databaseUrl!);
    const workspaceId = randomUUID();
    const connectionId = randomUUID();
    const origin = "http://web.test";
    const app = await createApp({
      databaseUrl: databaseUrl!,
      webOrigin: origin,
      cookieSecure: false,
      repositoryEncryptionKey: Buffer.alloc(32, 7).toString("base64"),
      logger: false,
    });
    const ids: string[] = [];
    onTestFinished(async () => {
      await app.close();
      await db.delete(workspaces).where(eq(workspaces.id, workspaceId));
      await db.delete(users).where(inArray(users.id, ids));
      await pool.end();
    });
    await db.insert(workspaces).values({
      id: workspaceId,
      name: "Planning",
      slug: workspaceId,
      capabilities: ["core", "product"],
    });
    async function session(
      name: string,
      role: "product_owner" | "engineer" | "viewer",
    ) {
      const userId = randomUUID();
      ids.push(userId);
      await db.insert(users).values({
        id: userId,
        name,
        email: `${userId}@example.test`,
        passwordHash: "unused",
      });
      await db
        .insert(workspaceMemberships)
        .values({ workspaceId, userId, roles: [role] });
      return {
        origin,
        cookie: `${sessionCookieName}=${(await createSession(db, userId)).token}`,
      };
    }
    const ada = await session("Ada", "product_owner");
    const sam = await session("Sam", "engineer");
    const viewer = await session("Lee", "viewer");
    const url = "https://github.com/example/context.git";
    await db.insert(repositoryConnections).values({
      id: connectionId,
      workspaceId,
      kind: "context",
      status: "current",
      url,
      ref: "main",
    });
    async function publish(
      revision: string,
      names: string[],
      active: string[] = [],
    ) {
      const runId = randomUUID();
      await db.insert(repositoryRevisions).values({
        connectionId,
        operationId: randomUUID(),
        revision,
        url,
        ref: "main",
        sourceTimestamp: new Date(),
      });
      await db
        .update(repositoryConnections)
        .set({ currentRevision: revision })
        .where(eq(repositoryConnections.id, connectionId));
      await db.insert(contextIndexRuns).values({
        id: runId,
        workspaceId,
        connectionId,
        revision,
        jobId: randomUUID(),
        status: "completed",
      });
      await db.insert(indexedContextArtifacts).values(
        names.map((id) => ({
          runId,
          path: `context/product/stories/${id}.md`,
          stableId: id,
          title: id,
          type: "story" as const,
          status: "approved" as const,
          capabilities: ["product" as const],
          authoritative: true,
          markdown: "",
          searchDocument: id,
          properties: {
            delivery: {
              status: active.includes(id) ? "in-progress" : "not-started",
              assignees: [],
            },
          },
        })),
      );
      await db
        .update(contextIndexRuns)
        .set({ current: false })
        .where(eq(contextIndexRuns.workspaceId, workspaceId));
      await db
        .update(contextIndexRuns)
        .set({ current: true })
        .where(eq(contextIndexRuns.id, runId));
    }
    const base = `/api/workspaces/${workspaceId}`;
    async function read(headers = ada) {
      const response = await app.inject({
        headers,
        url: `${base}/artifacts?type=story&storyWork=true`,
      });
      expect(response.statusCode, response.body).toBe(200);
      return response.json().artifacts as {
        id: string;
        priority: { position: number; version: string };
        delivery: { status: string };
      }[];
    }
    const names = ["beta", "delta", "echo", "hotel", "india"];
    await publish("a".repeat(40), names, ["india"]);
    const initial = await read();
    expect(initial[0]?.priority).toMatchObject({
      position: 1,
      version: expect.any(String),
    });
    const ordered = async (headers = ada, status = "not-started") =>
      (await read(headers))
        .filter((row) => row.delivery.status === status)
        .sort((a, b) => a.priority.position - b.priority.position)
        .map((row) => row.id);
    await publish("b".repeat(40), [...names, "alpha"], ["india", "hotel"]);
    expect(await ordered(sam, "in-progress")).toEqual(["hotel", "india"]);
    expect(await ordered(sam)).toEqual(["beta", "delta", "echo", "alpha"]);
    const move = (
      headers: typeof ada,
      id: string,
      anchor: string,
      side = "before",
      version = initial.find((row) => row.id === id)!.priority.version,
    ) =>
      app.inject({
        method: "POST",
        url: `${base}/stories/priority`,
        headers,
        payload: { id, version, anchor, side, status: "not-started" },
      });
    expect((await move(viewer, "echo", "beta")).statusCode).toBe(403);
    expect((await move(ada, "echo", "hotel")).statusCode).toBe(409);
    const alpha = (await read(sam)).find((row) => row.id === "alpha")!;
    async function blockedMoves<T>(lock: string, start: () => Promise<T>[]) {
      const session = await pool.connect();
      try {
        await session.query("begin");
        await session.query(lock, [workspaceId]);
        const {
          rows: [owner],
        } = await session.query<{ pid: number }>(
          "select pg_backend_pid() as pid",
        );
        const requests = start().map((request) => Promise.resolve(request));
        await vi.waitFor(async () => {
          const waiting = await pool.query(
            `with recursive blocked(pid) as (
            select $1::integer union select a.pid from pg_stat_activity a
            join blocked b on b.pid=any(pg_blocking_pids(a.pid))
          ) select pid from blocked where pid<>$1`,
            [owner!.pid],
          );
          expect(waiting.rowCount).toBe(requests.length);
        });
        await session.query("commit");
        return await Promise.all(requests);
      } finally {
        await session.query("rollback");
        session.release();
      }
    }
    const [denied] = await blockedMoves(
      "update workspaces set capabilities=ARRAY['core','delivery'] where id=$1",
      () => [move(sam, "echo", "beta").then((response) => response.statusCode)],
    );
    expect(denied).toBe(403);
    await db
      .update(workspaces)
      .set({ capabilities: ["core", "product"] })
      .where(eq(workspaces.id, workspaceId));
    const lockRun =
      "select id from context_index_runs where workspace_id=$1 and current for update";
    const accepted = await blockedMoves(lockRun, () => [
      move(ada, "echo", "beta"),
      move(sam, "alpha", "delta", "before", alpha.priority.version),
    ]);
    expect(accepted.map((result) => result.statusCode)).toEqual([200, 200]);
    expect(await ordered(viewer)).toEqual(["echo", "beta", "alpha", "delta"]);
    const race = await blockedMoves(lockRun, () => [
      move(ada, "beta", "delta", "after"),
      move(sam, "beta", "echo"),
    ]);
    expect(race.map((r) => r.statusCode).sort()).toEqual([200, 409]);
    expect(
      race.find((r) => r.statusCode === 409)!.json().error.message,
    ).toContain(race[0]!.statusCode === 200 ? "Ada" : "Sam");
    const undo = (headers: typeof ada, id: string, version: string) =>
      app.inject({
        method: "POST",
        url: `${base}/stories/priority`,
        headers,
        payload: { id, version, side: "undo", status: "not-started" },
      });
    expect(
      (await undo(ada, "echo", accepted[0]!.json().version)).statusCode,
    ).toBe(409);
    const winner = race[0]!.statusCode === 200 ? ada : sam;
    expect(
      (
        await undo(
          winner,
          "beta",
          race.find((r) => r.statusCode === 200)!.json().version,
        )
      ).statusCode,
    ).toBe(200);
    expect(await ordered(sam)).toEqual(["echo", "beta", "alpha", "delta"]);
  },
);
