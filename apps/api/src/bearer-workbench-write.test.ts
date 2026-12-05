import { createHash, randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { and, desc, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import {
  bootstrapAdministrator,
  createSession,
  sessionCookieName,
} from "@concord/auth";
import { encryptRepositoryCredential } from "@concord/git";
import { recordCommandRequest } from "@concord/commands";
import { commandLimits, commandRequestSchema } from "@concord/contracts";
import {
  analysisSessionAttempts,
  analysisSessionSources,
  analysisSessions,
  applicationIndexRuns,
  auditEvents,
  contextIndexRuns,
  createDatabase,
  gitForgeConnections,
  indexedContextArtifacts,
  interactiveThreads,
  migrateDatabase,
  repositoryConnections,
  users,
  workspaceAgentProfiles,
  workspaceMemberships,
  workspaces,
} from "@concord/database";
import { createApp } from "./app.js";
import * as workbench from "./interactive-workbench.js";

const execFileAsync = promisify(execFile);
const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)(
  "Bearer Workbench write, idle threads & command approval",
  () => {
    const encryptionKey = Buffer.alloc(32, 9).toString("base64");
    const database = createDatabase(
      url ?? "postgres://unused@localhost/unused",
    );
    let app: Awaited<ReturnType<typeof createApp>>;
    let tempRoot = "";
    let prevWorktreeRoot: string | undefined;
    let fakeLlmServer: Server | null = null;
    let fakeLlmUrl = "";

    const ownerEmail = `wb-pat-owner-${randomUUID()}@example.test`;
    const engineerEmail = `wb-pat-eng-${randomUUID()}@example.test`;
    const teammateEmail = `wb-pat-mate-${randomUUID()}@example.test`;
    const viewerEmail = `wb-pat-viewer-${randomUUID()}@example.test`;
    const password = "correct-horse-battery-staple";

    let ownerId = "";
    let engineerId = "";
    let teammateId = "";
    let viewerId = "";
    let _ownerCookie = "";
    let engineerCookie = "";
    let teammateCookie = "";
    let viewerCookie = "";
    let workspaceId = "";
    let repoId = "";
    let baseRevision = "";
    let indexRunId = "";
    let _botProfileId = "";
    let secondBotProfileId = "";
    let ownerPersonalProfileId = "";
    let engineerPersonalProfileId = "";

    let readToken = "";
    let writeToken = "";
    let approveToken = "";
    let fullToken = "";
    let teammateWriteToken = "";
    let viewerWriteToken = "";
    let viewerApproveToken = "";

    async function createPat(
      cookie: string,
      name: string,
      scopes: Array<"workbench:read" | "workbench:write" | "workbench:approve">,
      wsId = workspaceId,
    ): Promise<string> {
      const res = await app.inject({
        method: "POST",
        url: `/api/workspaces/${wsId}/access-tokens`,
        headers: { cookie },
        payload: { name, scopes },
      });
      expect(res.statusCode).toBe(201);
      return res.json().secret as string;
    }

    beforeAll(async () => {
      await migrateDatabase(url!);

      tempRoot = await mkdtemp(join(tmpdir(), "concord-wb-pat-"));
      prevWorktreeRoot = process.env.CONCORD_WORKTREE_ROOT;
      process.env.CONCORD_WORKTREE_ROOT = join(tempRoot, "worktrees-root");

      const forgeRoot = join(tempRoot, "forge");
      const seedRepo = join(tempRoot, "seed");
      const bareOrigin = join(forgeRoot, "acme", "app.git");
      await mkdir(join(forgeRoot, "acme"), { recursive: true });
      await execFileAsync("git", ["init", "-b", "main", seedRepo]);
      await execFileAsync("git", [
        "-C",
        seedRepo,
        "config",
        "user.name",
        "Test",
      ]);
      await execFileAsync("git", [
        "-C",
        seedRepo,
        "config",
        "user.email",
        "test@example.test",
      ]);
      await writeFile(join(seedRepo, "README.md"), "# Acme App\n", "utf8");
      await execFileAsync("git", ["-C", seedRepo, "add", "README.md"]);
      await execFileAsync("git", ["-C", seedRepo, "commit", "-m", "initial"]);
      await execFileAsync("git", ["clone", "--bare", seedRepo, bareOrigin]);
      const { stdout: headSha } = await execFileAsync("git", [
        "-C",
        seedRepo,
        "rev-parse",
        "HEAD",
      ]);
      baseRevision = headSha.trim();

      fakeLlmServer = createServer((req, res) => {
        let body = "";
        req.on("data", (chunk) => {
          body += chunk;
        });
        req.on("end", () => {
          const chunk1 = {
            id: "chatcmpl-test",
            object: "chat.completion.chunk",
            created: Math.floor(Date.now() / 1000),
            model: "gpt-4o-mini",
            choices: [
              {
                index: 0,
                delta: { role: "assistant", content: "Acknowledged." },
                finish_reason: null,
              },
            ],
          };
          const chunk2 = {
            id: "chatcmpl-test",
            object: "chat.completion.chunk",
            created: Math.floor(Date.now() / 1000),
            model: "gpt-4o-mini",
            choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
          };
          res.writeHead(200, {
            "Content-Type": "text/event-stream",
            "Cache-Control": "no-cache",
            Connection: "keep-alive",
          });
          res.write(`data: ${JSON.stringify(chunk1)}\n\n`);
          res.write(`data: ${JSON.stringify(chunk2)}\n\n`);
          res.write("data: [DONE]\n\n");
          res.end();
        });
      });
      await new Promise<void>((resolve) => {
        fakeLlmServer!.listen(0, "127.0.0.1", () => resolve());
      });
      const addr = fakeLlmServer.address();
      if (!addr || typeof addr === "string") {
        throw new Error("Failed to bind fake LLM server");
      }
      fakeLlmUrl = `http://127.0.0.1:${addr.port}/v1`;

      await bootstrapAdministrator(database.db, ownerEmail, password);
      const [owner] = await database.db
        .select()
        .from(users)
        .where(eq(users.email, ownerEmail));
      ownerId = owner!.id;

      const [engineer, teammate, viewer] = await database.db
        .insert(users)
        .values([
          {
            name: "PAT Engineer",
            email: engineerEmail,
            passwordHash: owner!.passwordHash,
            isAdministrator: false,
          },
          {
            name: "PAT Teammate",
            email: teammateEmail,
            passwordHash: owner!.passwordHash,
            isAdministrator: false,
          },
          {
            name: "PAT Viewer",
            email: viewerEmail,
            passwordHash: owner!.passwordHash,
            isAdministrator: false,
          },
        ])
        .returning();
      engineerId = engineer!.id;
      teammateId = teammate!.id;
      viewerId = viewer!.id;

      const [ws] = await database.db
        .insert(workspaces)
        .values({
          name: "Bearer Write Workspace",
          slug: `wb-pat-${randomUUID().slice(0, 8)}`,
          capabilities: ["core"],
        })
        .returning();
      workspaceId = ws!.id;

      await database.db.insert(workspaceMemberships).values([
        { workspaceId, userId: ownerId, role: "admin" },
        { workspaceId, userId: engineerId, role: "engineer" },
        { workspaceId, userId: teammateId, role: "engineer" },
        { workspaceId, userId: viewerId, role: "viewer" },
      ]);

      const [forge] = await database.db
        .insert(gitForgeConnections)
        .values({
          workspaceId,
          provider: "forgejo",
          baseUrl: `file://${forgeRoot}`,
          accountId: 1,
          accountUsername: "concord-bot",
          apiTokenEncrypted: encryptRepositoryCredential(
            { token: "unused-local-token" },
            encryptionKey,
          ),
          webhookSecretEncrypted: encryptRepositoryCredential(
            { token: "unused-webhook-secret" },
            encryptionKey,
          ),
        })
        .returning();

      const [repo] = await database.db
        .insert(repositoryConnections)
        .values({
          workspaceId,
          kind: "primary_application",
          gitForgeConnectionId: forge!.id,
          externalRepositoryId: 1,
          fullName: "acme/app",
          defaultBranch: "main",
          ref: "main",
          currentRevision: baseRevision,
          url: `file://${bareOrigin}`,
        })
        .returning();
      repoId = repo!.id;

      const [indexRun] = await database.db
        .insert(applicationIndexRuns)
        .values({
          workspaceId,
          connectionId: repoId,
          revision: baseRevision,
          sourceUrl: `file://${bareOrigin}`,
          sourceRef: "main",
          jobId: `wb-pat-index-${randomUUID().slice(0, 8)}`,
        })
        .returning();
      indexRunId = indexRun!.id;

      const encryptedKey = encryptRepositoryCredential(
        { token: "sk-test-fake" },
        encryptionKey,
      );

      const [bot1, bot2, ownerPersonal, engPersonal] = await database.db
        .insert(workspaceAgentProfiles)
        .values([
          {
            workspaceId,
            scope: "workspace_bot",
            name: "Alpha Bot",
            provider: "openai-completions",
            model: "gpt-4o-mini",
            baseUrl: fakeLlmUrl,
            encryptedCredential: encryptedKey,
            enabled: true,
            createdByUserId: ownerId,
          },
          {
            workspaceId,
            scope: "workspace_bot",
            name: "Beta Bot",
            provider: "openai-completions",
            model: "gpt-4.1-mini",
            baseUrl: fakeLlmUrl,
            encryptedCredential: encryptedKey,
            enabled: true,
            createdByUserId: ownerId,
          },
          {
            workspaceId,
            scope: "user_agent",
            ownerUserId: ownerId,
            name: "Owner Personal Agent",
            provider: "openai-completions",
            model: "gpt-4o-mini",
            baseUrl: fakeLlmUrl,
            encryptedCredential: encryptedKey,
            enabled: true,
            createdByUserId: ownerId,
          },
          {
            workspaceId,
            scope: "user_agent",
            ownerUserId: engineerId,
            name: "Engineer Personal Agent",
            provider: "openai-completions",
            model: "gpt-4o-mini",
            baseUrl: fakeLlmUrl,
            encryptedCredential: encryptedKey,
            enabled: true,
            createdByUserId: engineerId,
          },
        ])
        .returning();
      _botProfileId = bot1!.id;
      secondBotProfileId = bot2!.id;
      ownerPersonalProfileId = ownerPersonal!.id;
      engineerPersonalProfileId = engPersonal!.id;

      app = await createApp({
        rateLimitEnabled: false,
        databaseUrl: url!,
        webOrigin: "http://web.test",
        publicApiUrl: "https://api.test",
        cookieSecure: false,
        repositoryEncryptionKey: encryptionKey,
        gitForgeProviderFactory: () => {
          throw new Error("unused");
        },
        logger: false,
      });

      _ownerCookie = `${sessionCookieName}=${(await createSession(database.db, ownerId)).token}`;
      engineerCookie = `${sessionCookieName}=${(await createSession(database.db, engineerId)).token}`;
      teammateCookie = `${sessionCookieName}=${(await createSession(database.db, teammateId)).token}`;
      viewerCookie = `${sessionCookieName}=${(await createSession(database.db, viewerId)).token}`;

      readToken = await createPat(engineerCookie, "read-only", [
        "workbench:read",
      ]);
      writeToken = await createPat(engineerCookie, "write-only", [
        "workbench:read",
        "workbench:write",
      ]);
      approveToken = await createPat(engineerCookie, "approve-only", [
        "workbench:approve",
      ]);
      fullToken = await createPat(engineerCookie, "full", [
        "workbench:read",
        "workbench:write",
        "workbench:approve",
      ]);
      teammateWriteToken = await createPat(teammateCookie, "teammate-write", [
        "workbench:read",
        "workbench:write",
      ]);
      viewerWriteToken = await createPat(viewerCookie, "viewer-write", [
        "workbench:read",
        "workbench:write",
      ]);
      viewerApproveToken = await createPat(viewerCookie, "viewer-approve", [
        "workbench:approve",
      ]);
    });

    afterAll(async () => {
      await app?.close();
      if (fakeLlmServer) {
        await new Promise<void>((resolve) =>
          fakeLlmServer!.close(() => resolve()),
        );
      }
      if (prevWorktreeRoot === undefined) {
        delete process.env.CONCORD_WORKTREE_ROOT;
      } else {
        process.env.CONCORD_WORKTREE_ROOT = prevWorktreeRoot;
      }
      if (tempRoot) {
        await rm(tempRoot, { recursive: true, force: true });
      }
      await database.pool.end();
    });

    test("creates an idle Workbench thread without a prompt via workbench:write bearer token and rejects read-only tokens", async () => {
      const readReject = await app.inject({
        method: "POST",
        url: `/api/workspaces/${workspaceId}/workbench/threads`,
        headers: { authorization: `Bearer ${readToken}` },
        payload: {},
      });
      expect(readReject.statusCode).toBe(403);
      expect(readReject.json().error.code).toBe("insufficient_scope");

      const viewerReject = await app.inject({
        method: "POST",
        url: `/api/workspaces/${workspaceId}/workbench/threads`,
        headers: { authorization: `Bearer ${viewerWriteToken}` },
        payload: {},
      });
      expect(viewerReject.statusCode).toBe(403);
      expect(viewerReject.json().error.code).toBe("role_forbidden");

      const createRes = await app.inject({
        method: "POST",
        url: `/api/workspaces/${workspaceId}/workbench/threads`,
        headers: { authorization: `Bearer ${writeToken}` },
        payload: {},
      });
      expect(createRes.statusCode).toBe(201);
      const created = createRes.json();
      expect(created.title).toBe("New thread");
      expect(created.status).toBe("active");
      expect(created.storyRevision).toBeNull();

      const [threadRow] = await database.db
        .select()
        .from(interactiveThreads)
        .where(eq(interactiveThreads.id, created.id));
      expect(threadRow).toBeDefined();
      expect(threadRow!.createdByUserId).toBe(engineerId);
      expect(existsSync(threadRow!.worktreePath)).toBe(true);
      expect(existsSync(threadRow!.storagePath)).toBe(true);

      const detailRes = await app.inject({
        method: "GET",
        url: `/api/workspaces/${workspaceId}/workbench/threads/${created.id}`,
        headers: { authorization: `Bearer ${readToken}` },
      });
      expect(detailRes.statusCode).toBe(200);
      expect(detailRes.json().view.busy).toBe(false);
      expect(detailRes.json().view.items).toEqual([]);

      const [audit] = await database.db
        .select()
        .from(auditEvents)
        .where(
          and(
            eq(auditEvents.workspaceId, workspaceId),
            eq(auditEvents.action, "workbench.thread_started"),
            eq(auditEvents.targetId, created.id),
          ),
        )
        .orderBy(desc(auditEvents.id))
        .limit(1);
      expect(audit?.actorId).toBe(engineerId);
    });

    test("creates a Workbench thread from a retained published story revision", async () => {
      const storyPath = "context/product/stories/receipts.md";
      const storyArtifactId = "story-receipts";
      const storyRevision = "a".repeat(40);
      const [context] = await database.db
        .insert(repositoryConnections)
        .values({
          workspaceId,
          kind: "context",
          ref: "main",
          url: "file:///retained-context",
        })
        .returning();
      const [retained, current] = await database.db
        .insert(contextIndexRuns)
        .values([
          {
            workspaceId,
            connectionId: context!.id,
            revision: storyRevision,
            jobId: randomUUID(),
            status: "completed",
          },
          {
            workspaceId,
            connectionId: context!.id,
            revision: "b".repeat(40),
            jobId: randomUUID(),
            status: "completed",
            current: true,
          },
        ])
        .returning();
      await database.db.insert(indexedContextArtifacts).values({
        runId: retained!.id,
        path: storyPath,
        stableId: storyArtifactId,
        type: "story",
        title: "Receipt recovery",
        markdown: "# Receipt recovery",
        searchDocument: "Receipt recovery",
        authoritative: true,
      });

      const threads = `/api/workspaces/${workspaceId}/workbench/threads`;
      const create = (payload: {
        storyPath?: string;
        storyArtifactId?: string;
        storyRevision?: string;
      }) =>
        app.inject({
          method: "POST",
          url: threads,
          headers: { authorization: `Bearer ${writeToken}` },
          payload,
        });
      const selection = { storyPath, storyArtifactId, storyRevision };
      const rejected = await create({
        ...selection,
        storyArtifactId: "another-story",
      });
      expect(rejected.statusCode, rejected.body).toBe(409);
      expect(rejected.json().error.code).toBe("story_revision_unavailable");
      const created = await create(selection);
      expect(created.statusCode, created.body).toBe(201);
      expect(created.json()).toMatchObject(selection);
      const detail = await app.inject({
        url: `${threads}/${created.json().id}`,
        headers: { authorization: `Bearer ${readToken}` },
      });
      expect(detail.statusCode, detail.body).toBe(200);
      expect(detail.json().thread).toMatchObject(selection);

      for (const key of [{ storyArtifactId }, { storyPath }]) {
        const partial = await create({ ...key, storyRevision });
        expect(partial.statusCode, partial.body).toBe(201);
        expect(partial.json()).toMatchObject(selection);
      }
      expect((await create({ storyRevision })).statusCode).toBe(409);

      const sessionId = randomUUID();
      await database.db.insert(analysisSessions).values({
        id: sessionId,
        workspaceId,
        requestedByUserId: engineerId,
        operationId: randomUUID(),
        origin: { kind: "artifact", artifactId: storyArtifactId },
        instruction: "Continue receipt recovery",
        capabilities: ["core"],
        executionProvenance: {
          agent: "pi-durable",
          adapter: "test",
          provider: "fixture",
          model: "fixture",
        },
      });
      await database.db.insert(analysisSessionSources).values([
        {
          workspaceId,
          analysisSessionId: sessionId,
          kind: "context",
          availability: "available",
          connectionId: context!.id,
          sourceGeneration: 1,
          revision: storyRevision,
          contextIndexRunId: retained!.id,
        },
        {
          workspaceId,
          analysisSessionId: sessionId,
          kind: "code",
          availability: "available",
          connectionId: repoId,
          sourceGeneration: 1,
          revision: baseRevision,
          applicationIndexRunId: indexRunId,
        },
      ]);
      const continueSession = async () => {
        const response = await app.inject({
          method: "POST",
          url: `/api/workspaces/${workspaceId}/analysis-sessions/${sessionId}/continue`,
          headers: { cookie: engineerCookie, origin: "http://web.test" },
          payload: {},
        });
        expect(response.statusCode, response.body).toBe(201);
        const [thread] = await database.db
          .select()
          .from(interactiveThreads)
          .where(eq(interactiveThreads.id, response.json().id));
        return thread;
      };
      expect(await continueSession()).toMatchObject(selection);
      await database.db
        .update(analysisSessions)
        .set({ origin: { kind: "task", taskId: "receipt-investigation" } })
        .where(eq(analysisSessions.id, sessionId));
      expect(await continueSession()).toMatchObject({
        storyPath: null,
        storyArtifactId: null,
        storyRevision: null,
      });

      const currentStory = {
        runId: current!.id,
        path: storyPath,
        stableId: storyArtifactId,
        type: "story" as const,
        title: "Receipt recovery",
        markdown: "# Receipt recovery",
        searchDocument: "Receipt recovery",
        authoritative: true,
      };
      await database.db.insert(indexedContextArtifacts).values(currentStory);
      const unpinned = await create({ storyPath, storyArtifactId });
      expect(unpinned.statusCode, unpinned.body).toBe(201);
      expect(unpinned.json().storyRevision).toBe(current!.revision);
      const listThread = async (suffix = "") => {
        const response = await app.inject({
          url: threads + suffix,
          headers: { authorization: `Bearer ${readToken}` },
        });
        expect(response.statusCode, response.body).toBe(200);
        return response
          .json()
          .find((thread: { id: string }) => thread.id === created.json().id);
      };
      expect(await listThread()).toMatchObject({ storyMatchesCurrent: true });
      await database.db
        .update(indexedContextArtifacts)
        .set({ properties: { status: "active" } })
        .where(eq(indexedContextArtifacts.runId, current!.id));
      expect(await listThread()).toMatchObject({ storyMatchesCurrent: false });
      await database.db.insert(interactiveThreads).values(
        Array.from({ length: 30 }, (_, i) => ({
          workspaceId,
          createdByUserId: engineerId,
          agentProfileId: _botProfileId,
          title: `Unrelated ${i}`,
          branch: `unrelated-${i}`,
          status: "archived" as const,
          worktreePath: "unused",
          storagePath: "unused",
        })),
      );
      expect(await listThread()).toBeUndefined();
      expect(
        await listThread(
          `?${new URLSearchParams({ storyArtifactId, storyPath })}`,
        ),
      ).toMatchObject(selection);
    });

    test("bearer messages update default idle title, preserve custom titles, attribute author & audit log, and enforce user_agent ownership", async () => {
      const idleRes = await app.inject({
        method: "POST",
        url: `/api/workspaces/${workspaceId}/workbench/threads`,
        headers: { authorization: `Bearer ${writeToken}` },
        payload: {},
      });
      expect(idleRes.statusCode).toBe(201);
      const idleThreadId = idleRes.json().id as string;

      const readMsgRes = await app.inject({
        method: "POST",
        url: `/api/workspaces/${workspaceId}/workbench/threads/${idleThreadId}/messages`,
        headers: { authorization: `Bearer ${readToken}` },
        payload: { content: "Should fail" },
      });
      expect(readMsgRes.statusCode).toBe(403);
      expect(readMsgRes.json().error.code).toBe("insufficient_scope");

      const viewerMsgRes = await app.inject({
        method: "POST",
        url: `/api/workspaces/${workspaceId}/workbench/threads/${idleThreadId}/messages`,
        headers: { authorization: `Bearer ${viewerWriteToken}` },
        payload: { content: "Viewer should fail" },
      });
      expect(viewerMsgRes.statusCode).toBe(403);
      expect(viewerMsgRes.json().error.code).toBe("role_forbidden");

      const firstMsgRes = await app.inject({
        method: "POST",
        url: `/api/workspaces/${workspaceId}/workbench/threads/${idleThreadId}/messages`,
        headers: { authorization: `Bearer ${writeToken}` },
        payload: {
          content: "Fix OAuth redirect handling\nDetails on second line",
          mode: "follow-up",
          agentProfileId: secondBotProfileId,
        },
      });
      expect(firstMsgRes.statusCode).toBe(202);
      expect(firstMsgRes.json().model).toBe("gpt-4.1-mini");

      let detailBody: {
        thread: { title: string };
        view: {
          busy: boolean;
          items: Array<{
            kind: string;
            text: string;
            author?: { id: string; name: string };
          }>;
        };
      } | null = null;
      for (let i = 0; i < 40; i++) {
        const detail = await app.inject({
          method: "GET",
          url: `/api/workspaces/${workspaceId}/workbench/threads/${idleThreadId}`,
          headers: { authorization: `Bearer ${readToken}` },
        });
        detailBody = detail.json();
        if (
          !detailBody!.view.busy &&
          detailBody!.view.items.some((item) => item.kind === "user")
        ) {
          break;
        }
        await new Promise((r) => setTimeout(r, 50));
      }
      expect(detailBody!.thread.title).toBe("Fix OAuth redirect handling");
      const userItem = detailBody!.view.items.find(
        (item) => item.kind === "user",
      );
      expect(userItem?.author?.id).toBe(engineerId);
      expect(userItem?.author?.name).toBe("PAT Engineer");

      const [msgAudit] = await database.db
        .select()
        .from(auditEvents)
        .where(
          and(
            eq(auditEvents.workspaceId, workspaceId),
            eq(auditEvents.action, "workbench.thread_message_sent"),
            eq(auditEvents.targetId, idleThreadId),
          ),
        )
        .orderBy(desc(auditEvents.id))
        .limit(1);
      expect(msgAudit?.actorId).toBe(engineerId);

      const customRes = await app.inject({
        method: "POST",
        url: `/api/workspaces/${workspaceId}/workbench/threads`,
        headers: { authorization: `Bearer ${writeToken}` },
        payload: { title: "Keep My Custom Title" },
      });
      expect(customRes.statusCode).toBe(201);
      const customThreadId = customRes.json().id as string;
      const customMsg = await app.inject({
        method: "POST",
        url: `/api/workspaces/${workspaceId}/workbench/threads/${customThreadId}/messages`,
        headers: { authorization: `Bearer ${writeToken}` },
        payload: { content: "First message should not replace custom title" },
      });
      expect(customMsg.statusCode).toBe(202);
      const customDetail = await app.inject({
        method: "GET",
        url: `/api/workspaces/${workspaceId}/workbench/threads/${customThreadId}`,
        headers: { authorization: `Bearer ${readToken}` },
      });
      expect(customDetail.json().thread.title).toBe("Keep My Custom Title");

      const crossCreate = await app.inject({
        method: "POST",
        url: `/api/workspaces/${workspaceId}/workbench/threads`,
        headers: { authorization: `Bearer ${writeToken}` },
        payload: { agentProfileId: ownerPersonalProfileId },
      });
      expect(crossCreate.statusCode).toBe(400);
      expect(crossCreate.json().error.code).toBe("agent_profile_required");

      const ownPersonalCreate = await app.inject({
        method: "POST",
        url: `/api/workspaces/${workspaceId}/workbench/threads`,
        headers: { authorization: `Bearer ${writeToken}` },
        payload: { agentProfileId: engineerPersonalProfileId },
      });
      expect(ownPersonalCreate.statusCode).toBe(201);
      const personalThreadId = ownPersonalCreate.json().id as string;

      const crossSwitch = await app.inject({
        method: "POST",
        url: `/api/workspaces/${workspaceId}/workbench/threads/${idleThreadId}/messages`,
        headers: { authorization: `Bearer ${teammateWriteToken}` },
        payload: {
          content: "Trying to hijack profile",
          agentProfileId: engineerPersonalProfileId,
        },
      });
      expect(crossSwitch.statusCode).toBe(400);
      expect(crossSwitch.json().error.code).toBe("agent_profile_required");

      const crossThreadMsg = await app.inject({
        method: "POST",
        url: `/api/workspaces/${workspaceId}/workbench/threads/${personalThreadId}/messages`,
        headers: { authorization: `Bearer ${teammateWriteToken}` },
        payload: { content: "Trying to use engineer personal agent" },
      });
      expect(crossThreadMsg.statusCode).toBe(400);
      expect(crossThreadMsg.json().error.code).toBe("agent_profile_required");

      const crossThreadAbort = await app.inject({
        method: "POST",
        url: `/api/workspaces/${workspaceId}/workbench/threads/${personalThreadId}/abort`,
        headers: { authorization: `Bearer ${teammateWriteToken}` },
      });
      expect(crossThreadAbort.statusCode).toBe(400);
      expect(crossThreadAbort.json().error.code).toBe("agent_profile_required");

      const crossThreadQuestion = await app.inject({
        method: "POST",
        url: `/api/workspaces/${workspaceId}/workbench/threads/${personalThreadId}/questions/task-1/respond`,
        headers: { authorization: `Bearer ${teammateWriteToken}` },
        payload: { kind: "dismissed" },
      });
      expect(crossThreadQuestion.statusCode).toBe(400);
      expect(crossThreadQuestion.json().error.code).toBe(
        "agent_profile_required",
      );
    });

    test("bearer PATCH thread switches agentProfileId, enforces workbench:write scope, and rejects unauthorized user_agent profiles", async () => {
      const createRes = await app.inject({
        method: "POST",
        url: `/api/workspaces/${workspaceId}/workbench/threads`,
        headers: { authorization: `Bearer ${writeToken}` },
        payload: { title: "Model Switch Patch Thread" },
      });
      expect(createRes.statusCode).toBe(201);
      const threadId = createRes.json().id as string;

      const readPatch = await app.inject({
        method: "PATCH",
        url: `/api/workspaces/${workspaceId}/workbench/threads/${threadId}`,
        headers: { authorization: `Bearer ${readToken}` },
        payload: { agentProfileId: secondBotProfileId },
      });
      expect(readPatch.statusCode).toBe(403);
      expect(readPatch.json().error.code).toBe("insufficient_scope");

      const viewerPatch = await app.inject({
        method: "PATCH",
        url: `/api/workspaces/${workspaceId}/workbench/threads/${threadId}`,
        headers: { authorization: `Bearer ${viewerWriteToken}` },
        payload: { agentProfileId: secondBotProfileId },
      });
      expect(viewerPatch.statusCode).toBe(403);
      expect(viewerPatch.json().error.code).toBe("role_forbidden");

      const crossPatch = await app.inject({
        method: "PATCH",
        url: `/api/workspaces/${workspaceId}/workbench/threads/${threadId}`,
        headers: { authorization: `Bearer ${writeToken}` },
        payload: { agentProfileId: ownerPersonalProfileId },
      });
      expect(crossPatch.statusCode).toBe(400);
      expect(crossPatch.json().error.code).toBe("agent_profile_required");

      const okPatch = await app.inject({
        method: "PATCH",
        url: `/api/workspaces/${workspaceId}/workbench/threads/${threadId}`,
        headers: { authorization: `Bearer ${writeToken}` },
        payload: { agentProfileId: secondBotProfileId },
      });
      expect(okPatch.statusCode, okPatch.body).toBe(200);

      const detail = await app.inject({
        method: "GET",
        url: `/api/workspaces/${workspaceId}/workbench/threads/${threadId}`,
        headers: { authorization: `Bearer ${readToken}` },
      });
      expect(detail.statusCode).toBe(200);
      expect(detail.json().thread.agentProfileId).toBe(secondBotProfileId);
      expect(detail.json().thread.activeModel).toBe("gpt-4.1-mini");
    });

    test("bearer permissionMode full_access requires workbench:approve scope on both POST and PATCH", async () => {
      const postReject = await app.inject({
        method: "POST",
        url: `/api/workspaces/${workspaceId}/workbench/threads`,
        headers: { authorization: `Bearer ${writeToken}` },
        payload: {
          title: "Should fail full_access",
          permissionMode: "full_access",
        },
      });
      expect(postReject.statusCode).toBe(403);
      expect(postReject.json().error.code).toBe(
        "workspace_access_token_scope_denied",
      );

      const supervisedCreate = await app.inject({
        method: "POST",
        url: `/api/workspaces/${workspaceId}/workbench/threads`,
        headers: { authorization: `Bearer ${writeToken}` },
        payload: { title: "Supervised Thread", permissionMode: "supervised" },
      });
      expect(supervisedCreate.statusCode).toBe(201);
      const supervisedThreadId = supervisedCreate.json().id as string;

      const patchReject = await app.inject({
        method: "PATCH",
        url: `/api/workspaces/${workspaceId}/workbench/threads/${supervisedThreadId}`,
        headers: { authorization: `Bearer ${writeToken}` },
        payload: { permissionMode: "full_access" },
      });
      expect(patchReject.statusCode).toBe(403);
      expect(patchReject.json().error.code).toBe(
        "workspace_access_token_scope_denied",
      );

      const postOk = await app.inject({
        method: "POST",
        url: `/api/workspaces/${workspaceId}/workbench/threads`,
        headers: { authorization: `Bearer ${fullToken}` },
        payload: {
          title: "Approved Full Access Thread",
          permissionMode: "full_access",
        },
      });
      expect(postOk.statusCode, postOk.body).toBe(201);
      expect(postOk.json().permissionMode).toBe("full_access");

      const patchOk = await app.inject({
        method: "PATCH",
        url: `/api/workspaces/${workspaceId}/workbench/threads/${supervisedThreadId}`,
        headers: { authorization: `Bearer ${fullToken}` },
        payload: { permissionMode: "full_access" },
      });
      expect(patchOk.statusCode, patchOk.body).toBe(200);
      expect(patchOk.json().permissionMode).toBe("full_access");
    });

    test("bearer abort and question responses enforce workbench:write scope, engineering.use RBAC, and record actor-attributed audit events", async () => {
      const createRes = await app.inject({
        method: "POST",
        url: `/api/workspaces/${workspaceId}/workbench/threads`,
        headers: { authorization: `Bearer ${writeToken}` },
        payload: { title: "Abort and Question Thread" },
      });
      expect(createRes.statusCode).toBe(201);
      const threadId = createRes.json().id as string;

      const readAbort = await app.inject({
        method: "POST",
        url: `/api/workspaces/${workspaceId}/workbench/threads/${threadId}/abort`,
        headers: { authorization: `Bearer ${readToken}` },
      });
      expect(readAbort.statusCode).toBe(403);
      expect(readAbort.json().error.code).toBe("insufficient_scope");

      const readRespond = await app.inject({
        method: "POST",
        url: `/api/workspaces/${workspaceId}/workbench/threads/${threadId}/questions/q-task-1/respond`,
        headers: { authorization: `Bearer ${readToken}` },
        payload: { kind: "dismissed" },
      });
      expect(readRespond.statusCode).toBe(403);
      expect(readRespond.json().error.code).toBe("insufficient_scope");

      const viewerAbort = await app.inject({
        method: "POST",
        url: `/api/workspaces/${workspaceId}/workbench/threads/${threadId}/abort`,
        headers: { authorization: `Bearer ${viewerWriteToken}` },
      });
      expect(viewerAbort.statusCode).toBe(403);
      expect(viewerAbort.json().error.code).toBe("role_forbidden");

      const viewerRespond = await app.inject({
        method: "POST",
        url: `/api/workspaces/${workspaceId}/workbench/threads/${threadId}/questions/q-task-1/respond`,
        headers: { authorization: `Bearer ${viewerWriteToken}` },
        payload: { kind: "dismissed" },
      });
      expect(viewerRespond.statusCode).toBe(403);
      expect(viewerRespond.json().error.code).toBe("role_forbidden");

      const abortRes = await app.inject({
        method: "POST",
        url: `/api/workspaces/${workspaceId}/workbench/threads/${threadId}/abort`,
        headers: { authorization: `Bearer ${writeToken}` },
      });
      expect(abortRes.statusCode).toBe(200);
      expect(abortRes.json()).toEqual({ aborted: true });

      const [abortAudit] = await database.db
        .select()
        .from(auditEvents)
        .where(
          and(
            eq(auditEvents.workspaceId, workspaceId),
            eq(auditEvents.action, "workbench.thread_aborted"),
            eq(auditEvents.targetId, threadId),
          ),
        )
        .orderBy(desc(auditEvents.id))
        .limit(1);
      expect(abortAudit?.actorId).toBe(engineerId);

      const respondSpy = vi.fn().mockResolvedValue("delivered");
      const openSpy = vi
        .spyOn(workbench, "getOrOpenInteractiveSession")
        .mockResolvedValue({
          respond: respondSpy,
        } as unknown as Awaited<
          ReturnType<typeof workbench.getOrOpenInteractiveSession>
        >);
      try {
        const answerRes = await app.inject({
          method: "POST",
          url: `/api/workspaces/${workspaceId}/workbench/threads/${threadId}/questions/q-task-1/respond`,
          headers: { authorization: `Bearer ${writeToken}` },
          payload: {
            kind: "answered",
            answers: [{ id: "q1", values: ["Option A"] }],
          },
        });
        expect(answerRes.statusCode).toBe(200);
        expect(answerRes.json()).toEqual({ responded: true });
        expect(respondSpy).toHaveBeenCalledWith("q-task-1", {
          kind: "answered",
          answers: [{ id: "q1", values: ["Option A"] }],
        });
      } finally {
        openSpy.mockRestore();
      }

      const [questionAudit] = await database.db
        .select()
        .from(auditEvents)
        .where(
          and(
            eq(auditEvents.workspaceId, workspaceId),
            eq(auditEvents.action, "workbench.question_responded"),
            eq(auditEvents.targetId, threadId),
          ),
        )
        .orderBy(desc(auditEvents.id))
        .limit(1);
      expect(questionAudit?.actorId).toBe(engineerId);
    });

    test("command approve/deny and grant revocation accept workbench:approve PAT without Origin while keeping Origin CSRF check for cookies", async () => {
      const createRes = await app.inject({
        method: "POST",
        url: `/api/workspaces/${workspaceId}/workbench/threads`,
        headers: { authorization: `Bearer ${writeToken}` },
        payload: { title: "Command Approval Thread" },
      });
      expect(createRes.statusCode).toBe(201);
      const threadId = createRes.json().id as string;

      const sha256 = (value: string) =>
        createHash("sha256").update(value).digest("hex");

      const createPendingCommand = async (
        args: string[],
        taskSuffix: string,
      ) => {
        const sessionId = randomUUID();
        const attemptId = randomUUID();
        await database.db.insert(analysisSessions).values({
          id: sessionId,
          workspaceId,
          requestedByUserId: engineerId,
          operationId: randomUUID(),
          origin: { kind: "task", taskId: `workbench:${threadId}` },
          instruction: `Command ${taskSuffix}`,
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
        const req = commandRequestSchema.parse({
          version: "command-request-v1",
          workspaceId,
          analysisSessionId: sessionId,
          attemptId,
          commandRequestId: randomUUID(),
          generation: 1,
          command: {
            executable: "pnpm",
            arguments: args,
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
        const rec = await recordCommandRequest(
          database.db,
          req,
          `workbench:${threadId}:${taskSuffix}`,
          capture,
        );
        expect(rec.status).toBe("waiting_for_approval");
        return { sessionId, command: rec };
      };

      const { sessionId: session1Id, command: cmd1 } =
        await createPendingCommand(["test"], "cmd-approve");
      const { sessionId: session2Id, command: cmd2 } =
        await createPendingCommand(["lint"], "cmd-deny");

      for (const badToken of [readToken, writeToken]) {
        const rejectApprove = await app.inject({
          method: "POST",
          url: `/api/workspaces/${workspaceId}/analysis-sessions/${session1Id}/commands/${cmd1.id}/approve`,
          headers: { authorization: `Bearer ${badToken}` },
          payload: { expectedDigest: cmd1.digest },
        });
        expect(rejectApprove.statusCode).toBe(403);
        expect(rejectApprove.json().error.code).toBe("insufficient_scope");

        const rejectDeny = await app.inject({
          method: "POST",
          url: `/api/workspaces/${workspaceId}/analysis-sessions/${session2Id}/commands/${cmd2.id}/deny`,
          headers: { authorization: `Bearer ${badToken}` },
          payload: { expectedDigest: cmd2.digest },
        });
        expect(rejectDeny.statusCode).toBe(403);
        expect(rejectDeny.json().error.code).toBe("insufficient_scope");
      }

      const viewerApprove = await app.inject({
        method: "POST",
        url: `/api/workspaces/${workspaceId}/analysis-sessions/${session1Id}/commands/${cmd1.id}/approve`,
        headers: { authorization: `Bearer ${viewerApproveToken}` },
        payload: { expectedDigest: cmd1.digest },
      });
      expect(viewerApprove.statusCode).toBe(403);
      expect(viewerApprove.json().error.code).toBe("role_forbidden");

      const cookieNoOrigin = await app.inject({
        method: "POST",
        url: `/api/workspaces/${workspaceId}/analysis-sessions/${session1Id}/commands/${cmd1.id}/approve`,
        headers: { cookie: engineerCookie },
        payload: { expectedDigest: cmd1.digest },
      });
      expect(cookieNoOrigin.statusCode).toBe(403);
      expect(cookieNoOrigin.json().error.code).toBe("invalid_origin");

      const patApprove = await app.inject({
        method: "POST",
        url: `/api/workspaces/${workspaceId}/analysis-sessions/${session1Id}/commands/${cmd1.id}/approve`,
        headers: { authorization: `Bearer ${approveToken}` },
        payload: { expectedDigest: cmd1.digest, alwaysAllow: true },
      });
      expect(patApprove.statusCode).toBe(200);
      expect(patApprove.json().review).toMatchObject({
        commandId: cmd1.id,
        reviewerUserId: engineerId,
        outcome: "approved",
      });

      const threadDetail = await app.inject({
        method: "GET",
        url: `/api/workspaces/${workspaceId}/workbench/threads/${threadId}`,
        headers: { authorization: `Bearer ${readToken}` },
      });
      expect(threadDetail.statusCode).toBe(200);
      const grants = threadDetail.json().commandGrants as Array<{ id: string }>;
      expect(grants.length).toBe(1);
      const grantId = grants[0]!.id;

      const writeRevokeReject = await app.inject({
        method: "DELETE",
        url: `/api/workspaces/${workspaceId}/workbench/threads/${threadId}/command-grants/${grantId}`,
        headers: { authorization: `Bearer ${writeToken}` },
      });
      expect(writeRevokeReject.statusCode).toBe(403);
      expect(writeRevokeReject.json().error.code).toBe("insufficient_scope");

      const patRevoke = await app.inject({
        method: "DELETE",
        url: `/api/workspaces/${workspaceId}/workbench/threads/${threadId}/command-grants/${grantId}`,
        headers: { authorization: `Bearer ${approveToken}` },
      });
      expect(patRevoke.statusCode).toBe(204);

      const patDeny = await app.inject({
        method: "POST",
        url: `/api/workspaces/${workspaceId}/analysis-sessions/${session2Id}/commands/${cmd2.id}/deny`,
        headers: { authorization: `Bearer ${fullToken}` },
        payload: { expectedDigest: cmd2.digest, note: "Not needed" },
      });
      expect(patDeny.statusCode).toBe(200);
      expect(patDeny.json().review).toMatchObject({
        commandId: cmd2.id,
        reviewerUserId: engineerId,
        outcome: "denied",
        note: "Not needed",
      });
    });

    test("archived workspace rejects bearer workbench writes and command approvals fail-closed", async () => {
      const createRes = await app.inject({
        method: "POST",
        url: `/api/workspaces/${workspaceId}/workbench/threads`,
        headers: { authorization: `Bearer ${writeToken}` },
        payload: { title: "Before Archive" },
      });
      expect(createRes.statusCode).toBe(201);
      const threadId = createRes.json().id as string;

      await database.db
        .update(workspaces)
        .set({ archivedAt: new Date() })
        .where(eq(workspaces.id, workspaceId));

      try {
        const checks = [
          app.inject({
            method: "POST",
            url: `/api/workspaces/${workspaceId}/workbench/threads`,
            headers: { authorization: `Bearer ${fullToken}` },
            payload: {},
          }),
          app.inject({
            method: "POST",
            url: `/api/workspaces/${workspaceId}/workbench/threads/${threadId}/messages`,
            headers: { authorization: `Bearer ${fullToken}` },
            payload: { content: "archived" },
          }),
          app.inject({
            method: "POST",
            url: `/api/workspaces/${workspaceId}/workbench/threads/${threadId}/abort`,
            headers: { authorization: `Bearer ${fullToken}` },
          }),
          app.inject({
            method: "POST",
            url: `/api/workspaces/${workspaceId}/workbench/threads/${threadId}/questions/q1/respond`,
            headers: { authorization: `Bearer ${fullToken}` },
            payload: { kind: "dismissed" },
          }),
          app.inject({
            method: "POST",
            url: `/api/workspaces/${workspaceId}/analysis-sessions/${randomUUID()}/commands/${randomUUID()}/approve`,
            headers: { authorization: `Bearer ${fullToken}` },
            payload: {},
          }),
        ];

        for (const res of await Promise.all(checks)) {
          expect(res.statusCode).toBe(403);
          expect(res.json().error.code).toBe("workspace_archived");
        }
      } finally {
        await database.db
          .update(workspaces)
          .set({ archivedAt: null })
          .where(eq(workspaces.id, workspaceId));
      }
    });
  },
);
