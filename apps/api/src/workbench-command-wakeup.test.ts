import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify from "fastify";
import { eq } from "drizzle-orm";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from "vitest";
import {
  analysisSessionAttempts,
  analysisSessions,
  commandExecutions,
  commandPolicyDecisions,
  commandRequests,
  createDatabase,
  interactiveThreads,
  jobOutbox,
  migrateDatabase,
  users,
  workspaceAgentProfiles,
  workspaceMemberships,
  workspaceScheduleRuns,
  workspaceSchedules,
  workspaces,
} from "@concord/database";
import { bootstrapAdministrator } from "@concord/auth";
import { encryptRepositoryCredential } from "@concord/git";
import { commandLimits } from "@concord/contracts";
import { createApp } from "./app.js";
import { revokeWorkspaceAccess } from "./revoke-workspace-access.js";
import * as workbench from "./interactive-workbench.js";
import {
  loadWorkbenchCommandResult,
  parseWorkbenchCommandLink,
  registerPlatformExtensionRoutes,
} from "./platform-extensions.js";
import type { InteractiveSessionHandle } from "@concord/agents/interactive";
import * as interactive from "@concord/agents/interactive";

describe("parseWorkbenchCommandLink", () => {
  test("parses valid workbench:<threadId>:<taskId> links", () => {
    const threadId = randomUUID();
    expect(
      parseWorkbenchCommandLink(`workbench:${threadId}:42`, { threadId }),
    ).toEqual({ threadId, taskId: "42" });
  });

  test("rejects non-workbench, malformed, or mismatched links", () => {
    const threadId = randomUUID();
    const otherThreadId = randomUUID();
    expect(parseWorkbenchCommandLink("other:1:2")).toBeNull();
    expect(parseWorkbenchCommandLink(`workbench:${threadId}:0`)).toBeNull();
    expect(parseWorkbenchCommandLink(`workbench:not-a-uuid:1`)).toBeNull();
    expect(
      parseWorkbenchCommandLink(`workbench:${threadId}:42`, {
        threadId: otherThreadId,
      }),
    ).toBeNull();
  });
});

describe("internal Workbench command notify auth", () => {
  const internalToken = "x".repeat(40);
  let app: ReturnType<typeof Fastify>;

  beforeAll(async () => {
    app = Fastify({ logger: false });
    const fakeDb = {} as Parameters<typeof registerPlatformExtensionRoutes>[1];
    registerPlatformExtensionRoutes(app, fakeDb, {
      webOrigin: "http://web.test",
      encryptionKey: Buffer.alloc(32, 7).toString("base64"),
      pinnedAnalysisSource: async () => {
        throw new Error("unused");
      },
      internalToken,
    });
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
  });

  test("rejects missing, wrong, cookie, origin, or invalid-UUID requests with 403", async () => {
    const commandId = randomUUID();
    const missing = await app.inject({
      method: "POST",
      url: `/api/internal/workbench/commands/${commandId}/notify`,
      payload: {},
    });
    expect(missing.statusCode).toBe(403);

    const wrong = await app.inject({
      method: "POST",
      url: `/api/internal/workbench/commands/${commandId}/notify`,
      headers: { authorization: "Bearer wrong" },
      payload: {},
    });
    expect(wrong.statusCode).toBe(403);

    const withCookie = await app.inject({
      method: "POST",
      url: `/api/internal/workbench/commands/${commandId}/notify`,
      headers: {
        authorization: `Bearer ${internalToken}`,
        cookie: "concord_session=abc",
      },
      payload: {},
    });
    expect(withCookie.statusCode).toBe(403);

    const withOrigin = await app.inject({
      method: "POST",
      url: `/api/internal/workbench/commands/${commandId}/notify`,
      headers: {
        authorization: `Bearer ${internalToken}`,
        origin: "http://localhost:5173",
      },
      payload: {},
    });
    expect(withOrigin.statusCode).toBe(403);

    const badId = await app.inject({
      method: "POST",
      url: `/api/internal/workbench/commands/not-a-uuid/notify`,
      headers: { authorization: `Bearer ${internalToken}` },
      payload: {},
    });
    expect(badId.statusCode).toBe(403);
  });
});

