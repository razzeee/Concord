import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { and, desc, eq } from "drizzle-orm";
import {
  analysisSessionAttempts,
  analysisSessions,
  auditEvents,
  commandRequests,
  createDatabase,
  gitForgeConnections,
  interactiveThreads,
  migrateDatabase,
  repositoryConnections,
  users,
  workspaceAgentProfiles,
  workspaceMemberships,
  workspaceScheduleRuns,
  workspaces,
} from "@concord/database";
import {
  createGitForgeProvider,
  encryptRepositoryCredential,
} from "@concord/git";
import {
  bootstrapAdministrator,
  createSession,
  sessionCookieName,
} from "@concord/auth";
import type {
  InteractiveSessionHandle,
  InteractiveThreadView,
} from "@concord/agents/interactive";
import * as workbench from "./interactive-workbench.js";
import { createApp } from "./app.js";
import {
  attachRunMonitor,
  syncScheduledRunStatusForThread,
} from "./schedules.js";

const url = process.env.TEST_DATABASE_URL;

function makeFakeSessionHandle(initial?: Partial<InteractiveThreadView>) {
  let view: InteractiveThreadView = {
    pendingQuestions: [],
    busy: true,
    streamingText: "",
    activeTools: [],
    queuedInputs: 0,
    runFailure: null,
    beforeEntryId: null,
    hasEarlier: false,
    items: [],
    ...initial,
  };
  const listeners = new Set<(v: InteractiveThreadView) => void>();
  let resolveClosed!: (
    value: Awaited<InteractiveSessionHandle["closed"]>,
  ) => void;
  const closed: InteractiveSessionHandle["closed"] = new Promise((resolve) => {
    resolveClosed = resolve;
  });
  const handle: InteractiveSessionHandle & {
    emit: (patch: Partial<InteractiveThreadView>) => void;
    aborted: boolean;
    abortedBy?: string;
    submitted: string[];
  } = {
    closed,
    conversation: {} as InteractiveSessionHandle["conversation"],
    aborted: false,
    submitted: [],
    emit(patch) {
      view = { ...view, ...patch };
      for (const l of listeners) l(view);
    },
    async snapshot() {
      return view;
    },
    async entries() {
      return { items: [], beforeEntryId: null, hasEarlier: false };
    },
    async subscribe(onUpdate) {
      listeners.add(onUpdate);
      return async () => {
        listeners.delete(onUpdate);
      };
    },
    async submit(content) {
      this.submitted.push(content);
      return { submissionId: randomUUID() };
    },
    async getEntryImage() {
      return null;
    },
    async continue() {
      return { submissionId: randomUUID() };
    },
    async compactAndContinue() {
      return {
        taskId: randomUUID(),
        done: Promise.resolve({ submissionId: randomUUID() }),
      };
    },
    async respond(taskId, _response) {
      const idx = view.pendingQuestions.findIndex((q) => q.taskId === taskId);
      if (idx === -1) return "not_found";
      view = {
        ...view,
        pendingQuestions: view.pendingQuestions.filter(
          (q) => q.taskId !== taskId,
        ),
        busy: true,
      };
      for (const l of listeners) l(view);
      return "delivered";
    },
    async signalCommandResult() {
      return "delivered";
    },
    async abort(actorId) {
      this.aborted = true;
      this.abortedBy = actorId;
      view = { ...view, busy: false };
      for (const l of listeners) l(view);
    },
    async compact() {
      return { taskId: randomUUID() };
    },
    async reset() {},
    getModel() {
      return { provider: "openai-compatible", model: "gpt-test" };
    },
    async setModel() {},
    async close() {
      resolveClosed({ kind: "closed" });
    },
  };
  return handle;
}

