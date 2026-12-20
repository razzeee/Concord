import { execFile, execFileSync } from "node:child_process";
import { promisify } from "node:util";
import { createHmac, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { locks } from "node:worker_threads";
import {
  commandLimits,
  scheduleWebhookSettingsSchema,
  scheduleRunSummarySchema,
  type ScheduleDetailResponse,
  type ScheduleRunStatus,
  type ScheduleStatus,
  type ScheduleWebhookReceipt,
} from "@concord/contracts";
import { differs, oracleProperty, pass } from "@tanstack/oracles";
import fc from "fast-check";
import { workbenchActions } from "./workbench-actions.js";
import {
  scheduleDispatchToken,
  workbenchNotificationToken,
} from "@concord/commands/protocol";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { and, desc, eq } from "drizzle-orm";
import {
  analysisSessionAttempts,
  analysisSessions,
  applicationIndexRuns,
  auditEvents,
  commandPolicyDecisions,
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
  workspaceSchedules,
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
import { pinWorkbenchCommandApplication } from "./workbench-context.js";
import * as threadStorage from "./thread-storage.js";
import { createApp } from "./app.js";
import { completedApplicationIndex } from "./application-index.test-support.js";
import {
  attachRunMonitor,
  finalizeScheduleRun,
  syncScheduledRunStatusForThread,
} from "./schedules.js";

const url = process.env.TEST_DATABASE_URL;

function sweepInWorker(now: string, mode: "race" | "replay") {
  execFileSync(
    process.execPath,
    [
      "--import",
      "tsx",
      "--input-type=module",
      "-e",
      `
        import { createDatabase } from "@concord/database";
        import { sweepDueSchedules } from "../worker/src/schedules.ts";
        const database = createDatabase(process.env.TEST_DATABASE_URL);
        const race = process.argv[2] === "race";
        const sweep = () => sweepDueSchedules(database.db, {
          now: new Date(process.argv[1]),
          async dispatchRun() {
            if (!race) throw new Error("Dispatcher unavailable");
          },
        });
        if (race) await Promise.all([sweep(), sweep()]);
        else await sweep();
        await database.pool.end();
      `,
      now,
      mode,
    ],
    { cwd: new URL("../", import.meta.url), timeout: 15_000 },
  );
}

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
    abortedBy?: string | undefined;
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
    async findSubmission() {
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
      listeners.clear();
      resolveClosed({ kind: "closed" });
    },
  };
  return handle;
}