const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)("Workbench command wakeup DB integration", () => {
  const encryptionKey = Buffer.alloc(32, 8).toString("base64");
  const internalToken = "w".repeat(40);
  const webOrigin = "http://localhost:5173";
  const database = createDatabase(url ?? "postgres://unused@localhost/unused");
  let app: Awaited<ReturnType<typeof createApp>>;
  let ownerId = "";
  let workspaceId = "";
  let profileId = "";
  let tempDir = "";

  beforeAll(async () => {
    await migrateDatabase(url!);
    tempDir = await mkdtemp(join(tmpdir(), "concord-wb-cmd-api-"));
    const ownerEmail = `wb-cmd-${randomUUID()}@example.test`;
    await bootstrapAdministrator(
      database.db,
      ownerEmail,
      "correct-horse-battery-staple",
    );
    const [owner] = await database.db
      .select()
      .from(users)
      .where(eq(users.email, ownerEmail))
      .limit(1);
    ownerId = owner!.id;

    const [ws] = await database.db
      .insert(workspaces)
      .values({
        name: `WB Cmd ${randomUUID().slice(0, 8)}`,
        slug: `wb-cmd-${randomUUID().slice(0, 8)}`,
        capabilities: ["core", "product", "delivery"],
      })
      .returning();
    workspaceId = ws!.id;
    await database.db.insert(workspaceMemberships).values({
      workspaceId,
      userId: ownerId,
      roles: ["admin"],
    });
    const [profile] = await database.db
      .insert(workspaceAgentProfiles)
      .values({
        workspaceId,
        name: "Test Profile",
        scope: "workspace_bot",
        provider: "openai",
        model: "gpt-4o",
        encryptedCredential: encryptRepositoryCredential(
          { token: "sk-test" },
          encryptionKey,
        ),
        enabled: true,
        createdByUserId: ownerId,
      })
      .returning();
    profileId = profile!.id;
  });
  beforeEach(async () => {
    app = await createApp({
      databaseUrl: url!,
      webOrigin,
      cookieSecure: false,
      repositoryEncryptionKey: encryptionKey,
      workbenchNotificationToken: internalToken,
      logger: false,
    });
  });

  afterEach(async () => {
    await app?.close();
  });
  afterAll(async () => {
    await database.pool.end();
    if (tempDir) await rm(tempDir, { recursive: true, force: true });
  });

  test.each(["completed", "running", "unrecorded"] as const)(
    "restart reopens a %s command and accepts worker notification",
    verifyRestart,
  );

  async function createCommand() {
    const [thread] = await database.db
      .insert(interactiveThreads)
      .values({
        workspaceId,
        agentProfileId: profileId,
        createdByUserId: ownerId,
        title: "Command wakeup thread",
        branch: "concord/cmd-wakeup",
        worktreePath: join(tempDir, "wt"),
        storagePath: join(tempDir, randomUUID()),
      })
      .returning();

    const [sessionRow] = await database.db
      .insert(analysisSessions)
      .values({
        workspaceId,
        requestedByUserId: ownerId,
        operationId: randomUUID(),
        origin: { kind: "task", taskId: `workbench:${thread!.id}` },
        instruction: "Workbench command: git status",
        capabilities: ["core"],
        status: "waiting_for_approval",
        attemptCount: 1,
        executionProvenance: {
          agent: "pi-durable",
          adapter: "1.8.0",
          provider: "openai",
          model: "gpt-4o",
        },
        startedAt: new Date(),
      })
      .returning();

    const [attemptRow] = await database.db
      .insert(analysisSessionAttempts)
      .values({
        workspaceId,
        analysisSessionId: sessionRow!.id,
        attemptNumber: 1,
        operationId: sessionRow!.operationId,
        status: "waiting_for_approval",
        startedAt: new Date(),
      })
      .returning();

    const commandId = randomUUID();
    const digest = "a".repeat(64);
    const now = new Date();
    await database.db.insert(commandRequests).values({
      id: commandId,
      workspaceId,
      analysisSessionId: sessionRow!.id,
      attemptId: attemptRow!.id,
      requestedByUserId: ownerId,
      generation: 1,
      agentEventIdentity: `workbench:${thread!.id}:7`,
      request: {
        version: "command-request-v1",
        workspaceId,
        analysisSessionId: sessionRow!.id,
        attemptId: attemptRow!.id,
        commandRequestId: commandId,
        generation: 1,
        command: {
          executable: "git",
          arguments: ["status"],
          workingDirectory: ".",
        },
        sources: [
          {
            kind: "context",
            availability: "unavailable",
            connectionId: null,
            sourceGeneration: null,
            snapshotId: null,
            revision: null,
          },
          {
            kind: "code",
            availability: "unavailable",
            connectionId: null,
            sourceGeneration: null,
            snapshotId: null,
            revision: null,
          },
        ],
        network: "none",
        secrets: [],
        limits: commandLimits,
        resultContractVersion: "command-result-v1",
      },
      digest,
      pinnedInputDigest: digest,
      status: "completed",
      completedAt: now,
    });

    await database.db.insert(commandPolicyDecisions).values({
      commandId,
      commandDigest: digest,
      policyVersion: "v1",
      ruleId: "allow-test",
      outcome: "allow",
      reason: "allowed",
      limits: commandLimits,
    });
    const [decision] = await database.db
      .select()
      .from(commandPolicyDecisions)
      .where(eq(commandPolicyDecisions.commandId, commandId))
      .limit(1);

    const execOpId = randomUUID();
    await database.db.insert(commandExecutions).values({
      workspaceId,
      analysisSessionId: sessionRow!.id,
      attemptId: attemptRow!.id,
      commandId,
      policyDecisionId: decision!.id,
      policyOutcome: "allow",
      appliedLimits: decision!.limits,
      commandDigest: digest,
      operationId: execOpId,
      signedBodyDigest: digest,
      state: "completed",
      result: {
        version: "command-result-v1",
        executionOperationId: execOpId,
        commandDigest: digest,
        verificationDigest: digest,
        state: "completed",
        reason: "process_exited",
        exitCode: 0,
        signal: null,
        limits: decision!.limits,
        runtime: {
          kind: "rootless-podman",
          imageDigest: `sha256:${"b".repeat(64)}`,
        },
        stdout: {
          head: " M file.ts\n",
          tail: "",
          omittedBytes: 0,
          artifact: null,
        },
        stderr: {
          head: "",
          tail: "",
          omittedBytes: 0,
          artifact: null,
        },
        diff: null,
        changedFiles: { complete: true, files: [] },
        cleanup: "completed",
        startedAt: now.toISOString(),
        completedAt: now.toISOString(),
      },
      completedAt: now,
    });

    return { thread, commandId, now, sessionId: sessionRow!.id };
  }

  test("workspace deletion cancels a running command once after member revocation", async () => {
    const { commandId, sessionId } = await createCommand();
    await database.db.transaction(async (tx) => {
      await tx
        .update(analysisSessions)
        .set({ status: "running" })
        .where(eq(analysisSessions.id, sessionId));
      await tx
        .update(commandExecutions)
        .set({ state: "running", completedAt: null, result: null })
        .where(eq(commandExecutions.commandId, commandId));
      await revokeWorkspaceAccess(tx, workspaceId, ownerId, ownerId);
      await revokeWorkspaceAccess(tx, workspaceId, null, ownerId);
      await revokeWorkspaceAccess(tx, workspaceId, null, ownerId);
      const jobs = await tx
        .select()
        .from(jobOutbox)
        .where(eq(jobOutbox.queue, "command-cancel"));
      expect(
        jobs.filter((job) => job.payload.commandId === commandId),
      ).toHaveLength(1);
    });
  });

  async function verifyRestart(state: "completed" | "running" | "unrecorded") {
    const terminalAtRestart = state === "completed";
    const { thread, commandId, now } = await createCommand();
    const loaded = await loadWorkbenchCommandResult(database.db, commandId);
    expect(loaded).toEqual({
      commandId,
      status: "completed",
      exitCode: 0,
      signal: null,
      reason: "process_exited",
      stdout: " M file.ts\n",
    });

    const signalCommandResult = vi
      .fn<InteractiveSessionHandle["signalCommandResult"]>()
      .mockResolvedValueOnce("delivered")
      .mockResolvedValue("duplicate");
    let journalReadFailed = false;
    const journal = vi
      .spyOn(interactive, "readWorkbenchCommandsToResume")
      .mockImplementation(async (path) => {
        if (path !== thread!.storagePath) return [];
        if (terminalAtRestart && !journalReadFailed) {
          journalReadFailed = true;
          throw new Error("Temporary journal read failure");
        }
        return [
          {
            commandId: state === "unrecorded" ? randomUUID() : commandId,
            taskId: "7",
          },
        ];
      });
    const openSpy = vi
      .spyOn(workbench, "getOrOpenInteractiveSession")
      .mockResolvedValue({
        signalCommandResult,
        subscribe: async () => () => {},
        closed: Promise.resolve({ kind: "ended" }),
      } as unknown as InteractiveSessionHandle);

    try {
      if (!terminalAtRestart) {
        await database.db
          .update(commandRequests)
          .set({ status: "running", completedAt: null })
          .where(eq(commandRequests.id, commandId));
      }
      await app.listen({ host: "127.0.0.1", port: 0 });
      await expect
        .poll(() => openSpy.mock.calls.length, { timeout: 5000 })
        .toBe(1);
      if (terminalAtRestart) {
        expect(signalCommandResult).toHaveBeenCalledWith("7", loaded);
      } else {
        expect(signalCommandResult).not.toHaveBeenCalled();
        await database.db
          .update(commandRequests)
          .set({ status: "completed", completedAt: now })
          .where(eq(commandRequests.id, commandId));
      }
      signalCommandResult.mockClear();
      const notify = () =>
        app.inject({
          method: "POST",
          url: `/api/internal/workbench/commands/${commandId}/notify`,
          headers: { authorization: `Bearer ${internalToken}` },
          payload: {},
        });
      if (!terminalAtRestart) {
        const first = await notify();
        expect(first.json()).toEqual({
          notified: true,
          delivered: true,
          status: "delivered",
        });
      }
      let scheduledRunId: string | undefined;
      if (terminalAtRestart) {
        const [schedule] = await database.db
          .insert(workspaceSchedules)
          .values({
            workspaceId,
            name: "Command wakeup",
            prompt: "Check the worktree",
            triggerKind: "once",
            timezone: "UTC",
            runAt: now,
          })
          .returning();
        const [run] = await database.db
          .insert(workspaceScheduleRuns)
          .values({
            workspaceId,
            scheduleId: schedule!.id,
            threadId: thread!.id,
            triggerSource: "manual",
            scheduledFor: now,
            status: "waiting_for_attention",
            statusReason: "Waiting for command approval",
          })
          .returning();
        scheduledRunId = run!.id;
        await database.db
          .update(interactiveThreads)
          .set({ scheduleId: schedule!.id, scheduleRunId: scheduledRunId })
          .where(eq(interactiveThreads.id, thread!.id));
      }
      const response = await notify();
      expect(response.statusCode, response.body).toBe(200);
      expect(response.json()).toEqual({
        notified: true,
        delivered: false,
        status: "duplicate",
      });
      expect(signalCommandResult).toHaveBeenCalledWith("7", loaded);
      if (scheduledRunId) {
        const [run] = await database.db
          .select()
          .from(workspaceScheduleRuns)
          .where(eq(workspaceScheduleRuns.id, scheduledRunId));
        expect(run).toMatchObject({ status: "running", statusReason: null });
      }
    } finally {
      journal.mockRestore();
      openSpy.mockRestore();
    }
  }
});
