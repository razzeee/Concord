import { createHash, randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  test,
  vi,
} from "vitest";
import { and, eq, inArray } from "drizzle-orm";
import {
  bootstrapAdministrator,
  createSession,
  sessionCookieName,
} from "@concord/auth";
import { openInteractivePiSession } from "@concord/agents/interactive";
import * as interactive from "@concord/agents/interactive";
import * as provider from "@concord/agents/pi-durable";
import {
  createGitForgeOperations,
  encryptRepositoryCredential,
  GitForgeRequestError,
} from "@concord/git";
import { recordCommandRequest } from "@concord/commands";
import { createCommandArtifactStore } from "@concord/commands/artifact-store";
import { prepareCommandExecution } from "@concord/commands/execution";
import {
  commandJobSchema,
  commandLimits,
  commandRequestSchema,
} from "@concord/contracts";
import {
  analysisSessionAttempts,
  analysisSessionSources,
  analysisSessions,
  contextDrafts,
  contextIndexRuns,
  indexedContextArtifacts,
  repositoryRevisions,
  workspaceAccessTokens,
  codeReviews,
  codeReviewFindings,
  applicationIndexRuns,
  auditEvents,
  createDatabase,
  gitForgeConnections,
  interactiveThreads,
  workbenchQuestionHistory,
  jobOutbox,
  migrateDatabase,
  repositoryConnections,
  sessionEvents,
  users,
  workbenchIssueLinks,
  workspaceAgentProfiles,
  workspaceMemberships,
  workspaces,
} from "@concord/database";
import { createApp } from "./app.js";
import * as workbench from "./interactive-workbench.js";
import {
  checkWatches,
  watchStore,
  activeWaits,
  childWaitStore,
} from "./workbench-followups.js";
import {
  callForge,
  executeForgeTool,
  submitForgeRequest,
} from "./workbench-forge.js";
import { workbenchWatches } from "@concord/database";
import { loadWorkbenchCommandResult } from "./platform-extensions.js";

const execFileAsync = promisify(execFile);
const url = process.env.TEST_DATABASE_URL;
const coverage = {
  totalFileCount: 0,
  indexedFileCount: 0,
  excludedFileCount: 0,
  exclusionCounts: {
    binary: 0,
    generated: 0,
    oversized: 0,
    ignored: 0,
    policyDenied: 0,
    symlink: 0,
  },
};

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