describe.skipIf(!url)("Workspace Schedules API integration", () => {
  const encryptionKey = Buffer.alloc(32, 7).toString("base64");
  const internalToken = "a".repeat(48);
  const database = createDatabase(url ?? "postgres://unused@localhost/unused");
  let app: Awaited<ReturnType<typeof createApp>>;
  let worktreeTempDir = "";

  const password = "correct-horse-battery-staple";
  let adminUserId = "";
  let poUserId = "";
  let designerUserId = "";
  let engineerUserId = "";
  let viewerUserId = "";

  let adminCookie = "";
  let poCookie = "";
  let designerCookie = "";
  let engineerCookie = "";
  let viewerCookie = "";

  let workspaceId = "";
  let noRepoWorkspaceId = "";
  let botProfileId = "";
  let disabledBotProfileId = "";
  let personalProfileId = "";

  beforeAll(async () => {
    await migrateDatabase(url!);
    worktreeTempDir = await mkdtemp(join(tmpdir(), "concord-sched-api-"));

    const adminEmail = `sched-admin-${randomUUID()}@example.test`;
    await bootstrapAdministrator(database.db, adminEmail, password);
    const [admin] = await database.db
      .select()
      .from(users)
      .where(eq(users.email, adminEmail));
    adminUserId = admin!.id;

    const createRoleUser = async (name: string) => {
      const [u] = await database.db
        .insert(users)
        .values({
          name,
          email: `${name.toLowerCase()}-${randomUUID()}@example.test`,
          passwordHash: admin!.passwordHash,
          isAdministrator: false,
        })
        .returning();
      return u!.id;
    };

    poUserId = await createRoleUser("PO");
    designerUserId = await createRoleUser("Designer");
    engineerUserId = await createRoleUser("Engineer");
    viewerUserId = await createRoleUser("Viewer");

    const [ws] = await database.db
      .insert(workspaces)
      .values({
        name: "Schedules WS",
        slug: `sched-ws-${randomUUID().slice(0, 8)}`,
        capabilities: ["core", "product", "design", "delivery"],
      })
      .returning();
    workspaceId = ws!.id;

    const [noRepoWs] = await database.db
      .insert(workspaces)
      .values({
        name: "No Repo WS",
        slug: `norepo-ws-${randomUUID().slice(0, 8)}`,
        capabilities: ["core"],
      })
      .returning();
    noRepoWorkspaceId = noRepoWs!.id;

    await database.db.insert(workspaceMemberships).values([
      { workspaceId, userId: adminUserId, role: "admin" },
      { workspaceId, userId: poUserId, role: "product_owner" },
      { workspaceId, userId: designerUserId, role: "designer" },
      { workspaceId, userId: engineerUserId, role: "engineer" },
      { workspaceId, userId: viewerUserId, role: "viewer" },
      { workspaceId: noRepoWorkspaceId, userId: adminUserId, role: "admin" },
    ]);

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
        accountId: 1,
        accountUsername: "concord-bot",
      })
      .returning();

    await database.db.insert(repositoryConnections).values({
      workspaceId,
      kind: "primary_application",
      gitForgeConnectionId: forgejo!.id,
      externalRepositoryId: 101,
      fullName: "acme/app",
      url: "http://127.0.0.1:1/acme/app.git",
      ref: "main",
      defaultBranch: "main",
      status: "current",
    });

    const encryptedCred = encryptRepositoryCredential(
      { token: "sk-test" },
      encryptionKey,
    );

    const [bot] = await database.db
      .insert(workspaceAgentProfiles)
      .values({
        workspaceId,
        scope: "workspace_bot",
        name: "Workspace Maintainer Bot",
        provider: "openai-compatible",
        model: "gpt-test",
        baseUrl: "http://127.0.0.1:1/v1",
        encryptedCredential: encryptedCred,
        enabled: true,
        allowedCapabilities: ["core"],
        createdByUserId: adminUserId,
      })
      .returning();
    botProfileId = bot!.id;

    const [disabledBot] = await database.db
      .insert(workspaceAgentProfiles)
      .values({
        workspaceId,
        scope: "workspace_bot",
        name: "Disabled Bot",
        provider: "openai-compatible",
        model: "gpt-test",
        baseUrl: "http://127.0.0.1:1/v1",
        encryptedCredential: encryptedCred,
        enabled: false,
        allowedCapabilities: ["core"],
        createdByUserId: adminUserId,
      })
      .returning();
    disabledBotProfileId = disabledBot!.id;

    const [personal] = await database.db
      .insert(workspaceAgentProfiles)
      .values({
        workspaceId,
        scope: "user_agent",
        ownerUserId: engineerUserId,
        name: "Personal Agent",
        provider: "openai-compatible",
        model: "gpt-test",
        baseUrl: "http://127.0.0.1:1/v1",
        encryptedCredential: encryptedCred,
        enabled: true,
        allowedCapabilities: ["core"],
        createdByUserId: engineerUserId,
      })
      .returning();
    personalProfileId = personal!.id;

    const cookieFor = async (userId: string) =>
      `${sessionCookieName}=${(await createSession(database.db, userId)).token}`;
    adminCookie = await cookieFor(adminUserId);
    poCookie = await cookieFor(poUserId);
    designerCookie = await cookieFor(designerUserId);
    engineerCookie = await cookieFor(engineerUserId);
    viewerCookie = await cookieFor(viewerUserId);

    app = await createApp({
      databaseUrl: url!,
      webOrigin: "http://localhost:4180",
      publicApiUrl: "http://localhost:4100",
      cookieSecure: false,
      repositoryEncryptionKey: encryptionKey,
      gitForgeProviderFactory: createGitForgeProvider,
      runnerVerificationToken: internalToken,
      logger: false,
    });
  });

  afterAll(async () => {
    vi.restoreAllMocks();
    await app?.close();
    if (workspaceId) {
      await database.db
        .delete(workspaces)
        .where(eq(workspaces.id, workspaceId));
    }
    if (noRepoWorkspaceId) {
      await database.db
        .delete(workspaces)
        .where(eq(workspaces.id, noRepoWorkspaceId));
    }
    await database.pool.end();
    if (worktreeTempDir) {
      await rm(worktreeTempDir, { recursive: true, force: true });
    }
  });

  test("reports missing primary application repo and blocks schedule creation", async () => {
    const listRes = await app.inject({
      method: "GET",
      url: `/api/workspaces/${noRepoWorkspaceId}/schedules`,
      headers: { cookie: adminCookie },
    });
    expect(listRes.statusCode, listRes.body).toBe(200);
    expect(listRes.json()).toMatchObject({
      schedules: [],
      attentionCount: 0,
      hasPrimaryApplicationRepository: false,
    });

    const createRes = await app.inject({
      method: "POST",
      url: `/api/workspaces/${noRepoWorkspaceId}/schedules`,
      headers: { cookie: adminCookie },
      payload: {
        name: "Nightly check",
        prompt: "Check repo health",
        triggerKind: "recurring",
        cronExpression: "0 2 * * *",
        timezone: "UTC",
        agentProfileId: botProfileId,
      },
    });
    expect(createRes.statusCode).toBe(400);
    expect(createRes.json().error.code).toBe("repository_not_configured");
  });

  test("previews cadence summary and next 3 runs, and rejects invalid cron or past one-off", async () => {
    const okRes = await app.inject({
      method: "POST",
      url: `/api/workspaces/${workspaceId}/schedules/preview`,
      headers: { cookie: viewerCookie },
      payload: {
        triggerKind: "recurring",
        cronExpression: "0 2 * * *",
        timezone: "America/New_York",
      },
    });
    expect(okRes.statusCode).toBe(200);
    const okBody = okRes.json();
    expect(okBody.valid).toBe(true);
    expect(okBody.cadenceSummary).toBe("Every day at 02:00 America/New_York");
    expect(okBody.nextRuns).toHaveLength(3);

    const badCron = await app.inject({
      method: "POST",
      url: `/api/workspaces/${workspaceId}/schedules/preview`,
      headers: { cookie: viewerCookie },
      payload: {
        triggerKind: "recurring",
        cronExpression: "99 99 * * *",
        timezone: "UTC",
      },
    });
    expect(badCron.statusCode).toBe(200);
    expect(badCron.json().valid).toBe(false);

    const pastOnce = await app.inject({
      method: "POST",
      url: `/api/workspaces/${workspaceId}/schedules/preview`,
      headers: { cookie: viewerCookie },
      payload: {
        triggerKind: "once",
        runAt: "2020-01-01T00:00:00.000Z",
        timezone: "UTC",
      },
    });
    expect(pastOnce.statusCode).toBe(200);
    expect(pastOnce.json().valid).toBe(false);
  });

  test("enforces 5-role RBAC, bot-only validation, CRUD, pause/resume, and audit logging", async () => {
    const personalRes = await app.inject({
      method: "POST",
      url: `/api/workspaces/${workspaceId}/schedules`,
      headers: { cookie: engineerCookie },
      payload: {
        name: "Personal attempt",
        prompt: "Run audit",
        triggerKind: "recurring",
        cronExpression: "0 2 * * *",
        timezone: "UTC",
        agentProfileId: personalProfileId,
      },
    });
    expect(personalRes.statusCode).toBe(400);
    expect(personalRes.json().error.code).toBe("personal_agent_forbidden");

    const disabledRes = await app.inject({
      method: "POST",
      url: `/api/workspaces/${workspaceId}/schedules`,
      headers: { cookie: engineerCookie },
      payload: {
        name: "Disabled bot attempt",
        prompt: "Run audit",
        triggerKind: "recurring",
        cronExpression: "0 2 * * *",
        timezone: "UTC",
        agentProfileId: disabledBotProfileId,
      },
    });
    expect(disabledRes.statusCode).toBe(400);
    expect(disabledRes.json().error.code).toBe("agent_profile_disabled");

    const viewerCreate = await app.inject({
      method: "POST",
      url: `/api/workspaces/${workspaceId}/schedules`,
      headers: { cookie: viewerCookie },
      payload: {
        name: "Viewer attempt",
        prompt: "Run audit",
        triggerKind: "recurring",
        cronExpression: "0 2 * * *",
        timezone: "UTC",
        agentProfileId: botProfileId,
      },
    });
    expect(viewerCreate.statusCode).toBe(403);

    const poCreate = await app.inject({
      method: "POST",
      url: `/api/workspaces/${workspaceId}/schedules`,
      headers: { cookie: poCookie },
      payload: {
        name: "Context drift check",
        prompt: "Check canonical context against code",
        triggerKind: "recurring",
        cronExpression: "0 6 * * *",
        timezone: "UTC",
        agentProfileId: botProfileId,
        baseBranch: "main",
      },
    });
    expect(poCreate.statusCode).toBe(201);
    const created = poCreate.json();
    expect(created.name).toBe("Context drift check");
    expect(created.status).toBe("active");
    expect(created.nextRunAt).toBeTruthy();

    const viewerList = await app.inject({
      method: "GET",
      url: `/api/workspaces/${workspaceId}/schedules`,
      headers: { cookie: viewerCookie },
    });
    expect(viewerList.statusCode).toBe(200);
    expect(
      viewerList
        .json()
        .schedules.some((s: { id: string }) => s.id === created.id),
    ).toBe(true);

    const editRes = await app.inject({
      method: "PATCH",
      url: `/api/workspaces/${workspaceId}/schedules/${created.id}`,
      headers: { cookie: designerCookie },
      payload: {
        cronExpression: "0 7 * * 1",
        expectedUpdatedAt: created.updatedAt,
      },
    });
    expect(editRes.statusCode).toBe(200);
    expect(editRes.json().cadenceSummary).toBe("Mondays at 07:00 UTC");

    const conflictRes = await app.inject({
      method: "PATCH",
      url: `/api/workspaces/${workspaceId}/schedules/${created.id}`,
      headers: { cookie: poCookie },
      payload: {
        name: "Stale overwrite",
        expectedUpdatedAt: created.updatedAt,
      },
    });
    expect(conflictRes.statusCode).toBe(409);
    expect(conflictRes.json().error.code).toBe("schedule_conflict");

    const pauseRes = await app.inject({
      method: "POST",
      url: `/api/workspaces/${workspaceId}/schedules/${created.id}/pause`,
      headers: { cookie: designerCookie },
    });
    expect(pauseRes.statusCode).toBe(200);
    expect(pauseRes.json().status).toBe("paused");
    expect(pauseRes.json().nextRunAt).toBeNull();

    const resumeRes = await app.inject({
      method: "POST",
      url: `/api/workspaces/${workspaceId}/schedules/${created.id}/resume`,
      headers: { cookie: adminCookie },
    });
    expect(resumeRes.statusCode).toBe(200);
    expect(resumeRes.json().status).toBe("active");
    expect(resumeRes.json().nextRunAt).toBeTruthy();

    const audits = await database.db
      .select()
      .from(auditEvents)
      .where(
        and(
          eq(auditEvents.workspaceId, workspaceId),
          eq(auditEvents.targetId, created.id),
        ),
      )
      .orderBy(desc(auditEvents.createdAt));
    const actions = audits.map((a) => a.action);
    expect(actions).toEqual(
      expect.arrayContaining([
        "schedule.created",
        "schedule.updated",
        "schedule.paused",
        "schedule.resumed",
      ]),
    );
  });

  test("manual Run now, branch naming, parked question split RBAC, cancel, no-op cleanup, and thread-preserving delete", async () => {
    const fakeSession = makeFakeSessionHandle();
    const removeWorktreeSpy = vi
      .spyOn(workbench, "removeSessionWorktree")
      .mockResolvedValue(undefined);
    vi.spyOn(workbench, "createSessionWorktree").mockImplementation(
      async (input) => ({
        barePath: join(worktreeTempDir, "bare.git"),
        worktreePath: join(worktreeTempDir, "wt", input.threadId),
        storagePath: join(worktreeTempDir, "st", input.threadId),
        baseRevision: "a".repeat(40),
      }),
    );
    vi.spyOn(workbench, "getOrOpenInteractiveSession").mockResolvedValue(
      fakeSession,
    );
    vi.spyOn(workbench, "readWorktreeDiff").mockResolvedValue({
      changedFiles: [],
      diff: "",
      headSha: "a".repeat(40),
    });
    vi.spyOn(workbench, "closeInteractiveSession").mockResolvedValue(undefined);

    const createRes = await app.inject({
      method: "POST",
      url: `/api/workspaces/${workspaceId}/schedules`,
      headers: { cookie: adminCookie },
      payload: {
        name: "Nightly test cleanup",
        prompt: "Clean flaky tests",
        triggerKind: "recurring",
        cronExpression: "0 2 * * *",
        timezone: "UTC",
        agentProfileId: botProfileId,
      },
    });
    expect(createRes.statusCode).toBe(201);
    const schedule = createRes.json();

    const runRes = await app.inject({
      method: "POST",
      url: `/api/workspaces/${workspaceId}/schedules/${schedule.id}/run-now`,
      headers: { cookie: poCookie },
    });
    expect(runRes.statusCode, runRes.body).toBe(201);
    const { run, threadId } = runRes.json();
    expect(threadId).toBeTruthy();
    expect(run.triggerSource).toBe("manual");
    expect(run.triggeredByUserId).toBe(poUserId);
    expect(run.branch).toMatch(
      /^concord\/schedule-nightly-test-cleanup-[a-f0-9]{6}$/,
    );

    const threadsRes = await app.inject({
      method: "GET",
      url: `/api/workspaces/${workspaceId}/workbench/threads`,
      headers: { cookie: poCookie },
    });
    expect(threadsRes.statusCode).toBe(200);
    const listedThread = threadsRes
      .json()
      .find((t: { id: string }) => t.id === threadId);
    expect(listedThread).toMatchObject({
      scheduleId: schedule.id,
      scheduleName: "Nightly test cleanup",
      scheduleRunId: run.id,
    });

    const taskId = "question-task-1";
    fakeSession.emit({
      busy: false,
      pendingQuestions: [
        {
          taskId,
          createdAt: new Date().toISOString(),
          questions: [
            {
              id: "q1",
              question: "Delete unused fixture?",
              header: "Cleanup",
              options: [
                { label: "Yes", description: "Remove it" },
                { label: "No", description: "Keep it" },
              ],
            },
          ],
        },
      ],
    });
    await syncScheduledRunStatusForThread(
      database.db,
      threadId,
      async () => new Map(),
      await fakeSession.snapshot(),
    );

    const waitingDetail = await app.inject({
      method: "GET",
      url: `/api/workspaces/${workspaceId}/schedules/${schedule.id}`,
      headers: { cookie: poCookie },
    });
    expect(waitingDetail.json().schedule.needsAttention).toBe(true);
    expect(waitingDetail.json().schedule.attentionKind).toBe("question");
    expect(waitingDetail.json().runs[0].status).toBe("waiting_for_attention");

    await database.db.insert(workspaceScheduleRuns).values({
      workspaceId,
      scheduleId: schedule.id,
      triggerSource: "scheduled",
      scheduledFor: new Date(),
      status: "skipped",
      statusReason: "Skipped because a previous run is still active.",
      finishedAt: new Date(),
    });
    const listAfterSkip = await app.inject({
      method: "GET",
      url: `/api/workspaces/${workspaceId}/schedules`,
      headers: { cookie: poCookie },
    });
    const skippedSchedule = listAfterSkip
      .json()
      .schedules.find((s: { id: string }) => s.id === schedule.id);
    expect(skippedSchedule.needsAttention).toBe(true);
    expect(skippedSchedule.attentionKind).toBe("question");
    expect(skippedSchedule.attentionThreadId).toBe(threadId);

    const viewerAnswer = await app.inject({
      method: "POST",
      url: `/api/workspaces/${workspaceId}/workbench/threads/${threadId}/questions/${taskId}/respond`,
      headers: { cookie: viewerCookie },
      payload: { kind: "answered", answers: [{ id: "q1", values: ["Yes"] }] },
    });
    expect(viewerAnswer.statusCode).toBe(403);

    const poAnswer = await app.inject({
      method: "POST",
      url: `/api/workspaces/${workspaceId}/workbench/threads/${threadId}/questions/${taskId}/respond`,
      headers: { cookie: poCookie },
      payload: { kind: "answered", answers: [{ id: "q1", values: ["Yes"] }] },
    });
    expect(poAnswer.statusCode).toBe(200);
    expect(poAnswer.json()).toEqual({ responded: true });

    const resumedDetail = await app.inject({
      method: "GET",
      url: `/api/workspaces/${workspaceId}/schedules/${schedule.id}`,
      headers: { cookie: poCookie },
    });
    expect(
      resumedDetail.json().runs.find((r: { id: string }) => r.id === run.id)
        .status,
    ).toBe("running");

    const poPushPr = await app.inject({
      method: "POST",
      url: `/api/workspaces/${workspaceId}/workbench/threads/${threadId}/push-pr`,
      headers: { cookie: poCookie },
      payload: {},
    });
    expect(poPushPr.statusCode).toBe(403);

    const cmdSessionId = randomUUID();
    const cmdAttemptId = randomUUID();
    const cmdId = randomUUID();
    await database.db.insert(analysisSessions).values({
      id: cmdSessionId,
      workspaceId,
      requestedByUserId: engineerUserId,
      operationId: randomUUID(),
      origin: { kind: "task", taskId: `workbench:${threadId}` },
      instruction: "Workbench command: pnpm test",
      capabilities: ["core"],
      status: "running",
      attemptCount: 1,
      executionProvenance: {
        agent: "pi-durable",
        adapter: "test",
        provider: "openai-compatible",
        model: "gpt-test",
      },
    });
    await database.db.insert(analysisSessionAttempts).values({
      id: cmdAttemptId,
      workspaceId,
      analysisSessionId: cmdSessionId,
      attemptNumber: 1,
      operationId: randomUUID(),
      status: "running",
    });
    await database.db.insert(commandRequests).values({
      id: cmdId,
      workspaceId,
      analysisSessionId: cmdSessionId,
      attemptId: cmdAttemptId,
      requestedByUserId: engineerUserId,
      generation: 1,
      agentEventIdentity: `workbench:${threadId}:cmd1`,
      digest: "b".repeat(64),
      pinnedInputDigest: "c".repeat(64),
      status: "waiting_for_approval",
      request: {
        version: "command-request-v1",
        workspaceId,
        analysisSessionId: cmdSessionId,
        attemptId: cmdAttemptId,
        commandRequestId: cmdId,
        generation: 1,
        command: {
          workingDirectory: ".",
          executable: "pnpm",
          arguments: ["test"],
        },
        sources: [],
        network: "none",
        secrets: [],
        limits: {
          timeoutSeconds: 60,
          maxMemoryMb: 512,
          maxCpuMillis: 1000,
          maxDiskMb: 256,
          maxOutputBytes: 65536,
        },
        resultContractVersion: "command-result-v1",
      },
    });

    await syncScheduledRunStatusForThread(
      database.db,
      threadId,
      async () => new Map([[threadId, 1]]),
      { ...(await fakeSession.snapshot()), pendingQuestions: [] },
    );
    const approvalDetail = await app.inject({
      method: "GET",
      url: `/api/workspaces/${workspaceId}/schedules/${schedule.id}`,
      headers: { cookie: poCookie },
    });
    expect(approvalDetail.json().schedule.needsAttention).toBe(true);
    expect(approvalDetail.json().schedule.attentionKind).toBe("approval");
    expect(
      approvalDetail.json().runs.find((r: { id: string }) => r.id === run.id)
        .status,
    ).toBe("waiting_for_attention");

    const poApproveCommand = await app.inject({
      method: "POST",
      url: `/api/workspaces/${workspaceId}/analysis-sessions/${cmdSessionId}/commands/${cmdId}/approve`,
      headers: { cookie: poCookie, origin: "http://localhost:4180" },
      payload: {},
    });
    expect(poApproveCommand.statusCode).toBe(403);

    const designerApproveCommand = await app.inject({
      method: "POST",
      url: `/api/workspaces/${workspaceId}/analysis-sessions/${cmdSessionId}/commands/${cmdId}/approve`,
      headers: { cookie: designerCookie, origin: "http://localhost:4180" },
      payload: {},
    });
    expect(designerApproveCommand.statusCode).toBe(403);

    await fakeSession.close();
    const recovered = makeFakeSessionHandle();
    await attachRunMonitor(
      database.db,
      async () => new Map(),
      run.id,
      threadId,
      recovered,
      true,
    );
    recovered.emit({ busy: false });
    await vi.waitFor(() => expect(removeWorktreeSpy).toHaveBeenCalled());
    expect(removeWorktreeSpy).toHaveBeenCalledWith(
      workspaceId,
      expect.any(String),
      run.branch,
    );

    const completedDetail = await app.inject({
      method: "GET",
      url: `/api/workspaces/${workspaceId}/schedules/${schedule.id}`,
      headers: { cookie: adminCookie },
    });
    const completedRun = completedDetail
      .json()
      .runs.find((r: { id: string }) => r.id === run.id);
    expect(completedRun.status).toBe("completed");
    expect(completedRun.worktreeCleaned).toBe(true);

    const run2Res = await app.inject({
      method: "POST",
      url: `/api/workspaces/${workspaceId}/schedules/${schedule.id}/run-now`,
      headers: { cookie: engineerCookie },
    });
    expect(run2Res.statusCode).toBe(201);
    const run2 = run2Res.json().run;
    const dispatch = () =>
      app.inject({
        method: "POST",
        url: `/api/internal/schedules/runs/${run2.id}/execute`,
        headers: { authorization: `Bearer ${internalToken}` },
        payload: {},
      });
    const submitAfterRestart = vi.spyOn(fakeSession, "submit");
    const createCount = vi.mocked(workbench.createSessionWorktree).mock.calls
      .length;
    await database.db
      .update(workspaceScheduleRuns)
      .set({ status: "queued" })
      .where(eq(workspaceScheduleRuns.id, run2.id));
    expect((await dispatch()).json().run.status).toBe("running");
    expect((await dispatch()).json().run.status).toBe("running");
    expect(submitAfterRestart).toHaveBeenCalledTimes(1);
    expect(submitAfterRestart).toHaveBeenCalledWith(
      schedule.prompt,
      "follow-up",
      { id: engineerUserId, requestId: run2.id },
    );
    expect(workbench.createSessionWorktree).toHaveBeenCalledTimes(createCount);
    submitAfterRestart.mockRestore();

    const cancelRes = await app.inject({
      method: "POST",
      url: `/api/workspaces/${workspaceId}/schedules/${schedule.id}/runs/${run2.id}/cancel`,
      headers: { cookie: designerCookie },
    });
    expect(cancelRes.statusCode).toBe(200);
    expect(cancelRes.json().run.status).toBe("cancelled");
    expect(fakeSession.aborted).toBe(true);
    expect(fakeSession.abortedBy).toBe(designerUserId);
    const respond = vi.spyOn(fakeSession, "respond");
    const closedQuestion = await app.inject({
      method: "POST",
      url: `/api/workspaces/${workspaceId}/workbench/threads/${run2.threadId}/questions/closed/respond`,
      headers: { cookie: engineerCookie },
      payload: { kind: "dismissed" },
    });
    expect(closedQuestion.statusCode).toBe(409);
    expect(respond).not.toHaveBeenCalled();

    const createWorktree = vi.mocked(workbench.createSessionWorktree);
    const create = createWorktree.getMockImplementation()!;
    const submit = vi.spyOn(fakeSession, "submit");
    createWorktree.mockImplementationOnce(async (input) => {
      const [queued] = await database.db
        .select()
        .from(workspaceScheduleRuns)
        .where(
          and(
            eq(workspaceScheduleRuns.scheduleId, schedule.id),
            eq(workspaceScheduleRuns.status, "queued"),
          ),
        );
      const cancelled = await app.inject({
        method: "POST",
        url: `/api/workspaces/${workspaceId}/schedules/${schedule.id}/runs/${queued!.id}/cancel`,
        headers: { cookie: designerCookie },
      });
      expect(cancelled.json().run.status).toBe("cancelled");
      return create(input);
    });
    const cancelledDuringSetup = await app.inject({
      method: "POST",
      url: `/api/workspaces/${workspaceId}/schedules/${schedule.id}/run-now`,
      headers: { cookie: engineerCookie },
    });
    expect(cancelledDuringSetup.statusCode).toBe(201);
    expect(cancelledDuringSetup.json().run.status).toBe("cancelled");
    expect(submit).not.toHaveBeenCalled();

    const deleteRes = await app.inject({
      method: "DELETE",
      url: `/api/workspaces/${workspaceId}/schedules/${schedule.id}`,
      headers: { cookie: adminCookie },
    });
    expect(deleteRes.statusCode).toBe(200);

    const [preservedThread] = await database.db
      .select()
      .from(interactiveThreads)
      .where(eq(interactiveThreads.id, threadId));
    expect(preservedThread).toBeTruthy();
    expect(preservedThread!.scheduleId).toBeNull();
  });

  test("fails closed when workspace is archived and rejects unauthorized internal dispatch", async () => {
    await database.db
      .update(workspaces)
      .set({ archivedAt: new Date() })
      .where(eq(workspaces.id, workspaceId));

    try {
      const archivedCreate = await app.inject({
        method: "POST",
        url: `/api/workspaces/${workspaceId}/schedules`,
        headers: { cookie: adminCookie },
        payload: {
          name: "Archived attempt",
          prompt: "Should fail",
          triggerKind: "recurring",
          cronExpression: "0 2 * * *",
          timezone: "UTC",
          agentProfileId: botProfileId,
        },
      });
      expect(archivedCreate.statusCode).toBe(403);
      expect(archivedCreate.json().error.code).toBe("workspace_archived");
    } finally {
      await database.db
        .update(workspaces)
        .set({ archivedAt: null })
        .where(eq(workspaces.id, workspaceId));
    }

    const badInternal = await app.inject({
      method: "POST",
      url: `/api/internal/schedules/runs/${randomUUID()}/execute`,
      headers: { authorization: "Bearer wrong" },
      payload: {},
    });
    expect(badInternal.statusCode).toBe(403);

    const cookieInternal = await app.inject({
      method: "POST",
      url: `/api/internal/schedules/runs/${randomUUID()}/execute`,
      headers: {
        authorization: `Bearer ${internalToken}`,
        cookie: adminCookie,
      },
      payload: {},
    });
    expect(cookieInternal.statusCode).toBe(403);
  });
});