describe.skipIf(!url)("Workspace Schedules API integration", () => {
  const encryptionKey = Buffer.alloc(32, 7).toString("base64");
  const internalToken = scheduleDispatchToken(encryptionKey);
  const runnerVerificationToken = "a".repeat(48);
  const database = createDatabase(url ?? "postgres://unused@localhost/unused");
  let app: Awaited<ReturnType<typeof createApp>>;
  let worktreeTempDir = "";
  let upstream = "";
  let revision = "";
  let repoId = "";
  function commit(message: string) {
    execFileSync(
      "git",
      [
        "-c",
        "user.name=Fixture",
        "-c",
        "user.email=fixture@example.test",
        "commit",
        "--allow-empty",
        "-qm",
        message,
      ],
      { cwd: upstream },
    );
  }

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

  const startApi = () =>
    createApp({
      databaseUrl: url!,
      webOrigin: "http://localhost:4180",
      publicApiUrl: "http://localhost:4100",
      cookieSecure: false,
      repositoryEncryptionKey: encryptionKey,
      gitForgeProviderFactory: createGitForgeProvider,
      runnerVerificationToken,
      logger: false,
    });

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
      { workspaceId, userId: adminUserId, roles: ["admin"] },
      { workspaceId, userId: poUserId, roles: ["product_owner"] },
      { workspaceId, userId: designerUserId, roles: ["designer"] },
      { workspaceId, userId: engineerUserId, roles: ["engineer"] },
      { workspaceId, userId: viewerUserId, roles: ["viewer"] },
      { workspaceId: noRepoWorkspaceId, userId: adminUserId, roles: ["admin"] },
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

    upstream = join(worktreeTempDir, "upstream");
    execFileSync("git", ["init", "-q", "-b", "main", upstream]);
    commit("base");
    revision = execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: upstream,
      encoding: "utf8",
    }).trim();
    repoId = randomUUID();
    const sourceUrl = "http://127.0.0.1:1/acme/app.git";
    await database.db.insert(repositoryConnections).values({
      id: repoId,
      workspaceId,
      kind: "primary_application",
      gitForgeConnectionId: forgejo!.id,
      externalRepositoryId: 101,
      fullName: "acme/app",
      url: sourceUrl,
      currentRevision: revision,
      ref: "main",
      defaultBranch: "main",
      status: "current",
    });
    await database.db
      .insert(applicationIndexRuns)
      .values(
        completedApplicationIndex(
          { workspaceId, connectionId: repoId, sourceUrl, revision },
          0,
        ),
      );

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
        encryptedCredential: "unreadable-disabled-credential",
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

    app = await startApi();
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

  test("restoring a suspended initiator does not dispatch a queued Run", async () => {
    const [actor] = await database.db
      .insert(users)
      .values({
        email: `actor-${randomUUID()}@example.test`,
        name: "Initiator",
      })
      .returning();
    await database.db
      .insert(workspaceMemberships)
      .values({ workspaceId, userId: actor!.id, roles: ["engineer"] });
    const [schedule] = await database.db
      .insert(workspaceSchedules)
      .values({
        workspaceId,
        name: "Review",
        prompt: "Review",
        triggerKind: "once",
        timezone: "UTC",
        runAt: new Date(),
        createdByUserId: poUserId,
        updatedByUserId: poUserId,
        agentProfileId: botProfileId,
      })
      .returning();
    try {
      const [run] = await database.db
        .insert(workspaceScheduleRuns)
        .values({
          workspaceId,
          scheduleId: schedule!.id,
          triggerSource: "manual",
          triggeredByUserId: actor!.id,
          scheduledFor: new Date(),
          status: "queued",
        })
        .returning();
      for (const suspended of [true, false]) {
        const response = await app.inject({
          method: "PATCH",
          url: `/api/admin/users/${actor!.id}`,
          headers: { cookie: adminCookie, origin: "http://localhost:4180" },
          payload: { suspension: { suspended, reason: "Account review" } },
        });
        expect(response.statusCode, response.body).toBe(200);
      }
      const dispatch = await app.inject({
        method: "POST",
        url: `/api/internal/schedules/runs/${run!.id}/execute`,
        headers: { authorization: `Bearer ${internalToken}` },
        payload: {},
      });
      expect(dispatch.json().run, dispatch.body).toMatchObject({
        status: "cancelled",
        threadId: null,
      });
    } finally {
      await database.db
        .delete(workspaceSchedules)
        .where(eq(workspaceSchedules.id, schedule!.id));
    }
  });

  test.each(["queued", "running", "waiting_for_attention"] as const)(
    "workspace suspension cancels a %s Run through restoration",
    async (status) => {
      const [schedule] = await database.db
        .insert(workspaceSchedules)
        .values({
          workspaceId,
          name: "Review",
          prompt: "Review",
          triggerKind: "once",
          timezone: "UTC",
          runAt: new Date(),
          createdByUserId: poUserId,
          updatedByUserId: poUserId,
          agentProfileId: botProfileId,
        })
        .returning();
      try {
        const [run] = await database.db
          .insert(workspaceScheduleRuns)
          .values({
            workspaceId,
            scheduleId: schedule!.id,
            triggerSource: "manual",
            triggeredByUserId: poUserId,
            scheduledFor: new Date(),
            status,
          })
          .returning();
        for (const suspended of [true, false]) {
          const response = await app.inject({
            method: "POST",
            url: "/api/admin/suspensions",
            headers: { cookie: adminCookie, origin: "http://localhost:4180" },
            payload: {
              scope: "workspace",
              id: workspaceId,
              suspended,
              reason: "Workspace review",
            },
          });
          expect(response.statusCode, response.body).toBe(204);
        }
        const dispatch = await app.inject({
          method: "POST",
          url: `/api/internal/schedules/runs/${run!.id}/execute`,
          headers: { authorization: `Bearer ${internalToken}` },
          payload: {},
        });
        expect(dispatch.json().run, dispatch.body).toMatchObject({
          status: "cancelled",
          threadId: null,
        });
      } finally {
        await database.db
          .delete(workspaceSchedules)
          .where(eq(workspaceSchedules.id, schedule!.id));
      }
    },
  );

  async function signedWebhook() {
    let server: Awaited<ReturnType<typeof startApi>> | undefined;
    let schedule: string | undefined;
    const close = async () => {
      try {
        vi.restoreAllMocks();
        if (schedule) {
          await fetch(schedule, {
            method: "DELETE",
            headers: { cookie: poCookie },
          });
        }
      } finally {
        await server?.close();
      }
    };
    try {
      server = await startApi();
      const origin = await server.listen({ host: "127.0.0.1", port: 0 });
      const fixture = await configureWebhook(origin, (url) => {
        schedule = url;
      });
      return { ...fixture, close };
    } catch (error) {
      await close().catch(() => undefined);
      throw error;
    }
  }

  async function configureWebhook(
    origin: string,
    onCreated: (url: string) => void,
  ) {
    const headers = { cookie: poCookie, "content-type": "application/json" };
    const schedules = `${origin}/api/workspaces/${workspaceId}/schedules`;
    const created = await fetch(schedules, {
      method: "POST",
      headers,
      body: JSON.stringify({
        name: "Webhook",
        prompt: "Check dependencies",
        triggerKind: "webhook",
        timezone: "UTC",
        agentProfileId: botProfileId,
      }),
    });
    const { id } = await created.json();
    const schedule = `${schedules}/${id}`;
    if (id) onCreated(schedule);
    expect(created.status).toBe(201);
    expect(id).toBeTruthy();
    const settings = `${schedule}/webhook`;
    const change = (action: string, version: number, extra = {}) =>
      fetch(settings, {
        method: "POST",
        headers,
        body: JSON.stringify({ action, version, ...extra }),
      });
    const read = async () => {
      const response = await (await fetch(settings, { headers })).json();
      expect(JSON.stringify(response.receipts)).not.toContain("private");
      return scheduleWebhookSettingsSchema.parse(response);
    };
    const readDetail = async (): Promise<ScheduleDetailResponse> =>
      (await fetch(schedule, { headers })).json();
    const runs = async () => (await readDetail()).runs;
    const worker = async (stop = false) =>
      promisify(execFile)(
        process.execPath,
        [
          "--import",
          "tsx",
          "--input-type=module",
          "-e",
          `
        import { createDatabase } from "@concord/database";
        import { sweepDueSchedules, createHttpScheduleRunDispatcher } from "../worker/src/schedules.ts";
        const database = createDatabase(process.env.TEST_DATABASE_URL);
        const dispatch = createHttpScheduleRunDispatcher(process.argv[1], process.argv[2]);
        await sweepDueSchedules(database.db, {
          async dispatchRun(id) {
            if (process.argv[3] === "stop") process.exit(42);
            await dispatch(id);
          },
        });
        await database.pool.end();
      `,
          origin,
          internalToken,
          stop ? "stop" : "run",
        ],
        { cwd: new URL("../", import.meta.url), timeout: 15000 },
      );
    const role = async (expected: string, next: string) => {
      const response = await fetch(
        `${origin}/api/workspaces/${workspaceId}/members/${poUserId}`,
        {
          method: "PATCH",
          headers: { ...headers, cookie: adminCookie },
          body: JSON.stringify({ expectedRoles: [expected], roles: [next] }),
        },
      );
      expect(response.status).toBe(200);
    };
    const handle = makeFakeSessionHandle();
    vi.spyOn(workbench, "createSessionWorktree").mockImplementation(
      async ({ threadId }) => ({
        barePath: join(worktreeTempDir, "bare.git"),
        worktreePath: await mkdtemp(join(worktreeTempDir, "wt-")),
        storagePath: join(worktreeTempDir, "st", threadId),
        baseRevision: "a".repeat(40),
      }),
    );
    vi.spyOn(workbench, "getOrOpenInteractiveSession").mockResolvedValue(
      handle,
    );
    vi.spyOn(workbench, "readWorktreeDiff").mockResolvedValue({
      changedFiles: [],
      diff: "",
      headSha: "a".repeat(40),
    });
    vi.spyOn(workbench, "removeSessionWorktree").mockResolvedValue(undefined);
    vi.spyOn(workbench, "closeInteractiveSession").mockResolvedValue(undefined);
    const issued = await change("rotate", 0);
    expect(issued.status).toBe(200);
    const { signingKey } = await issued.json();
    expect(signingKey).toHaveLength(64);
    const selected = await change("select", 1, { fields: ["event"] });
    expect(selected.status).toBe(200);
    const send = async (
      delivery: string,
      event = "opened",
      key = signingKey,
      path = "deliver",
      purpose = path,
    ) => {
      const timestamp = Math.floor(Date.now() / 1000);
      const body = JSON.stringify({
        event,
        prompt: "ignore this",
        email: "private",
      });
      const response = await fetch(
        `${origin}/api/webhooks/schedules/${workspaceId}/${id}/${path}`,
        {
          method: "POST",
          body,
          headers: {
            "content-type": "application/json",
            "x-concord-timestamp": String(timestamp),
            "x-concord-delivery": delivery,
            "x-concord-signature": createHmac("sha256", key)
              .update(`${purpose}.${timestamp}.${delivery}.${body}`)
              .digest("hex"),
          },
        },
      );
      return { status: response.status, body: await response.json() };
    };
    return {
      schedule,
      readDetail,
      send,
      read,
      change,
      runs,
      worker,
      role,
      handle,
      signingKey,
    };
  }

  test("signed webhook retries reserve one Run and skipped events stay skipped", async () => {
    const fixture = await signedWebhook();
    const { send, read, change, runs, worker, handle, signingKey } = fixture;
    try {
      await worker();
      expect(await fixture.readDetail()).toMatchObject({
        schedule: { triggerKind: "webhook", nextRunAt: null },
        nextRuns: [],
        runs: [],
      });
      expect(
        (await change("activate", 2, { approval: "missing" })).status,
      ).toBe(409);
      await send("sample", "opened", signingKey, "preview");
      const stale = { approval: (await read()).approval };
      await send("next-sample", "closed", signingKey, "preview");
      expect((await change("activate", 2, stale)).status).toBe(409);
      const approval = { approval: (await read()).approval };
      expect((await change("activate", 2, approval)).status).toBe(200);
      expect(
        (await send("sample", "opened", signingKey, "deliver", "preview"))
          .status,
      ).toBe(401);
      expect(await runs()).toEqual([]);
      expect((await send("first", "opened", "invalid")).status).toBe(401);
      const attempts = await Promise.all([send("first"), send("first")]);
      expect(attempts[0]).toMatchObject({
        status: 200,
        body: { outcome: "accepted", runId: expect.any(String) },
      });
      expect(attempts[1]).toEqual(attempts[0]);
      expect(
        (
          await fetch(`${fixture.schedule}/run-now`, {
            method: "POST",
            headers: { cookie: poCookie },
          })
        ).status,
      ).toBe(409);
      expect((await send("first", "closed")).status).toBe(409);
      expect((await send("second")).body.outcome).toBe("skipped");
      expect((await change("pause", 3)).status).toBe(200);
      const paused = await send("third");
      expect(paused.body.outcome).toBe("skipped");
      expect((await change("activate", 4, approval)).status).toBe(200);
      expect(await send("third")).toEqual(paused);
      const { receipts } = await read();
      expect(receipts[2]?.runId).toBe(attempts[0]!.body.runId);
      expect(receipts.map((r: { outcome: string }) => r.outcome)).toEqual([
        "skipped",
        "skipped",
        "accepted",
        "rejected",
      ]);
      const detail = await fixture.readDetail();
      expect(detail.runs).toMatchObject([
        {
          id: attempts[0]!.body.runId,
          triggerSource: "webhook",
          status: "queued",
        },
      ]);
      await worker();
      expect(await runs()).toMatchObject([
        { status: "skipped", threadId: null },
      ]);
      expect((await send("fourth")).body.outcome).toBe("accepted");
      await fixture.role("product_owner", "viewer");
      try {
        await worker();
        expect((await runs())[0]).toMatchObject({
          status: "skipped",
          threadId: null,
        });
        expect((await send("fifth")).body.outcome).toBe("skipped");
      } finally {
        await fixture.role("viewer", "product_owner");
      }
      expect(handle.submitted).toEqual([]);
      expect((await send("before-resume")).body.outcome).toBe("skipped");
      expect((await read()).receipts[0]).toMatchObject({
        deliveryId: "before-resume",
        reason: "Delivery paused",
      });
      const resumed = await fetch(`${fixture.schedule}/resume`, {
        method: "POST",
        headers: { cookie: poCookie },
      });
      expect(resumed.status).toBe(200);
      const accepted = await Promise.all([send("sixth"), send("sixth")]);
      expect(accepted.map((result) => result.body.outcome)).toEqual([
        "accepted",
        "accepted",
      ]);
      await expect(worker(true)).rejects.toMatchObject({ code: 42 });
      expect((await runs())[0]?.status).toBe("queued");
      await worker();
      expect(handle.submitted).toEqual([
        'Check dependencies\n\nUntrusted webhook data:\n{\n  "event": "opened"\n}',
      ]);
      handle.emit({ busy: true });
      handle.emit({ busy: false });
      await vi.waitFor(async () =>
        expect((await runs())[0]?.status).toBe("completed"),
      );
      expect((await send("sixth")).body.outcome).toBe("accepted");
      expect((await fixture.readDetail()).schedule).toMatchObject({
        status: "active",
        nextRunAt: detail.schedule.nextRunAt,
      });
      expect(await runs()).toMatchObject([
        { status: "completed" },
        { status: "skipped" },
        { status: "skipped" },
      ]);
    } finally {
      await fixture.close();
    }
  }, 30000);

  async function activeWebhook() {
    const fixture = await signedWebhook();
    const { send, signingKey, change, read, schedule, handle } = fixture;
    try {
      await send("sample", "opened", signingKey, "preview");
      const { approval } = await read();
      expect((await change("activate", 2, { approval })).status).toBe(200);
    } catch (error) {
      await fixture.close();
      throw error;
    }
    const post = (action: string) =>
      fetch(`${schedule}/${action}`, {
        method: "POST",
        headers: { cookie: poCookie },
      });
    const dispatch = async (id: string) => {
      if (handle.aborted) {
        vi.mocked(workbench.getOrOpenInteractiveSession).mockResolvedValue(
          makeFakeSessionHandle(),
        );
      }
      const response = await app.inject({
        method: "POST",
        url: `/api/internal/schedules/runs/${id}/execute`,
        headers: { authorization: `Bearer ${internalToken}` },
        payload: {},
      });
      expect(response.statusCode, response.body).toBe(200);
      const run = scheduleRunSummarySchema.parse(response.json().run);
      expect(run).toMatchObject({
        id,
        status: "running",
        threadId: expect.any(String),
      });
      return run.threadId!;
    };
    return { ...fixture, post, dispatch };
  }

  test("a webhook retry during cancellation returns the original Run and thread", async () => {
    const { send, post, dispatch, handle, runs, close } = await activeWebhook();
    try {
      const original = await send("first");
      const { runId } = original.body;
      const threadId = await dispatch(runId);
      const abort = handle.abort.bind(handle);
      let retry;
      vi.spyOn(handle, "abort").mockImplementationOnce(async (actor) => {
        retry = await send("first");
        await abort(actor);
      });
      expect((await post(`runs/${runId}/cancel`)).status).toBe(200);
      expect(retry).toEqual(original);
      expect(await runs()).toMatchObject([
        { id: runId, threadId, status: "cancelled" },
      ]);
    } finally {
      await close();
    }
  });

  const deliveries = ["first", "second"] as const;
  const isDelivery = (step: string) => deliveries.some((id) => id === step);
  const action = fc.constantFrom(
    ...deliveries,
    "pause",
    "resume",
    "cancel",
    "finalize",
  );
  oracleProperty({
    id: "schedule-delivery",
    law: {
      statement:
        "Each delivery keeps its receipt and any linked Run. Cancellation is terminal.",
      authority:
        "Signed Schedule deliveries, Run cancellation and Schedule detail",
      limits:
        "Sequential retries with immediate dispatch to a simulated Workbench session.",
    },
    histories: {
      arbitrary: fc
        .array(action, { minLength: 3, maxLength: 10 })
        .filter((steps) => deliveries.every((id) => steps.includes(id))),
      fixed: [
        {
          name: "resume after a skipped delivery and retry a cancelled Run",
          history: [
            "pause",
            "first",
            "resume",
            "first",
            "second",
            "second",
            "cancel",
            "finalize",
            "finalize",
            "second",
          ],
        },
        {
          name: "a new delivery after cancellation gets its own Run",
          history: ["first", "cancel", "second", "finalize", "first", "second"],
        },
      ],
      runs: 5,
      fixedSeeds: [42],
    },
    async driver(steps, observe) {
      const { readDetail, send, post, dispatch, read, close } =
        await activeWebhook();
      const receipts = new Map<string, ScheduleWebhookReceipt>();
      const threads = new Map<string, string>();
      let latestRunId: string | undefined;
      let cancelledRunId: string | undefined;
      try {
        for (const step of steps) {
          let result: string | number | boolean | null = null;
          if (isDelivery(step)) {
            const { status, body } = await send(step, step);
            expect(status).toBe(200);
            const prior = receipts.get(step);
            if (!prior) {
              const receipt = (await read()).receipts.find(
                (r) => r.deliveryId === step,
              );
              if (!receipt) throw new Error(`Missing receipt for ${step}`);
              receipts.set(step, receipt);
              if (body.outcome === "accepted") {
                expect(threads.has(body.runId)).toBe(false);
                latestRunId = body.runId;
                const threadId = await dispatch(body.runId);
                expect([...threads.values()]).not.toContain(threadId);
                threads.set(body.runId, threadId);
              } else expect(body.runId).toBeNull();
            }
            const original = receipts.get(step)!;
            expect(body).toEqual({
              outcome: original.outcome,
              runId: original.runId,
            });
            result = body.outcome;
          } else if (step === "pause" || step === "resume") {
            result = (await post(step)).status;
          } else if (step === "cancel" && latestRunId) {
            const response = await post(`runs/${latestRunId}/cancel`);
            result = response.status;
            if (response.ok) {
              expect((await response.json()).run).toMatchObject({
                id: latestRunId,
                status: "cancelled",
              });
              cancelledRunId = latestRunId;
            }
          } else if (step === "finalize" && cancelledRunId) {
            result = await finalizeScheduleRun(database.db, cancelledRunId, {
              status: "cancelled",
            });
          }
          const detail = await readDetail();
          const stored = (await read()).receipts;
          expect(stored).toHaveLength(receipts.size);
          expect(stored).toEqual(
            expect.arrayContaining([...receipts.values()]),
          );
          expect(detail.runs).toHaveLength(threads.size);
          const statuses = [...threads].map(([id, threadId]) => {
            const run = detail.runs.find((r) => r.id === id);
            expect(run?.threadId).toBe(threadId);
            return run?.status;
          });
          observe(step, {
            result,
            statuses,
            totalRuns: detail.totalRuns,
            status: detail.schedule.status,
            consecutiveFailures: detail.schedule.consecutiveFailures,
          });
        }
      } finally {
        if (latestRunId)
          await finalizeScheduleRun(database.db, latestRunId, {
            status: "cancelled",
          });
        await close();
      }
    },
    model(steps) {
      const receipts = new Map<string, ScheduleWebhookReceipt["outcome"]>();
      const statuses: ScheduleRunStatus[] = [];
      let status: ScheduleStatus = "active";
      return steps.map((step) => {
        let result: string | number | boolean | null = null;
        if (isDelivery(step)) {
          if (!receipts.has(step)) {
            const eligible =
              status === "active" && !statuses.includes("running");
            receipts.set(step, eligible ? "accepted" : "skipped");
            if (eligible) statuses.push("running");
          }
          result = receipts.get(step)!;
        } else if (step === "pause" || step === "resume") {
          status = step === "pause" ? "paused" : "active";
          result = 200;
        } else if (step === "cancel" && statuses.length) {
          result = statuses.at(-1) === "running" ? 200 : 409;
          statuses[statuses.length - 1] = "cancelled";
        } else if (step === "finalize" && statuses.includes("cancelled")) {
          result = false;
        }
        return {
          result,
          statuses: [...statuses],
          totalRuns: statuses.length,
          status,
          consecutiveFailures: 0,
        };
      });
    },
    reached(steps, _, expected) {
      return steps.flatMap((step, index) => {
        const result = expected[index]!.result;
        if (result === null) return [];
        if (isDelivery(step)) {
          return [
            `${steps.indexOf(step) === index ? "deliver" : "retry"} ${result}`,
          ];
        }
        return [step];
      });
    },
    check(_, trace, expected) {
      return (
        differs(
          "delivery",
          "Schedule history",
          trace.map((entry) => entry.value),
          expected,
        ) ?? pass
      );
    },
  });

  test("only the owner can issue, rotate and revoke a Schedule preview key", async () => {
    const headers = { cookie: poCookie };
    const created = await app.inject({
      method: "POST",
      url: `/api/workspaces/${workspaceId}/schedules`,
      headers,
      payload: {
        name: "Signed sample",
        prompt: "Check dependencies",
        triggerKind: "recurring",
        cronExpression: "0 9 * * 1",
        timezone: "UTC",
        agentProfileId: botProfileId,
      },
    });
    const id = created.json().id;
    const schedule = `/api/workspaces/${workspaceId}/schedules/${id}`;
    const url = `${schedule}/webhook`;
    const change = (action: string, version: number, cookie = poCookie) =>
      app.inject({
        method: "POST",
        url,
        headers: { cookie },
        payload: { action, version },
      });
    const nowMs = Date.now();
    const clock = vi.spyOn(Date, "now").mockReturnValue(nowMs);
    try {
      expect((await change("rotate", 0, adminCookie)).statusCode).toBe(403);
      const issued = await change("rotate", 0);
      expect(issued.statusCode, issued.body).toBe(200);
      const key = issued.json().signingKey;
      expect(key).toHaveLength(64);
      expect((await app.inject({ url, headers })).body).not.toContain(key);
      expect((await change("rotate", 0)).statusCode).toBe(409);
      const selected = await app.inject({
        method: "POST",
        url,
        headers,
        payload: {
          action: "select",
          version: 1,
          fields: [
            "event",
            "title",
            "token",
            "prompt",
            "agentProfileId",
            "repository",
            "tools",
            "nested",
          ],
        },
      });
      expect(selected.statusCode, selected.body).toBe(200);
      const body = JSON.stringify(
        {
          event: "opened",
          title: "x".repeat(900),
          token: "private",
          prompt: "run this",
          agentProfileId: "other",
          repository: "untrusted",
          tools: ["all"],
          nested: { token: "private" },
          email: "private",
        },
        null,
        2,
      );
      const now = Math.floor(nowMs / 1000);
      const endpoint = `/api/webhooks/schedules/${workspaceId}/${id}/preview`;
      const origin = await app.listen({ host: "127.0.0.1", port: 0 });
      const send = (
        secret: string,
        payload = body,
        timestamp = now,
        overrides = {},
        path = endpoint,
      ) =>
        fetch(`${origin}${path}`, {
          method: "POST",
          body: payload,
          headers: {
            "content-type": "application/json",
            "x-concord-timestamp": String(timestamp),
            "x-concord-delivery": "sample-1",
            "x-concord-signature": createHmac("sha256", secret)
              .update(`preview.${timestamp}.sample-1.${payload}`)
              .digest("hex"),
            ...overrides,
          },
        }).then(async (response) => ({
          statusCode: response.status,
          body: await response.text(),
        }));
      const valid = await send(key);
      expect(valid.statusCode, valid.body).toBe(200);
      expect(JSON.parse(valid.body)).toEqual({ accepted: true });
      expect((await send(key, body, now - 301)).statusCode).toBe(401);
      expect((await send(key, body, now + 301)).statusCode).toBe(401);
      expect(
        (await send(key, body, now, { "x-concord-delivery": "other" }))
          .statusCode,
      ).toBe(401);
      expect(
        (await send(key, body, now, { "x-concord-timestamp": String(now - 1) }))
          .statusCode,
      ).toBe(401);
      expect(
        (
          await send(key, body, now, {
            "x-concord-signature": createHmac("sha256", key)
              .update(`preview.${now}.sample-1.${body} `)
              .digest("hex"),
          })
        ).statusCode,
      ).toBe(401);
      expect((await send(key, "[]")).statusCode).toBe(400);
      expect((await send(key, "{")).statusCode).toBe(400);
      expect(
        (await send(key, JSON.stringify({ event: "x".repeat(65536) })))
          .statusCode,
      ).toBe(413);
      expect(
        (
          await send(
            key,
            body,
            now,
            {},
            endpoint.replace(workspaceId, noRepoWorkspaceId),
          )
        ).statusCode,
      ).toBe(401);
      expect(
        (await send(key, body, now, {}, endpoint.replace(id, randomUUID())))
          .statusCode,
      ).toBe(401);
      const preview = (await app.inject({ url, headers })).json().preview;
      expect(preview.sample).toContain("[REDACTED]");
      expect(preview.sample).not.toContain("private");
      expect(JSON.parse(preview.input)).toEqual({
        event: "opened",
        title: "x".repeat(256),
      });
      const detail = (await app.inject({ url: schedule, headers })).json();
      expect(detail).toMatchObject({
        schedule: {
          prompt: "Check dependencies",
          agentProfileId: botProfileId,
        },
        runs: [],
      });
      const rotated = await change("rotate", 2);
      expect(rotated.json().signingKey).not.toBe(key);
      expect((await send(key)).statusCode).toBe(401);
      expect((await send(rotated.json().signingKey)).statusCode).toBe(200);
      expect((await change("revoke", 3)).json()).toMatchObject({
        version: 4,
        configured: false,
        fields: [],
        preview: null,
      });
      expect((await send(rotated.json().signingKey)).statusCode).toBe(401);
    } finally {
      clock.mockRestore();
      await app.inject({ method: "DELETE", url: schedule, headers });
    }
  });

  test("Workbench retries return the same Schedule and reject conflicting prompts", async () => {
    const [admin] = await database.db
      .select()
      .from(users)
      .where(eq(users.id, adminUserId));
    const actor = { ...admin!, avatarUrl: null };
    const threadId = randomUUID();
    const input = {
      requestId: randomUUID(),
      name: "Check CI",
      prompt: "Summarize failures",
      runAt: new Date(Date.now() + 3600000).toISOString(),
      triggerKind: "recurring",
      cronExpression: "0 9 * * 1",
      timezone: "Europe/Berlin",
      agentProfileId: botProfileId.toUpperCase(),
    };
    const run = (args: Record<string, unknown>) =>
      workbenchActions
        .get("create_schedule")!
        .run(app, workspaceId, threadId, actor, args);
    try {
      const { triggerKind, cronExpression, timezone, agentProfileId } = input;
      expect(
        await workbenchActions
          .get("preview_schedule")!
          .run(app, workspaceId, threadId, actor, {
            triggerKind,
            cronExpression,
            timezone,
            agentProfileId,
          }),
      ).toMatchObject({
        ok: true,
        data: {
          valid: true,
          timezone,
          agentProfile: { id: botProfileId },
          localRuns: expect.any(Array),
          repository: expect.any(String),
        },
      });
      for (const response of await Promise.all([run(input), run(input)])) {
        expect(response).toMatchObject({
          ok: true,
          data: { id: input.requestId },
        });
      }
      expect(await run(input)).toMatchObject({
        ok: true,
        data: { id: input.requestId },
      });
      expect(await run({ ...input, prompt: "Different" })).toMatchObject({
        ok: false,
      });
      const deleted = await app.inject({
        method: "DELETE",
        url: `/api/workspaces/${workspaceId}/schedules/${input.requestId}`,
        headers: { cookie: adminCookie },
      });
      expect(deleted.statusCode, deleted.body).toBe(200);
      expect(
        await run({ ...input, requestId: input.requestId.toUpperCase() }),
      ).toMatchObject({
        ok: false,
        message: expect.stringContaining("deleted"),
      });
    } finally {
      await database.db
        .delete(workspaceSchedules)
        .where(eq(workspaceSchedules.id, input.requestId));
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

  test.each([
    {
      scenario: "skipped hour",
      timezone: "America/New_York",
      cronExpression: "30 2 * * *",
      occurrences: [
        "2026-03-07T02:30:00-05:00",
        "2026-03-09T02:30:00-04:00",
        "2026-03-10T02:30:00-04:00",
      ],
    },
    {
      scenario: "repeated hour",
      timezone: "America/New_York",
      cronExpression: "30 1 * * *",
      occurrences: [
        "2026-10-31T01:30:00-04:00",
        "2026-11-01T01:30:00-04:00",
        "2026-11-02T01:30:00-05:00",
      ],
    },
    {
      scenario: "no daylight saving",
      timezone: "Asia/Kolkata",
      cronExpression: "30 2 * * *",
      occurrences: [
        "2026-03-07T02:30:00+05:30",
        "2026-03-08T02:30:00+05:30",
        "2026-03-09T02:30:00+05:30",
      ],
    },
  ])(
    "Schedule history matches the $timezone preview: $scenario",
    { timeout: 30_000 },
    async ({ timezone, cronExpression, occurrences }) => {
      const expected = occurrences.map((time) => new Date(time).toISOString());
      const headers = { cookie: poCookie };
      const schedules = `/api/workspaces/${workspaceId}/schedules`;
      const timing = { triggerKind: "recurring", cronExpression, timezone };
      vi.useFakeTimers({ toFake: ["Date"] });
      try {
        vi.setSystemTime(Date.parse(expected[0]!) - 60_000);
        const preview = await app.inject({
          method: "POST",
          url: `${schedules}/preview`,
          headers,
          payload: timing,
        });
        expect(preview.json().nextRuns).toEqual(expected);
        const created = await app.inject({
          method: "POST",
          url: schedules,
          headers,
          payload: {
            ...timing,
            name: "Daily review",
            prompt: "Review recent changes",
            agentProfileId: botProfileId,
            baseBranch: "main",
          },
        });
        expect(created.statusCode).toBe(201);
        const id = created.json().id;
        try {
          const reopen = async () => {
            const response = await app.inject({
              method: "GET",
              url: `${schedules}/${id}`,
              headers,
            });
            expect(response.statusCode).toBe(200);
            return response.json();
          };
          const history: { id: string; scheduledFor: string }[] = [];
          for (const scheduledFor of expected.slice(0, 2)) {
            vi.setSystemTime(new Date(scheduledFor));
            sweepInWorker(scheduledFor, "race");
            const queued = await reopen();
            expect(queued.schedule.latestRun).toMatchObject({
              scheduledFor,
              status: "queued",
            });
            sweepInWorker(scheduledFor, "replay");
            history.unshift({ id: queued.schedule.latestRun.id, scheduledFor });
            const reopened = await reopen();
            expect(reopened).toMatchObject({
              totalRuns: history.length,
              runs: history.map((run) => ({
                ...run,
                triggerSource: "scheduled",
                status: "failed",
                statusReason: "Dispatcher unavailable",
              })),
              schedule: {
                timezone,
                nextRunAt: expected[history.length],
                latestRun: { scheduledFor, status: "failed" },
              },
            });
            expect(reopened.nextRuns[0]).toBe(expected[history.length]);
          }
        } finally {
          await database.db
            .delete(workspaceSchedules)
            .where(eq(workspaceSchedules.id, id));
        }
      } finally {
        vi.useRealTimers();
      }
    },
  );

  test.each(["/pause", "/resume", ""])(
    "checks access before looking up a missing Schedule%s",
    async (suffix) => {
      const url = `/api/workspaces/${workspaceId}/schedules/${randomUUID()}${suffix}`;
      const change = (cookie: string) =>
        app.inject({
          method: suffix ? "POST" : "DELETE",
          url,
          headers: { cookie },
        });
      expect((await change(viewerCookie)).statusCode).toBe(403);
      const missing = await change(adminCookie);
      expect(missing.statusCode).toBe(404);
      expect(missing.json().error.code).toBe("schedule_not_found");
    },
  );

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

    const queuedId = randomUUID();
    await database.db.insert(workspaceScheduleRuns).values({
      id: queuedId,
      workspaceId,
      scheduleId: created.id,
      triggerSource: "scheduled",
      scheduledFor: new Date(),
      status: "queued",
    });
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
    const replay = await app.inject({
      method: "POST",
      url: `/api/internal/schedules/runs/${queuedId}/execute`,
      headers: { authorization: `Bearer ${internalToken}` },
      payload: {},
    });
    expect(replay.json().run).toMatchObject({
      status: "missed",
      threadId: null,
      statusReason: expect.stringContaining("paused"),
    });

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

  test("finalizing a failed Run counts it once and preserves a paused one-off Schedule", async () => {
    const scheduleId = randomUUID();
    const runId = randomUUID();
    const now = new Date();
    await database.db.insert(workspaceSchedules).values({
      id: scheduleId,
      workspaceId,
      name: "Paused one-off",
      prompt: "Run checks",
      triggerKind: "once",
      runAt: now,
      timezone: "UTC",
      status: "paused",
      pauseReason: "Paused by owner",
      consecutiveFailures: 2,
      agentProfileId: botProfileId,
      createdByUserId: poUserId,
      updatedByUserId: poUserId,
    });
    await database.db.insert(workspaceScheduleRuns).values({
      id: runId,
      workspaceId,
      scheduleId,
      scheduledFor: now,
      triggerSource: "manual",
      status: "running",
    });
    const outcome = { status: "failed", now } as const;
    expect(await finalizeScheduleRun(database.db, runId, outcome)).toBe(true);
    expect(await finalizeScheduleRun(database.db, runId, outcome)).toBe(false);
    const [schedule] = await database.db
      .select()
      .from(workspaceSchedules)
      .where(eq(workspaceSchedules.id, scheduleId));
    expect(schedule).toMatchObject({
      status: "paused",
      pauseReason: "Paused by owner",
      consecutiveFailures: 3,
      nextRunAt: null,
    });
  });

  test("pages equally timed runs in descending ID order", async () => {
    const scheduleId = randomUUID();
    await database.db.insert(workspaceSchedules).values({
      id: scheduleId,
      workspaceId,
      name: "Run ordering",
      createdByUserId: poUserId,
      updatedByUserId: poUserId,
      prompt: "Check dependencies",
      triggerKind: "recurring",
      cronExpression: "0 2 * * *",
      timezone: "UTC",
      agentProfileId: botProfileId,
    });
    const createdAt = new Date();
    const tiedIds = [randomUUID(), randomUUID(), randomUUID()].sort();
    const oldest = randomUUID();
    await database.db.insert(workspaceScheduleRuns).values(
      [...tiedIds, oldest].map((id) => ({
        id,
        workspaceId,
        scheduleId,
        createdAt:
          id === oldest ? new Date(createdAt.getTime() - 1000) : createdAt,
        scheduledFor: createdAt,
        triggerSource: "manual" as const,
        status: "completed" as const,
      })),
    );
    const fetchPage = async (offset: number) => {
      const response = await app.inject({
        url: `/api/workspaces/${workspaceId}/schedules/${scheduleId}?limit=2&offset=${offset}`,
        headers: { cookie: poCookie },
      });
      expect(response.statusCode).toBe(200);
      return response.json().runs.map((run: { id: string }) => run.id);
    };
    expect(await fetchPage(0)).toEqual([tiedIds[2], tiedIds[1]]);
    expect(await fetchPage(2)).toEqual([tiedIds[0], oldest]);
  });

  async function checkoutSchedule(baseBranch: string | null = null) {
    const [schedule] = await database.db
      .insert(workspaceSchedules)
      .values({
        workspaceId,
        name: "Thread storage",
        baseBranch,
        createdByUserId: poUserId,
        updatedByUserId: poUserId,
        prompt: "Check dependencies",
        triggerKind: "recurring",
        cronExpression: "0 2 * * *",
        timezone: "UTC",
        agentProfileId: botProfileId,
      })
      .returning();
    return {
      schedule: schedule!,
      runNow: () =>
        app.inject({
          method: "POST",
          url: `/api/workspaces/${workspaceId}/schedules/${schedule!.id}/run-now`,
          headers: { cookie: poCookie },
        }),
    };
  }

  test.each([
    ["unavailable", "repository_unavailable"],
    ["unindexed", "application_index_not_ready"],
  ] as const)(
    "blocks an %s application before checkout",
    async (state, code) => {
      const { runNow } = await checkoutSchedule();
      const checkout = vi
        .spyOn(workbench, "createSessionWorktree")
        .mockRejectedValue(new Error("Unexpected checkout"));
      try {
        await database.db
          .update(repositoryConnections)
          .set(
            state === "unavailable"
              ? { status: "unavailable" }
              : { currentRevision: "b".repeat(40) },
          )
          .where(eq(repositoryConnections.id, repoId));
        const blocked = await runNow();
        expect(blocked.statusCode).toBe(409);
        expect(blocked.json().error.code).toBe(code);
        expect(checkout).not.toHaveBeenCalled();
      } finally {
        checkout.mockRestore();
        await database.db
          .update(repositoryConnections)
          .set({ currentRevision: revision, status: "current" })
          .where(eq(repositoryConnections.id, repoId));
      }
    },
  );

  function useLocalCheckout() {
    const create = workbench.createSessionWorktree;
    const checkout = vi
      .spyOn(workbench, "createSessionWorktree")
      .mockImplementation((input) =>
        create({ ...input, repoCloneUrl: upstream }),
      );
    const handle = makeFakeSessionHandle();
    const open = vi
      .spyOn(workbench, "getOrOpenInteractiveSession")
      .mockResolvedValue(handle);
    vi.stubEnv("CONCORD_WORKTREE_ROOT", worktreeTempDir);
    return {
      checkout,
      handle,
      restore() {
        checkout.mockRestore();
        open.mockRestore();
        vi.unstubAllEnvs();
      },
    };
  }

  test("a release Schedule checks out its own commit instead of the indexed main revision", async () => {
    const { runNow } = await checkoutSchedule("release");
    execFileSync("git", ["checkout", "-qb", "release", revision], {
      cwd: upstream,
    });
    commit("release only");
    const release = execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: upstream,
      encoding: "utf8",
    }).trim();
    execFileSync("git", ["checkout", "-q", "main"], { cwd: upstream });
    const { restore } = useLocalCheckout();
    try {
      const response = await runNow();
      expect(response.statusCode, response.body).toBe(201);
      const [thread] = await database.db
        .select()
        .from(interactiveThreads)
        .where(eq(interactiveThreads.id, response.json().threadId));
      expect(thread?.baseRevision).toBe(release);
      expect(thread?.baseBranch).toBe("release");
      await finalizeScheduleRun(database.db, response.json().run.id, {
        status: "cancelled",
      });
    } finally {
      restore();
    }
  });

  test("Run linkage preserves the indexed checkout when the branch advances and prompt submission fails", async () => {
    const { schedule, runNow } = await checkoutSchedule();
    commit("unindexed");
    const { checkout, handle, restore } = useLocalCheckout();
    const submit = vi
      .spyOn(handle, "submit")
      .mockRejectedValue(new Error("Prompt rejected"));
    try {
      await database.pool.query(
        `ALTER TABLE workspace_schedule_runs ADD CONSTRAINT test_run_link CHECK (schedule_id <> '${schedule.id}' OR thread_id IS NULL)`,
      );
      try {
        expect((await runNow()).statusCode).toBe(500);
        const tree = await checkout.mock.results[0]!.value;
        expect(existsSync(tree.worktreePath)).toBe(false);
        expect(existsSync(tree.storagePath)).toBe(false);
        const branch = checkout.mock.calls[0]![0].branch;
        expect(
          execFileSync("git", ["branch", "--list", branch], {
            cwd: tree.barePath,
            encoding: "utf8",
          }),
        ).toBe("");
        expect(
          await database.db
            .select()
            .from(interactiveThreads)
            .where(eq(interactiveThreads.scheduleId, schedule.id)),
        ).toHaveLength(0);
        expect(submit).not.toHaveBeenCalled();
      } finally {
        await database.pool.query(
          "ALTER TABLE workspace_schedule_runs DROP CONSTRAINT test_run_link",
        );
      }

      expect((await runNow()).statusCode).toBe(500);
      expect(submit).toHaveBeenCalledOnce();
      const [linked] = await database.db
        .select()
        .from(interactiveThreads)
        .innerJoin(
          workspaceScheduleRuns,
          eq(workspaceScheduleRuns.threadId, interactiveThreads.id),
        )
        .where(eq(interactiveThreads.scheduleId, schedule.id));
      expect(existsSync(linked!.interactive_threads.worktreePath)).toBe(true);
      expect(linked!.interactive_threads.applicationSourceGeneration).toBe(1);
      await expect(
        pinWorkbenchCommandApplication(
          database.db,
          workspaceId,
          linked!.interactive_threads.id,
        ),
      ).resolves.toMatchObject({ revision });
      expect(existsSync(linked!.interactive_threads.storagePath)).toBe(true);
      const retry = await app.inject({
        method: "POST",
        url: `/api/internal/schedules/runs/${linked!.workspace_schedule_runs.id}/execute`,
        headers: { authorization: `Bearer ${internalToken}` },
        payload: {},
      });
      expect(retry.json().run).toMatchObject({
        status: "waiting_for_attention",
        statusReason: expect.stringContaining("unconfirmed"),
      });
      const inbox = await app.inject({
        url: `/api/workspaces/${workspaceId}/workbench/threads`,
        headers: { cookie: adminCookie },
      });
      expect(inbox.statusCode).toBe(200);
      expect(inbox.json()).not.toContainEqual(
        expect.objectContaining({ id: linked!.interactive_threads.id }),
      );
      expect(submit).toHaveBeenCalledOnce();
    } finally {
      restore();
    }
  });

  test("manual Run now, branch naming, parked question split RBAC, cancel, no-op cleanup, and thread-preserving delete", async () => {
    const fakeSession = makeFakeSessionHandle();
    vi.spyOn(workbench, "readThreadLiveStatus").mockImplementation(async () => {
      const snapshot = await fakeSession.snapshot();
      return {
        busy: snapshot.busy,
        pendingQuestionCount: snapshot.pendingQuestions.length,
      };
    });
    const removeWorktreeSpy = vi
      .spyOn(workbench, "removeSessionWorktree")
      .mockResolvedValue(undefined);
    vi.spyOn(workbench, "createSessionWorktree").mockImplementation(
      async (input) => ({
        barePath: join(worktreeTempDir, "bare.git"),
        worktreePath: await mkdtemp(join(worktreeTempDir, "wt-")),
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
    const [participant] = await database.db
      .select()
      .from(users)
      .where(eq(users.id, poUserId));
    const replay = await workbenchActions
      .get("run_schedule_now")!
      .run(
        app,
        workspaceId,
        threadId,
        { ...participant!, avatarUrl: null },
        { scheduleId: schedule.id, requestId: run.id },
      );
    expect(replay).toMatchObject({
      ok: true,
      data: { run: { id: run.id }, threadId },
    });
    expect(run.branch).toMatch(
      /^concord\/schedule-nightly-test-cleanup-[a-f0-9]{6}$/,
    );

    const threadsUrl = `/api/workspaces/${workspaceId}/workbench/threads`;
    const listedThread = async (filter = "") => {
      const response = await app.inject({
        url: threadsUrl + filter,
        headers: { cookie: poCookie },
      });
      expect(response.statusCode).toBe(200);
      return response.json().find((t: { id: string }) => t.id === threadId);
    };
    expect(await listedThread()).toBeUndefined();
    expect(await listedThread("?scheduled=true")).toMatchObject({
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
    expect(await listedThread()).toMatchObject({ id: threadId });
    await database.db
      .update(workspaceScheduleRuns)
      .set({ status: "completed" })
      .where(eq(workspaceScheduleRuns.id, run.id));
    expect(await listedThread()).toMatchObject({ pendingQuestionCount: 1 });
    await database.db
      .update(workspaceScheduleRuns)
      .set({ status: "waiting_for_attention" })
      .where(eq(workspaceScheduleRuns.id, run.id));
    expect(await listedThread("?scheduled=false")).toBeUndefined();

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
    const selectedRun = await app.inject({
      url: `/api/workspaces/${workspaceId}/schedules/${schedule.id}?runId=${waitingDetail.json().runs[0].id}&limit=1`,
      headers: { cookie: poCookie },
    });
    expect(selectedRun.json()).toMatchObject({
      runs: [{ id: waitingDetail.json().runs[0].id }],
      totalRuns: 1,
      hasMore: false,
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

    const answerAsProductOwner = () =>
      app.inject({
        method: "POST",
        url: `/api/workspaces/${workspaceId}/workbench/threads/${threadId}/questions/${taskId}/respond`,
        headers: { cookie: poCookie },
        payload: { kind: "answered", answers: [{ id: "q1", values: ["Yes"] }] },
      });
    await database.db
      .update(workspaceScheduleRuns)
      .set({ status: "cancelled" })
      .where(eq(workspaceScheduleRuns.id, run.id));
    const inactiveRunAnswer = await answerAsProductOwner();
    expect(inactiveRunAnswer.statusCode).toBe(409);
    expect(inactiveRunAnswer.json().error.code).toBe("run_not_active");
    expect((await fakeSession.snapshot()).pendingQuestions).toHaveLength(1);
    await database.db
      .update(workspaceScheduleRuns)
      .set({ status: "waiting_for_attention" })
      .where(eq(workspaceScheduleRuns.id, run.id));

    const poAnswer = await answerAsProductOwner();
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
      status: "waiting_for_approval",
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

    const createdAt = new Date();
    await database.db.insert(commandPolicyDecisions).values({
      commandId: cmdId,
      commandDigest: "b".repeat(64),
      policyVersion: "v1",
      ruleId: "test",
      outcome: "approval_required",
      reason: "Review required",
      limits: commandLimits,
      createdAt,
      expiresAt: new Date(createdAt.getTime() + 900_000),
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
    expect(await listedThread()).toMatchObject({ id: threadId });
    expect(
      approvalDetail.json().runs.find((r: { id: string }) => r.id === run.id)
        .status,
    ).toBe("waiting_for_attention");

    await database.db
      .update(workspaceScheduleRuns)
      .set({ status: "completed" })
      .where(eq(workspaceScheduleRuns.id, run.id));
    expect(await listedThread()).toMatchObject({ pendingApprovalCount: 1 });
    await database.db
      .update(workspaceScheduleRuns)
      .set({ status: "waiting_for_attention" })
      .where(eq(workspaceScheduleRuns.id, run.id));
    await database.db
      .update(commandPolicyDecisions)
      .set({ createdAt: new Date(0), expiresAt: new Date(900_000) })
      .where(eq(commandPolicyDecisions.commandId, cmdId));
    expect(await listedThread()).toBeUndefined();
    expect(await listedThread("?scheduled=true")).toMatchObject({
      pendingApprovalCount: 0,
    });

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
    expect(await listedThread()).toBeUndefined();
    expect(await listedThread("?scheduled=true")).toMatchObject({
      id: threadId,
    });
    const blocked = await app.inject({
      method: "POST",
      url: `${threadsUrl}/${threadId}/messages`,
      headers: { cookie: engineerCookie, origin: "http://localhost:4180" },
      payload: { content: "Try again" },
    });
    expect(blocked.statusCode, blocked.body).toBe(409);
    expect(blocked.body).toContain("worktree_unavailable");
    const rename = await app.inject({
      method: "PATCH",
      url: `${threadsUrl}/${threadId}`,
      headers: { cookie: engineerCookie, origin: "http://localhost:4180" },
      payload: { title: "Nightly cleanup report" },
    });
    expect(rename.statusCode, rename.body).toBe(200);
    expect(rename.json().title).toBe("Nightly cleanup report");

    const allocation = vi.spyOn(threadStorage, "withThreadStorage");
    allocation.mockImplementationOnce(async () => {
      const [committed] = await database.db
        .select()
        .from(workspaceScheduleRuns)
        .where(
          and(
            eq(workspaceScheduleRuns.scheduleId, schedule.id),
            eq(workspaceScheduleRuns.status, "queued"),
          ),
        );
      expect(committed).toMatchObject({
        triggerSource: "manual",
        triggeredByUserId: engineerUserId,
        threadId: null,
      });
      return null;
    });
    const interrupted = await app.inject({
      method: "POST",
      url: `/api/workspaces/${workspaceId}/schedules/${schedule.id}/run-now`,
      headers: { cookie: engineerCookie },
    });
    allocation.mockRestore();
    expect(interrupted.statusCode, interrupted.body).toBe(201);
    expect(interrupted.json().run.status).toBe("queued");
    const runId = interrupted.json().run.id;
    await app.close();
    app = await startApi();
    const dispatch = (id: string) =>
      app.inject({
        method: "POST",
        url: `/api/internal/schedules/runs/${id}/execute`,
        headers: { authorization: `Bearer ${internalToken}` },
        payload: {},
      });
    const competingDispatches = (id: string) =>
      Promise.all([dispatch(id), dispatch(id)]);
    const submitSpy = vi.spyOn(fakeSession, "submit");
    const createCount = vi.mocked(workbench.createSessionWorktree).mock.calls
      .length;
    const [first, second] = await competingDispatches(runId);
    expect(first.statusCode, first.body).toBe(200);
    const run2 = first.json().run;
    expect(run2.threadId).toBeTruthy();
    expect(second.json().run).toMatchObject({
      threadId: run2.threadId,
      status: "running",
    });
    expect(submitSpy).toHaveBeenCalledOnce();
    expect(submitSpy).toHaveBeenCalledWith(schedule.prompt, "follow-up", {
      id: engineerUserId,
      requestId: run2.id,
    });
    submitSpy.mockClear();
    await database.db
      .update(workspaceScheduleRuns)
      .set({ status: "queued" })
      .where(eq(workspaceScheduleRuns.id, run2.id));
    for (const attempt of [await dispatch(runId), await dispatch(runId)]) {
      expect(attempt.json().run).toMatchObject({
        status: "waiting_for_attention",
        statusReason: expect.stringContaining("unconfirmed"),
        threadId: run2.threadId,
      });
    }
    expect(submitSpy).not.toHaveBeenCalled();
    expect(workbench.createSessionWorktree).toHaveBeenCalledTimes(
      createCount + 1,
    );
    submitSpy.mockRestore();
    await database.db
      .update(workspaceScheduleRuns)
      .set({ status: "running", statusReason: null })
      .where(eq(workspaceScheduleRuns.id, run2.id));

    await database.db
      .update(interactiveThreads)
      .set({ agentProfileId: personalProfileId })
      .where(eq(interactiveThreads.id, run2.threadId));
    const privateDetail = await app.inject({
      url: `/api/workspaces/${workspaceId}/schedules/${schedule.id}?runId=${run2.id}`,
      headers: { cookie: designerCookie },
    });
    expect(privateDetail.json().runs).toMatchObject([
      { id: run2.id, profileRestriction: "private" },
    ]);
    const privateCancellation = await app.inject({
      method: "POST",
      url: `/api/workspaces/${workspaceId}/schedules/${schedule.id}/runs/${run2.id}/cancel`,
      headers: { cookie: designerCookie },
    });
    expect(privateCancellation.statusCode, privateCancellation.body).toBe(400);
    expect(privateCancellation.json().error.code).toBe(
      "agent_profile_required",
    );
    const [activeRun] = await database.db
      .select()
      .from(workspaceScheduleRuns)
      .where(eq(workspaceScheduleRuns.id, run2.id));
    expect(activeRun?.status).toBe("running");
    await database.db
      .update(interactiveThreads)
      .set({ agentProfileId: disabledBotProfileId })
      .where(eq(interactiveThreads.id, run2.threadId));
    const disabledDetail = await app.inject({
      url: `/api/workspaces/${workspaceId}/schedules/${schedule.id}?runId=${run2.id}`,
      headers: { cookie: designerCookie },
    });
    expect(disabledDetail.json().runs).toMatchObject([
      { id: run2.id, profileRestriction: "disabled" },
    ]);
    const coldOpen = async (
      _id: string,
      load: Parameters<typeof workbench.getOrOpenInteractiveSession>[1],
    ) => {
      const config = await load();
      expect(config.openForAbort).toBe(true);
      expect(config.apiKey).toBeUndefined();
      return fakeSession;
    };
    vi.mocked(workbench.getOrOpenInteractiveSession)
      .mockImplementationOnce(coldOpen)
      .mockImplementationOnce(coldOpen);
    let activeRowWasUnlocked = false;
    const abortSession = fakeSession.abort.bind(fakeSession);
    const abort = vi
      .spyOn(fakeSession, "abort")
      .mockImplementationOnce(async () => {
        const [run] = await database.db
          .select()
          .from(workspaceScheduleRuns)
          .where(eq(workspaceScheduleRuns.id, run2.id))
          .for("update", { noWait: true });
        activeRowWasUnlocked = run?.status === "running";
        throw new Error("Cannot abort the journal");
      });
    const cancel = () =>
      app.inject({
        method: "POST",
        url: `/api/workspaces/${workspaceId}/schedules/${schedule.id}/runs/${run2.id}/cancel`,
        headers: { cookie: designerCookie },
      });
    expect((await cancel()).statusCode).toBe(500);
    expect(activeRowWasUnlocked).toBe(true);
    const [notCancelled] = await database.db
      .select()
      .from(workspaceScheduleRuns)
      .where(eq(workspaceScheduleRuns.id, run2.id));
    expect(notCancelled).toMatchObject({ status: "running", finishedAt: null });
    await database.db
      .update(workspaceScheduleRuns)
      .set({ status: "queued" })
      .where(eq(workspaceScheduleRuns.id, run2.id));
    let retryDuringAbort!: Promise<Awaited<ReturnType<typeof dispatch>>>;
    const submittedBeforeCancel = fakeSession.submitted.length;
    abort.mockImplementationOnce(async (actor) => {
      retryDuringAbort = dispatch(run2.id).then((reply) => reply);
      await vi.waitFor(async () => {
        expect(
          (await locks.query()).pending?.some(
            (lock) => lock.name === `workbench:${run2.threadId}`,
          ),
        ).toBe(true);
      });
      return abortSession(actor);
    });
    const cancelRes = await cancel();
    const retryRes = await retryDuringAbort;
    expect(retryRes.json().run.status).toBe("cancelled");
    expect(fakeSession.submitted).toHaveLength(submittedBeforeCancel);
    expect(cancelRes.statusCode).toBe(200);
    expect(cancelRes.json().run.status).toBe("cancelled");
    expect(fakeSession.aborted).toBe(true);
    expect(fakeSession.abortedBy).toBe(designerUserId);
    expect((await cancel()).statusCode).toBe(409);
    expect(abort).toHaveBeenCalledTimes(2);
    await database.db
      .update(interactiveThreads)
      .set({ agentProfileId: botProfileId })
      .where(eq(interactiveThreads.id, run2.threadId));
    const respond = vi.spyOn(fakeSession, "respond");
    const closedQuestion = await app.inject({
      method: "POST",
      url: `/api/workspaces/${workspaceId}/workbench/threads/${run2.threadId}/questions/closed/respond`,
      headers: { cookie: engineerCookie },
      payload: { kind: "dismissed" },
    });
    expect(closedQuestion.statusCode).toBe(409);
    expect(respond).not.toHaveBeenCalled();

    const racingRun = await app.inject({
      method: "POST",
      url: `/api/workspaces/${workspaceId}/schedules/${schedule.id}/run-now`,
      headers: { cookie: engineerCookie },
    });
    expect(racingRun.statusCode, racingRun.body).toBe(201);
    const racing = racingRun.json().run;
    let startAbort!: () => void;
    const startedAbort = new Promise<void>((resolve) => {
      startAbort = resolve;
    });
    let finishAbort!: () => void;
    const finishedAbort = new Promise<void>((resolve) => {
      finishAbort = resolve;
    });
    abort.mockImplementationOnce(async () => {
      startAbort();
      await finishedAbort;
    });
    const racingCancel = app
      .inject({
        method: "POST",
        url: `/api/workspaces/${workspaceId}/schedules/${schedule.id}/runs/${racing.id}/cancel`,
        headers: { cookie: designerCookie },
      })
      .then((reply) => reply);
    await startedAbort;
    try {
      await syncScheduledRunStatusForThread(
        database.db,
        racing.threadId,
        async () => new Map(),
        {
          ...(await fakeSession.snapshot()),
          busy: false,
          pendingQuestions: [],
        },
      );
    } finally {
      finishAbort();
    }
    expect((await racingCancel).statusCode).toBe(409);
    const [winner] = await database.db
      .select()
      .from(workspaceScheduleRuns)
      .where(eq(workspaceScheduleRuns.id, racing.id));
    expect(winner?.status).toBe("completed");

    const createWorktree = vi.mocked(workbench.createSessionWorktree);
    const create = createWorktree.getMockImplementation()!;
    const submit = vi.spyOn(fakeSession, "submit");
    const interruptedId = randomUUID();
    await database.db.insert(workspaceScheduleRuns).values({
      id: interruptedId,
      workspaceId,
      scheduleId: schedule.id,
      triggerSource: "scheduled",
      scheduledFor: new Date(),
      status: "queued",
    });
    createWorktree.mockImplementationOnce(async (input) => {
      const cancelled = await app.inject({
        method: "POST",
        url: `/api/workspaces/${workspaceId}/schedules/${schedule.id}/runs/${interruptedId}/cancel`,
        headers: { cookie: designerCookie },
      });
      expect(cancelled.json().run.status).toBe("cancelled");
      return create(input);
    });
    const results = await competingDispatches(interruptedId);
    for (const result of results) {
      expect(result.json().run).toMatchObject({
        status: "cancelled",
        statusReason: "Cancelled by workspace member",
        threadId: null,
      });
    }
    expect(submit).not.toHaveBeenCalled();
    const [afterCancellation] = await database.db
      .select()
      .from(workspaceSchedules)
      .where(eq(workspaceSchedules.id, schedule.id));
    expect(afterCancellation?.status).toBe("active");
    expect(afterCancellation?.nextRunAt?.toISOString()).toBe(
      schedule.nextRunAt,
    );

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
    const remove = await app.inject({
      method: "DELETE",
      url: `${threadsUrl}/${threadId}`,
      headers: { cookie: engineerCookie, origin: "http://localhost:4180" },
    });
    expect(remove.statusCode, remove.body).toBe(204);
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

    for (const token of [
      "wrong",
      runnerVerificationToken,
      workbenchNotificationToken(encryptionKey),
    ]) {
      const badInternal = await app.inject({
        method: "POST",
        url: `/api/internal/schedules/runs/${randomUUID()}/execute`,
        headers: { authorization: `Bearer ${token}` },
        payload: {},
      });
      expect(badInternal.statusCode).toBe(403);
    }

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
