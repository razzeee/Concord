import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { desc, eq } from "drizzle-orm";
import {
  createDatabase,
  gitForgeConnections,
  interactiveThreads,
  migrateDatabase,
  repositoryConnections,
  users,
  workspaceAgentProfiles,
  workspaceMemberships,
  workspaceScheduleRuns,
  workspaceSchedules,
  workspaces,
} from "@concord/database";
import { encryptRepositoryCredential } from "@concord/git";
import { bootstrapAdministrator } from "@concord/auth";
import { sweepDueSchedules } from "./schedules.js";

const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)("Worker due-schedule sweep integration", () => {
  const encryptionKey = Buffer.alloc(32, 8).toString("base64");
  const database = createDatabase(url ?? "postgres://unused@localhost/unused");
  let workspaceId = "";
  let adminUserId = "";
  let botProfileId = "";

  beforeAll(async () => {
    await migrateDatabase(url!);
    const email = `worker-sched-${randomUUID()}@example.test`;
    await bootstrapAdministrator(
      database.db,
      email,
      "correct-horse-battery-staple",
    );
    const [admin] = await database.db
      .select()
      .from(users)
      .where(eq(users.email, email));
    adminUserId = admin!.id;

    const [ws] = await database.db
      .insert(workspaces)
      .values({
        name: "Worker Schedules WS",
        slug: `wsched-${randomUUID().slice(0, 8)}`,
        capabilities: ["core"],
      })
      .returning();
    workspaceId = ws!.id;

    await database.db.insert(workspaceMemberships).values({
      workspaceId,
      userId: adminUserId,
      roles: ["admin"],
    });

    const [forgejo] = await database.db
      .insert(gitForgeConnections)
      .values({
        workspaceId,
        provider: "forgejo",
        baseUrl: "http://127.0.0.1:1",
        apiTokenEncrypted: encryptRepositoryCredential(
          { token: "fake-token" },
          encryptionKey,
        ),
        webhookSecretEncrypted: encryptRepositoryCredential(
          { token: "fake-webhook" },
          encryptionKey,
        ),
        webhookId: randomUUID(),
        accountId: 2,
        accountUsername: "worker-bot",
      })
      .returning();

    await database.db.insert(repositoryConnections).values({
      workspaceId,
      kind: "primary_application",
      gitForgeConnectionId: forgejo!.id,
      externalRepositoryId: 202,
      fullName: "acme/worker-app",
      url: "http://127.0.0.1:1/acme/worker-app.git",
      ref: "main",
      defaultBranch: "main",
      status: "current",
    });

    const [bot] = await database.db
      .insert(workspaceAgentProfiles)
      .values({
        workspaceId,
        scope: "workspace_bot",
        name: "Worker Bot",
        provider: "openai-compatible",
        model: "gpt-test",
        baseUrl: "http://127.0.0.1:1/v1",
        encryptedCredential: encryptRepositoryCredential(
          { token: "sk-worker" },
          encryptionKey,
        ),
        enabled: true,
        allowedCapabilities: ["core"],
        createdByUserId: adminUserId,
      })
      .returning();
    botProfileId = bot!.id;
  });

  afterAll(async () => {
    await database.db.delete(workspaces).where(eq(workspaces.id, workspaceId));
    await database.pool.end();
  });

  test("does not dispatch through a disconnected primary repository", async () => {
    const now = new Date("2026-12-04T00:00:00.000Z");
    const id = randomUUID();
    await database.db.insert(workspaceSchedules).values({
      id,
      workspaceId,
      name: "Disconnected primary",
      prompt: "Check changes",
      triggerKind: "once",
      runAt: now,
      timezone: "UTC",
      agentProfileId: botProfileId,
      nextRunAt: now,
      createdByUserId: adminUserId,
      updatedByUserId: adminUserId,
    });
    await database.db
      .update(repositoryConnections)
      .set({ deletedAt: now })
      .where(eq(repositoryConnections.workspaceId, workspaceId));
    try {
      const result = await sweepDueSchedules(database.db, {
        now,
        dispatchRun: async () => {
          throw new Error("Unexpected dispatch");
        },
      });
      expect(result.dispatched).toEqual([]);
      const [run] = await database.db
        .select()
        .from(workspaceScheduleRuns)
        .where(eq(workspaceScheduleRuns.scheduleId, id));
      expect(run?.statusReason).toMatch(/repository/i);
    } finally {
      await database.db
        .update(repositoryConnections)
        .set({ deletedAt: null })
        .where(eq(repositoryConnections.workspaceId, workspaceId));
      await database.db
        .delete(workspaceSchedules)
        .where(eq(workspaceSchedules.id, id));
    }
  });

  test("concurrent sweeps claim one recurring tick and recovery redispatches the same Run", async () => {
    const dueAt = new Date("2026-12-04T02:00:00.000Z");
    const now = new Date("2026-12-04T02:00:30.000Z");

    const [schedule] = await database.db
      .insert(workspaceSchedules)
      .values({
        workspaceId,
        name: "Concurrent Sweep Test",
        prompt: "Run checks",
        triggerKind: "recurring",
        cronExpression: "0 2 * * *",
        timezone: "UTC",
        agentProfileId: botProfileId,
        status: "active",
        nextRunAt: dueAt,
        createdByUserId: adminUserId,
        updatedByUserId: adminUserId,
      })
      .returning();

    const dispatchedIds: string[] = [];
    const dispatchRun = async (runId: string) => {
      dispatchedIds.push(runId);
    };

    const [r1, r2] = await Promise.all([
      sweepDueSchedules(database.db, { now, dispatchRun }),
      sweepDueSchedules(database.db, { now, dispatchRun }),
    ]);

    expect(r1.claimed + r2.claimed).toBe(1);
    expect(new Set(dispatchedIds).size).toBe(1);
    const runId = dispatchedIds[0]!;
    const recovered = await sweepDueSchedules(database.db, {
      now,
      dispatchRun,
    });
    expect(recovered.dispatched).toEqual([runId]);

    const [updated] = await database.db
      .select()
      .from(workspaceSchedules)
      .where(eq(workspaceSchedules.id, schedule!.id));
    expect(updated!.nextRunAt?.toISOString()).toBe("2026-12-05T02:00:00.000Z");
    const [thread] = await database.db
      .insert(interactiveThreads)
      .values({
        workspaceId,
        createdByUserId: adminUserId,
        agentProfileId: botProfileId,
        title: "Interrupted dispatch",
        branch: "concord/dispatch",
        baseBranch: "main",
        baseRevision: "a".repeat(40),
        worktreePath: "/fixture/worktree",
        storagePath: "/fixture/storage",
      })
      .returning();
    try {
      await database.db
        .update(workspaceScheduleRuns)
        .set({ threadId: thread!.id })
        .where(eq(workspaceScheduleRuns.id, runId));
      await sweepDueSchedules(database.db, {
        now,
        dispatchRun: async () => {
          throw new Error("Connection interrupted");
        },
      });
      const retry = await sweepDueSchedules(database.db, { now, dispatchRun });
      expect(retry.dispatched).toEqual([runId]);
    } finally {
      await database.db
        .delete(interactiveThreads)
        .where(eq(interactiveThreads.id, thread!.id));
    }

    await database.db
      .update(workspaceScheduleRuns)
      .set({
        status: "cancelled",
        finishedAt: now,
        statusReason: "Cancelled by workspace member",
      })
      .where(eq(workspaceScheduleRuns.id, runId));
    const nextTick = await sweepDueSchedules(database.db, {
      now: updated!.nextRunAt!,
      dispatchRun,
    });
    const runs = await database.db
      .select()
      .from(workspaceScheduleRuns)
      .where(eq(workspaceScheduleRuns.scheduleId, schedule!.id))
      .orderBy(workspaceScheduleRuns.scheduledFor);
    expect(runs.map((run) => run.status)).toEqual(["cancelled", "queued"]);
    expect(runs[0]!.id).toBe(runId);
    expect(nextTick.dispatched).toEqual([runs[1]!.id]);

    await database.db
      .delete(workspaceSchedules)
      .where(eq(workspaceSchedules.id, schedule!.id));
  });

  test.each(["waiting_for_attention", "queued"] as const)(
    "skips overlapping tick when prior manual Run is %s",
    async (status) => {
      const dueAt = new Date("2026-12-05T02:00:00.000Z");
      const now = new Date("2026-12-05T02:00:20.000Z");

      const [schedule] = await database.db
        .insert(workspaceSchedules)
        .values({
          workspaceId,
          name: "Overlap Test",
          prompt: "Run checks",
          triggerKind: "recurring",
          cronExpression: "0 2 * * *",
          timezone: "UTC",
          agentProfileId: botProfileId,
          status: "active",
          nextRunAt: dueAt,
          createdByUserId: adminUserId,
          updatedByUserId: adminUserId,
        })
        .returning();

      await database.db.insert(workspaceScheduleRuns).values({
        workspaceId,
        scheduleId: schedule!.id,
        triggerSource: "manual",
        triggeredByUserId: adminUserId,
        scheduledFor: new Date("2026-12-04T02:00:00.000Z"),
        status,
      });

      const dispatched: string[] = [];
      const result = await sweepDueSchedules(database.db, {
        now,
        dispatchRun: async (id) => {
          dispatched.push(id);
        },
      });

      const runs = await database.db
        .select()
        .from(workspaceScheduleRuns)
        .where(eq(workspaceScheduleRuns.scheduleId, schedule!.id))
        .orderBy(desc(workspaceScheduleRuns.scheduledFor));
      expect(runs).toHaveLength(2);
      expect(runs[0]!.status).toBe("skipped");
      expect(runs[0]!.statusReason).toContain("previous run is still active");
      expect(result.skipped).toBeGreaterThanOrEqual(1);
      expect(dispatched).toEqual(status === "queued" ? [runs[1]!.id] : []);

      await database.db
        .delete(workspaceSchedules)
        .where(eq(workspaceSchedules.id, schedule!.id));
    },
  );

  test("skips missed past recurring ticks after downtime without catch-up burst", async () => {
    const [schedule] = await database.db
      .insert(workspaceSchedules)
      .values({
        workspaceId,
        name: "Downtime Recurring Test",
        prompt: "Run checks",
        triggerKind: "recurring",
        cronExpression: "0 2 * * *",
        timezone: "UTC",
        agentProfileId: botProfileId,
        status: "active",
        nextRunAt: new Date("2026-12-01T02:00:00.000Z"),
        createdByUserId: adminUserId,
        updatedByUserId: adminUserId,
      })
      .returning();

    const now = new Date("2026-12-04T15:00:00.000Z");
    const dispatched: string[] = [];
    const result = await sweepDueSchedules(database.db, {
      now,
      dispatchRun: async (id) => {
        dispatched.push(id);
      },
    });

    expect(result.dispatched).toHaveLength(0);
    expect(result.missed).toBe(1);
    const runs = await database.db
      .select()
      .from(workspaceScheduleRuns)
      .where(eq(workspaceScheduleRuns.scheduleId, schedule!.id));
    expect(runs).toMatchObject([
      {
        scheduledFor: schedule!.nextRunAt,
        status: "missed",
        threadId: null,
        statusReason: expect.stringContaining("downtime"),
      },
    ]);

    const [updated] = await database.db
      .select()
      .from(workspaceSchedules)
      .where(eq(workspaceSchedules.id, schedule!.id));
    expect(updated!.nextRunAt?.toISOString()).toBe("2026-12-05T02:00:00.000Z");

    await database.db
      .delete(workspaceSchedules)
      .where(eq(workspaceSchedules.id, schedule!.id));
  });

  test.each(["once", "recurring"] as const)(
    "applies a failed dispatch to the current %s Schedule",
    async (triggerKind) => {
      const now = new Date("2026-12-04T10:00:00Z");
      const scheduleId = randomUUID();
      await database.db.insert(workspaceSchedules).values({
        id: scheduleId,
        workspaceId,
        name: "Dispatch failure",
        prompt: "Run checks",
        triggerKind,
        runAt: triggerKind === "once" ? now : null,
        cronExpression: triggerKind === "recurring" ? "0 10 * * *" : null,
        timezone: "UTC",
        agentProfileId: botProfileId,
        consecutiveFailures: 2,
        nextRunAt: now,
        createdByUserId: adminUserId,
        updatedByUserId: adminUserId,
      });

      await sweepDueSchedules(database.db, {
        now,
        dispatchRun: async () => {
          if (triggerKind === "once") {
            await database.db
              .update(workspaceSchedules)
              .set({ status: "paused", pauseReason: "Paused by owner" })
              .where(eq(workspaceSchedules.id, scheduleId));
          }
          throw new Error("Dispatch unavailable");
        },
      });
      const [run] = await database.db
        .select()
        .from(workspaceScheduleRuns)
        .where(eq(workspaceScheduleRuns.scheduleId, scheduleId));
      expect(run).toMatchObject({
        status: "failed",
        statusReason: "Dispatch unavailable",
        finishedAt: now,
      });
      const [schedule] = await database.db
        .select()
        .from(workspaceSchedules)
        .where(eq(workspaceSchedules.id, scheduleId));
      expect(schedule).toMatchObject({
        status: "paused",
        pauseReason:
          triggerKind === "once"
            ? "Paused by owner"
            : "Auto-paused after 3 consecutive failures",
        nextRunAt: null,
        consecutiveFailures: 3,
      });
    },
  );

  test("handles one-off 15-minute grace window firing vs missed recording", async () => {
    const runAt = new Date("2026-12-04T10:00:00.000Z");

    const [withinGrace] = await database.db
      .insert(workspaceSchedules)
      .values({
        workspaceId,
        name: "One-off Grace",
        prompt: "Run once",
        triggerKind: "once",
        runAt,
        timezone: "UTC",
        agentProfileId: botProfileId,
        status: "active",
        nextRunAt: runAt,
        createdByUserId: adminUserId,
        updatedByUserId: adminUserId,
      })
      .returning();

    const dispatched: string[] = [];
    const graceResult = await sweepDueSchedules(database.db, {
      now: new Date("2026-12-04T10:14:00.000Z"),
      dispatchRun: async (id) => {
        dispatched.push(id);
      },
    });
    expect(graceResult.dispatched).toHaveLength(1);

    const [graceUpdated] = await database.db
      .select()
      .from(workspaceSchedules)
      .where(eq(workspaceSchedules.id, withinGrace!.id));
    expect(graceUpdated!.status).toBe("active");
    expect(graceUpdated!.nextRunAt).toBeNull();

    const [pastGrace] = await database.db
      .insert(workspaceSchedules)
      .values({
        workspaceId,
        name: "One-off Missed",
        prompt: "Run once",
        triggerKind: "once",
        runAt,
        timezone: "UTC",
        agentProfileId: botProfileId,
        status: "active",
        nextRunAt: runAt,
        createdByUserId: adminUserId,
        updatedByUserId: adminUserId,
      })
      .returning();

    const missedResult = await sweepDueSchedules(database.db, {
      now: new Date("2026-12-04T10:20:00.000Z"),
      dispatchRun: async (id) => {
        dispatched.push(id);
      },
    });
    expect(missedResult.dispatched).toEqual(graceResult.dispatched);
    expect(missedResult.missed).toBe(1);

    const [missedUpdated] = await database.db
      .select()
      .from(workspaceSchedules)
      .where(eq(workspaceSchedules.id, pastGrace!.id));
    expect(missedUpdated!.status).toBe("completed");

    const missedRuns = await database.db
      .select()
      .from(workspaceScheduleRuns)
      .where(eq(workspaceScheduleRuns.scheduleId, pastGrace!.id));
    expect(missedRuns[0]!.status).toBe("missed");

    await database.db
      .delete(workspaceSchedules)
      .where(eq(workspaceSchedules.id, withinGrace!.id));
    await database.db
      .delete(workspaceSchedules)
      .where(eq(workspaceSchedules.id, pastGrace!.id));
  });

  test("fails closed when bot profile is disabled and auto-pauses after 3 consecutive failures", async () => {
    const [disabledBot] = await database.db
      .insert(workspaceAgentProfiles)
      .values({
        workspaceId,
        scope: "workspace_bot",
        name: "Revoked Bot",
        provider: "openai-compatible",
        model: "gpt-test",
        baseUrl: "http://127.0.0.1:1/v1",
        encryptedCredential: encryptRepositoryCredential(
          { token: "sk-revoked" },
          encryptionKey,
        ),
        enabled: false,
        allowedCapabilities: ["core"],
        createdByUserId: adminUserId,
      })
      .returning();

    const [schedule] = await database.db
      .insert(workspaceSchedules)
      .values({
        workspaceId,
        name: "Auto-pause Test",
        prompt: "Run checks",
        triggerKind: "recurring",
        cronExpression: "0 * * * *",
        timezone: "UTC",
        agentProfileId: disabledBot!.id,
        status: "active",
        nextRunAt: new Date("2026-12-04T01:00:00.000Z"),
        createdByUserId: adminUserId,
        updatedByUserId: adminUserId,
      })
      .returning();

    const noopDispatch = async () => {};

    await sweepDueSchedules(database.db, {
      now: new Date("2026-12-04T01:00:10.000Z"),
      dispatchRun: noopDispatch,
    });
    await sweepDueSchedules(database.db, {
      now: new Date("2026-12-04T02:00:10.000Z"),
      dispatchRun: noopDispatch,
    });
    await sweepDueSchedules(database.db, {
      now: new Date("2026-12-04T03:00:10.000Z"),
      dispatchRun: noopDispatch,
    });

    const [paused] = await database.db
      .select()
      .from(workspaceSchedules)
      .where(eq(workspaceSchedules.id, schedule!.id));
    expect(paused!.status).toBe("paused");
    expect(paused!.consecutiveFailures).toBe(3);
    expect(paused!.pauseReason).toBe(
      "Auto-paused after 3 consecutive failures",
    );
    expect(paused!.nextRunAt).toBeNull();

    await database.db
      .delete(workspaceSchedules)
      .where(eq(workspaceSchedules.id, schedule!.id));
  });
});