describe.skipIf(!url)(
  "Workbench thread-scoped always-allow command grants API",
  () => {
    const encryptionKey = Buffer.alloc(32, 7).toString("base64");
    const database = createDatabase(
      url ?? "postgres://unused@localhost/unused",
    );
    let app: Awaited<ReturnType<typeof createApp>>;
    let tempRoot = "";
    let worktreePath = "";
    let storagePath = "";
    let baseRevision = "";
    let commandArtifacts: NonNullable<
      Parameters<typeof createApp>[0]["commandArtifacts"]
    >;

    const ownerEmail = `grant-owner-${randomUUID()}@example.test`;
    const engineerEmail = `grant-eng-${randomUUID()}@example.test`;
    const viewerEmail = `grant-viewer-${randomUUID()}@example.test`;
    const password = "correct-horse-battery-staple";

    let ownerId = "";
    let ownerCookie = "";
    let engineerId = "";
    let viewerId = "";
    let engineerCookie = "";
    let viewerCookie = "";
    let workspaceId = "";
    let repoId = "";
    let indexRunId = "";
    let threadId = "";

    beforeAll(async () => {
      await migrateDatabase(url!);
      tempRoot = await mkdtemp(join(tmpdir(), "concord-grants-api-"));
      worktreePath = join(tempRoot, "worktree");
      storagePath = join(tempRoot, "storage");
      await execFileAsync("git", ["init", "-b", "main", worktreePath]);
      await execFileAsync("git", [
        "-C",
        worktreePath,
        "config",
        "user.name",
        "Test",
      ]);
      await execFileAsync("git", [
        "-C",
        worktreePath,
        "config",
        "user.email",
        "test@example.test",
      ]);
      await writeFile(join(worktreePath, "README.md"), "# Grants\n", "utf8");
      await execFileAsync("git", ["-C", worktreePath, "add", "README.md"]);
      await execFileAsync("git", ["-C", worktreePath, "commit", "-m", "init"]);
      const { stdout } = await execFileAsync("git", [
        "-C",
        worktreePath,
        "rev-parse",
        "HEAD",
      ]);
      baseRevision = stdout.trim();

      await bootstrapAdministrator(database.db, ownerEmail, password);
      const [owner] = await database.db
        .select()
        .from(users)
        .where(eq(users.email, ownerEmail));
      ownerId = owner!.id;

      const [engineer, viewer] = await database.db
        .insert(users)
        .values([
          {
            name: "Grant Engineer",
            email: engineerEmail,
            passwordHash: owner!.passwordHash,
            isAdministrator: false,
          },
          {
            name: "Grant Viewer",
            email: viewerEmail,
            passwordHash: owner!.passwordHash,
            isAdministrator: false,
          },
        ])
        .returning();
      engineerId = engineer!.id;
      viewerId = viewer!.id;

      const [ws] = await database.db
        .insert(workspaces)
        .values({
          name: "Grants WS",
          slug: `grants-${randomUUID().slice(0, 8)}`,
          capabilities: ["core", "product"],
        })
        .returning();
      workspaceId = ws!.id;

      await database.db.insert(workspaceMemberships).values([
        { workspaceId, userId: ownerId, roles: ["admin"] },
        { workspaceId, userId: engineerId, roles: ["engineer"] },
        { workspaceId, userId: viewerId, roles: ["viewer"] },
      ]);

      const [repo] = await database.db
        .insert(repositoryConnections)
        .values({
          workspaceId,
          kind: "primary_application",
          url: "https://example.test/app",
          ref: "main",
          status: "current",
        })
        .returning();
      repoId = repo!.id;

      const [run] = await database.db
        .insert(applicationIndexRuns)
        .values({
          workspaceId,
          connectionId: repoId,
          revision: baseRevision,
          status: "completed",
          current: true,
          coverage,
          sourceUrl: "https://example.test/app",
          sourceRef: "main",
          jobId: `grant-index-${randomUUID().slice(0, 8)}`,
        })
        .returning();
      indexRunId = run!.id;

      const [profile] = await database.db
        .insert(workspaceAgentProfiles)
        .values({
          workspaceId,
          createdByUserId: ownerId,
          scope: "workspace_bot",
          name: "Grants Bot",
          provider: "openai-compatible",
          model: "gpt-4o-mini",
          baseUrl: "http://127.0.0.1:1/v1",
        })
        .returning();

      const [thread] = await database.db
        .insert(interactiveThreads)
        .values({
          workspaceId,
          number: 1,
          createdByUserId: ownerId,
          agentProfileId: profile!.id,
          title: "Grants Thread",
          branch: "main",
          baseBranch: "main",
          baseRevision,
          applicationConnectionId: repoId,
          applicationSourceGeneration: 1,
          worktreePath,
          storagePath,
          permissionMode: "supervised",
        })
        .returning();
      threadId = thread!.id;

      const ownerSession = await createSession(database.db, ownerId);
      ownerCookie = `${sessionCookieName}=${ownerSession.token}`;
      const engSession = await createSession(database.db, engineerId);
      engineerCookie = `${sessionCookieName}=${engSession.token}`;
      const viewSession = await createSession(database.db, viewerId);
      viewerCookie = `${sessionCookieName}=${viewSession.token}`;

      commandArtifacts = createCommandArtifactStore({
        CONCORD_ARTIFACT_DIR: join(tempRoot, "artifacts"),
      })!;
      app = await startApp();
    });

    let contextFiles: { path: string; content: string }[] = [];
    function startApp() {
      return createApp({
        databaseUrl: url!,
        webOrigin: "http://web.test",
        publicApiUrl: "https://api.test",
        cookieSecure: false,
        repositoryEncryptionKey: encryptionKey,
        repositorySnapshotReader: async ({ revision }) => ({
          revision,
          files: contextFiles,
        }),
        repositoryDraftPreviewer: async () => ({
          diff: "+Billing\n".repeat(4000),
        }),
        workbenchNotificationToken: "w".repeat(48),
        logger: false,
        commandArtifacts,
      });
    }

    afterEach(async () => {
      await workbench.closeInteractiveSession(threadId);
      await database.db
        .delete(workbenchWatches)
        .where(eq(workbenchWatches.threadId, threadId));
    });

    afterAll(async () => {
      if (app) await app.close();
      await database.pool.end();
      if (tempRoot) await rm(tempRoot, { recursive: true, force: true });
    });

    async function submitWorkbenchCommand(
      tag: string,
      command: {
        executable: string;
        arguments: string[];
        workingDirectory: string;
      },
    ) {
      const sessionId = randomUUID();
      const attemptId = randomUUID();
      await database.db.insert(analysisSessions).values({
        id: sessionId,
        workspaceId,
        requestedByUserId: ownerId,
        operationId: randomUUID(),
        origin: { kind: "task", taskId: `workbench:${threadId}` },
        instruction: `Command ${tag}`,
        capabilities: ["core"],
        status: "running",
        attemptCount: 1,
        executionProvenance: {
          agent: "pi-durable",
          adapter: "test",
          provider: "fixture",
          model: "fixture",
        },
      });
      await database.db.insert(analysisSessionAttempts).values({
        id: attemptId,
        workspaceId,
        analysisSessionId: sessionId,
        attemptNumber: 1,
        operationId: randomUUID(),
        status: "running",
      });
      await database.db.insert(analysisSessionSources).values([
        {
          workspaceId,
          analysisSessionId: sessionId,
          kind: "context",
          availability: "unavailable",
          unavailableReason: "not_connected",
        },
        {
          workspaceId,
          analysisSessionId: sessionId,
          kind: "code",
          availability: "available",
          connectionId: repoId,
          sourceGeneration: 1,
          applicationIndexRunId: indexRunId,
          revision: baseRevision,
        },
      ]);

      const reviewDiff = "-a\n+b\n";
      const capture = {
        threadId,
        baseBytes: 1,
        worktreeBytes: 1,
        baseChecksum: sha256("a"),
        worktreeChecksum: sha256("b"),
        reviewDiffChecksum: sha256(reviewDiff),
        reviewDiff,
      };

      const request = commandRequestSchema.parse({
        version: "command-request-v1",
        workspaceId,
        analysisSessionId: sessionId,
        attemptId,
        commandRequestId: randomUUID(),
        generation: 1,
        command,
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
            availability: "available",
            connectionId: repoId,
            sourceGeneration: 1,
            snapshotId: indexRunId,
            revision: baseRevision,
          },
        ],
        network: "none",
        secrets: [],
        limits: commandLimits,
        resultContractVersion: "command-result-v1",
      });

      const recorded = await recordCommandRequest(
        database.db,
        request,
        `workbench:${threadId}:${tag}`,
        capture,
      );
      return { sessionId, recorded };
    }

    test("a participant stops a journalled command wait without cancelling the approved operation", async ({
      onTestFinished,
    }) => {
      await mkdir(storagePath, { recursive: true });
      const session = await openInteractivePiSession({
        storageDir: storagePath,
        worktreeDir: worktreePath,
        provider: "fixture",
        model: "fixture",
      });
      await session.close();
      const { sessionId, recorded } = await submitWorkbenchCommand("47", {
        executable: "pnpm",
        arguments: ["test"],
        workingDirectory: ".",
      });
      const headers = { cookie: engineerCookie, origin: "http://web.test" };
      const url = `/api/workspaces/${workspaceId}/workbench/threads/${threadId}`;
      const approval = await app.inject({
        method: "POST",
        url: `/api/workspaces/${workspaceId}/analysis-sessions/${sessionId}/commands/${recorded.id}/approve`,
        headers,
        payload: { expectedDigest: recorded.digest },
      });
      expect(approval.statusCode, approval.body).toBe(200);
      const journal = vi
        .spyOn(interactive, "readWorkbenchCommandsToResume")
        .mockResolvedValue([{ taskId: "47", commandId: recorded.id }]);
      onTestFinished(() => journal.mockRestore());
      const read = async () => {
        const response = await app.inject({
          method: "GET",
          url,
          headers: { cookie: ownerCookie },
        });
        expect(response.statusCode, response.body).toBe(200);
        return response
          .json()
          .commands.find((c: { id: string }) => c.id === recorded.id);
      };
      const cancel = () =>
        app.inject({
          method: "POST",
          url: `${url}/commands/${recorded.id}/cancel-wait`,
          headers,
        });
      const initial = await read();
      const task = async () =>
        (await app.inject({ url, headers }))
          .json()
          .tasks.find((item: { id: string }) => item.id === recorded.id);
      expect(await task()).toMatchObject({
        kind: "command",
        state: "Running",
        sessionId,
      });
      expect(initial).toMatchObject({
        status: "execution_queued",
        execution: { operationId: expect.any(String) },
        waiting: true,
      });
      await workbench.closeInteractiveSession(threadId);
      const path = join(storagePath, "session.sqlite");
      await rename(path, `${path}.backup`);
      try {
        expect((await cancel()).statusCode).toBe(409);
        const blocked = await app.inject({
          method: "GET",
          url,
          headers: { cookie: ownerCookie },
        });
        expect(blocked.statusCode).toBe(409);
        expect(blocked.body).toContain("Restore the missing Workbench journal");
      } finally {
        await rename(`${path}.backup`, path);
      }
      expect((await cancel()).json()).toEqual({ cancelled: true });
      expect((await cancel()).json()).toEqual({ cancelled: false });
      await workbench.closeInteractiveSession(threadId);
      expect(await task()).toMatchObject({
        state: "Running",
        detail: expect.stringContaining("Grant Engineer"),
      });
      expect(await read()).toMatchObject({
        status: "execution_queued",
        execution: initial.execution,
        waiting: false,
        waitCancelledBy: "Grant Engineer",
      });
      expect(
        await loadWorkbenchCommandResult(database.db, recorded.id),
      ).toMatchObject({ commandId: recorded.id, status: "wait_cancelled" });
      const stop = await app.inject({
        method: "POST",
        url: `/api/workspaces/${workspaceId}/analysis-sessions/${sessionId}/cancel`,
        headers: { ...headers, cookie: ownerCookie },
        payload: {},
      });
      expect(stop.statusCode, stop.body).toBe(200);
      expect(await read()).toMatchObject({
        status: "cancelled",
        waitCancelledBy: "Grant Engineer",
        cancellationRequestedBy: "Administrator",
      });
      expect(await task()).toMatchObject({
        state: "Cancelled",
        detail: expect.stringContaining("Administrator"),
      });
    });

    test("only the worker can trigger the background watch sweep", async () => {
      const sweep = (headers: Record<string, string>) =>
        app.inject({
          method: "POST",
          url: "/api/internal/workbench/watches/check",
          headers,
        });
      const authorization = `Bearer ${"w".repeat(48)}`;
      expect((await sweep({ cookie: engineerCookie })).statusCode).toBe(403);
      expect(
        (await sweep({ authorization, origin: "http://web.test" })).statusCode,
      ).toBe(403);
      expect((await sweep({ authorization })).json()).toEqual({
        checked: true,
      });
    });

    function forgeRequest(
      host: "forgejo" | "gitlab",
      tool: string,
      fetch: typeof globalThis.fetch,
    ) {
      const requestId = randomUUID();
      const provider = createGitForgeOperations(
        host,
        "https://forge.test",
        "org/repo",
        "private",
        fetch,
      );
      return (input: Record<string, unknown>) =>
        executeForgeTool(
          database.db,
          { threadId, actorId: engineerId },
          tool,
          { requestId, connectionId: repoId, sourceGeneration: 1, ...input },
          (name, args, reconcile) =>
            callForge(name, args, provider, "private", reconcile),
        );
    }

    test.each(["lost response", "new head", "new metadata", "race", "success"])(
      "conditional metadata write: %s",
      async (scenario) => {
        const context = { threadId, actorId: engineerId };
        const input = {
          connectionId: repoId,
          sourceGeneration: 1,
          number: 8,
          expectedHeadRevision: baseRevision,
          change: { field: "labels", action: "add", name: "ready" },
        };
        const writes: unknown[] = [];
        const provider = createGitForgeOperations(
          "forgejo",
          "https://forge.test",
          "org/repo",
          "private",
          async () => {
            throw new Error("Unexpected request");
          },
        );
        let etag = '"first"';
        let head = baseRevision;
        const labels: string[] = [];
        provider.getPull = async () => ({
          etag,
          value: {
            number: 8,
            title: "Test",
            state: "open",
            html_url: "https://forge.test/org/repo/pulls/8",
            updated_at: "now",
            merged: false,
            head: { sha: head },
            labels,
          },
        });
        provider.metadata = {
          fields: ["labels"],
          async changeIfCurrent(...args) {
            if (scenario === "race") throw new GitForgeRequestError(412);
            writes.push(args);
            labels.push("ready");
            etag = '"second"';
            if (scenario === "lost response") throw new Error("Lost response");
          },
        };
        const run = (
          tool: string,
          args: Record<string, unknown>,
          actor = context,
        ) =>
          executeForgeTool(
            database.db,
            actor,
            tool,
            args,
            (name, data, reconcile) =>
              callForge(name, data, provider, "private", reconcile),
          );
        const preview = async () => {
          const result = await run("preview_pull_request_metadata", input);
          expect(result).toMatchObject({
            change: input.change,
            url: "https://forge.test/org/repo/pulls/8",
            confirmation: expect.any(String),
          });
          return (result as { confirmation: string }).confirmation;
        };
        const confirmation = await preview();
        const apply = (actor = context) =>
          run("apply_pull_request_metadata", { ...input, confirmation }, actor);
        const other = { threadId, actorId: ownerId };
        await expect(apply()).rejects.toThrow(/confirmation/);
        const approve = (cookie: string) =>
          app.inject({
            method: "POST",
            url: `/api/workspaces/${workspaceId}/workbench/threads/${threadId}/messages`,
            headers: { cookie, origin: "http://web.test" },
            payload: { content: confirmation },
          });
        expect((await approve(engineerCookie)).statusCode).toBe(403);
        await database.db
          .update(workspaces)
          .set({ capabilities: ["core", "product", "delivery"] })
          .where(eq(workspaces.id, workspaceId));
        try {
          expect((await approve(ownerCookie)).statusCode).toBe(409);
          const approved = await approve(engineerCookie);
          expect(approved.statusCode, approved.body).toBe(202);
        } finally {
          await database.db
            .update(workspaces)
            .set({ capabilities: ["core", "product"] })
            .where(eq(workspaces.id, workspaceId));
        }
        await expect(apply(other)).rejects.toThrow(/confirmation/);
        await expect(
          run("apply_pull_request_metadata", {
            ...input,
            change: { ...input.change, name: "blocked" },
            confirmation,
          }),
        ).rejects.toThrow(/confirmation/);
        await expect(
          run("apply_pull_request_metadata", {
            ...input,
            number: 9,
            confirmation,
          }),
        ).rejects.toThrow(/confirmation/);
        expect(writes).toHaveLength(0);
        if (scenario === "new head") head = "b".repeat(40);
        if (scenario === "new metadata") {
          etag = '"another"';
          labels.push("ready");
        }
        if (scenario === "lost response") {
          expect(await apply()).toMatchObject({ unconfirmed: true });
          expect(await apply()).toMatchObject({ reconciled: true });
        } else if (scenario === "success") {
          expect(await apply()).toMatchObject({ applied: true });
        } else {
          expect(await apply()).toMatchObject({ conflict: true });
          expect(writes).toHaveLength(0);
          await expect(apply()).rejects.toThrow(/confirmation/);
          return;
        }
        await expect(apply()).rejects.toThrow(/confirmation/);
        expect(writes).toEqual([[8, baseRevision, '"first"', input.change]]);
      },
    );

    test.each([
      ["lost response", { action: "reply", commentId: "7", body: "Thanks" }],
      ["edited comment", { action: "resolve", commentId: "7" }],
      ["deleted comment", { action: "reply", commentId: "7", body: "Thanks" }],
      ["race", { action: "reopen", commentId: "7" }],
      [
        "new head",
        { action: "line", path: "a.ts", side: "head", line: 12, body: "Why?" },
      ],
      [
        "concurrent",
        { action: "submit", decision: "approve", body: "Looks good" },
      ],
    ] as const)("published review: %s", async (scenario, review) => {
      const input = {
        connectionId: repoId,
        sourceGeneration: 1,
        number: 8,
        expectedHeadRevision: baseRevision,
        review,
      };
      const provider = createGitForgeOperations(
        "forgejo",
        "https://forge.test",
        "org/repo",
        "private",
        async () => {
          throw new Error("Unexpected request");
        },
      );
      let head = baseRevision;
      let version: string | null = "first";
      const url = "https://forge.test/org/repo/pulls/8";
      provider.getPull = async () => ({
        etag: null,
        value: {
          number: 8,
          title: "Test",
          state: "open",
          html_url: url,
          updated_at: "now",
          merged: false,
          head: { sha: head },
        },
      });
      const writes: unknown[] = [];
      let publishedId: string | undefined;
      provider.publication = {
        actions: ["reply", "resolve", "reopen", "line", "submit"],
        async commentVersion(number, id) {
          return number === 8 && id === "7" ? version : null;
        },
        async publishIfCurrent(request) {
          if (scenario === "race") throw new GitForgeRequestError(412);
          writes.push(request);
          publishedId = request.requestId;
          if (scenario === "lost response") throw new Error("Interrupted");
        },
        async published(number, id) {
          return number === 8 && id === publishedId;
        },
      };
      const run = (
        tool: string,
        args: Record<string, unknown>,
        actorId = engineerId,
      ) =>
        executeForgeTool(
          database.db,
          { threadId, actorId },
          tool,
          args,
          (name, data, reconcile) =>
            callForge(name, data, provider, "private", reconcile),
        );
      const result = await run("preview_pull_request_review", input);
      expect(result).toMatchObject({
        review,
        confirmation: expect.any(String),
        url,
      });
      const { confirmation, id } = result as {
        confirmation: string;
        id: string;
      };
      const apply = (actorId = engineerId) =>
        run("publish_pull_request_review", { ...input, confirmation }, actorId);
      await expect(apply()).rejects.toThrow(/confirmation/);
      const confirm = (cookie: string, extra = {}) =>
        app.inject({
          method: "POST",
          url: `/api/workspaces/${workspaceId}/workbench/threads/${threadId}/messages`,
          headers: { cookie, origin: "http://web.test" },
          payload: { content: confirmation, ...extra },
        });
      await database.db
        .update(workspaces)
        .set({ capabilities: ["core", "product", "delivery"] })
        .where(eq(workspaces.id, workspaceId));
      try {
        if (scenario === "concurrent") {
          expect((await confirm(ownerCookie)).statusCode).toBe(409);
          expect(
            (
              await confirm(engineerCookie, {
                requestId: randomUUID(),
                finding: {
                  findingId: randomUUID(),
                  expectedHeadRevision: baseRevision,
                  expectedDecisionVersion: 0,
                },
              })
            ).statusCode,
          ).toBe(409);
          await expect(apply()).rejects.toThrow(/confirmation/);
          const responses = await Promise.all([
            confirm(engineerCookie),
            confirm(engineerCookie),
          ]);
          expect(responses.map((r) => r.statusCode).sort()).toEqual([202, 409]);
        } else expect((await confirm(engineerCookie)).statusCode).toBe(202);
        await expect(apply(ownerId)).rejects.toThrow(/confirmation/);
        await expect(
          run("publish_pull_request_review", {
            ...input,
            confirmation,
            review: {
              action: "submit",
              decision: "comment",
              body: "Different",
            },
          }),
        ).rejects.toThrow(/confirmation/);
        expect(writes).toHaveLength(0);
        if (scenario === "edited comment") version = "changed";
        if (scenario === "deleted comment") version = null;
        if (scenario === "new head") head = "b".repeat(40);
        if (scenario === "lost response") {
          expect(await apply()).toMatchObject({ unconfirmed: true });
          const delayed = publishedId;
          publishedId = undefined;
          expect(await apply()).toMatchObject({ unconfirmed: true });
          publishedId = delayed;
          head = "c".repeat(40);
          version = "edited";
          expect(await apply()).toMatchObject({ reconciled: true, review });
        } else if (scenario === "concurrent") {
          const outcomes = await Promise.allSettled([apply(), apply()]);
          expect(outcomes).toContainEqual(
            expect.objectContaining({
              status: "fulfilled",
              value: expect.objectContaining({ published: true, review }),
            }),
          );
        } else {
          expect(await apply()).toMatchObject({ conflict: true });
          expect(writes).toHaveLength(0);
          await expect(apply()).rejects.toThrow(/confirmation/);
          return;
        }
        await expect(apply()).rejects.toThrow(/confirmation/);
        expect(writes).toEqual([
          {
            number: 8,
            head: baseRevision,
            commentVersion: "commentId" in review ? "first" : null,
            review,
            requestId: id,
          },
        ]);
      } finally {
        await database.db
          .update(workspaces)
          .set({ capabilities: ["core", "product"] })
          .where(eq(workspaces.id, workspaceId));
      }
    });

    test("a rejected comment target can be corrected with the same request ID", async () => {
      let writes = 0;
      const run = forgeRequest(
        "forgejo",
        "comment_on_forge_issue",
        async (_, init) => {
          if (init?.method === "POST") return Response.json({ id: ++writes });
          return Response.json({
            number: 8,
            title: "Review",
            state: "open",
            html_url: "https://forge.test/org/repo/pulls/8",
            updated_at: "",
            pull_request: {},
          });
        },
      );
      const input = { number: 8, body: "Checked" };
      await expect(run(input)).rejects.toThrow("comment target");
      expect(await run({ ...input, target: "pull_request" })).toMatchObject({
        id: 1,
      });
      expect(writes).toBe(1);
    });

    test("an invalid write response and a failed lookup never release a comment retry", async () => {
      let writes = 0;
      const run = forgeRequest(
        "gitlab",
        "comment_on_forge_issue",
        async (_, init) => {
          if (init?.method !== "POST")
            return new Response(null, { status: 404 });
          writes++;
          return Response.json({});
        },
      );
      for (let attempt = 0; attempt < 3; attempt++)
        expect(await run({ number: 8, body: "Checked" })).toMatchObject({
          unconfirmed: true,
        });
      expect(writes).toBe(1);
    });

    test("invalid and stale attempts do not reserve a CI retry", async () => {
      let writes = 0;
      const run = forgeRequest("forgejo", "rerun_ci", async (_, init) => {
        if (init?.method === "POST") writes++;
        return Response.json({
          id: 9,
          run_attempt: 2,
          status: "failed",
          html_url: "https://forge.test/run/9",
        });
      });
      await expect(run({ runId: 9, expectedAttempt: 0 })).rejects.toThrow();
      await expect(run({ runId: 9, expectedAttempt: 1 })).rejects.toThrow(
        "attempt changed",
      );
      expect(await run({ runId: 9, expectedAttempt: 2 })).toMatchObject({
        requested: true,
      });
      expect(writes).toBe(1);
    });

    test("a lost rerun response stays unconfirmed even if a workflow is running", async () => {
      const input = {
        requestId: randomUUID(),
        runId: 9,
        expectedAttempt: 1,
        connectionId: repoId,
        sourceGeneration: 1,
      };
      const submit = vi.fn().mockRejectedValue(new Error("offline"));
      const run = () =>
        submitForgeRequest(
          database.db,
          threadId,
          engineerId,
          "rerun_ci",
          input,
          submit,
          async () => ({ id: 9, status: "running", run_attempt: 2 }),
        );
      expect(await run()).toMatchObject({
        requestId: input.requestId,
        unconfirmed: true,
      });
      expect(await run()).toMatchObject({
        unconfirmed: true,
        attemptAdvanced: true,
        currentRun: { status: "running" },
      });
      expect(submit).toHaveBeenCalledTimes(1);
    });

    test.each([
      [
        "create_issue",
        "create_forge_issue",
        { number: 8, html_url: "https://forge.test/org/repo/issues/8" },
      ],
      ["comment_on_issue", "comment_on_forge_issue", { id: 32 }],
    ] as const)(
      "retries of %s recover the receipt after the tool rename",
      async (previous, current, receipt) => {
        const input = { requestId: randomUUID(), body: "Checked" };
        const submit = vi.fn(async () => receipt);
        const run = (name: string) =>
          submitForgeRequest(
            database.db,
            threadId,
            engineerId,
            name,
            input,
            submit,
            async () => null,
          );
        await run(previous);
        expect(await run(current)).toMatchObject(receipt);
        expect(submit).toHaveBeenCalledTimes(1);
      },
    );

    test("concurrent forge comment retries submit once and cannot cross actors", async () => {
      const input = { requestId: String(randomUUID()), body: "Checked" };
      const submit = vi.fn(async () => ({ id: 32 }));
      const run = (actor: string) =>
        submitForgeRequest(
          database.db,
          threadId,
          actor,
          "comment_on_forge_issue",
          input,
          submit,
          async () => null,
        );
      await Promise.all([run(engineerId), run(engineerId)]);
      input.requestId = input.requestId.toUpperCase();
      expect(await run(engineerId)).toMatchObject({ id: 32 });
      await expect(run(viewerId)).rejects.toThrow("conflict");
      expect(submit).toHaveBeenCalledTimes(1);
    });

    test("cancelling while a check runs prevents delivery and revoked access hides CI", async () => {
      const store = watchStore(database.db, threadId, engineerId, true);
      const watch = await store.create(
        {
          kind: "pull_request",
          number: 3,
          sourceGeneration: 1,
          connectionId: randomUUID(),
          expectedHeadRevision: "a".repeat(40),
        },
        10,
      );
      expect(await store.create(watch!.target, 10, watch!.id)).toMatchObject({
        id: watch!.id,
      });
      expect(
        (
          await watchStore(database.db, threadId, engineerId, false).list()
        ).some((row) => row.id === watch!.id),
      ).toBe(false);
      const deliver = vi.fn();
      await checkWatches(
        database.db,
        async () => {
          await store.cancel(watch!.id);
          return "Finished";
        },
        deliver,
      );
      expect(deliver).not.toHaveBeenCalled();
      expect(
        (await store.list()).find((row) => row.id === watch!.id)?.outcome,
      ).toBe("Cancelled");
    });

    test("a pending notification loses its result and records the actor when engineering access is revoked", async () => {
      const upload = (cookie: string) =>
        app.inject({
          method: "POST",
          url: `/api/workspaces/${workspaceId}/workbench/threads/${threadId}/attachments?name=plan.txt`,
          headers: {
            cookie,
            origin: "http://web.test",
            "content-type": "application/octet-stream",
          },
          payload: Buffer.from("Plan"),
        });
      expect((await upload(engineerCookie)).statusCode).toBe(201);
      const [watch] = await database.db
        .insert(workbenchWatches)
        .values({
          threadId,
          actorId: engineerId,
          target: { kind: "analysis", sessionId: randomUUID() },
          outcome: "Private analysis result",
          nextCheckAt: new Date(0),
          expiresAt: new Date(Date.now() + 60000),
        })
        .returning();
      const membership = and(
        eq(workspaceMemberships.workspaceId, workspaceId),
        eq(workspaceMemberships.userId, engineerId),
      );
      await database.db
        .update(workspaceMemberships)
        .set({ roles: ["viewer"] })
        .where(membership);
      try {
        expect((await upload(engineerCookie)).statusCode).toBe(403);
        expect((await upload(ownerCookie)).statusCode).toBe(201);
        for (let attempt = 0; attempt < 2; attempt++) {
          const response = await app.inject({
            method: "POST",
            url: "/api/internal/workbench/watches/check",
            headers: { authorization: `Bearer ${"w".repeat(48)}` },
          });
          expect(response.json()).toEqual({ checked: true });
        }
        const [result] = await database.db
          .select()
          .from(workbenchWatches)
          .where(eq(workbenchWatches.id, watch!.id));
        expect(result).toMatchObject({
          outcome: "Access changed",
          deliveredAt: null,
          nextCheckAt: null,
        });
        const events = await database.db
          .select()
          .from(auditEvents)
          .where(eq(auditEvents.targetId, watch!.id));
        expect(events).toMatchObject([
          {
            workspaceId,
            actorId: engineerId,
            action: "workbench.notification",
            outcome: "denied",
          },
        ]);
        expect(JSON.stringify(events)).not.toContain("Private analysis result");
      } finally {
        await database.db
          .update(workspaceMemberships)
          .set({ roles: ["engineer"] })
          .where(membership);
      }
    });

    test("restoring a role does not deliver results queued before revocation", async () => {
      await database.db.insert(workbenchWatches).values({
        threadId,
        actorId: engineerId,
        nextCheckAt: new Date(0),
        target: { kind: "analysis", sessionId: randomUUID() },
        outcome: "Earlier result",
        expiresAt: new Date(Date.now() + 60000),
      });
      const change = (previous: string, next: string) =>
        app.inject({
          method: "PATCH",
          url: `/api/workspaces/${workspaceId}/members/${engineerId}`,
          headers: { cookie: ownerCookie, origin: "http://web.test" },
          payload: { expectedRoles: [previous], roles: [next] },
        });
      expect((await change("engineer", "viewer")).statusCode).toBe(200);
      expect((await change("viewer", "engineer")).statusCode).toBe(200);
      const deliver = vi.fn(
        async () => ({ delivered: true, outcome: "Finished" }) as const,
      );
      await checkWatches(database.db, async () => "Finished", deliver);
      expect(deliver).not.toHaveBeenCalled();
    });

    test("a revoked watch stops without recording a delivery", async () => {
      const [watch] = await database.db
        .insert(workbenchWatches)
        .values({
          threadId,
          actorId: engineerId,
          nextCheckAt: new Date(0),
          target: { kind: "thread", threadId: randomUUID() },
          expiresAt: new Date(Date.now() + 60000),
        })
        .returning();
      const deliver = vi.fn(async () => ({ delivered: false }) as const);
      await checkWatches(database.db, async () => "Finished", deliver);
      await checkWatches(database.db, async () => "Finished", deliver);
      expect(deliver).toHaveBeenCalledTimes(1);
      const [row] = await database.db
        .select()
        .from(workbenchWatches)
        .where(eq(workbenchWatches.id, watch!.id));
      expect(row).toMatchObject({
        outcome: "Access changed",
        deliveredAt: null,
        nextCheckAt: null,
      });
    });

    test("participants see the same delegated tasks and who cancelled a wait after reopening", async ({
      onTestFinished,
    }) => {
      onTestFinished(async () => {
        await database.db
          .delete(interactiveThreads)
          .where(eq(interactiveThreads.parentThreadId, threadId));
      });
      await mkdir(storagePath, { recursive: true });
      const session = await openInteractivePiSession({
        storageDir: storagePath,
        worktreeDir: worktreePath,
        provider: "fixture",
        model: "fixture",
      });
      await session.close();
      const [parent] = await database.db
        .select()
        .from(interactiveThreads)
        .where(eq(interactiveThreads.id, threadId));
      const store = childWaitStore(database.db, threadId);
      const waits = [];
      const titles = ["Review tax", "Check totals", "Check rounding"];
      for (const [index, title] of titles.entries()) {
        const childId = randomUUID();
        await database.db.insert(interactiveThreads).values({
          ...parent!,
          id: childId,
          number: index + 2,
          parentThreadId: threadId,
          title,
          branch: childId,
          storagePath: join(tempRoot, childId),
          worktreePath: join(tempRoot, childId, "worktree"),
        });
        const wait = {
          id: randomUUID(),
          childId,
          actorId: ownerId,
          taskId: String(index + 30),
          purpose: `Verify invoice line ${index + 1}`,
          deadline: Date.now() + 60000 + index,
        };
        await store.parkChild(wait);
        waits.push(wait);
      }
      const url = `/api/workspaces/${workspaceId}/workbench/threads/${threadId}`;
      const read = async (cookie: string) => {
        const response = await app.inject({
          method: "GET",
          url,
          headers: { cookie },
        });
        expect(response.statusCode, response.body).toBe(200);
        return response.json().activeWaits;
      };
      for (const cookie of [ownerCookie, engineerCookie]) {
        expect(await read(cookie)).toMatchObject(
          waits.map((wait, index) => ({
            id: wait.id,
            childNumber: index + 2,
            actorId: ownerId,
            actorName: "Administrator",
            childTitle: titles[index],
            purpose: wait.purpose,
            deadline: new Date(wait.deadline).toISOString(),
          })),
        );
      }
      const cancelled = waits[1]!;
      const result = await app.inject({
        method: "POST",
        url: `${url}/waits/${cancelled.id}/cancel`,
        headers: { cookie: engineerCookie, origin: "http://web.test" },
      });
      expect(result.json()).toEqual({ cancelled: true });
      await store.finishChildWait(waits[2]!.id, "Needs input");
      await store.finishChildWait(waits[0]!.id, "Finished");
      expect(await store.finishChildWait(cancelled.id, "Finished")).toBe(true);
      const tasks = async (cookie: string) =>
        (await app.inject({ url, headers: { cookie } })).json().tasks;
      for (const cookie of [ownerCookie, engineerCookie]) {
        expect(await tasks(cookie)).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              id: cancelled.id,
              kind: "watch",
              state: "Cancelled",
              detail: expect.stringContaining("Grant Engineer"),
            }),
            expect.objectContaining({
              id: cancelled.childId,
              kind: "child",
              state: "Blocked",
              detail: "Journal unavailable",
            }),
          ]),
        );
        expect(await read(cookie)).toMatchObject([
          { childNumber: 2, outcome: "Finished" },
          {
            id: cancelled.id,
            childNumber: 3,
            outcome: "Cancelled",
            cancelledBy: "Grant Engineer",
          },
          { childNumber: 4, outcome: "Needs input" },
        ]);
      }
      const [privateProfile] = await database.db
        .insert(workspaceAgentProfiles)
        .values({
          workspaceId,
          createdByUserId: ownerId,
          ownerUserId: ownerId,
          scope: "user_agent",
          name: "Private",
          provider: "openai-compatible",
          model: "gpt-4o-mini",
          baseUrl: "http://127.0.0.1:1/v1",
        })
        .returning();
      await database.db
        .update(interactiveThreads)
        .set({ agentProfileId: privateProfile!.id })
        .where(eq(interactiveThreads.id, cancelled.childId));
      expect(await read(engineerCookie)).toMatchObject([
        { childNumber: 2 },
        { childNumber: 4 },
      ]);
      expect(await read(ownerCookie)).toHaveLength(3);
      expect(await tasks(engineerCookie)).toContainEqual(
        expect.objectContaining({ id: cancelled.childId, kind: "child" }),
      );
      expect(JSON.stringify(await tasks(engineerCookie))).not.toContain(
        cancelled.id,
      );
      await database.db.insert(workbenchQuestionHistory).values({
        threadId: cancelled.childId,
        entryId: 1,
        journalIdentity: "different-journal",
        items: [],
      });
      expect(await tasks(engineerCookie)).not.toContainEqual(
        expect.objectContaining({ id: cancelled.childId }),
      );
    });

    test("opening a parked thread with a missing journal requires restoration", async () => {
      await mkdir(storagePath, { recursive: true });
      const session = await openInteractivePiSession({
        storageDir: storagePath,
        worktreeDir: worktreePath,
        provider: "fixture",
        model: "fixture",
      });
      await session.close();
      const wait = {
        id: randomUUID(),
        actorId: engineerId,
        childId: randomUUID(),
        deadline: Date.now() + 60000,
        taskId: "19",
      };
      const store = childWaitStore(database.db, threadId);
      await store.parkChild(wait);
      const backup = join(tempRoot, "backup");
      const journal = join(storagePath, "session.sqlite");
      await rename(journal, backup);
      try {
        const response = await app.inject({
          method: "GET",
          url: `/api/workspaces/${workspaceId}/workbench/threads/${threadId}`,
          headers: { cookie: engineerCookie },
        });
        expect(response.statusCode).toBe(409);
        expect(response.body).toContain(
          "Restore the missing Workbench journal",
        );
      } finally {
        await store.finishChildWait(wait.id, "Cancelled");
        await rename(backup, journal);
      }
    });

    test("the worker retries a missing journal and reconciles a lost delivery acknowledgement", async () => {
      await mkdir(storagePath, { recursive: true });
      const session = await openInteractivePiSession({
        storageDir: storagePath,
        worktreeDir: worktreePath,
        provider: "fixture",
        model: "fixture",
      });
      await session.close();
      const journal = join(storagePath, "session.sqlite");
      const backup = join(storagePath, "backup");
      await rename(journal, backup);
      const store = watchStore(database.db, threadId, engineerId, true);
      const watch = await store.create({ kind: "thread", threadId }, 10);
      const sweep = () =>
        app.inject({
          method: "POST",
          url: "/api/internal/workbench/watches/check",
          headers: { authorization: `Bearer ${"w".repeat(48)}` },
        });
      const retry = async () => {
        const row = (await store.list()).find((item) => item.id === watch.id);
        expect(row?.nextCheckAt).toBeInstanceOf(Date);
        await database.db
          .update(workbenchWatches)
          .set({ nextCheckAt: new Date(0) })
          .where(eq(workbenchWatches.id, watch.id));
        return sweep();
      };
      try {
        expect((await retry()).statusCode).toBe(500);
        expect(
          await activeWaits(
            database.db,
            threadId,
            workspaceId,
            engineerId,
            true,
            async () => true,
          ),
        ).toContainEqual(
          expect.objectContaining({
            id: watch.id,
            deliveryStatus: "missing_journal",
          }),
        );
      } finally {
        await rename(backup, journal);
      }
      const constraint = `interrupt_${watch.id.replaceAll("-", "")}`;
      await database.pool.query(
        `ALTER TABLE workbench_message_requests ADD CONSTRAINT ${constraint} CHECK (thread_id <> '${threadId}' OR submission_id IS NULL) NOT VALID`,
      );
      try {
        expect((await retry()).statusCode).toBe(500);
        const handle = await workbench.getCachedInteractiveSession(threadId);
        expect((await handle!.snapshot()).items).toContainEqual(
          expect.objectContaining({
            kind: "user",
            text: expect.stringContaining("Automated Workbench notification"),
          }),
        );
        await app.close();
        await workbench.closeInteractiveSession(threadId);
      } finally {
        await database.pool.query(
          `ALTER TABLE workbench_message_requests DROP CONSTRAINT ${constraint}`,
        );
      }
      app = await startApp();
      expect((await retry()).statusCode).toBe(200);
      expect((await sweep()).statusCode).toBe(200);
      const response = await app.inject({
        url: `/api/workspaces/${workspaceId}/workbench/threads/${threadId}`,
        headers: { cookie: engineerCookie },
      });
      expect(response.statusCode, response.body).toBe(200);
      expect(
        response
          .json()
          .view.items.filter(
            (item: { kind: string; text: string }) =>
              item.kind === "user" &&
              item.text.includes("Automated Workbench notification"),
          ),
      ).toHaveLength(1);
    });

    test("a worker cannot wake a parked call after losing access to its child", async () => {
      const wait = {
        id: randomUUID(),
        actorId: engineerId,
        childId: randomUUID(),
        deadline: Date.now() + 60000,
        taskId: "19",
      };
      await childWaitStore(database.db, threadId).parkChild(wait);
      await database.db
        .update(workbenchWatches)
        .set({ nextCheckAt: new Date(0) })
        .where(eq(workbenchWatches.id, wait.id));
      const response = await app.inject({
        method: "POST",
        url: "/api/internal/workbench/watches/check",
        headers: { authorization: `Bearer ${"w".repeat(48)}` },
      });
      expect(response.statusCode).toBe(200);
      expect(
        await watchStore(database.db, threadId, engineerId, true).list(),
      ).toContainEqual(
        expect.objectContaining({
          id: wait.id,
          outcome: "Access changed",
          deliveredAt: null,
          nextCheckAt: null,
        }),
      );
    });

    test("a recovered child wait keeps its task identity and respects cancellation", async () => {
      const wait = {
        id: randomUUID(),
        actorId: engineerId,
        childId: randomUUID(),
        deadline: Date.now() + 60000,
        taskId: "19",
      };
      await childWaitStore(database.db, threadId).parkChild(wait);
      const recovered = childWaitStore(database.db, threadId);
      expect(await recovered.parkChild(wait)).toBe(true);
      await expect(
        recovered.parkChild({ ...wait, taskId: "20" }),
      ).rejects.toThrow("identity");
      await recovered.finishChildWait(wait.id, "Cancelled");
      expect(await recovered.finishChildWait(wait.id, "Finished")).toBe(true);
      expect(await recovered.parkChild(wait)).toBe(false);
      const deliver = vi.fn();
      await checkWatches(database.db, async () => "Finished", deliver);
      expect(deliver).not.toHaveBeenCalled();
    });

    test("a retried CI notification rechecks the head before delivering", async () => {
      const watch = await watchStore(
        database.db,
        threadId,
        engineerId,
        true,
      ).create(
        {
          kind: "pull_request",
          connectionId: repoId,
          sourceGeneration: 1,
          number: 8,
          expectedHeadRevision: "a".repeat(40),
        },
        10,
      );
      expect(
        await activeWaits(
          database.db,
          threadId,
          workspaceId,
          ownerId,
          true,
          async () => true,
        ),
      ).toContainEqual(
        expect.objectContaining({
          id: watch.id,
          label: expect.stringContaining("PR #8"),
        }),
      );
      expect(
        await activeWaits(
          database.db,
          threadId,
          workspaceId,
          ownerId,
          false,
          async () => true,
        ),
      ).toEqual([]);
      expect(
        await activeWaits(
          database.db,
          threadId,
          workspaceId,
          ownerId,
          true,
          async () => false,
        ),
      ).toEqual([]);
      const deliver = vi
        .fn()
        .mockRejectedValueOnce(new Error("offline"))
        .mockImplementation(async (_watch, outcome) => ({
          delivered: true,
          outcome,
        }));
      await expect(
        checkWatches(database.db, async () => "Checks passed", deliver),
      ).rejects.toThrow("offline");
      expect(
        await activeWaits(
          database.db,
          threadId,
          workspaceId,
          ownerId,
          true,
          async () => true,
        ),
      ).toContainEqual(
        expect.objectContaining({ id: watch.id, deliveryStatus: "retrying" }),
      );
      await database.db
        .update(workbenchWatches)
        .set({ nextCheckAt: new Date(0) })
        .where(eq(workbenchWatches.id, watch.id));
      const notify = vi.fn();
      await checkWatches(database.db, async () => null, deliver, notify);
      expect(notify).toHaveBeenCalledWith(threadId);
      const pending = await activeWaits(
        database.db,
        threadId,
        workspaceId,
        ownerId,
        true,
        async () => true,
      );
      const resumed = pending.find((item) => item.id === watch.id);
      expect(resumed).toBeDefined();
      expect(resumed).not.toHaveProperty("deliveryStatus");
      await database.db
        .update(workbenchWatches)
        .set({ nextCheckAt: new Date(0) })
        .where(eq(workbenchWatches.id, watch.id));
      await checkWatches(database.db, async () => "Head changed", deliver);
      expect(deliver).toHaveBeenLastCalledWith(
        expect.objectContaining({ id: watch.id }),
        "Head changed",
      );
    });

    test("a failed delivery does not block other watches or revive expired deliveries", async () => {
      const ids = [randomUUID(), randomUUID(), randomUUID()];
      await database.db.insert(workbenchWatches).values(
        ids.map((id, index) => ({
          id,
          threadId,
          actorId: engineerId,
          target: { kind: "thread" as const, threadId: randomUUID() },
          nextCheckAt: new Date(index),
          expiresAt: new Date(index === 2 ? 1 : Date.now() + 60000),
          outcome: index === 2 ? "Finished" : null,
        })),
      );
      const delivered: string[] = [];
      await expect(
        checkWatches(
          database.db,
          async () => "Finished",
          async (watch, outcome) => {
            if (watch.id === ids[0]) throw new Error("offline");
            delivered.push(watch.id);
            return { delivered: true, outcome };
          },
        ),
      ).rejects.toThrow("offline");
      expect(delivered).toEqual([ids[1]]);
      await watchStore(database.db, threadId, engineerId, true).cancel(ids[0]!);
    });
    test("cancelling an interrupted notification stops the retry", async () => {
      const store = watchStore(database.db, threadId, engineerId, true);
      const watch = await store.create(
        { kind: "thread", threadId: randomUUID() },
        10,
      );
      const deliver = vi.fn().mockRejectedValue(new Error("offline"));
      await database.db
        .update(workbenchWatches)
        .set({ nextCheckAt: new Date(0) })
        .where(eq(workbenchWatches.id, watch.id));
      await expect(
        checkWatches(database.db, async () => "Finished", deliver),
      ).rejects.toThrow("offline");
      expect(await store.cancel(watch.id)).toEqual({ cancelled: true });
      expect(
        (await store.list()).find((item) => item.id === watch.id),
      ).toMatchObject({ outcome: "Cancelled", nextCheckAt: null });
    });

    test("retrying an interrupted notification uses the same outcome and submission ID", async () => {
      const [watch] = await database.db
        .insert(workbenchWatches)
        .values({
          threadId,
          actorId: engineerId,
          nextCheckAt: new Date(0),
          target: { kind: "thread", threadId: randomUUID() },
          expiresAt: new Date(Date.now() + 60000),
        })
        .returning();
      const inspect = vi.fn(async () => "Finished");
      const deliver = vi
        .fn()
        .mockRejectedValueOnce(new Error("interrupted"))
        .mockImplementation(async (_watch, outcome) => ({
          delivered: true,
          outcome,
        }));
      await expect(checkWatches(database.db, inspect, deliver)).rejects.toThrow(
        "interrupted",
      );
      await database.db
        .update(workbenchWatches)
        .set({ nextCheckAt: new Date(0) })
        .where(eq(workbenchWatches.id, watch!.id));
      await checkWatches(database.db, inspect, deliver);
      expect(inspect).toHaveBeenCalledTimes(1);
      expect(
        deliver.mock.calls.map(([row, outcome]) => [row.id, outcome]),
      ).toEqual([
        [watch!.id, "Finished"],
        [watch!.id, "Finished"],
      ]);
      await checkWatches(database.db, inspect, deliver);
      expect(deliver).toHaveBeenCalledTimes(2);
    });

    test("participants edit an ordered PR stack without overwriting each other or writing to the forge", async () => {
      const [forge] = await database.db
        .insert(gitForgeConnections)
        .values({
          workspaceId,
          provider: "forgejo",
          baseUrl: "https://forge.test",
          managed: true,
          accountId: 1,
          accountUsername: "test",
          apiTokenEncrypted: encryptRepositoryCredential(
            { token: "fixture" },
            encryptionKey,
          ),
          webhookSecretEncrypted: "unused",
        })
        .returning();
      const stack = (cookie: string, payload?: Record<string, unknown>) =>
        app.inject({
          method: payload ? "POST" : "GET",
          url: `/api/workspaces/${workspaceId}/workbench/threads/${threadId}/pr-stack`,
          headers: { cookie, origin: "http://web.test" },
          ...(payload ? { payload } : {}),
        });
      const writes: string[] = [];
      let head = "b".repeat(40);
      let base = "a".repeat(40);
      let filesAvailable = true;
      let moveHead = false;
      let enabled = true;
      vi.stubGlobal("fetch", async (url: string | URL, init?: RequestInit) => {
        if (init?.method && init.method !== "GET") writes.push(init.method);
        if (!String(url).includes("/pulls/"))
          return Response.json({ has_pull_requests: enabled });
        if (moveHead && String(url).includes("/files")) head = "e".repeat(40);
        if (String(url).includes("/files"))
          return filesAvailable
            ? Response.json([
                { filename: "readme.md", additions: 20 },
                { filename: "auth.ts", additions: 1 },
              ])
            : new Response(null, { status: 403 });
        const number = Number(String(url).split("/").at(-1));
        return Response.json({
          number,
          title: "Change",
          state: "open",
          merged: false,
          updated_at: "now",
          html_url: `https://forge.test/team/app/pulls/${number}`,
          base: { sha: base },
          head: { sha: head },
        });
      });
      try {
        await database.db
          .update(repositoryConnections)
          .set({
            gitForgeConnectionId: forge!.id,
            fullName: "team/app",
            externalRepositoryId: 1,
            defaultBranch: "main",
          })
          .where(eq(repositoryConnections.id, repoId));
        expect((await stack(ownerCookie)).statusCode).toBe(403);
        await database.db
          .update(workspaces)
          .set({ capabilities: ["core", "product", "delivery"] })
          .where(eq(workspaces.id, workspaceId));
        const edit = { version: 0, numbers: [8, 9] };
        expect((await stack(viewerCookie, edit)).statusCode).toBe(403);
        const race = await Promise.all([
          stack(ownerCookie, edit),
          stack(engineerCookie, edit),
        ]);
        expect(race.map((r) => r.statusCode).sort()).toEqual([200, 409]);
        expect((await stack(engineerCookie)).json()).toMatchObject({
          version: 1,
          items: [{ number: 8 }, { number: 9 }],
        });
        expect(
          (await stack(engineerCookie, { version: 1, numbers: [9, 8] }))
            .statusCode,
        ).toBe(200);
        expect((await stack(ownerCookie)).json().items).toMatchObject([
          { number: 9 },
          { number: 8 },
        ]);
        const getThread = (cookie: string) =>
          app.inject({
            url: `/api/workspaces/${workspaceId}/workbench/threads/${threadId}`,
            headers: { cookie },
          });
        const threadDetail = await getThread(engineerCookie);
        expect(threadDetail.statusCode).toBe(200);
        expect(threadDetail.json().linkedPullRequests).toEqual([
          { number: 9, url: "https://forge.test/team/app/pulls/9" },
          { number: 8, url: "https://forge.test/team/app/pulls/8" },
        ]);
        const viewerDetail = await getThread(viewerCookie);
        expect(viewerDetail.statusCode).toBe(200);
        expect(viewerDetail.json().linkedPullRequests).toEqual([]);
        expect(
          (await stack(ownerCookie, { version: 2, numbers: [8] })).statusCode,
        ).toBe(200);
        expect((await stack(engineerCookie)).json().items).toMatchObject([
          { number: 8 },
        ]);
        const [review] = await database.db
          .insert(codeReviews)
          .values({
            workspaceId,
            baseRevision: base,
            headRevision: head,
            pullRequestNumber: 8,
            pullRequestUrl: "https://forge.test/team/app/pulls/8",
            repositoryPin: {
              connectionId: repoId,
              sourceGeneration: 1,
              kind: "primary_application",
              externalRepositoryId: 1,
              forgeId: forge!.id,
            },
            mergeAdvice: "request_changes",
            summary: "Check access",
            model: "fixture",
            createdByUserId: ownerId,
          })
          .returning();
        const [finding] = await database.db
          .insert(codeReviewFindings)
          .values({
            workspaceId,
            reviewId: review!.id,
            filePath: "auth.ts",
            title: "Missing check",
            body: "Check access",
            severity: "high",
            startLine: 1,
            endLine: 1,
          })
          .returning();
        const guide = await stack(engineerCookie, {
          version: 3,
          guideNumber: 8,
        });
        expect(guide.json().items?.[0]).toMatchObject({
          guide: {
            base,
            head,
            files: [{ path: "auth.ts" }, { path: "readme.md" }],
          },
          stale: false,
          needsRecheck: [],
        });
        base = "c".repeat(40);
        expect((await stack(ownerCookie)).json().items[0].stale).toBe(true);
        head = "d".repeat(40);
        const refreshed = await stack(ownerCookie, {
          version: 4,
          guideNumber: 8,
        });
        expect(refreshed.json().items[0]).toMatchObject({
          guide: { base, head },
          stale: false,
          needsRecheck: [{ id: finding!.id, title: "Missing check" }],
        });
        const detail = await app.inject({
          url: `/api/workspaces/${workspaceId}/code-reviews/findings/${finding!.id}`,
          headers: { cookie: ownerCookie },
        });
        expect(detail.json().review.findings[0]).toMatchObject({
          decision: "open",
          rechecks: [],
        });
        filesAvailable = false;
        const blocked = await stack(ownerCookie, {
          version: 5,
          guideNumber: 8,
        });
        expect(blocked.json().items[0]).toMatchObject({
          url: "https://forge.test/team/app/pulls/8",
          unavailable: expect.stringMatching(/files/),
        });
        filesAvailable = true;
        moveHead = true;
        const moved = await stack(engineerCookie, {
          version: 5,
          guideNumber: 8,
        });
        expect(moved.json()).toMatchObject({
          version: 5,
          items: [
            {
              stale: true,
              guide: { head: "d".repeat(40) },
              unavailable: expect.stringMatching(/revisions/),
            },
          ],
        });
        enabled = false;
        expect((await stack(ownerCookie)).json()).toMatchObject({
          unavailable: expect.stringMatching(/disabled/),
          pullRequestsUrl: "https://forge.test/team/app/pulls",
        });
        expect(writes).toEqual([]);
      } finally {
        vi.unstubAllGlobals();
        await database.db
          .update(workspaces)
          .set({ capabilities: ["core", "product"] })
          .where(eq(workspaces.id, workspaceId));
        await database.db
          .update(repositoryConnections)
          .set({
            gitForgeConnectionId: null,
            fullName: null,
            externalRepositoryId: null,
            defaultBranch: null,
          })
          .where(eq(repositoryConnections.id, repoId));
        await database.db
          .delete(gitForgeConnections)
          .where(eq(gitForgeConnections.id, forge!.id));
      }
    });

    test.each([
      "Cancelled",
      "Merged",
      "Closed",
      "Timed out",
      "Access changed",
      "Checks",
    ] as const)(
      "a lifecycle watch follows green checks and late reviews without forge writes: %s",
      async (reason) => {
        const session = await openInteractivePiSession({
          storageDir: storagePath,
          worktreeDir: worktreePath,
          provider: "fixture",
          model: "fixture",
        });
        const open = vi
          .spyOn(workbench, "getOrOpenInteractiveSession")
          .mockResolvedValue(session);
        const repos: string[] = [];
        const forges: string[] = [];
        const methods = new Set<string>();
        const reviews: { id: number; state: string }[] = [];
        const comments: { id: number; body: string }[] = [];
        let forgeError = 0;
        const pull = {
          number: 8,
          title: "Change",
          state: "open",
          html_url: "https://forgejo.test/team/forgejo/pulls/8",
          updated_at: "now",
          merged: false,
          head: { sha: baseRevision },
          mergeable: false,
          pull_request: {},
        };
        try {
          await database.db
            .update(workspaces)
            .set({ capabilities: ["core", "product", "delivery"] })
            .where(eq(workspaces.id, workspaceId));
          const pin = await connectForge("forgejo", repos, forges);
          vi.spyOn(session, "compact").mockResolvedValue({ taskId: "compact" });
          await app.inject({
            method: "POST",
            url: `/api/workspaces/${workspaceId}/workbench/threads/${threadId}/compact`,
            headers: { cookie: engineerCookie },
            payload: {},
          });
          const { mcp } = await open.mock.lastCall![1]();
          vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
            methods.add(init.method ?? "GET");
            if (url.includes("/reviews")) return Response.json(reviews);
            if (forgeError) return new Response(null, { status: forgeError });
            if (url.includes("/comments")) return Response.json(comments);
            if (url.includes("/status"))
              return Response.json({
                sha: pull.head.sha,
                total_count: 1,
                statuses: [{ context: "build", status: "success" }],
              });
            return Response.json(pull);
          });
          const requestId = randomUUID();
          const start = () =>
            mcp!.callTool(
              "watch_workbench_task",
              {
                requestId,
                target: {
                  ...pin,
                  kind: "pull_request",
                  expectedHeadRevision: baseRevision,
                  ...(reason !== "Checks" ? { endCondition: "lifecycle" } : {}),
                },
              },
              { kind: "user", userId: engineerId },
            );
          const result = await start();
          expect(result.isError, result.content[0]?.text).not.toBe(true);
          const sharedWatch = async () =>
            (
              await app.inject({
                url: `/api/workspaces/${workspaceId}/workbench/threads/${threadId}`,
                headers: { cookie: ownerCookie },
              })
            )
              .json()
              .tasks.find((task: { id: string }) => task.id === requestId);
          expect(await sharedWatch()).toMatchObject({
            kind: "watch",
            state: "Running",
            pullRequestUrl: pull.html_url,
          });
          const sweep = async () => {
            await database.db
              .update(workbenchWatches)
              .set({ nextCheckAt: new Date(0) })
              .where(eq(workbenchWatches.id, requestId));
            const response = await app.inject({
              method: "POST",
              url: "/api/internal/workbench/watches/check",
              headers: { authorization: `Bearer ${"w".repeat(48)}` },
            });
            expect(response.statusCode, response.body).toBe(200);
          };
          const store = watchStore(database.db, threadId, engineerId, true);
          const waits = () =>
            activeWaits(
              database.db,
              threadId,
              workspaceId,
              engineerId,
              true,
              async () => true,
            );
          if (reason === "Merged" || reason === "Closed") {
            pull.state = "closed";
            pull.merged = reason === "Merged";
          } else if (reason === "Timed out") {
            await database.db
              .update(workbenchWatches)
              .set({ expiresAt: new Date(Date.now() - 1000) })
              .where(eq(workbenchWatches.id, requestId));
          } else if (reason === "Access changed") forgeError = 403;
          if (reason === "Cancelled") {
            forgeError = 503;
            await sweep();
            expect(await waits()).toContainEqual(
              expect.objectContaining({
                id: requestId,
                deliveryStatus: "retrying",
              }),
            );
            forgeError = 0;
          }
          await sweep();
          if (reason !== "Cancelled") {
            if (reason === "Checks")
              expect(await store.list()).toContainEqual(
                expect.objectContaining({
                  id: requestId,
                  deliveredAt: expect.any(Date),
                }),
              );
            else
              expect(await waits()).toContainEqual(
                expect.objectContaining({ id: requestId, outcome: reason }),
              );
            expect(await store.cancel(requestId)).toEqual({ cancelled: false });
            if (reason === "Merged") {
              const replay = await start();
              expect(replay.isError, replay.content[0]?.text).not.toBe(true);
              expect(JSON.parse(replay.content[0]!.text)).toMatchObject({
                id: requestId,
                outcome: expect.stringContaining("Merged"),
              });
            }
            expect([...methods]).toEqual(["GET"]);
            return;
          }
          pull.mergeable = true;
          await sweep();
          open.mockRestore();
          await session.close();
          await app.close();
          reviews.push({ id: 9, state: "REQUEST_CHANGES" });
          comments.push(
            { id: 5, body: "private comment" },
            { id: 5, body: "private comment" },
          );
          pull.head.sha = "b".repeat(40);
          pull.mergeable = false;
          app = await startApp();
          await sweep();
          await sweep();
          const response = await app.inject({
            url: `/api/workspaces/${workspaceId}/workbench/threads/${threadId}`,
            headers: { cookie: engineerCookie },
          });
          const messages = response
            .json()
            .view.items.filter(
              (item: { kind: string; text: string }) =>
                item.kind === "user" &&
                item.text.includes(
                  `Pull request 8 in repository ${pin.connectionId}`,
                ),
            );
          expect(messages.map((item: { text: string }) => item.text)).toEqual([
            expect.stringContaining("REQUEST_CHANGES"),
          ]);
          expect(messages[0].text).toContain("Checks passed");
          expect(messages[0].text).toContain("Head changed");
          expect(messages[0].text).toContain("Merge conflicts");
          expect(messages[0].text.match(/New comment #5/g)).toHaveLength(1);
          expect(messages[0].text).not.toContain("private comment");
          expect(await store.cancel(requestId)).toEqual({ cancelled: true });
          expect(await store.list()).toContainEqual(
            expect.objectContaining({ id: requestId, outcome: "Cancelled" }),
          );
          expect(await waits()).toContainEqual(
            expect.objectContaining({ id: requestId, outcome: "Cancelled" }),
          );
          expect([...methods]).toEqual(["GET"]);
        } finally {
          vi.unstubAllGlobals();
          open.mockRestore();
          await session.close();
          await database.db
            .delete(repositoryConnections)
            .where(inArray(repositoryConnections.id, repos));
          await database.db
            .delete(gitForgeConnections)
            .where(inArray(gitForgeConnections.id, forges));
          await database.db
            .update(workspaces)
            .set({ capabilities: ["core", "product"] })
            .where(eq(workspaces.id, workspaceId));
        }
      },
    );

    async function connectForge(
      provider: "forgejo" | "gitlab",
      repos: string[],
      forges: string[],
    ) {
      const baseUrl = `https://${provider}.test`;
      const fullName = `team/${provider}`;
      const [forge] = await database.db
        .insert(gitForgeConnections)
        .values({
          workspaceId,
          provider,
          baseUrl,
          managed: provider === "forgejo",
          accountId: 1,
          accountUsername: "test",
          apiTokenEncrypted: encryptRepositoryCredential(
            { token: "fixture" },
            encryptionKey,
          ),
          webhookSecretEncrypted: "unused",
        })
        .returning();
      forges.push(forge!.id);
      const [repo] = await database.db
        .insert(repositoryConnections)
        .values({
          workspaceId,
          kind: "application",
          fullName,
          gitForgeConnectionId: forge!.id,
          externalRepositoryId: 1,
          defaultBranch: "main",
          url: `${baseUrl}/${fullName}`,
          ref: "main",
          status: "current",
        })
        .returning();
      repos.push(repo!.id);
      return { connectionId: repo!.id, sourceGeneration: 1, number: 8 };
    }

    test("shared Forge issues follow repository generations and announce each audited change once", async () => {
      const session = await openInteractivePiSession({
        storageDir: join(tempRoot, "issues"),
        worktreeDir: worktreePath,
        provider: "fixture",
        model: "fixture",
      });
      const open = vi
        .spyOn(workbench, "getOrOpenInteractiveSession")
        .mockResolvedValue(session);
      const storyArtifactId = randomUUID();
      const otherThreadId = randomUUID();
      const repos: string[] = [];
      const forges: string[] = [];
      const connect = (provider: "forgejo" | "gitlab") =>
        connectForge(provider, repos, forges);
      const read = (cookie: string, kind: "story" | "thread") =>
        app.inject({
          method: "GET",
          headers: { cookie },
          url: `/api/workspaces/${workspaceId}/forge-issues?kind=${kind}&id=${kind === "story" ? storyArtifactId : threadId}`,
        });
      try {
        await database.db
          .update(workspaces)
          .set({ capabilities: ["core", "product", "delivery"] })
          .where(eq(workspaces.id, workspaceId));
        const [thread] = await database.db
          .update(interactiveThreads)
          .set({ storyArtifactId })
          .where(eq(interactiveThreads.id, threadId))
          .returning();
        await database.db.insert(interactiveThreads).values({
          ...thread!,
          id: otherThreadId,
          number: 42,
          storagePath: join(tempRoot, "other"),
        });
        const forgejo = await connect("forgejo");
        const gitlab = await connect("gitlab");
        vi.spyOn(session, "compact").mockResolvedValue({ taskId: "compact" });
        const response = await app.inject({
          method: "POST",
          url: `/api/workspaces/${workspaceId}/workbench/threads/${threadId}/compact`,
          headers: { cookie: engineerCookie },
          payload: {},
        });
        expect(response.statusCode).toBe(202);
        const { mcp } = await open.mock.lastCall![1]();
        const call = async (
          name: string,
          args: Record<string, unknown>,
          userId = engineerId,
        ) => {
          const result = await mcp!.callTool(name, args, {
            kind: "user",
            userId,
          });
          expect(result.isError, result.content[0]?.text).not.toBe(true);
          return JSON.parse(result.content[0]!.text);
        };
        const writes: string[] = [];
        vi.stubGlobal(
          "fetch",
          async (url: URL | string, init?: RequestInit) => {
            if (init?.method && init.method !== "GET") writes.push(init.method);
            if (/\/(notes|comments)/.test(String(url)))
              return Response.json([]);
            return Response.json({
              iid: 8,
              number: 8,
              title: "Change",
              description: "Details",
              state: "opened",
              web_url: "https://gitlab.test/team/gitlab/-/issues/8",
              html_url: "https://forgejo.test/team/forgejo/issues/8",
              updated_at: "now",
            });
          },
        );
        await call("link_forge_issue", forgejo);
        await call("link_forge_issue", forgejo);
        await call("link_forge_issue", gitlab);
        const urls = [
          "https://forgejo.test/team/forgejo/issues/8",
          "https://gitlab.test/team/gitlab/-/issues/8",
        ];
        for (const [cookie, kind] of [
          [ownerCookie, "story"],
          [engineerCookie, "thread"],
        ] as const) {
          const result = await read(cookie, kind);
          expect(result.statusCode, result.body).toBe(200);
          expect(
            result
              .json()
              .issues.map((issue: { url: string }) => issue.url)
              .sort(),
          ).toEqual(urls);
        }
        await database.db
          .insert(workbenchIssueLinks)
          .values({ ...forgejo, threadId: otherThreadId, linkedBy: ownerId });
        expect((await read(ownerCookie, "story")).json().issues).toHaveLength(
          2,
        );
        await call("unlink_forge_issue", forgejo, ownerId);
        expect((await read(ownerCookie, "story")).json().issues).toHaveLength(
          2,
        );
        expect(
          (await read(engineerCookie, "thread")).json().issues,
        ).toHaveLength(1);
        expect(writes).toEqual([]);
        const changes = await database.db
          .select()
          .from(auditEvents)
          .where(
            and(
              eq(auditEvents.targetId, threadId),
              inArray(auditEvents.action, [
                "workbench.issue_linked",
                "workbench.issue_unlinked",
              ]),
            ),
          );
        expect(changes).toHaveLength(3);
        expect(changes).toEqual(
          expect.arrayContaining([
            ...[forgejo, gitlab].map((metadata) =>
              expect.objectContaining({
                actorId: engineerId,
                action: "workbench.issue_linked",
                outcome: "succeeded",
                metadata,
              }),
            ),
            expect.objectContaining({
              actorId: ownerId,
              action: "workbench.issue_unlinked",
              outcome: "succeeded",
              metadata: forgejo,
            }),
          ]),
        );
        const events = await database.db
          .select()
          .from(sessionEvents)
          .where(
            and(
              eq(sessionEvents.workspaceId, workspaceId),
              eq(sessionEvents.type, "workbench.issues_changed"),
            ),
          );
        expect(events.map((event) => event.payload)).toEqual([{}, {}, {}]);
        const setProfileEnabled = (enabled: boolean) =>
          database.db
            .update(workspaceAgentProfiles)
            .set({ enabled })
            .where(eq(workspaceAgentProfiles.id, thread!.agentProfileId));
        await setProfileEnabled(false);
        try {
          expect((await read(engineerCookie, "story")).json().issues).toEqual(
            [],
          );
          const denied = await mcp!.callTool(
            "list_thread_forge_issues",
            {},
            {
              kind: "user",
              userId: engineerId,
            },
          );
          expect(denied.isError).toBe(true);
          expect(denied.content[0]?.text).not.toContain(gitlab.connectionId);
        } finally {
          await setProfileEnabled(true);
        }
        await database.db
          .update(repositoryConnections)
          .set({ sourceGeneration: 2 })
          .where(eq(repositoryConnections.id, gitlab.connectionId));
        expect((await read(ownerCookie, "story")).json().issues).toEqual([
          expect.objectContaining({ url: urls[0] }),
        ]);
        expect((await call("list_thread_forge_issues", {})).issues).toEqual([]);
        await database.db
          .update(workspaces)
          .set({ capabilities: ["core", "product"] })
          .where(eq(workspaces.id, workspaceId));
        const denied = await read(engineerCookie, "story");
        expect(denied.statusCode).toBe(403);
        expect(denied.body).not.toContain("team/forgejo");
      } finally {
        vi.unstubAllGlobals();
        open.mockRestore();
        await session.close();
        await database.db
          .update(interactiveThreads)
          .set({ storyArtifactId: null })
          .where(eq(interactiveThreads.id, threadId));
        await database.db
          .delete(interactiveThreads)
          .where(eq(interactiveThreads.id, otherThreadId));
        await database.db
          .delete(repositoryConnections)
          .where(inArray(repositoryConnections.id, repos));
        await database.db
          .delete(gitForgeConnections)
          .where(inArray(gitForgeConnections.id, forges));
        await database.db
          .update(workspaces)
          .set({ capabilities: ["core", "product"] })
          .where(eq(workspaces.id, workspaceId));
      }
    });

    test("Workbench scans a participant's scope and saves only an approved proposal", async () => {
      const session = await openInteractivePiSession({
        storageDir: join(tempRoot, "authoring"),
        worktreeDir: worktreePath,
        provider: "fixture",
        model: "fixture",
      });
      const open = vi
        .spyOn(workbench, "getOrOpenInteractiveSession")
        .mockResolvedValue(session);
      const { db } = database;
      const repos: string[] = [];
      const forges: string[] = [];
      const member = and(
        eq(workspaceMemberships.workspaceId, workspaceId),
        eq(workspaceMemberships.userId, engineerId),
      );
      const thread = eq(interactiveThreads.id, threadId);
      const profile = eq(workspaceAgentProfiles.workspaceId, workspaceId);
      const [context] = await db
        .insert(repositoryConnections)
        .values({
          workspaceId,
          kind: "context",
          url: "https://example.test/context",
          ref: "main",
          status: "current",
          currentRevision: baseRevision,
        })
        .returning();
      const generate = vi.spyOn(provider, "generateModelText");
      try {
        const { connectionId } = await connectForge("forgejo", repos, forges);
        await db
          .update(interactiveThreads)
          .set({ applicationConnectionId: connectionId })
          .where(thread);
        await db
          .update(workspaceMemberships)
          .set({ roles: ["engineer", "product_owner"] })
          .where(member);
        await db
          .update(workspaceAgentProfiles)
          .set({ allowedCapabilities: ["core", "product"] })
          .where(profile);
        await db.insert(repositoryRevisions).values({
          connectionId: context!.id,
          operationId: randomUUID(),
          revision: baseRevision,
          url: context!.url!,
          ref: "main",
          sourceTimestamp: new Date(),
        });
        const [run] = await db
          .insert(contextIndexRuns)
          .values({
            workspaceId,
            connectionId: context!.id,
            revision: baseRevision,
            jobId: "authoring",
            status: "completed",
            current: true,
            artifactCount: 3,
          })
          .returning();
        const [receipt] = await db
          .insert(indexedContextArtifacts)
          .values(
            ["receipts", "tickets"].map((item) => ({
              runId: run!.id,
              path: `context/product/requirements/${item}.md`,
              stableId: `requirement-${item}`,
              type: "requirement" as const,
              title: `Download ${item}`,
              markdown: `Customers must be able to download ${item}.`,
              searchDocument: item,
              authoritative: true,
              status: "approved" as const,
              capabilities: ["product" as const],
            })),
          )
          .returning();
        vi.spyOn(session, "compact").mockResolvedValue({ taskId: "compact" });
        const response = await app.inject({
          method: "POST",
          url: `/api/workspaces/${workspaceId}/workbench/threads/${threadId}/compact`,
          headers: { cookie: engineerCookie },
          payload: {},
        });
        expect(response.statusCode, response.body).toBe(202);
        const { mcp } = await open.mock.lastCall![1]();
        const actor = { kind: "user" as const, userId: engineerId };
        const call = async (
          name: string,
          args: Record<string, unknown>,
          approvedBy?: string,
        ) => {
          const result = await mcp!.callTool(name, args, actor, approvedBy);
          expect(result.isError, result.content[0]?.text).not.toBe(true);
          return JSON.parse(result.content[0]!.text);
        };
        const scope = { documentIds: [receipt!.id], repositoryIds: [] };
        await db
          .update(workspaces)
          .set({ capabilities: ["core", "product", "design"] })
          .where(eq(workspaces.id, workspaceId));
        await db.insert(indexedContextArtifacts).values({
          runId: run!.id,
          path: "context/design/screens/private.md",
          stableId: "screen-private",
          type: "screen",
          title: "Private",
          markdown: "Private",
          searchDocument: "Private",
          authoritative: true,
          status: "approved",
          capabilities: ["design"],
        });
        expect((await call("preview_gap_scan", {})).documentCount).toBe(2);
        const preview = await call("preview_gap_scan", scope);
        expect(preview.documentCount).toBe(1);
        const scan = await call("start_gap_scan", {
          ...scope,
          previewId: preview.previewId,
        });
        await execFileAsync(
          process.execPath,
          [
            "--import",
            "tsx",
            "--input-type=module",
            "-e",
            `
          import {createDatabase} from "@concord/database";
          import {processGapScan} from "../worker/src/gap-scans.ts";
          const {db,pool}=createDatabase(process.env.TEST_DATABASE_URL);
          await processGapScan(db,{scanId:process.argv[1]});
          await pool.end();
        `,
            scan.id,
          ],
          { cwd: new URL("../", import.meta.url) },
        );
        expect(await call("get_gap_scan", { scanId: scan.id })).toMatchObject({
          status: "completed",
          selection: preview,
        });
        expect(
          (await call("list_gaps", { scanId: randomUUID() })).items,
        ).toEqual([]);
        const gaps = await call("list_gaps", { scanId: scan.id });
        expect(gaps.items).toMatchObject([
          { evidence: { stableId: "requirement-receipts" } },
        ]);
        const requestId = randomUUID();
        contextFiles = [
          {
            path: receipt!.path,
            content: `---\nid: requirement-receipts\ntype: requirement\ntitle: Download receipts\nstatus: approved\nowners: [product@example.com]\ncapabilities: [product]\n---\n${receipt!.markdown}\n`,
          },
        ];
        const proposal = {
          title: "Download a receipt",
          description: "Customers can download a receipt.",
          acceptanceCriteria: "The receipt downloads.",
          questions: [],
          citations: [receipt!.path],
        };
        generate.mockResolvedValue(JSON.stringify(proposal));
        const notes = {
          requestId,
          baseRevision,
          title: "",
          description: "Download receipts",
          acceptanceCriteria: "",
          references: [receipt!.path],
        };
        const prepared = await call("prepare_story_proposal", notes);
        expect(prepared).toMatchObject(proposal);
        const document = {
          requestId: randomUUID(),
          baseRevision,
          type: "decision",
          title: "",
          markdown: "Keep receipts available.",
        };
        expect(
          await call("get_authoring_context", {
            type: "decision",
            baseRevision,
          }),
        ).toMatchObject({ references: [{ path: receipt!.path }] });
        generate.mockResolvedValueOnce(
          JSON.stringify({
            title: "Receipt access",
            sections: [
              { heading: "Context", quotes: [receipt!.markdown] },
              { heading: "Decision", quotes: [document.markdown] },
              { heading: "Consequences", quotes: [] },
            ],
            questions: [],
          }),
        );
        expect(
          await call("prepare_document_proposal", {
            ...document,
            references: [receipt!.path],
          }),
        ).toMatchObject({
          citations: [receipt!.path],
          markdown: expect.stringContaining(document.markdown),
        });
        const edits = [
          { field: "description", before: "Download", after: "Save" },
        ];
        generate.mockResolvedValueOnce(
          JSON.stringify({ edits, citations: [] }),
        );
        expect(
          await call("suggest_document_changes", {
            type: "story",
            requestId: randomUUID(),
            baseRevision,
            fields: { description: notes.description },
          }),
        ).toMatchObject({ edits });
        expect(await call("list_context_drafts", {})).toEqual({ drafts: [] });
        const save = {
          requestId,
          baseRevision,
          path: `context/product/stories/story-${requestId}.md`,
          assistance: prepared.assistance,
          confirmedRelated: prepared.related.version,
          gap: { id: gaps.items[0].id, version: gaps.items[0].version },
          artifact: {
            id: `story-${requestId}`,
            type: "story",
            title: prepared.title,
            status: "proposed",
            owners: [engineerEmail],
            capabilities: ["product"],
            relationships: [
              { type: "implements", target: "requirement-receipts" },
            ],
            markdown: `## Description\n\n${prepared.description}\n\n## Acceptance criteria\n\n${prepared.acceptanceCriteria}`,
          },
        };
        for (const approver of [undefined, ownerId]) {
          expect(
            (await mcp!.callTool("create_context_draft", save, actor, approver))
              .isError,
          ).toBe(true);
        }
        expect(await call("list_context_drafts", {})).toEqual({ drafts: [] });
        await db
          .update(workspaceMemberships)
          .set({ aiValidationEnabled: false })
          .where(member);
        expect(
          (await mcp!.callTool("create_context_draft", save, actor, engineerId))
            .isError,
        ).toBe(true);
        await db
          .update(workspaceMemberships)
          .set({ aiValidationEnabled: true })
          .where(member);
        const saved = await call("create_context_draft", save, engineerId);
        expect(saved.draft).toMatchObject({
          status: "draft",
          publicationOperationId: null,
        });
        expect(
          (await call("get_context_draft", { draftId: saved.draftId })).draft,
        ).toMatchObject({
          assistance: { requester: "Grant Engineer", sources: [receipt!.path] },
        });
        expect((await call("list_gaps", {})).items).toMatchObject([
          {
            status: "in_progress",
            activity: expect.arrayContaining([
              expect.objectContaining({
                actor: expect.objectContaining({ id: engineerId }),
                action: expect.objectContaining({ type: "draft_created" }),
              }),
            ]),
          },
        ]);
        const denied = async (
          participant: interactive.InteractiveMcpActor = actor,
        ) => {
          const result = await mcp!.callTool("list_gaps", {}, participant);
          expect(result.isError).toBe(true);
          expect(result.content[0]?.text).not.toContain("receipts");
        };
        await denied({ kind: "ambiguous" });
        await denied({ kind: "user", userId: viewerId });
        const [token] = await db
          .insert(workspaceAccessTokens)
          .values({
            workspaceId,
            userId: engineerId,
            name: "Workbench",
            tokenHash: sha256(randomUUID()),
            tokenPrefix: "concord_pat_",
            scopes: ["workbench:read"],
          })
          .returning();
        const bearer = { ...actor, patId: token!.id };
        await denied(bearer);
        await db
          .update(workspaceAccessTokens)
          .set({ scopes: ["workbench:write"] })
          .where(eq(workspaceAccessTokens.id, token!.id));
        expect((await mcp!.callTool("list_gaps", {}, bearer)).isError).not.toBe(
          true,
        );
        await db
          .update(workspaceAccessTokens)
          .set({ revokedAt: new Date() })
          .where(eq(workspaceAccessTokens.id, token!.id));
        await denied(bearer);
        await db
          .update(workspaceAgentProfiles)
          .set({ disabledTools: ["list_gaps"] })
          .where(profile);
        await denied();
        await db
          .update(workspaceAgentProfiles)
          .set({ disabledTools: [], allowedCapabilities: ["core"] })
          .where(profile);
        await denied();
        expect(
          (await mcp!.callTool("create_context_draft", save, actor, engineerId))
            .isError,
        ).toBe(true);
        await db
          .update(workspaceAgentProfiles)
          .set({ allowedCapabilities: ["core", "product"] })
          .where(profile);
        await db
          .update(workspaces)
          .set({ archivedAt: new Date() })
          .where(eq(workspaces.id, workspaceId));
        await denied();
        await db
          .update(workspaces)
          .set({ archivedAt: null })
          .where(eq(workspaces.id, workspaceId));
        await db
          .update(workspaceMemberships)
          .set({ roles: ["engineer"] })
          .where(member);
        await denied();
        expect(
          (await mcp!.callTool("prepare_story_proposal", notes, actor)).isError,
        ).toBe(true);
        expect(generate).toHaveBeenCalledTimes(3);
      } finally {
        await db
          .update(workspaces)
          .set({ archivedAt: null, capabilities: ["core", "product"] })
          .where(eq(workspaces.id, workspaceId));
        generate.mockRestore();
        contextFiles = [];
        await db
          .delete(contextDrafts)
          .where(eq(contextDrafts.connectionId, context!.id));
        await db
          .update(interactiveThreads)
          .set({ applicationConnectionId: repoId })
          .where(thread);
        await db
          .update(workspaceMemberships)
          .set({ roles: ["engineer"], aiValidationEnabled: true })
          .where(member);
        await db
          .update(workspaceAgentProfiles)
          .set({ allowedCapabilities: ["core"], disabledTools: [] })
          .where(profile);
        await db
          .delete(repositoryConnections)
          .where(inArray(repositoryConnections.id, [context!.id, ...repos]));
        await db
          .delete(gitForgeConnections)
          .where(inArray(gitForgeConnections.id, forges));
        open.mockRestore();
        await session.close();
      }
    });

    test("Workbench actions use the submitting member and keep reports private", async () => {
      const session = await openInteractivePiSession({
        storageDir: join(tempRoot, "tools"),
        worktreeDir: worktreePath,
        provider: "fixture",
        model: "fixture",
      });
      const open = vi
        .spyOn(workbench, "getOrOpenInteractiveSession")
        .mockResolvedValue(session);
      try {
        vi.spyOn(session, "compact").mockResolvedValue({ taskId: "compact" });
        const response = await app.inject({
          method: "POST",
          url: `/api/workspaces/${workspaceId}/workbench/threads/${threadId}/compact`,
          headers: { cookie: engineerCookie },
          payload: {},
        });
        expect(response.statusCode).toBe(202);
        const { mcp } = await open.mock.lastCall![1]();
        const actor = { kind: "user" as const, userId: engineerId };
        const result = await mcp!.callTool("list_schedules", {}, actor);
        expect(result.isError, result.content[0]?.text).not.toBe(true);
        const timing = await mcp!.callTool(
          "preview_schedule",
          {
            triggerKind: "recurring",
            cronExpression: "0 9 * * 1",
            timezone: "Europe/Berlin",
          },
          actor,
        );
        expect(timing.isError, timing.content[0]?.text).not.toBe(true);
        const denied = await mcp!.callTool(
          "pause_schedule",
          { scheduleId: randomUUID() },
          { kind: "user", userId: viewerId },
        );
        expect(denied.isError).toBe(true);
        const watch = await mcp!.callTool(
          "watch_workbench_task",
          { target: { kind: "thread", threadId: threadId.toUpperCase() } },
          actor,
        );
        expect(watch.isError).toBe(true);
        const [pending] = await database.db
          .insert(workbenchWatches)
          .values({
            threadId,
            actorId: engineerId,
            target: { kind: "thread", threadId: randomUUID() },
            expiresAt: new Date(Date.now() + 60000),
          })
          .returning();
        const cancel = await mcp!.callTool(
          "cancel_workbench_watch",
          { watchId: pending!.id },
          actor,
        );
        expect(JSON.parse(cancel.content[0]!.text)).toEqual({
          cancelled: true,
        });
        const inspect = vi.fn();
        await checkWatches(database.db, inspect, vi.fn());
        expect(inspect).not.toHaveBeenCalled();
        const search = await mcp!.callTool(
          "search_workbench_threads",
          { q: "missing" },
          actor,
        );
        expect(search.isError, search.content[0]?.text).not.toBe(true);
        const [context] = await database.db
          .insert(repositoryConnections)
          .values({
            workspaceId,
            kind: "context",
            url: "https://example.test/context",
            ref: "main",
            currentRevision: baseRevision,
            status: "current",
          })
          .returning();
        try {
          const drafts = await database.db
            .insert(contextDrafts)
            .values(
              Array.from({ length: 11 }, (_, i) => ({
                workspaceId,
                connectionId: context!.id,
                createdByUserId: ownerId,
                baseRevision,
                path: `context/product/features/billing-${i}.md`,
                artifact: {
                  id: `billing-${i}`,
                  title: `Billing ${i}`,
                  type: "feature" as const,
                  status: "proposed" as const,
                  capabilities: ["product" as const],
                  owners: ["Billing"],
                  relationships: [],
                  markdown: "Billing",
                },
                renderedMarkdown: "Billing".repeat(4000),
              })),
            )
            .returning({ id: contextDrafts.id, number: contextDrafts.number });
          const call = async (name: string, args: Record<string, unknown>) => {
            const result = await mcp!.callTool(name, args, {
              kind: "user",
              userId: ownerId,
            });
            expect(result.isError, result.content[0]?.text).not.toBe(true);
            return JSON.parse(result.content[0]!.text);
          };
          const first = await call("list_context_drafts", {});
          expect(first.drafts).toHaveLength(10);
          await database.db
            .update(workspaces)
            .set({ capabilities: ["core"] })
            .where(eq(workspaces.id, workspaceId));
          try {
            const denied = await mcp!.callTool(
              "list_context_drafts",
              {},
              { kind: "user", userId: ownerId },
            );
            expect(denied.isError).toBe(true);
            expect(JSON.stringify(denied)).not.toContain("Billing");
          } finally {
            await database.db
              .update(workspaces)
              .set({ capabilities: ["core", "product"] })
              .where(eq(workspaces.id, workspaceId));
          }
          const next = await call("list_context_drafts", {
            beforeNumber: first.nextBeforeNumber,
          });
          const oldest = drafts.sort((a, b) => a.number - b.number)[0]!;
          expect(next.drafts).toMatchObject([oldest]);
          const input = { draftId: oldest.id };
          const preview = await call("preview_context_draft", input);
          expect(preview.reviewUrl).toMatch(
            new RegExp(
              `^http://web\\.test/grants-[a-f0-9]+/drafts/${oldest.number}$`,
            ),
          );
          expect(preview.preview.text).toContain("+Billing");
          expect(preview.preview.nextTextOffset).toBeGreaterThan(0);
          const more = await call("preview_context_draft", {
            ...input,
            textOffset: preview.preview.nextTextOffset,
            resultDigest: preview.preview.resultDigest,
          });
          expect(more.preview.nextTextOffset).toBeGreaterThan(
            preview.preview.nextTextOffset,
          );
        } finally {
          await database.db
            .delete(repositoryConnections)
            .where(eq(repositoryConnections.id, context!.id));
        }
        const history = await database.db
          .insert(analysisSessions)
          .values(
            Array.from({ length: 11 }, () => ({
              workspaceId,
              requestedByUserId: engineerId,
              operationId: randomUUID(),
              origin: { kind: "task" as const, taskId: "history" },
              instruction: "Inspect the current revision. ".repeat(600),
              capabilities: ["core" as const],
              status: "running" as const,
              executionProvenance: {
                agent: "pi-durable" as const,
                adapter: "test",
                provider: "fixture",
                model: "fixture",
              },
            })),
          )
          .returning({
            id: analysisSessions.id,
            number: analysisSessions.number,
          });
        try {
          await database.db.insert(analysisSessionSources).values(
            history.flatMap(({ id }) =>
              (["context", "code"] as const).map((kind) => ({
                workspaceId,
                analysisSessionId: id,
                kind,
                availability: "unavailable" as const,
                unavailableReason: "not_connected" as const,
              })),
            ),
          );
          const first = await mcp!.callTool(
            "list_analysis_sessions",
            {},
            actor,
          );
          expect(first.isError, first.content[0]?.text).not.toBe(true);
          const page = JSON.parse(first.content[0]!.text);
          expect(page.sessions).toHaveLength(10);
          expect(page.nextBeforeNumber).toBe(page.sessions[9].number);
          const older = await mcp!.callTool(
            "list_analysis_sessions",
            { beforeNumber: page.nextBeforeNumber },
            actor,
          );
          expect(JSON.parse(older.content[0]!.text).sessions[0]).toMatchObject(
            history.sort((a, b) => a.number - b.number)[0]!,
          );
        } finally {
          await database.db.delete(analysisSessions).where(
            inArray(
              analysisSessions.id,
              history.map((row) => row.id),
            ),
          );
        }
        const report = {
          title: "<script>alert(1)</script>",
          summary: "Summary",
          sections: [{ heading: "Tests", text: "Passed" }],
        };
        for (const columns of [undefined, ["Job"]]) {
          const invalid = await mcp!.callTool(
            "render_html_report",
            {
              ...report,
              sections: [
                { ...report.sections[0], columns, rows: [["Test", "Failed"]] },
              ],
            },
            actor,
          );
          expect(invalid.isError).toBe(true);
        }
        expect(
          (
            await mcp!.callTool("render_html_report", report, {
              kind: "user",
              userId: viewerId,
            })
          ).isError,
        ).toBe(true);
        const preview = await mcp!.callTool(
          "render_html_report",
          report,
          actor,
        );
        const reviewed = JSON.parse(preview.content[0]!.text);
        expect(reviewed.preview).toBe(true);
        expect(reviewed.url).toBeUndefined();
        const previewUrl = new URL(reviewed.previewUrl);
        const otherPreview = await app.inject({
          url: previewUrl.pathname + previewUrl.search,
          headers: { cookie: ownerCookie },
        });
        expect(otherPreview.statusCode).toBe(404);
        expect(otherPreview.body).not.toContain("Passed");
        const rendered = await app.inject({
          url: previewUrl.pathname + previewUrl.search,
          headers: { cookie: engineerCookie },
        });
        expect(rendered.statusCode).toBe(200);
        expect(rendered.body).toContain("&lt;script&gt;");
        expect(
          (
            await app.inject({
              url: previewUrl.pathname,
              headers: { cookie: engineerCookie },
            })
          ).statusCode,
        ).toBe(404);
        const saved = await mcp!.callTool(
          "render_html_report",
          {
            ...report,
            previewId: reviewed.previewId,
            shareDigest: reviewed.digest,
          },
          actor,
        );
        expect(saved.isError, saved.content[0]?.text).not.toBe(true);
        const url = new URL(JSON.parse(saved.content[0]!.text).url).pathname;
        const read = await app.inject({
          url,
          headers: { cookie: engineerCookie },
        });
        expect(read.statusCode, read.body).toBe(200);
        expect(read.headers["content-security-policy"]).toContain("sandbox");
        expect(read.body).toContain("&lt;script&gt;");
        const { attachmentId, sharingVersion } = JSON.parse(
          saved.content[0]!.text,
        );
        const teammate = { kind: "user" as const, userId: ownerId };
        const openLink = () =>
          app.inject({ url, headers: { cookie: ownerCookie } });
        expect((await openLink()).body).toContain("Passed");
        const copy = () =>
          mcp!.callTool(
            "copy_workbench_attachment",
            {
              threadId,
              sourceThreadId: threadId,
              attachmentId,
            },
            teammate,
          );
        const staged = await copy();
        expect(staged.isError).not.toBe(true);
        let version = sharingVersion;
        for (const shared of [false, true]) {
          const change = await mcp!.callTool(
            "set_report_sharing",
            { attachmentId, shared, sharingVersion: version },
            actor,
          );
          expect(change.isError).not.toBe(true);
          version = JSON.parse(change.content[0]!.text).sharingVersion;
          if (!shared) {
            const link = await openLink();
            expect(link.statusCode).toBe(404);
            const denied = await copy();
            expect(denied.isError).toBe(true);
            const forward = await app.inject({
              method: "POST",
              url: `/api/workspaces/${workspaceId}/workbench/threads/${threadId}/messages`,
              headers: { cookie: ownerCookie, origin: "http://web.test" },
              payload: {
                content: "Forward",
                attachmentIds: [JSON.parse(staged.content[0]!.text).id],
              },
            });
            expect(forward.json().error.code).toBe("attachment_not_found");
            for (const result of [
              link.body,
              JSON.stringify(denied),
              forward.body,
            ]) {
              expect(result).not.toMatch(
                /Passed|Summary|report\.json|alert\(1\)/,
              );
            }
          }
          expect(
            (await app.inject({ url, headers: { cookie: engineerCookie } }))
              .statusCode,
          ).toBe(shared ? 200 : 404);
        }
        const stale = await mcp!.callTool(
          "set_report_sharing",
          { attachmentId, shared: false, sharingVersion },
          actor,
        );
        expect(JSON.parse(stale.content[0]!.text)).toMatchObject({
          conflict: true,
          shared: true,
          sharingVersion: version,
        });
        expect((await app.inject({ url })).statusCode).toBe(401);
        const outside = (name?: string) =>
          app.inject({
            method: "POST",
            url: `/api/workspaces/${workspaceId}/mcp`,
            headers: { cookie: engineerCookie },
            payload: {
              jsonrpc: "2.0",
              id: 1,
              method: name ? "tools/call" : "tools/list",
              params: name
                ? { name, arguments: { threadId, attachmentId } }
                : {},
            },
          });
        const tools = (await outside()).json().result.tools;
        expect(tools).toContainEqual(
          expect.objectContaining({ name: "list_workbench_threads" }),
        );
        for (const name of [
          "list_schedules",
          "copy_workbench_attachment",
          "set_report_sharing",
          "watch_workbench_task",
          "request_secret",
          "request_private_input",
          "request_private_value",
          "submit_private_value",
        ]) {
          expect(tools).not.toContainEqual(expect.objectContaining({ name }));
          expect((await outside(name)).json().error.message).toContain(
            "Unknown tool",
          );
        }
      } finally {
        open.mockRestore();
        await session.close();
      }
    });

    test("creates, exposes, auto-approves, respects deny, and revokes thread command grants over HTTP", async () => {
      const first = await submitWorkbenchCommand("pnpm-test-1", {
        executable: "pnpm",
        arguments: ["test"],
        workingDirectory: ".",
      });
      expect(first.recorded.status).toBe("waiting_for_approval");

      const beforeRes = await app.inject({
        method: "GET",
        url: `/api/workspaces/${workspaceId}/workbench/threads/${threadId}`,
        headers: { cookie: engineerCookie },
      });
      expect(beforeRes.statusCode).toBe(200);
      expect(beforeRes.json().commandGrants).toEqual([]);

      const approveRes = await app.inject({
        method: "POST",
        url: `/api/workspaces/${workspaceId}/analysis-sessions/${first.sessionId}/commands/${first.recorded.id}/approve`,
        headers: {
          cookie: engineerCookie,
          origin: "http://web.test",
        },
        payload: {
          expectedDigest: first.recorded.digest,
          alwaysAllow: true,
        },
      });
      expect(approveRes.statusCode).toBe(200);
      expect(approveRes.json().review).toMatchObject({
        outcome: "approved",
        reviewerUserId: engineerId,
      });

      const afterGrantRes = await app.inject({
        method: "GET",
        url: `/api/workspaces/${workspaceId}/workbench/threads/${threadId}`,
        headers: { cookie: engineerCookie },
      });
      expect(afterGrantRes.statusCode).toBe(200);
      const grants = afterGrantRes.json().commandGrants;
      expect(grants).toHaveLength(1);
      expect(grants[0].grantedBy).not.toHaveProperty("email");
      expect(grants[0]).toMatchObject({
        threadId,
        executable: "pnpm",
        commandPrefix: ["test"],
        commandPattern: "pnpm test",
        grantedBy: {
          id: engineerId,
          name: "Grant Engineer",
        },
      });
      const grantId = grants[0].id as string;

      const second = await submitWorkbenchCommand("pnpm-test-2", {
        executable: "pnpm",
        arguments: ["test", "--run"],
        workingDirectory: ".",
      });
      expect(second.recorded.status).toBe("execution_queued");
      const queued = await database.db
        .select()
        .from(jobOutbox)
        .where(eq(jobOutbox.queue, "command-execute"));
      const job = commandJobSchema.parse(
        queued.find(({ payload }) => payload.commandId === second.recorded.id)
          ?.payload,
      );
      await prepareCommandExecution(database.db, job, {
        workbenchUnavailable: true,
      });
      expect(
        await loadWorkbenchCommandResult(database.db, second.recorded.id),
      ).toEqual({
        commandId: second.recorded.id,
        status: "failed",
        note: "Auto-approved (Always allow: pnpm test)",
        reason:
          "Workbench command execution is unavailable. The command did not run.",
      });

      const denied = await submitWorkbenchCommand("denied-curl", {
        executable: "curl",
        arguments: ["https://example.com"],
        workingDirectory: ".",
      });
      expect(denied.recorded.status).toBe("policy_denied");

      const viewerRevoke = await app.inject({
        method: "DELETE",
        url: `/api/workspaces/${workspaceId}/workbench/threads/${threadId}/command-grants/${grantId}`,
        headers: { cookie: viewerCookie },
      });
      expect(viewerRevoke.statusCode).toBe(403);

      const revokeRes = await app.inject({
        method: "DELETE",
        url: `/api/workspaces/${workspaceId}/workbench/threads/${threadId}/command-grants/${grantId}`,
        headers: { cookie: engineerCookie },
      });
      expect(revokeRes.statusCode).toBe(204);

      const revokeAgain = await app.inject({
        method: "DELETE",
        url: `/api/workspaces/${workspaceId}/workbench/threads/${threadId}/command-grants/${grantId}`,
        headers: { cookie: engineerCookie },
      });
      expect(revokeAgain.statusCode).toBe(404);

      const afterRevokeRes = await app.inject({
        method: "GET",
        url: `/api/workspaces/${workspaceId}/workbench/threads/${threadId}`,
        headers: { cookie: engineerCookie },
      });
      expect(afterRevokeRes.statusCode).toBe(200);
      expect(afterRevokeRes.json().commandGrants).toEqual([]);

      const third = await submitWorkbenchCommand("pnpm-test-3", {
        executable: "pnpm",
        arguments: ["test"],
        workingDirectory: ".",
      });
      expect(third.recorded.status).toBe("waiting_for_approval");

      const audits = await database.db
        .select()
        .from(auditEvents)
        .where(
          and(
            eq(auditEvents.workspaceId, workspaceId),
            eq(auditEvents.targetId, grantId),
          ),
        );
      expect(audits.map((a) => a.action).sort()).toEqual([
        "command_grant.created",
        "command_grant.revoked",
      ]);
    });

    test("requests a command against the thread base after the indexed application advances", async () => {
      const advanceIndex = (revision: string) =>
        database.db.transaction(async (tx) => {
          await tx
            .update(applicationIndexRuns)
            .set({ current: false })
            .where(
              and(
                eq(applicationIndexRuns.connectionId, repoId),
                eq(applicationIndexRuns.current, true),
              ),
            );
          await tx.insert(applicationIndexRuns).values({
            workspaceId,
            connectionId: repoId,
            revision,
            status: "completed",
            current: true,
            coverage,
            sourceUrl: "https://example.test/app",
            sourceRef: "main",
            jobId: randomUUID(),
          });
          await tx
            .update(repositoryConnections)
            .set({
              currentRevision: revision,
              refreshGeneration: null,
              status: "current",
            })
            .where(eq(repositoryConnections.id, repoId));
        });
      await advanceIndex("a".repeat(40));

      const session = await openInteractivePiSession({
        storageDir: join(tempRoot, "fixture-session"),
        worktreeDir: worktreePath,
        provider: "fixture",
        model: "fixture",
      });
      const open = vi.spyOn(workbench, "getOrOpenInteractiveSession");
      const put = commandArtifacts.put.bind(commandArtifacts);
      const retain = vi.spyOn(commandArtifacts, "put");
      try {
        const compact = vi.spyOn(session, "compact");
        compact.mockResolvedValue({ taskId: "compact" });
        open.mockResolvedValue(session);
        const response = await app.inject({
          method: "POST",
          url: `/api/workspaces/${workspaceId}/workbench/threads/${threadId}/compact`,
          headers: { cookie: engineerCookie, origin: "http://web.test" },
          payload: {},
        });
        expect(response.statusCode).toBe(202);
        const loader = open.mock.lastCall![1];
        const { requestCommand } = await loader();
        const requestGitStatus = () =>
          requestCommand!(
            {
              executable: "git",
              arguments: ["status", "--short"],
              workingDirectory: ".",
            },
            "git-status",
            ownerId,
          );
        const sessionsUrl = `/api/workspaces/${workspaceId}/analysis-sessions`;
        const readSessions = async () => {
          const response = await app.inject({
            method: "GET",
            url: sessionsUrl,
            headers: { cookie: engineerCookie },
          });
          expect(response.statusCode).toBe(200);
          return response.json().sessions;
        };
        retain.mockImplementationOnce(async (...args) => {
          expect(await readSessions()).toContainEqual(
            expect.objectContaining({
              instruction: "Workbench command: git status --short",
              stale: false,
            }),
          );
          await advanceIndex("b".repeat(40));
          await put(...args);
        });
        const gitReceipt = await requestGitStatus();
        expect(gitReceipt.status).toBe("execution_queued");
        const receipt = await requestCommand!(
          { executable: "pnpm", arguments: ["test"], workingDirectory: "." },
          "pnpm-test",
          ownerId,
        );
        expect(receipt.status).toBe("waiting_for_approval");
        const sessionId = receipt.sessionId!;
        const [pin] = await database.db
          .select()
          .from(analysisSessionSources)
          .where(
            and(
              eq(analysisSessionSources.analysisSessionId, sessionId),
              eq(analysisSessionSources.kind, "code"),
            ),
          );
        expect(pin).toMatchObject({
          applicationIndexRunId: indexRunId,
          revision: baseRevision,
        });
        const sessionUrl = `/api/workspaces/${workspaceId}/analysis-sessions/${sessionId}`;
        const readSession = () =>
          app.inject({
            method: "GET",
            url: sessionUrl,
            headers: { cookie: engineerCookie },
          });
        const requestSync = async () => {
          const response = await app.inject({
            method: "POST",
            url: `/api/workspaces/${workspaceId}/repositories/primary_application/synchronize`,
            headers: { cookie: ownerCookie, origin: "http://web.test" },
          });
          expect(response.statusCode).toBe(202);
        };
        await requestSync();
        expect((await readSession()).json().session.stale).toBe(false);
        expect((await requestGitStatus()).status).toBe("execution_queued");
        await advanceIndex("c".repeat(40));
        const current = await readSession();
        expect(current.statusCode).toBe(200);
        expect(current.json().session.stale).toBe(false);
        const approval = await app.inject({
          method: "POST",
          url: `${sessionUrl}/commands/${receipt.id}/approve`,
          headers: { cookie: engineerCookie, origin: "http://web.test" },
          payload: { expectedDigest: receipt.digest },
        });
        expect(approval.statusCode).toBe(200);
        const queued = await database.db
          .select()
          .from(jobOutbox)
          .where(eq(jobOutbox.queue, "command-execute"));
        const job = commandJobSchema.parse(
          queued.find(({ payload }) => payload.commandId === receipt.id)
            ?.payload,
        );
        expect(await prepareCommandExecution(database.db, job)).toMatchObject({
          version: "workbench-execution-v1",
          capture: { threadId },
        });

        await database.db
          .update(repositoryConnections)
          .set({
            pendingUrl: "https://example.test/replacement",
            pendingSourceGeneration: 2,
          })
          .where(eq(repositoryConnections.id, repoId));
        const [staleSession] = await database.db
          .select({ staleAt: analysisSessions.staleAt })
          .from(analysisSessions)
          .where(eq(analysisSessions.id, sessionId));
        expect(staleSession?.staleAt).toBeInstanceOf(Date);
        expect((await readSession()).json().session.stale).toBe(true);
        await expect(requestGitStatus()).rejects.toThrow(
          "Workbench application repository is no longer available for this thread.",
        );

        await database.db
          .update(repositoryConnections)
          .set({
            pendingUrl: null,
            pendingSourceGeneration: null,
            status: "unavailable",
          })
          .where(eq(repositoryConnections.id, repoId));
        await requestSync();
        await expect(requestGitStatus()).rejects.toThrow(
          "Workbench application repository is no longer available for this thread.",
        );

        const connectForge = async () => {
          const [forge] = await database.db
            .insert(gitForgeConnections)
            .values({
              workspaceId,
              baseUrl: "https://forge.example.test",
              apiTokenEncrypted: "fixture",
              webhookSecretEncrypted: "fixture",
              accountId: 1,
              accountUsername: "test",
            })
            .returning();
          return forge!.id;
        };
        const disconnectForge = async () => {
          const response = await app.inject({
            method: "DELETE",
            url: `/api/workspaces/${workspaceId}/git-forge`,
            headers: { cookie: ownerCookie, origin: "http://web.test" },
          });
          expect(response.statusCode).toBe(204);
        };
        await database.db
          .update(repositoryConnections)
          .set({
            pendingGitForgeConnectionId: await connectForge(),
            pendingUrl: "https://forge.example.test/test/app.git",
            pendingRef: "main",
            pendingSourceGeneration: 2,
          })
          .where(eq(repositoryConnections.id, repoId));
        await disconnectForge();
        await expect(requestGitStatus()).rejects.toThrow(
          "Workbench application repository is no longer available for this thread.",
        );

        await database.db
          .update(repositoryConnections)
          .set({
            status: "current",
            gitForgeConnectionId: await connectForge(),
            externalRepositoryId: 2,
            fullName: "test/app",
            defaultBranch: "main",
          })
          .where(eq(repositoryConnections.id, repoId));
        const beforeDetach = await requestGitStatus();
        await requestSync();
        await disconnectForge();
        const [detachedSession] = await database.db
          .select({ staleAt: analysisSessions.staleAt })
          .from(analysisSessions)
          .where(eq(analysisSessions.id, beforeDetach.sessionId!));
        expect(detachedSession?.staleAt).toBeInstanceOf(Date);
        await expect(requestGitStatus()).rejects.toThrow(
          "Workbench application repository is no longer available for this thread.",
        );
        await database.db
          .update(repositoryConnections)
          .set({ status: "current" })
          .where(eq(repositoryConnections.id, repoId));
        await expect(requestGitStatus()).rejects.toThrow(
          "Workbench application repository is no longer available for this thread.",
        );
      } finally {
        retain.mockRestore();
        open.mockRestore();
        await session.close();
      }
    });
  },
);
