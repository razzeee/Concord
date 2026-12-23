import { createHash, generateKeyPairSync, randomUUID } from "node:crypto";
import dns from "node:dns/promises";
import { syncBuiltinESMExports } from "node:module";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import {
  copyFile,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rename as renameFile,
  rm,
  utimes,
  writeFile,
} from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { and, desc, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import {
  bootstrapAdministrator,
  createSession,
  revokeSession,
  sessionCookieName,
} from "@werkli/auth";
import {
  createGitForgeProvider,
  encryptRepositoryCredential,
} from "@werkli/git";
import * as piDurable from "@werkli/agents/pi-durable";
import { recordCommandRequest } from "@werkli/commands";
import { prepareCommandExecution } from "@werkli/commands/execution";
import { commandBodyDigest } from "@werkli/commands/protocol";
import {
  recordCommandSourceDelivery,
  finishCommandSourceDelivery,
  commandPreparationVerificationDigest,
} from "@werkli/commands/source-preparation";
import { createCommandArtifactStore } from "@werkli/commands/artifact-store";
import {
  commandLimits,
  commandRequestSchema,
  commandJobSchema,
  previewFrames,
  workbenchPreviewSchema,
} from "@werkli/contracts";
import {
  analysisContinuations,
  analysisSessionAttempts,
  analysisSessionFindings,
  analysisSessionSources,
  analysisSessions,
  applicationIndexRuns,
  auditEvents,
  commandExecutions,
  commandPolicyDecisions,
  codeReviewFindings,
  codeReviews,
  contextIndexRuns,
  createDatabase,
  gitForgeConnections,
  indexedContextArtifacts,
  interactiveThreads,
  workbenchQuestionHistory,
  migrateDatabase,
  personalGitAccounts,
  repositoryAccessSources,
  repositoryConnections,
  users,
  workspaceAgentProfiles,
  workspaceMemberships,
  workspaceScheduleRuns,
  workspaces,
} from "@werkli/database";
import { createApp } from "./app.js";
import { workbenchActions } from "./workbench-actions.js";
import * as workbench from "./interactive-workbench.js";
import {
  startWorkbenchAttachmentSweeper,
  sweepAllStalePendingWorkbenchAttachments,
} from "./workbench-attachments.js";
import { withThreadMutation } from "./workbench-thread-lock.js";

const execFileAsync = promisify(execFile);
const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)(
  "Bearer Workbench write, idle threads & command approval",
  { timeout: 15_000 },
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
    let lastModelInput = "";
    let citeSources = false;
    let afterDiscovery: (() => Promise<void>) | undefined;
    const logs: string[] = [];
    let guestWrite = false;
    const guestCalls: { name: string; arguments: object }[] = [];
    const verificationToken = randomUUID();
    let runnerReady = false;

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

    async function ageReservedUpload(
      threadId: string,
      attachmentId: string,
      requestId: string,
    ) {
      const path = join(
        tempRoot,
        "worktrees-root",
        workspaceId,
        "sessions",
        threadId,
        "attachments",
        "reserved",
        `${attachmentId}.meta.json.${engineerId}.${requestId}`,
      );
      const meta = JSON.parse(await readFile(path, "utf8"));
      meta.createdAt = new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString();
      await writeFile(path, JSON.stringify(meta));
    }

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

      tempRoot = await mkdtemp(join(tmpdir(), "werkli-wb-pat-"));
      prevWorktreeRoot = process.env.WERKLI_WORKTREE_ROOT;
      process.env.WERKLI_WORKTREE_ROOT = join(tempRoot, "worktrees-root");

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
        if (req.method === "GET" && req.url?.endsWith("/models")) {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(
            JSON.stringify({
              object: "list",
              data: [{ id: "gpt-4o-mini", object: "model" }],
            }),
          );
          return;
        }
        let body = "";
        req.on("data", (chunk) => {
          body += chunk;
        });
        req.on("end", async () => {
          lastModelInput = body;
          const messages =
            guestCalls.length || citeSources ? JSON.parse(body).messages : [];
          if (
            afterDiscovery &&
            messages.at(-2)?.tool_calls?.[0]?.function.name === "tool_search"
          )
            await afterDiscovery();
          const edit = guestWrite
            ? {
                name: "write",
                arguments: {
                  path: "notes/guest file.txt",
                  content: "shared guest edit\n",
                },
              }
            : messages.at(-1)?.role === "user" ||
                ["write", "tool_search"].includes(
                  messages.at(-2)?.tool_calls?.[0]?.function.name,
                )
              ? guestCalls.shift()
              : undefined;
          guestWrite = false;
          const chunk1 = {
            id: "chatcmpl-test",
            object: "chat.completion.chunk",
            created: Math.floor(Date.now() / 1000),
            model: "gpt-4o-mini",
            choices: [
              {
                index: 0,
                delta: edit
                  ? {
                      role: "assistant",
                      tool_calls: [
                        {
                          index: 0,
                          id: randomUUID(),
                          type: "function",
                          function: {
                            name: edit.name,
                            arguments: JSON.stringify(edit.arguments),
                          },
                        },
                      ],
                    }
                  : {
                      role: "assistant",
                      content: citeSources
                        ? citations(messages)
                        : "Acknowledged.",
                    },
                finish_reason: null,
              },
            ],
          };
          const chunk2 = {
            id: "chatcmpl-test",
            object: "chat.completion.chunk",
            created: Math.floor(Date.now() / 1000),
            model: "gpt-4o-mini",
            choices: [
              {
                index: 0,
                delta: {},
                finish_reason: edit ? "tool_calls" : "stop",
              },
            ],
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
        { workspaceId, userId: ownerId, roles: ["admin"] },
        { workspaceId, userId: engineerId, roles: ["engineer"] },
        { workspaceId, userId: teammateId, roles: ["engineer"] },
        { workspaceId, userId: viewerId, roles: ["viewer"] },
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
        browserRunnerReady: async () => runnerReady,
        runnerVerificationToken: verificationToken,
        ...(process.env.TEST_WORKBENCH_GUEST ||
        process.env.TEST_GUEST_INTEGRATIONS === "1"
          ? {
              commandArtifacts: createCommandArtifactStore({
                WERKLI_ARTIFACT_DIR: join(tempRoot, "artifacts"),
              }),
            }
          : {}),
        rateLimitEnabled: false,
        databaseUrl: url!,
        webOrigin: "http://web.test",
        publicApiUrl: "https://api.test",
        cookieSecure: false,
        repositoryEncryptionKey: encryptionKey,
        repositorySnapshotReader: async ({ revision, url }) => ({
          revision,
          files:
            url === "file:///retained-context" && revision === "a".repeat(40)
              ? [
                  {
                    path: ".agents/skills/receipts/SKILL.md",
                    content: "Use the retained receipts guidance.",
                  },
                ]
              : [],
        }),
        gitForgeProviderFactory: (provider, base, token) => {
          if (provider === "github" && vi.isMockFunction(fetch))
            return createGitForgeProvider(provider, base, token);
          throw new Error("unused");
        },
        logger: {
          stream: {
            write: (line) => {
              logs.push(line);
            },
          },
        },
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
        delete process.env.WERKLI_WORKTREE_ROOT;
      } else {
        process.env.WERKLI_WORKTREE_ROOT = prevWorktreeRoot;
      }
      if (tempRoot) {
        await rm(tempRoot, { recursive: true, force: true });
      }
      await database.pool.end();
    });

    test("starts a thread in its selected application repository and keeps the primary as default", async () => {
      const [primary] = await database.db
        .select()
        .from(repositoryConnections)
        .where(eq(repositoryConnections.id, repoId));
      const checkout = join(tempRoot, "client-seed");
      const origin = join(tempRoot, "forge", "acme", "client.git");
      await execFileAsync("git", ["clone", primary!.url!, checkout]);
      await writeFile(join(checkout, "client.txt"), "client");
      await execFileAsync("git", ["-C", checkout, "add", "client.txt"]);
      await execFileAsync("git", [
        "-C",
        checkout,
        "-c",
        "user.name=Test",
        "-c",
        "user.email=test@example.test",
        "commit",
        "-m",
        "client",
      ]);
      await execFileAsync("git", ["clone", "--bare", checkout, origin]);
      const revision = (
        await execFileAsync("git", ["-C", checkout, "rev-parse", "HEAD"])
      ).stdout.trim();
      const [client] = await database.db
        .insert(repositoryConnections)
        .values({
          workspaceId,
          kind: "application",
          gitForgeConnectionId: primary!.gitForgeConnectionId,
          fullName: "acme/client",
          externalRepositoryId: 2,
          defaultBranch: "main",
          ref: "main",
          url: "https://public-forge.example.test/acme/client.git",
          sourceGeneration: 3,
          currentRevision: revision,
        })
        .returning();
      const start = (repositoryId?: string, expectedRevision?: string) =>
        app.inject({
          method: "POST",
          url: `/api/workspaces/${workspaceId}/workbench/threads`,
          headers: { authorization: `Bearer ${writeToken}` },
          payload: {
            repositoryId,
            expectedRevision,
            branch: "same-branch-in-two-repos",
          },
        });
      const stale = await start(client!.id, baseRevision);
      expect(stale.statusCode, stale.body).toBe(409);
      expect(stale.json().error.code).toBe("application_revision_changed");
      for (const [repositoryId, expectedRevision] of [
        [client!.id, revision],
        [undefined, baseRevision],
      ] as const) {
        const result = await start(repositoryId, expectedRevision);
        expect(result.statusCode, result.body).toBe(201);
        const [row] = await database.db
          .select()
          .from(interactiveThreads)
          .where(eq(interactiveThreads.id, result.json().id));
        expect(row!.baseRevision).toBe(expectedRevision);
        expect(row!.applicationConnectionId).toBe(repositoryId ?? repoId);
        expect(row!.applicationSourceGeneration).toBe(
          repositoryId ? client!.sourceGeneration : primary!.sourceGeneration,
        );
        if (repositoryId)
          expect(row!.applicationRepositoryUrl).toBe(`file://${origin}`);
        expect(existsSync(join(row!.worktreePath, "client.txt"))).toBe(
          Boolean(repositoryId),
        );
        if (repositoryId) {
          await database.db
            .update(interactiveThreads)
            .set({
              pullRequestNumber: 10,
              pullRequestUrl: "https://forge.example.test/acme/client/pulls/10",
            })
            .where(eq(interactiveThreads.id, row!.id));
          await database.db
            .update(repositoryConnections)
            .set({
              sourceGeneration: client!.sourceGeneration + 1,
              externalRepositoryId: 7,
            })
            .where(eq(repositoryConnections.id, repositoryId));
          const remoteRequest = vi.spyOn(globalThis, "fetch");
          const push = await app.inject({
            method: "POST",
            url: `/api/workspaces/${workspaceId}/workbench/threads/${row!.id}/push-pr`,
            headers: { cookie: engineerCookie, origin: "http://web.test" },
            payload: {},
          });
          const requests = remoteRequest.mock.calls.length;
          remoteRequest.mockRestore();
          expect(requests).toBe(0);
          expect(push.statusCode, push.body).toBe(409);
          expect(push.json().error.code).toBe("workbench_repository_changed");
        }
        await workbench.closeInteractiveSession(row!.id);
      }
      expect((await start(randomUUID())).statusCode).toBe(400);
    });

    test.runIf(process.env.TEST_GUEST_INTEGRATIONS === "1")(
      "isolated preview follows the engineer's uncommitted capture and closes when it changes",
      { timeout: 180000 },
      async () => {
        await completeApplicationIndex();
        const { createRunnerApp } = await import(
          new URL("../../runner/dist/app.js", import.meta.url).href
        );
        const token = randomUUID();
        const previewRoot = join(tempRoot, "preview-runner");
        const runner = await createRunnerApp({
          checkoutRoot: previewRoot,
          token,
          logger: false,
        });
        const headers = { cookie: engineerCookie, origin: "http://web.test" };
        const root = `/api/workspaces/${workspaceId}/workbench/threads`;
        const started = await app.inject({
          method: "POST",
          url: root,
          headers,
          payload: {
            branch: `preview-${randomUUID()}`,
            agentProfileId: _botProfileId,
          },
        });
        expect(started.statusCode, started.body).toBe(201);
        const id = started.json().id;
        await workbench.closeInteractiveSession(id);
        const [row] = await database.db
          .select()
          .from(interactiveThreads)
          .where(eq(interactiveThreads.id, id));
        const path = row!.worktreePath;
        const fixture = join(import.meta.dirname, "../../../tests/isolation");
        await copyFile(
          join(fixture, "draft-preview.mjs"),
          join(path, "draft-preview.mjs"),
        );
        const html = await readFile(
          join(fixture, "draft-preview.html"),
          "utf8",
        );
        const edit = (title: string) =>
          writeFile(
            join(path, "draft-preview.html"),
            html
              .replaceAll("Contributor drafts", title)
              .replace(
                "<button>Submit draft</button>",
                `<select aria-label="Visibility"><option>Public</option><option>Private</option></select>
               <button>Submit draft</button>`,
              )
              .replace(
                "if (response.ok) list((await response.json()).name);",
                `
              if (response.ok) {
                list((await response.json()).name);
                const button = document.createElement("button");
                button.textContent = "Edit " + document.querySelector("select").value;
                setTimeout(() => document.body.append(button), 600);
              }
            `,
              )
              .replace(
                "form.hidden = !contributor;",
                `if (contributor !== "Disposable contributor") document.title = "Wrong account";
               form.hidden = ${title === "Before"} || !contributor;`,
              ),
          );
        const address = app.server.listening
          ? `http://127.0.0.1:${app.addresses()[0]!.port}`
          : await app.listen({ host: "127.0.0.1", port: 0 });
        const preview = `${address}${root}/${id}/preview`;
        const db = database.db;
        const [context] = await db
          .insert(repositoryConnections)
          .values({
            workspaceId,
            kind: "context",
            status: "current",
            currentRevision: baseRevision,
          })
          .returning();
        const [run] = await db
          .insert(contextIndexRuns)
          .values({
            workspaceId,
            connectionId: context!.id,
            revision: baseRevision,
            jobId: randomUUID(),
            status: "completed",
            current: true,
          })
          .returning();
        await db.insert(indexedContextArtifacts).values({
          runId: run!.id,
          path: "context/product/stories/submit.md",
          stableId: "submit",
          type: "story",
          status: "approved",
          markdown: "## Acceptance criteria\n- Submit a draft.",
          authoritative: true,
          searchDocument: "",
          capabilities: ["product"],
        });
        const storyChecks = async () => {
          const response = await app.inject({
            url: `/api/workspaces/${workspaceId}/stories/submit/browser-checks`,
            headers: { cookie: viewerCookie },
          });
          expect(response.statusCode, response.body).toBe(200);
          return response.json();
        };
        const setRole = (role: "engineer" | "viewer") =>
          db
            .update(workspaceMemberships)
            .set({ roles: [role] })
            .where(
              and(
                eq(workspaceMemberships.workspaceId, workspaceId),
                eq(workspaceMemberships.userId, engineerId),
              ),
            );
        await db
          .update(workspaces)
          .set({ capabilities: ["core", "product"] })
          .where(eq(workspaces.id, workspaceId));
        vi.stubEnv("RUNNER_URL", await runner.listen({ port: 0 }));
        vi.stubEnv("RUNNER_TOKEN", token);
        const controller = new AbortController();
        try {
          const before = await storyChecks();
          expect(before.criteria).toHaveLength(1);
          expect(before.attempts).toEqual([]);
          expect(
            (
              await fetch(preview, {
                method: "POST",
                headers: { ...headers, cookie: viewerCookie },
              })
            ).status,
          ).toBe(403);
          const captures = new Set<string>();
          const evidence = `${preview}/evidence`;
          const read = (suffix = "") =>
            fetch(evidence + suffix, { headers: { cookie: teammateCookie } });
          const items = [];
          for (const title of ["Before", "Revoked", "After"]) {
            await edit(title);
            const response = await fetch(preview, {
              method: "POST",
              headers,
              signal: AbortSignal.any([
                controller.signal,
                AbortSignal.timeout(75000),
              ]),
            });
            expect(response.status, title).toBe(200);
            const frames = previewFrames(response);
            const frame = workbenchPreviewSchema.parse(
              (await frames.next()).value,
            );
            expect(frame.title).toBe(title);
            if (title === "Before") expect(frame.revision).toBe(baseRevision);
            else expect(frame.revision).not.toBe(baseRevision);
            captures.add(frame.capture);
            const share = (action: string, cookie = engineerCookie) =>
              fetch(evidence, {
                method: "POST",
                headers: {
                  ...headers,
                  cookie,
                  "content-type": "application/json",
                },
                body: JSON.stringify({ id: frame.id, action }),
              });
            expect((await share("screenshot", teammateCookie)).status).toBe(
              410,
            );
            const step = (
              cookie: string,
              action: object = { action: "reload" },
            ) =>
              fetch(preview + "/step", {
                method: "POST",
                headers: {
                  ...headers,
                  cookie,
                  "content-type": "application/json",
                },
                body: JSON.stringify({ id: frame.id, ...action }),
              });
            expect((await step(teammateCookie)).status).toBe(410);
            expect((await step(viewerCookie)).status).toBe(403);
            let current = frame;
            async function advance(action: object) {
              expect((await step(engineerCookie, action)).status).toBe(204);
              const next = workbenchPreviewSchema.parse(
                (await frames.next()).value,
              );
              expect(next).toMatchObject({
                id: frame.id,
                capture: frame.capture,
                revision: frame.revision,
                remaining: current.remaining - 1,
              });
              current = next;
            }
            await advance({ action: "reload" });
            if (title === "Before") {
              expect(current.snapshot).not.toContain('textbox "Draft name"');
              expect((await share("screenshot")).status).toBe(204);
              items.push(current);
            }
            if (title === "After") {
              expect(current.snapshot).toContain('textbox "Draft name"');
              function control(name: string) {
                const ref = current.snapshot
                  .split("\n")
                  .find((line) => line.includes('"' + name + '"'))
                  ?.match(/\[ref=([^\]]+)\]/)?.[1];
                expect(ref, current.snapshot).toBeDefined();
                return { snapshotId: current.snapshotId, ref };
              }
              const original = control("Submit draft");
              await advance({
                action: "type",
                ...control("Draft name"),
                value: "Release",
              });
              await advance({
                action: "select",
                ...control("Visibility"),
                value: "Private",
              });
              expect(current.theme).toBe("light");
              await advance({
                action: "appearance",
                viewport: { width: 390, height: 844 },
                theme: "dark",
              });
              expect(current).toMatchObject({
                viewport: { width: 390, height: 844 },
                theme: "dark",
              });
              expect(
                Buffer.from(current.screenshot, "base64").readUInt32BE(16),
              ).toBe(390);
              expect(current.snapshot).toContain("Release");
              expect(current.snapshot).toContain('option "Private" [selected]');
              await advance({ action: "click", ...original });
              expect(current.error).toBe("stale");
              await advance({ action: "click", ...control("Submit draft") });
              await advance({
                action: "wait",
                role: "button",
                name: "Edit Private",
              });
              expect(current.error).toBeUndefined();
              expect(current.snapshot).toContain('button "Edit Private"');
              expect(current.snapshot.match(/listitem/g)).toHaveLength(1);
              await advance({
                action: "wait",
                role: "button",
                name: "Missing",
              });
              expect(current.error).toBe("timeout");
              expect((await share("start")).status).toBe(204);
              items.push(current);
              await advance({
                action: "appearance",
                viewport: frame.viewport,
                theme: frame.theme,
              });
              expect(current.snapshot).toContain('button "Edit Private"');
              expect((await share("finish")).status).toBe(204);
              expect((await share("start")).status).toBe(204);
              await execFileAsync(
                "git",
                ["commit", "--allow-empty", "-m", "Change revision"],
                { cwd: path },
              );
            } else if (title === "Revoked") {
              await setRole("viewer");
              expect(
                (
                  await step(engineerCookie, {
                    action: "wait",
                    role: "button",
                    name: "Submit draft",
                  })
                ).status,
              ).toBe(403);
            } else {
              expect((await share("start")).status).toBe(204);
              expect((await share("discard")).status).toBe(204);
              expect((await share("finish")).status).toBe(410);
              await edit("After");
              await execFileAsync("git", ["add", "draft-preview.html"], {
                cwd: path,
              });
              await execFileAsync("git", ["commit", "-m", "Fix drafts"], {
                cwd: path,
              });
            }
            expect((await frames.next()).done).toBe(true);
            if (title === "Revoked") await setRole("engineer");
            expect((await share("finish")).status).toBe(410);
            await expect
              .poll(async () => (await step(engineerCookie)).status)
              .toBe(410);
            await expect
              .poll(() => readdir(join(previewRoot, "preview-slot")), {
                timeout: 10000,
              })
              .toEqual([]);
          }
          expect(captures.size).toBe(3);
          expect(items[0]!.screenshot).not.toBe(items[1]!.screenshot);
          const list = await (await read()).json();
          expect(list).toHaveLength(2);
          for (const [index, frame] of items.reverse().entries()) {
            expect(list[index]).toMatchObject({
              kind: index === 0 ? "recording" : "screenshot",
              author: "PAT Engineer",
              capture: frame.capture,
              revision: frame.revision,
              viewport: frame.viewport,
              theme: frame.theme,
            });
            const result = await read("/" + list[index].id);
            expect(result.headers.get("cache-control")).toBe("no-store");
            const playback = await result.json();
            expect(playback[0]).toMatchObject({
              viewport: frame.viewport,
              theme: frame.theme,
              screenshot: frame.screenshot,
              offsetMs: 0,
            });
            expect(playback).toHaveLength(index === 0 ? 2 : 1);
            if (!index) {
              expect(playback[1]).toMatchObject({
                viewport: { width: 1280, height: 720 },
                theme: "light",
              });
              expect(playback[1].offsetMs).toBeGreaterThan(0);
              expect(playback[1].offsetMs).toBeLessThanOrEqual(15000);
            }
          }
          const role = (role: "viewer" | "engineer") =>
            database.db
              .update(workspaceMemberships)
              .set({ roles: [role] })
              .where(
                and(
                  eq(workspaceMemberships.userId, teammateId),
                  eq(workspaceMemberships.workspaceId, workspaceId),
                ),
              );
          await role("viewer");
          try {
            expect((await read()).status).toBe(403);
            for (const item of list)
              expect((await read("/" + item.id)).status).toBe(403);
          } finally {
            await role("engineer");
          }
          await writeFile(
            join(path, "draft-preview.html"),
            `<script>location.replace("http://127.0.0.1:8081/")</script>`,
          );
          expect(
            (
              await fetch(preview, {
                method: "POST",
                headers,
                signal: AbortSignal.timeout(45000),
              })
            ).status,
          ).toBe(503);
          expect(await storyChecks()).toEqual(before);
        } finally {
          controller.abort();
          await setRole("engineer");
          await db
            .update(workspaces)
            .set({ capabilities: ["core"] })
            .where(eq(workspaces.id, workspaceId));
          await db
            .delete(repositoryConnections)
            .where(eq(repositoryConnections.id, context!.id));
          vi.unstubAllEnvs();
          runner.server.closeIdleConnections();
          await runner.close();
        }
      },
    );

    test(
      "a shared handoff excludes ignored content and credentials and refuses a replaced repository",
      { timeout: 30000 },
      async () => {
        const root = `/api/workspaces/${workspaceId}/workbench/threads`;
        const start = async (cookie: string) => {
          const response = await app.inject({
            method: "POST",
            url: root,
            headers: { cookie, origin: "http://web.test" },
            payload: {
              branch: `handoff-${randomUUID()}`,
              agentProfileId: _botProfileId,
            },
          });
          expect(response.statusCode, response.body).toBe(201);
          const [row] = await database.db
            .select()
            .from(interactiveThreads)
            .where(eq(interactiveThreads.id, response.json().id));
          return row!;
        };
        const source = await start(engineerCookie);
        const target = await start(teammateCookie);
        const name = "handoff_worktree_changes";
        const handle = (await workbench.getCachedInteractiveSession(
          target.id,
        ))!;
        const call = async (applyDigest?: string, reverseDigest?: string) => {
          const before = (await handle.snapshot()).items.length;
          guestCalls.push(
            { name: "tool_search", arguments: { query: name } },
            {
              name,
              arguments: {
                sourceThreadId: source.id,
                paths: ["README.md"],
                applyDigest,
                reverseDigest,
              },
            },
          );
          const response = await app.inject({
            method: "POST",
            url: `${root}/${target.id}/messages`,
            headers: { cookie: engineerCookie, origin: "http://web.test" },
            payload: { content: "Review the handoff", requestId: randomUUID() },
          });
          expect(response.statusCode, response.body).toBe(202);
          return vi.waitFor(
            async () => {
              const view = await handle.snapshot();
              expect(view.busy).toBe(false);
              const items = view.items.slice(before);
              const result = items.find(
                (item) => item.kind === "tool_result" && item.toolName === name,
              );
              if (result?.kind !== "tool_result")
                throw new Error(JSON.stringify(items));
              return result;
            },
            { timeout: 5000 },
          );
        };
        try {
          const file = join(source.worktreePath, "README.md");
          const ignore = join(source.worktreePath, ".gitignore");
          await writeFile(file, "ignored-canary\n");
          await writeFile(ignore, "README.md\n");
          expect(await call()).toMatchObject({
            isError: true,
            text: expect.stringContaining("Cannot apply this handoff"),
          });
          await rm(ignore);
          await writeFile(file, "password=secret-canary\n");
          expect(await call()).toMatchObject({
            isError: true,
            text: expect.stringContaining("Cannot apply this handoff"),
          });
          await writeFile(file, "reviewed\n");
          const preview = await call();
          expect(preview.isError, preview.text).toBe(false);
          const { digest } = JSON.parse(preview.text);
          await database.db
            .update(interactiveThreads)
            .set({ baseRevision: "f".repeat(40) })
            .where(eq(interactiveThreads.id, source.id));
          expect((await call(digest)).isError).toBe(true);
          await database.db
            .update(interactiveThreads)
            .set({ baseRevision })
            .where(eq(interactiveThreads.id, source.id));
          await database.db
            .update(repositoryConnections)
            .set({ sourceGeneration: 2 })
            .where(eq(repositoryConnections.id, repoId));
          const stale = await call(digest);
          expect(stale.isError, stale.text).toBe(true);
          expect(
            await readFile(join(target.worktreePath, "README.md"), "utf8"),
          ).toBe("# Acme App\n");
          await database.db
            .update(repositoryConnections)
            .set({ sourceGeneration: 1 })
            .where(eq(repositoryConnections.id, repoId));
          const applied = await call(digest);
          expect(applied.isError, applied.text).toBe(false);
          const { reverseDigest } = JSON.parse(applied.text);
          expect(
            await readFile(join(target.worktreePath, "README.md"), "utf8"),
          ).toBe("reviewed\n");
          const undo = await call(undefined, reverseDigest);
          const undoDigest = JSON.parse(undo.text).digest;
          const undone = await call(undoDigest, reverseDigest);
          expect(undone.isError, undone.text).toBe(false);
          expect(
            await readFile(join(target.worktreePath, "README.md"), "utf8"),
          ).toBe("# Acme App\n");
          await workbench.closeInteractiveSession(target.id);
          const reopened = await app.inject({
            url: `${root}/${target.id}`,
            headers: { cookie: teammateCookie },
          });
          expect(reopened.statusCode, reopened.body).toBe(200);
          expect(reopened.body).toContain("reviewed");
          expect(reopened.body).not.toContain("canary");
          const audits = await database.db
            .select()
            .from(auditEvents)
            .where(eq(auditEvents.requestId, `workbench:${target.id}`))
            .orderBy(auditEvents.id);
          expect(
            audits.filter((event) => event.action === "workbench.handoff"),
          ).toMatchObject([
            {
              actorId: engineerId,
              targetId: target.id,
              metadata: { sourceThreadId: source.id, digest, reverse: false },
            },
            {
              actorId: engineerId,
              targetId: target.id,
              metadata: {
                sourceThreadId: source.id,
                digest: undoDigest,
                reverse: true,
              },
            },
          ]);
          expect(JSON.stringify(audits)).not.toContain("canary");
        } finally {
          guestCalls.length = 0;
          await database.db
            .update(repositoryConnections)
            .set({ sourceGeneration: 1 })
            .where(eq(repositoryConnections.id, repoId));
          await workbench.closeInteractiveSession(source.id);
          await workbench.closeInteractiveSession(target.id);
        }
      },
    );

    async function completeApplicationIndex() {
      await database.db
        .update(repositoryConnections)
        .set({ status: "current" })
        .where(eq(repositoryConnections.id, repoId));
      await database.db
        .update(applicationIndexRuns)
        .set({
          status: "completed",
          current: true,
          coverage: {
            totalFileCount: 1,
            indexedFileCount: 1,
            excludedFileCount: 0,
            exclusionCounts: {
              binary: 0,
              generated: 0,
              oversized: 0,
              ignored: 0,
              policyDenied: 0,
              symlink: 0,
            },
          },
        })
        .where(eq(applicationIndexRuns.id, indexRunId));
    }

    test.runIf(process.env.TEST_WORKBENCH_GUEST)(
      "runs the reviewed guest capture",
      async () => {
        await completeApplicationIndex();
        const request = (executable: string, args: string[]) => ({
          name: "request_command",
          arguments: { executable, arguments: args, workingDirectory: "." },
        });
        guestCalls.push(
          {
            name: "write",
            arguments: { path: "story", content: "approved\n" },
          },
          request("node", [
            "-e",
            `const fs=require("fs");console.log(fs.readFileSync("story","utf8").trim(),JSON.stringify(process.argv.slice(1)));fs.writeFileSync("output","result\\n");fs.chmodSync("README.md",0o755)`,
            "two words",
            "$(id); *",
          ]),
          request("node", ["--version"]),
          request("bash", ["-c", "exit 1"]),
          request("git", ["ls-files"]),
        );
        const address = app.server.listening
          ? `http://127.0.0.1:${app.addresses()[0]!.port}`
          : await app.listen({ host: "127.0.0.1", port: 0 });
        const { stdout } = await execFileAsync(
          "bash",
          [join(import.meta.dirname, "../../../tests/guest/review.sh")],
          {
            timeout: 150000,
            env: {
              ...process.env,
              API: address,
              WORKSPACE: workspaceId,
              PROFILE: _botProfileId,
              AUTHOR: engineerCookie,
              REVIEWER: teammateCookie,
              ACTOR: engineerId,
              REVIEWER_ID: teammateId,
              ROOT: tempRoot,
              RUNNER_VERIFICATION_TOKEN: verificationToken,
            },
          },
        );
        expect(stdout).toContain("Reviewed capture passed");
      },
      160000,
    );

    test.runIf(process.env.TEST_WORKBENCH_GUEST)(
      "publishes the shared guest edit after a collaborator reloads the thread",
      async () => {
        function disableGuestConfiguration() {
          vi.stubEnv("WERKLI_WORKBENCH_GUEST_DIR", undefined);
          vi.stubEnv("WERKLI_WORKBENCH_GUEST_SHA256", undefined);
        }
        const root = `/api/workspaces/${workspaceId}/workbench/threads`;
        const headers = { cookie: engineerCookie, origin: "http://web.test" };
        const branch = `guest-${randomUUID()}`;
        const remoteGit = async (...args: string[]) =>
          (
            await execFileAsync("git", [
              "-C",
              join(tempRoot, "forge/acme/app.git"),
              ...args,
            ])
          ).stdout;
        const started = await app.inject({
          method: "POST",
          url: root,
          headers,
          payload: {
            title: "Guest edit",
            branch,
            agentProfileId: _botProfileId,
          },
        });
        expect(started.statusCode, started.body).toBe(201);
        const id = started.json().id;
        const thread = `${root}/${id}`;
        try {
          const handle = (await workbench.getCachedInteractiveSession(id))!;
          guestWrite = true;
          const submitted = await app.inject({
            method: "POST",
            url: `${thread}/messages`,
            headers,
            payload: {
              content: "Write the shared file",
              requestId: randomUUID(),
            },
          });
          expect(submitted.statusCode, submitted.body).toBeLessThan(300);
          await vi.waitFor(
            async () => {
              const view = await handle.snapshot();
              expect(view.busy).toBe(false);
              expect(JSON.stringify(view.items)).toContain("Acknowledged.");
            },
            { timeout: 5000 },
          );
          await workbench.closeInteractiveSession(id);
          const [row] = await database.db
            .select()
            .from(interactiveThreads)
            .where(eq(interactiveThreads.id, id));
          const largeSize = 9 * 1024 * 1024;
          await writeFile(
            join(row!.worktreePath, "z-large.txt"),
            "x".repeat(largeSize),
          );
          const reload = await app.inject({
            method: "GET",
            url: thread,
            headers: { cookie: teammateCookie },
          });
          expect(reload.statusCode, reload.body).toBe(200);
          expect(reload.body).toContain("+shared guest edit");
          await workbench.closeInteractiveSession(id);
          disableGuestConfiguration();
          const blocked = await app.inject({
            method: "POST",
            url: `${thread}/push-pr`,
            headers,
            payload: { prTitle: "Guest edit", prBody: "Shared file" },
          });
          vi.unstubAllEnvs();
          expect(blocked.statusCode).toBeGreaterThanOrEqual(500);
          expect(await remoteGit("branch", "--list", branch)).toBe("");
          const generate = vi
            .spyOn(piDurable, "generateModelText")
            .mockResolvedValueOnce(
              JSON.stringify({ commitMessage: "Write the shared file" }),
            )
            .mockResolvedValue(
              JSON.stringify({ title: "Guest edit", body: "Shared file" }),
            );
          const forge = vi.spyOn(globalThis, "fetch").mockResolvedValue(
            Response.json({
              number: 49,
              html_url: "https://forge.example/acme/app/pulls/49",
            }),
          );
          try {
            const push = await app.inject({
              method: "POST",
              url: `${thread}/push-pr`,
              headers,
              payload: {},
            });
            expect(push.statusCode, push.body).toBe(200);
            expect(generate.mock.calls.at(-1)?.[0].prompt).toContain(
              "Diff truncated",
            );
            expect(
              (
                await remoteGit("cat-file", "-s", `${branch}:z-large.txt`)
              ).trim(),
            ).toBe(String(largeSize));
            expect(
              await remoteGit("show", `${branch}:notes/guest file.txt`),
            ).toBe("shared guest edit\n");
          } finally {
            generate.mockRestore();
            forge.mockRestore();
          }
          disableGuestConfiguration();
          const skills = await app.inject({
            method: "GET",
            url: `${thread}/skills`,
            headers,
          });
          expect(skills.statusCode).toBeGreaterThanOrEqual(500);
        } finally {
          vi.unstubAllEnvs();
          await workbench.closeInteractiveSession(id);
        }
      },
      120000,
    );

    test("GitHub App review requires personal access at each write and reconciles a lost reply", async () => {
      const branch = `pilot-${randomUUID()}`;
      const started = await app.inject({
        method: "POST",
        url: `/api/workspaces/${workspaceId}/workbench/threads`,
        headers: { cookie: engineerCookie, origin: "http://web.test" },
        payload: { title: "Pilot", branch, agentProfileId: _botProfileId },
      });
      expect(started.statusCode, started.body).toBe(201);
      const threadId = started.json().id;
      const db = database.db;
      const [old] = await db
        .select()
        .from(gitForgeConnections)
        .where(eq(gitForgeConnections.workspaceId, workspaceId));
      const [original] = await db
        .select()
        .from(repositoryConnections)
        .where(eq(repositoryConnections.id, repoId));
      const host = {
        provider: "github" as const,
        baseUrl: "https://github.com",
      };
      const url = `${host.baseUrl}/acme/app.git`;
      await db
        .update(gitForgeConnections)
        .set(host)
        .where(eq(gitForgeConnections.id, old!.id));
      await db
        .update(repositoryConnections)
        .set({ url })
        .where(eq(repositoryConnections.id, repoId));
      const [thread] = await db
        .update(interactiveThreads)
        .set({ applicationRepositoryUrl: url })
        .where(eq(interactiveThreads.id, threadId))
        .returning();
      await db
        .insert(repositoryAccessSources)
        .values({ ...host, workspaceId, url, externalRepositoryId: 1 });
      const keyPath = join(tempRoot, "pilot.pem");
      await writeFile(
        keyPath,
        generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({
          format: "pem",
          type: "pkcs8",
        }),
      );
      vi.stubEnv(
        "WERKLI_GITHUB_APP",
        JSON.stringify({
          workspaceId,
          repositoryId: 1,
          appId: 7,
          installationId: 11,
          keyPath,
        }),
      );
      const remote = {
        id: 1,
        full_name: "acme/app",
        clone_url: url,
        default_branch: "main",
      };
      let writable = true;
      let body = "";
      let requests = 0;
      let writeTokens = 0;
      const permissions = { contents: "write", pull_requests: "write" };
      const send = vi
        .spyOn(globalThis, "fetch")
        .mockImplementation(async (input, init) => {
          const path = new URL(String(input)).pathname;
          const auth = new Headers(init?.headers).get("authorization");
          if (path === "/user")
            return Response.json({ id: 42, login: "person" });
          if (path === "/user/repos")
            return Response.json([
              {
                ...remote,
                permissions: {
                  pull: true,
                  push: auth === "Bearer individual" && writable,
                  admin: false,
                },
              },
            ]);
          if (path.endsWith("/installation"))
            return Response.json({
              app_id: 7,
              id: 11,
              suspended_at: null,
              permissions,
            });
          if (path.endsWith("/access_tokens")) {
            if (JSON.parse(String(init?.body)).permissions.contents === "write")
              writeTokens++;
            return Response.json({
              token: "installation",
              permissions: JSON.parse(String(init?.body)).permissions,
              repositories: [remote],
            });
          }
          if (path.endsWith("/branches/main"))
            return Response.json({
              name: "main",
              protected: true,
              commit: { sha: baseRevision },
            });
          if (path.endsWith("/pulls")) {
            if (init?.method === "POST" && auth === "Bearer individual") {
              requests++;
              body = JSON.parse(String(init.body)).body;
              throw new Error("Lost response");
            }
            if (auth !== "Bearer installation" || init?.method === "POST")
              throw new Error("Unexpected pull request credentials");
            return Response.json([
              {
                id: 9,
                number: 8,
                html_url: "https://github.com/acme/app/pull/8",
                body,
                state: "open",
                head: { ref: branch, sha: head, repo: remote },
                base: { ref: "main", sha: baseRevision, repo: remote },
                updated_at: new Date().toISOString(),
              },
            ]);
          }
          throw new Error("Unexpected request");
        });
      const localPush = workbench.commitAndPushWorktree;
      const git = (...args: string[]) =>
        execFileAsync("git", ["-C", thread!.worktreePath, ...args]).then(
          (result) => result.stdout.trim(),
        );
      const readHead = () =>
        git("ls-remote", original!.url!, `refs/heads/${branch}`);
      let head = "";
      const push = vi
        .spyOn(workbench, "commitAndPushWorktree")
        .mockImplementation(async (input) => {
          expect(input).toMatchObject({
            token: "installation",
            username: "x-access-token",
            branch,
            expectedBranchHead: "",
            author: { email: "werkli@werkli.invalid" },
          });
          const result = await localPush({
            ...input,
            repositoryUrl: original!.url!,
          });
          if (result.committed) writable = false;
          head = result.headSha;
          return result;
        });
      try {
        const description = {
          commitMessage: "Change",
          prTitle: "Change",
          prBody: "Review",
        };
        await writeFile(
          join(thread!.worktreePath, "review.txt"),
          "Review this change\n",
        );
        const post = (
          path: string,
          applyDigest?: string,
          cookie = engineerCookie,
        ) =>
          app.inject({
            method: "POST",
            url: `/api/workspaces/${workspaceId}/workbench/threads/${threadId}/push-pr${path}`,
            headers: { cookie, origin: "http://web.test" },
            payload: { ...description, applyDigest },
          });
        expect((await post("/preview")).statusCode).toBe(404);
        expect(await readHead()).toBe("");
        await db.insert(personalGitAccounts).values({
          ...host,
          workspaceId,
          userId: engineerId,
          accountId: 42,
          credentialEncrypted: encryptRepositoryCredential(
            { token: "individual" },
            encryptionKey,
          ),
        });
        const preview = await post("/preview");
        expect(preview.statusCode, preview.body).toBe(200);
        expect(preview.json()).toMatchObject({
          installation: {
            permissions,
            protected: true,
            fullName: "acme/app",
            revision: baseRevision,
            head: branch,
          },
        });
        const digest = preview.json().digest;
        expect((await post("", digest, teammateCookie)).statusCode).toBe(404);
        expect((await post("", "b".repeat(64))).statusCode).toBe(409);
        expect(writeTokens).toBe(0);
        expect(await readHead()).toBe("");
        const revoked = await post("", digest);
        expect(revoked.statusCode, revoked.body).toBe(404);
        expect(head).toMatch(/^[a-f0-9]{40}$/);
        expect(await readHead()).toBe(`${head}\trefs/heads/${branch}`);
        expect(await git("show", "-s", "--format=%ae", head)).toBe(
          "werkli@werkli.invalid",
        );
        expect(requests).toBe(0);
        writable = true;
        const retry = (await post("/preview")).json().digest;
        expect((await post("", retry)).statusCode).toBe(502);
        expect(requests).toBe(1);
        expect(body).toContain("Review\n\n---");
        expect(body).toContain("Created by Werkli.");
        const issued = writeTokens;
        expect((await post("", digest)).statusCode).toBe(409);
        const recovered = await post("", retry);
        expect(recovered.json()).toMatchObject({ pullRequestNumber: 8 });
        expect(writeTokens).toBe(issued);
        expect(push).toHaveBeenCalledTimes(2);
        expect(await readHead()).toBe(`${head}\trefs/heads/${branch}`);
        expect(requests).toBe(1);
      } finally {
        push.mockRestore();
        send.mockRestore();
        vi.unstubAllEnvs();
        await db
          .delete(personalGitAccounts)
          .where(eq(personalGitAccounts.workspaceId, workspaceId));
        await db
          .delete(repositoryAccessSources)
          .where(eq(repositoryAccessSources.workspaceId, workspaceId));
        await db
          .update(repositoryConnections)
          .set({ url: original!.url })
          .where(eq(repositoryConnections.id, repoId));
        await db
          .update(gitForgeConnections)
          .set({ provider: old!.provider, baseUrl: old!.baseUrl })
          .where(eq(gitForgeConnections.id, old!.id));
      }
    });

    test("writes a new pull request using the workspace prompt, conversation and branch changes", async () => {
      const root = `/api/workspaces/${workspaceId}`;
      const headers = { cookie: engineerCookie, origin: "http://web.test" };
      const instructions =
        "Use a Why section followed by a Verification section.";
      const savedPrompt = await app.inject({
        method: "PUT",
        url: `${root}/prompts/pull_request_description`,
        headers: { ...headers, cookie: _ownerCookie },
        payload: { content: instructions },
      });
      expect(savedPrompt.statusCode, savedPrompt.body).toBe(200);

      const branch = `write-pr-${randomUUID()}`;
      const started = await app.inject({
        method: "POST",
        url: `${root}/workbench/threads`,
        headers,
        payload: {
          title: "Receipt history",
          branch,
          agentProfileId: _botProfileId,
        },
      });
      expect(started.statusCode, started.body).toBe(201);
      const threadId = started.json().id as string;
      const [thread] = await database.db
        .select()
        .from(interactiveThreads)
        .where(eq(interactiveThreads.id, threadId));
      const handle = (await workbench.getCachedInteractiveSession(threadId))!;
      await handle.submit("Receipts must remain available after reload.");
      await vi.waitFor(async () => {
        const { items, busy } = await handle.snapshot();
        expect(busy).toBe(false);
        expect(JSON.stringify(items)).toContain("Acknowledged.");
      });
      const git = (...args: string[]) =>
        execFileAsync("git", ["-C", thread!.worktreePath, ...args]);
      await writeFile(
        join(thread!.worktreePath, "receipt.txt"),
        "Persist receipts\n",
      );
      await git("add", "receipt.txt");
      await git("commit", "-m", "Persist receipts");
      await writeFile(
        join(thread!.worktreePath, "reload.txt"),
        "Restore on reload\n",
      );

      const title = "Keep receipts available after reload";
      const body = "## Why\n\nKeep receipt history when the page reloads.";
      let remoteBody = "";
      let changeRepository = false;
      const generate = vi
        .spyOn(piDurable, "generateModelText")
        .mockResolvedValueOnce(
          JSON.stringify({ commitMessage: "Restore receipts on reload" }),
        )
        .mockResolvedValueOnce("Invalid response")
        .mockResolvedValue(JSON.stringify({ title, body }));
      const forge = vi
        .spyOn(globalThis, "fetch")
        .mockImplementation(async (url, init) => {
          if (init?.method === "GET") {
            expect(String(url)).toContain("/repos/acme/app/pulls?state=all");
            if (changeRepository)
              await database.db
                .update(repositoryConnections)
                .set({ sourceGeneration: 2 })
                .where(eq(repositoryConnections.id, repoId));
            return Response.json([
              {
                id: 17,
                number: 8,
                html_url: "https://forge.example/acme/app/pulls/8",
                body: remoteBody,
                head: {
                  ref: branch,
                  sha: (await git("rev-parse", "HEAD")).stdout.trim(),
                },
                base: { ref: "main", sha: thread!.baseRevision },
                state: "open",
                merged: false,
                merge_commit_sha: null,
                updated_at: new Date().toISOString(),
              },
            ]);
          }
          expect(String(url)).toMatch(/\/repos\/acme\/app\/pulls$/);
          expect(init?.method).toBe("POST");
          expect(JSON.parse(String(init?.body))).toMatchObject({
            title,
            body: expect.stringContaining(body),
            head: branch,
            base: "main",
          });
          remoteBody = JSON.parse(String(init?.body)).body;
          throw new Error("Lost response");
        });
      const push = (cookie = engineerCookie) =>
        app.inject({
          method: "POST",
          url: `${root}/workbench/threads/${threadId}/push-pr`,
          headers: { ...headers, cookie },
          payload: {},
        });
      try {
        const failed = await push();
        expect(failed.statusCode, failed.body).toBe(502);
        expect(failed.json().error.code).toBe("pull_request_generation_failed");
        expect(forge).not.toHaveBeenCalled();
        expect(
          (
            await git(
              "ls-remote",
              thread!.applicationRepositoryUrl!,
              `refs/heads/${branch}`,
            )
          ).stdout,
        ).toBe("");

        forge.mockRejectedValueOnce(
          new TypeError("fetch failed", {
            cause: Object.assign(new Error("connect ECONNREFUSED"), {
              code: "ECONNREFUSED",
            }),
          }),
        );
        const refused = await push();
        expect(refused.statusCode, refused.body).toBe(502);
        const lost = await push();
        expect(lost.statusCode, lost.body).toBe(502);
        expect(remoteBody).toContain("<!-- werkli-operation:");
        const other = await push(teammateCookie);
        expect(other.statusCode, other.body).toBe(409);
        expect(other.json().error.code).toBe("pull_request_unconfirmed");
        const marked = remoteBody;
        remoteBody = body;
        const unmatched = await push();
        expect(unmatched.statusCode, unmatched.body).toBe(409);
        remoteBody = marked;
        changeRepository = true;
        try {
          const changed = await push();
          expect(changed.statusCode, changed.body).toBe(409);
          expect(changed.json().error.code).toBe("repository_changed");
        } finally {
          changeRepository = false;
          await database.db
            .update(repositoryConnections)
            .set({ sourceGeneration: 1 })
            .where(eq(repositoryConnections.id, repoId));
        }
        await writeFile(
          join(thread!.worktreePath, "later.txt"),
          "not reviewed",
        );
        const pushed = await push();
        expect(pushed.statusCode, pushed.body).toBe(200);
        expect(pushed.json()).toMatchObject({
          pullRequestNumber: 8,
          committed: false,
        });
        expect(forge.mock.calls.map(([, init]) => init?.method)).toEqual([
          "POST",
          "POST",
          "GET",
          "GET",
          "GET",
        ]);
        expect((await git("status", "--short")).stdout).toContain(
          "?? later.txt",
        );
        const modelRequest = generate.mock.calls.at(-1)?.[0];
        expect(modelRequest?.model).toBe("gpt-4o-mini");
        expect(modelRequest?.prompt).toContain(instructions);
        expect(modelRequest?.prompt).toContain(
          "Receipts must remain available after reload.",
        );
        expect(modelRequest?.prompt).toContain("Acknowledged.");
        expect(modelRequest?.prompt).toContain("+Persist receipts");
        expect(modelRequest?.prompt).toContain("+Restore on reload");
        expect(
          (
            await git(
              "ls-remote",
              thread!.applicationRepositoryUrl!,
              `refs/heads/${branch}`,
            )
          ).stdout,
        ).toContain(pushed.json().headSha);
      } finally {
        forge.mockRestore();
        generate.mockRestore();
        await workbench.closeInteractiveSession(threadId);
      }
    });

    test("writes a fresh commit message for each fix pushed from the same Workbench thread", async () => {
      const root = `/api/workspaces/${workspaceId}/workbench/threads`;
      const headers = { cookie: engineerCookie, origin: "http://web.test" };
      const branch = `review-fixes-${randomUUID()}`;
      const started = await app.inject({
        method: "POST",
        url: root,
        headers,
        payload: {
          title: "Keep receipts",
          branch,
          agentProfileId: _botProfileId,
        },
      });
      expect(started.statusCode, started.body).toBe(201);
      const threadId = started.json().id as string;
      const [thread] = await database.db
        .select()
        .from(interactiveThreads)
        .where(eq(interactiveThreads.id, threadId));
      const worktreePath = thread!.worktreePath;
      const localGit = async (...args: string[]) =>
        (
          await execFileAsync("git", ["-C", worktreePath, ...args])
        ).stdout.trim();
      const remoteGit = async (...args: string[]) =>
        (
          await execFileAsync("git", [
            "-C",
            join(tempRoot, "forge/acme/app.git"),
            ...args,
          ])
        ).stdout.trim();
      const push = () =>
        app.inject({
          method: "POST",
          url: `${root}/${threadId}/push-pr`,
          headers,
          payload: {},
        });
      const firstMessage = "Preserve the receipt when the page reloads";
      const secondMessage = "Prevent duplicate receipts when a request retries";
      const convention =
        "Use an imperative subject that names the user impact.";
      const answer = "A retry must leave exactly one receipt in the ledger.";
      let commitDraft = JSON.stringify({ commitMessage: firstMessage });
      let duringCommitDraft: (() => Promise<void>) | undefined;
      const draft = vi
        .spyOn(piDurable, "generateModelText")
        .mockImplementation(async ({ prompt }) => {
          if (prompt.includes('"commitMessage"')) {
            await duringCommitDraft?.();
            return commitDraft;
          }
          return JSON.stringify({
            title: "Keep receipts",
            body: "Retain receipt history.",
          });
        });
      const request = globalThis.fetch;
      const forge = vi
        .spyOn(globalThis, "fetch")
        .mockImplementation(async (input, init) => {
          if (!String(input).includes("/api/v1/repos/acme/app/pulls"))
            return request(input, init);
          return Response.json({
            number: 31,
            title: "Keep receipts",
            html_url: "https://forge.example/acme/app/pulls/31",
            state: "open",
            head: { ref: branch, sha: await remoteGit("rev-parse", branch) },
            base: { ref: "main", sha: thread!.baseRevision },
          });
        });
      try {
        await writeFile(
          join(worktreePath, ".commit-format"),
          `${convention}\n`,
        );
        await localGit("add", ".commit-format");
        await localGit("commit", "-m", "Record commit conventions");
        await localGit(
          "config",
          "--local",
          "commit.template",
          ".commit-format",
        );
        await localGit("update-index", "--assume-unchanged", "README.md");
        await writeFile(join(worktreePath, "README.md"), "Local notes\n");
        await writeFile(join(worktreePath, "reload.txt"), "restore receipt\n");
        const first = await push();
        expect(first.statusCode, first.body).toBe(200);
        expect(await remoteGit("log", "-1", "--format=%B", branch)).toBe(
          firstMessage,
        );
        expect(draft.mock.calls[0]?.[0].prompt).toContain(convention);

        guestCalls.push({
          name: "question",
          arguments: {
            questions: [
              {
                id: "receipt-retry",
                header: "Receipt retries",
                question: "What should happen when a receipt request retries?",
                options: [
                  { label: answer },
                  { label: "Create a new receipt." },
                ],
              },
            ],
          },
        });
        const promptResponse = await app.inject({
          method: "POST",
          url: `${root}/${threadId}/messages`,
          headers,
          payload: {
            content: "Check what should happen when a request retries.",
            requestId: randomUUID(),
          },
        });
        expect(promptResponse.statusCode, promptResponse.body).toBe(202);
        const handle = (await workbench.getCachedInteractiveSession(threadId))!;
        const question = await vi.waitFor(async () => {
          const [pending] = (await handle.snapshot()).pendingQuestions;
          expect(pending).toBeDefined();
          return pending!;
        });
        const answered = await app.inject({
          method: "POST",
          url: `${root}/${threadId}/questions/${question.taskId}/respond`,
          headers,
          payload: {
            kind: "answered",
            answers: [{ id: "receipt-retry", values: [answer] }],
          },
        });
        expect(answered.statusCode, answered.body).toBe(200);
        await vi.waitFor(async () =>
          expect((await handle.snapshot()).busy).toBe(false),
        );

        await writeFile(
          join(worktreePath, "retry.txt"),
          "deduplicate receipt\n",
        );
        commitDraft = "Invalid response";
        const failed = await push();
        expect(failed.statusCode, failed.body).toBe(502);
        expect(failed.json().error.code).toBe(
          "commit_message_generation_failed",
        );
        expect(await localGit("status", "--short")).toBe("?? retry.txt");
        expect(await localGit("rev-parse", "HEAD")).toBe(first.json().headSha);
        expect(await remoteGit("rev-parse", branch)).toBe(first.json().headSha);

        commitDraft = JSON.stringify({ commitMessage: secondMessage });
        duringCommitDraft = () =>
          writeFile(
            join(worktreePath, "retry.txt"),
            "changed during drafting\n",
          );
        const stale = await push();
        expect(stale.statusCode, stale.body).toBe(409);
        expect(stale.json().error).toMatchObject({
          code: "commit_changed",
          message:
            "The working copy changed while Werkli prepared the commit. Try pushing again.",
        });
        expect(await localGit("status", "--short")).toBe("?? retry.txt");
        expect(await remoteGit("rev-parse", branch)).toBe(first.json().headSha);
        const staleBlob = await localGit("hash-object", "retry.txt");
        await expect(localGit("cat-file", "-e", staleBlob)).rejects.toThrow();

        duringCommitDraft = undefined;
        await writeFile(
          join(worktreePath, "retry.txt"),
          "deduplicate receipt\n",
        );
        const second = await push();
        expect(second.statusCode, second.body).toBe(200);
        const prompt = draft.mock.lastCall?.[0].prompt;
        expect(prompt).toContain("+deduplicate receipt");
        expect(prompt).not.toContain("+restore receipt");
        expect(prompt).toContain(answer);
        expect(await remoteGit("log", "-2", "--format=%s", branch)).toBe(
          `${secondMessage}\n${firstMessage}`,
        );
        expect(await localGit("ls-files", "-v", "README.md")).toBe(
          "h README.md",
        );
        expect(await remoteGit("show", `${branch}:README.md`)).toBe(
          "# Acme App",
        );

        await writeFile(join(worktreePath, "reload.txt"), "Staged edit\n");
        await localGit("add", "reload.txt");
        await writeFile(join(worktreePath, "reload.txt"), "restore receipt\n");
        draft.mockClear();
        const unchanged = await push();
        expect(unchanged.statusCode, unchanged.body).toBe(200);
        expect(unchanged.json()).toMatchObject({
          committed: false,
          headSha: second.json().headSha,
        });
        expect(draft).not.toHaveBeenCalled();
        expect(await localGit("status", "--short")).toBe("MM reload.txt");
      } finally {
        forge.mockRestore();
        draft.mockRestore();
        await localGit(
          "config",
          "--local",
          "--unset-all",
          "commit.template",
        ).catch(() => "");
        await workbench.closeInteractiveSession(threadId);
      }
    });

    test("reconciles host merges by repository when another participant opens the thread", async () => {
      const [primary] = await database.db
        .select()
        .from(repositoryConnections)
        .where(eq(repositoryConnections.id, repoId));
      const origin = join(tempRoot, "forge", "acme", "mobile.git");
      await execFileAsync("git", ["clone", "--bare", primary!.url!, origin]);
      const [mobile] = await database.db
        .insert(repositoryConnections)
        .values({
          workspaceId,
          kind: "application",
          gitForgeConnectionId: primary!.gitForgeConnectionId,
          fullName: "acme/mobile",
          externalRepositoryId: 31,
          defaultBranch: "main",
          ref: "main",
          url: `file://${origin}`,
          currentRevision: baseRevision,
        })
        .returning();
      const threads = `/api/workspaces/${workspaceId}/workbench/threads`;
      const open = async (id: string) => {
        const result = await app.inject({
          url: `${threads}/${id}`,
          headers: { cookie: teammateCookie },
        });
        expect(result.statusCode, result.body).toBe(200);
        return result.json().thread;
      };
      const start = async (repositoryId: string, name: string) => {
        const result = await app.inject({
          method: "POST",
          url: threads,
          headers: { authorization: `Bearer ${writeToken}` },
          payload: { repositoryId, agentProfileId: _botProfileId },
        });
        expect(result.statusCode, result.body).toBe(201);
        const [row] = await database.db
          .update(interactiveThreads)
          .set({
            pullRequestNumber: 7,
            pullRequestUrl: `https://forge.example/acme/${name}/pulls/7`,
            storyPath: "context/product/stories/checkout.md",
            storyRevision: baseRevision,
          })
          .where(eq(interactiveThreads.id, result.json().id))
          .returning();
        await writeFile(join(row!.worktreePath, "unpushed.txt"), name);
        await workbench.closeInteractiveSession(row!.id);
        return row!;
      };
      const appThread = await start(repoId, "app");
      const mobileThread = await start(mobile!.id, "mobile");
      let mobileMerged = false;
      const remote = vi
        .spyOn(globalThis, "fetch")
        .mockImplementation(async (input) => {
          const path = String(input);
          const name = path.split("/").at(-3);
          expect(path).toMatch(/\/repos\/acme\/(app|mobile)\/pulls\/7$/);
          const merged = name === "app" || mobileMerged;
          return Response.json({
            number: 7,
            title: "Checkout",
            html_url: `https://forge.example/acme/${name}/pulls/7`,
            state: "closed",
            merged,
            merge_commit_sha: merged
              ? (name === "app" ? "a" : "b").repeat(40)
              : null,
          });
        });
      try {
        const hostResponse = remote.getMockImplementation()!;
        remote.mockImplementationOnce(async (...args) => {
          await database.db
            .update(interactiveThreads)
            .set({ title: "Mobile checkout" })
            .where(eq(interactiveThreads.id, mobileThread.id));
          return hostResponse(...args);
        });
        expect(await open(mobileThread.id)).toMatchObject({
          title: "Mobile checkout",
          status: "active",
          pullRequestClosed: true,
          mergeRevision: null,
        });
        remote.mockRejectedValueOnce(new Error("Forge unavailable"));
        expect(await open(mobileThread.id)).toMatchObject({
          status: "active",
          pullRequestClosed: true,
        });
        for (const [thread, revision] of [
          [appThread, "a"],
          [mobileThread, "b"],
        ] as const) {
          const push = await app.inject({
            method: "POST",
            url: `${threads}/${thread.id}/push-pr`,
            headers: { cookie: engineerCookie, origin: "http://web.test" },
            payload: {},
          });
          expect(push.statusCode, push.body).toBe(409);
          expect(push.json().error.code).toBe("pull_request_closed");
          mobileMerged = thread === mobileThread;
          remote.mockImplementationOnce(async (...args) => {
            const response = await hostResponse(...args);
            return Response.json({
              ...(await response.json()),
              merge_commit_sha: "unavailable",
            });
          });
          expect(await open(thread.id)).toMatchObject({
            status: "merged",
            mergeRevision: null,
          });
          let start!: () => void;
          let fail!: (error: Error) => void;
          const started = new Promise<void>((resolve) => {
            start = resolve;
          });
          const outage = new Promise<Response>((_, reject) => {
            fail = reject;
          });
          remote.mockImplementationOnce(() => {
            start();
            return outage;
          });
          const delayed = open(thread.id);
          await started;
          const [merged, concurrent] = await Promise.all([
            open(thread.id),
            open(thread.id),
          ]);
          fail(new Error("Forge unavailable"));
          expect(await delayed).toMatchObject({
            status: "merged",
            mergeRevision: merged.mergeRevision,
            updatedAt: merged.updatedAt,
          });
          expect(merged).toMatchObject({
            status: "merged",
            mergeRevision: revision.repeat(40),
            pullRequestClosed: false,
          });
          expect(concurrent.updatedAt).toBe(merged.updatedAt);
          expect(await open(thread.id)).toMatchObject({
            updatedAt: merged.updatedAt,
            mergeRevision: merged.mergeRevision,
          });
          expect(
            await readFile(join(thread.worktreePath, "unpushed.txt"), "utf8"),
          ).toBe(thread === appThread ? "app" : "mobile");
          const [saved] = await database.db
            .select()
            .from(interactiveThreads)
            .where(eq(interactiveThreads.id, thread.id));
          expect(saved).toMatchObject({
            status: "merged",
            mergeRevision: merged.mergeRevision,
            deliveredStoryFingerprint: null,
            storyRevision: baseRevision,
          });
        }
      } finally {
        remote.mockRestore();
      }
    });

    async function delegation() {
      const base = `/api/workspaces/${workspaceId}`;
      const root = `${base}/workbench/threads`;
      const headers = { cookie: engineerCookie, origin: "http://web.test" };
      const started = await app.inject({
        method: "POST",
        url: root,
        headers,
        payload: { agentProfileId: _botProfileId },
      });
      const parent = started.json().id;
      const title = `Check ${randomUUID()}`;
      const send = async (
        id: string,
        name: string,
        args: object,
        cookie = engineerCookie,
      ) => {
        const handle = (await workbench.getCachedInteractiveSession(id))!;
        const before = (await handle.snapshot()).items.length;
        guestCalls.push({ name, arguments: args });
        const sent = await app.inject({
          method: "POST",
          url: `${root}/${id}/messages`,
          headers: { ...headers, cookie },
          payload: {
            content: "Inspect this workspace",
            requestId: randomUUID(),
          },
        });
        expect(sent.statusCode, sent.body).toBe(202);
        return vi.waitFor(
          async () => {
            const view = await handle.snapshot();
            expect(view.busy).toBe(false);
            const result = view.items
              .slice(before)
              .find(
                (item) => item.kind === "tool_result" && item.toolName === name,
              );
            if (result?.kind !== "tool_result")
              throw new Error(`Missing ${name} result`);
            return result;
          },
          { timeout: 5000 },
        );
      };
      return { base, root, headers, parent, title, send };
    }

    test("a child without a result schema returns its text answer", async () => {
      const { parent, send } = await delegation();
      let id: string | undefined;
      try {
        await send(parent, "tool_search", { query: "start_workbench_thread" });
        const started = await send(parent, "start_workbench_thread", {
          prompt: "Check files",
          agentProfileId: secondBotProfileId,
        });
        expect(started.isError, started.text).toBe(false);
        id = JSON.parse(started.text).id;
        const child = (await workbench.getCachedInteractiveSession(id!))!;
        await vi.waitFor(
          async () => {
            const view = await child.snapshot();
            expect(view.busy).toBe(false);
            expect(view.items).toContainEqual(
              expect.objectContaining({
                kind: "assistant",
                text: "Acknowledged.",
              }),
            );
          },
          { timeout: 5000 },
        );
        await send(parent, "tool_search", {
          query: "wait_for_workbench_thread",
        });
        const waited = await send(parent, "wait_for_workbench_thread", {
          threadId: id,
        });
        expect(JSON.parse(waited.text)).toMatchObject({
          lastAssistantMessage: "Acknowledged.",
          timedOut: false,
        });
        expect(JSON.parse(waited.text)).not.toHaveProperty("result");
      } finally {
        guestCalls.length = 0;
        if (id) await workbench.closeInteractiveSession(id);
        await workbench.closeInteractiveSession(parent);
      }
    }, 15000);

    test.each(["child", "Run"])(
      "%s requires a valid structured result",
      async (kind) => {
        const { base, headers, parent, title, send } = await delegation();
        const scheduleId = randomUUID();
        let id: string | undefined;
        try {
          const name =
            kind === "child" ? "start_workbench_thread" : "run_schedule_now";
          if (kind === "Run") {
            await completeApplicationIndex();
            await send(parent, "tool_search", { query: "create_schedule" });
            const created = await send(parent, "create_schedule", {
              requestId: scheduleId,
              name: title,
              prompt: "Check files",
              triggerKind: "recurring",
              cronExpression: "0 9 * * 1",
              timezone: "UTC",
              agentProfileId: secondBotProfileId,
            });
            expect(created.isError, created.text).toBe(false);
          }
          await send(parent, "tool_search", { query: name });
          const launch = (resultSchema: object) =>
            send(parent, name, {
              ...(kind === "child"
                ? { title, prompt: "", agentProfileId: secondBotProfileId }
                : { scheduleId }),
              resultSchema,
            });
          for (const invalid of [
            {
              type: "object",
              properties: { field: { $ref: "https://example.org/schema" } },
            },
            { type: "object", properties: {}, anyOf: [] },
            {
              type: "object",
              properties: {
                field: { type: "string", enum: ["x".repeat(9000)] },
              },
            },
          ]) {
            expect((await launch(invalid)).isError).toBe(true);
          }
          const started = await launch({
            type: "object",
            properties: {
              count: { type: "integer" },
              note: { type: "string" },
            },
            required: ["count"],
            additionalProperties: false,
          });
          expect(started.isError, started.text).toBe(false);
          const data = JSON.parse(started.text);
          id = kind === "child" ? data.id : data.threadId;
          expect(id).toBeTruthy();
          const threadId = id!;
          const runStatus = async () =>
            (
              await app.inject({
                url: `${base}/schedules/${scheduleId}`,
                headers,
              })
            ).json().runs[0].status;
          if (kind === "Run") {
            await vi.waitFor(async () =>
              expect(await runStatus()).toBe("waiting_for_attention"),
            );
            guestWrite = true;
          }
          const submit = "submit_workbench_result";
          const detail = async () =>
            (
              await app.inject({
                url: `${base}/workbench/threads/${parent}`,
                headers,
              })
            ).json();
          expect((await detail()).tasks).toEqual(
            expect.arrayContaining([
              expect.objectContaining({
                kind,
                threadNumber: expect.any(Number),
                state: "Waiting for input",
                owner: expect.any(String),
                updatedAt: expect.any(String),
              }),
            ]),
          );
          await send(threadId, "tool_search", { query: submit });
          const oversized = await send(threadId, submit, {
            result: { count: 1, note: "x".repeat(8200) },
          });
          expect(oversized.isError).toBe(true);
          expect(oversized.text).toContain("8192");
          const rejected = await send(threadId, submit, {
            result: { count: "two" },
          });
          expect(rejected.isError).toBe(true);
          expect(rejected.text).toContain("count");
          if (kind === "Run")
            expect(await runStatus()).toBe("waiting_for_attention");
          const wait = "wait_for_workbench_thread";
          await send(parent, "tool_search", { query: wait });
          const pending = await send(parent, wait, {
            threadId,
            timeoutMs: 1000,
          });
          expect(pending.isError, pending.text).toBe(false);
          expect(JSON.parse(pending.text)).toMatchObject({ timedOut: true });
          const reply = (await detail()).view.items.findLast(
            (item: { kind: string }) => item.kind === "assistant",
          ).text;
          expect(reply).toMatch(/^Unresolved work:/);
          expect(reply).toContain(`${kind} (Waiting for input)`);
          const race = await send(threadId, "codemode", {
            code: `return await Promise.allSettled([2,3].map(count => tools.submit_workbench_result({result:{count}})))`,
          });
          expect(race.isError, race.text).toBe(false);
          expect(race.text).toContain("already accepted");
          if (kind === "Run")
            await vi.waitFor(async () =>
              expect(await runStatus()).toBe("completed"),
            );
          await workbench.closeInteractiveSession(threadId);
          expect((await detail()).tasks).toContainEqual(
            expect.objectContaining({ kind, state: "Completed" }),
          );
          await send(parent, "tool_search", { query: "get_workbench_result" });
          const read = await send(parent, "get_workbench_result", { threadId });
          expect(read.isError, read.text).toBe(false);
          const outcome = JSON.parse(read.text);
          expect([2, 3]).toContain(outcome.result.count);
          const waited = await send(parent, wait, { threadId });
          expect(JSON.parse(waited.text)).toMatchObject(outcome);
          await send(threadId, "tool_search", { query: submit });
          const retry = await send(threadId, submit, outcome);
          expect(JSON.parse(retry.text)).toEqual(outcome);
          const conflict = await send(threadId, submit, {
            result: { count: 4 },
          });
          expect(conflict.isError).toBe(true);
          expect(conflict.text).toContain("already accepted");
        } finally {
          guestCalls.length = 0;
          if (id) await workbench.closeInteractiveSession(id);
          await workbench.closeInteractiveSession(parent);
        }
      },
      30000,
    );

    test("a structured parent must report outstanding delegated work before submission", async () => {
      const { parent, send } = await delegation();
      const ids = [parent];
      try {
        const start = "start_workbench_thread";
        const submit = "submit_workbench_result";
        for (const caller of [0, 1]) {
          await send(ids[caller]!, "tool_search", { query: start });
          const child = await send(ids[caller]!, start, {
            prompt: "",
            agentProfileId: secondBotProfileId,
            resultSchema: { type: "object", properties: {} },
          });
          expect(child.isError, child.text).toBe(false);
          ids.push(JSON.parse(child.text).id);
        }
        await send(ids[1]!, "tool_search", { query: submit });
        const rejected = await send(ids[1]!, submit, { result: {} });
        expect(rejected.isError).toBe(true);
        expect(rejected.text).toContain(
          "Unresolved work: child (Waiting for input).",
        );
        const accepted = await send(ids[1]!, submit, {
          result: {},
          unresolvedWork: "Unresolved work: child (Waiting for input).",
        });
        expect(accepted.isError, accepted.text).toBe(false);
        await send(parent, "tool_search", { query: "get_workbench_result" });
        const result = await send(parent, "get_workbench_result", {
          threadId: ids[1],
        });
        expect(result.isError, result.text).toBe(false);
        expect(JSON.parse(result.text)).toMatchObject({
          result: {},
          unresolvedWork: "Unresolved work: child (Waiting for input).",
        });
      } finally {
        guestCalls.length = 0;
        for (const id of ids.reverse())
          await workbench.closeInteractiveSession(id);
      }
    }, 30000);

    test.each(["child", "Run"])(
      "%s calls recheck the initiating thread even when another participant sends a message",
      async (kind) => {
        const { base, root, headers, parent, title, send } = await delegation();
        let id: string | undefined;
        const requestId = randomUUID();
        try {
          await send(parent, "tool_search", {
            query:
              kind === "child" ? "start_workbench_thread" : "create_schedule",
          });
          if (kind === "child") {
            const result = await send(parent, "start_workbench_thread", {
              title,
              prompt: "",
              agentProfileId: secondBotProfileId,
            });
            expect(result.isError, result.text).toBe(false);
            const threads = await app.inject({ url: root, headers });
            id = threads
              .json()
              .find((item: { title: string }) => item.title === title)?.id;
          } else {
            const result = await send(parent, "create_schedule", {
              requestId,
              name: title,
              prompt: "Check the repository",
              triggerKind: "recurring",
              cronExpression: "0 9 * * 1",
              timezone: "UTC",
              agentProfileId: secondBotProfileId,
            });
            expect(result.isError, result.text).toBe(false);
            await completeApplicationIndex();
            guestWrite = true;
            const run = await app.inject({
              method: "POST",
              url: `${base}/schedules/${requestId}/run-now`,
              headers,
            });
            expect(run.statusCode, run.body).toBe(201);
            id = run.json().threadId;
          }
          expect(id).toBeTruthy();
          const handle = (await workbench.getCachedInteractiveSession(id!))!;
          await vi.waitFor(async () =>
            expect((await handle.snapshot()).busy).toBe(false),
          );
          const name = "workspace_overview";
          await send(id!, "tool_search", { query: name }, teammateCookie);
          expect((await send(id!, name, {}, teammateCookie)).isError).toBe(
            false,
          );
          await setThreadRestrictions(parent, [name]);
          expect((await send(id!, name, {}, teammateCookie)).isError).toBe(
            true,
          );
          await setThreadRestrictions(parent, []);
          await send(id!, "tool_search", { query: name }, teammateCookie);
          expect((await send(id!, name, {}, teammateCookie)).isError).toBe(
            false,
          );
          const setRole = (role: "viewer" | "engineer") =>
            database.db
              .update(workspaceMemberships)
              .set({ roles: [role] })
              .where(
                and(
                  eq(workspaceMemberships.userId, engineerId),
                  eq(workspaceMemberships.workspaceId, workspaceId),
                ),
              );
          await setRole("viewer");
          try {
            expect((await send(id!, name, {}, teammateCookie)).isError).toBe(
              true,
            );
            if (kind === "Run") {
              const denied = await app.inject({
                method: "POST",
                url: `${base}/schedules/${requestId}/run-now`,
                headers: { ...headers, cookie: teammateCookie },
              });
              expect(denied.statusCode, denied.body).toBe(403);
            }
          } finally {
            await setRole("engineer");
          }
        } finally {
          guestCalls.length = 0;
          if (id) await workbench.closeInteractiveSession(id);
          await workbench.closeInteractiveSession(parent);
        }
      },
      20000,
    );

    function setThreadRestrictions(id: string, disabledTools: string[]) {
      return database.db
        .update(interactiveThreads)
        .set({ disabledTools })
        .where(eq(interactiveThreads.id, id));
    }

    function setProfileRestrictions(id: string, disabledTools: string[]) {
      return database.db
        .update(workspaceAgentProfiles)
        .set({ disabledTools })
        .where(eq(workspaceAgentProfiles.id, id));
    }

    test("a shared skill restriction covers discovery, explicit mentions and cached skill calls", async () => {
      const base = `/api/workspaces/${workspaceId}`;
      const headers = { cookie: engineerCookie, origin: "http://web.test" };
      const created = await app.inject({
        method: "POST",
        url: `${base}/skills`,
        headers: { ...headers, cookie: _ownerCookie },
        payload: {
          name: "Invoice review",
          instructions: "Check the original invoice number.",
          useCases: ["review"],
        },
      });
      expect(created.statusCode, created.body).toBe(201);
      const started = await app.inject({
        method: "POST",
        url: `${base}/workbench/threads`,
        headers,
        payload: { agentProfileId: secondBotProfileId },
      });
      const { id } = started.json();
      const path = `${base}/workbench/threads/${id}`;
      const handle = (await workbench.getCachedInteractiveSession(id))!;
      const skills = async () =>
        (await app.inject({ url: `${path}/skills`, headers })).json();
      const restriction = ["skill:invoice-review"];
      const skill = expect.objectContaining({ id: "invoice-review" });
      try {
        expect(await skills()).toContainEqual(skill);
        await setThreadRestrictions(id, restriction);
        expect(await skills()).not.toContainEqual(skill);
        await setProfileRestrictions(secondBotProfileId, restriction);
        await setThreadRestrictions(id, []);
        expect(await skills()).not.toContainEqual(skill);
        guestCalls.push({
          name: "skill",
          arguments: { name: "Invoice review" },
        });
        const sent = await app.inject({
          method: "POST",
          url: `${path}/messages`,
          headers,
          payload: { content: "Use $invoice-review", requestId: randomUUID() },
        });
        expect(sent.statusCode, sent.body).toBe(202);
        await vi.waitFor(async () => {
          const view = await handle.snapshot();
          expect(view.busy).toBe(false);
          expect(view.items).toContainEqual(
            expect.objectContaining({
              kind: "tool_result",
              toolName: "skill",
              isError: true,
            }),
          );
        });
        expect(lastModelInput).not.toContain(
          "Check the original invoice number.",
        );
        await setProfileRestrictions(secondBotProfileId, []);
        expect(await skills()).toContainEqual(skill);
      } finally {
        guestCalls.length = 0;
        await setProfileRestrictions(secondBotProfileId, []);
        await workbench.closeInteractiveSession(id);
        await app.inject({
          method: "DELETE",
          url: `${base}/skills/${created.json().id}?expectedContentHash=${created.json().contentHash}`,
          headers: { ...headers, cookie: _ownerCookie },
        });
      }
    });

    test("Workbench tool inventories are read-only and context imports are unavailable", async () => {
      const root = `/api/workspaces/${workspaceId}/workbench/threads`;
      const headers = { cookie: engineerCookie, origin: "http://web.test" };
      const start = async () => {
        const response = await app.inject({
          method: "POST",
          url: root,
          headers,
          payload: { agentProfileId: _botProfileId },
        });
        expect(response.statusCode, response.body).toBe(201);
        return `${root}/${response.json().id}`;
      };
      const thread = await start();
      const url = `${thread}/tools`;
      const [other] = await database.db
        .insert(workspaces)
        .values({
          name: "Isolated",
          slug: `isolated-${randomUUID()}`,
          capabilities: ["core"],
        })
        .returning();
      try {
        await database.db.insert(workspaceMemberships).values({
          workspaceId: other!.id,
          userId: engineerId,
          roles: ["admin"],
        });
        for (const endpoint of ["tools", "skills"]) {
          const denied = await app.inject({
            url: `${thread.replace(workspaceId, other!.id)}/${endpoint}`,
            headers,
          });
          expect(denied.statusCode).toBe(404);
          expect(denied.body).not.toContain(_botProfileId);
        }
      } finally {
        await database.db
          .delete(workspaces)
          .where(eq(workspaces.id, other!.id));
      }
      const read = async (target = thread) => {
        const response = await app.inject({
          url: `${target}/tools`,
          headers: { authorization: `Bearer ${writeToken}` },
        });
        expect(response.statusCode, response.body).toBe(200);
        return response.json();
      };
      const name = "workspace_overview";
      const inherited = {
        name,
        source: "Werkli",
        reason: null,
        disabled: false,
      };
      expect((await read()).tools).toContainEqual(
        expect.objectContaining(inherited),
      );
      expect((await read()).tools).toContainEqual(
        expect.objectContaining({
          name: "list_penpot_designs",
          reason: "Design disabled",
        }),
      );
      expect(await read()).toMatchObject({
        canEdit: false,
        profile: { canEdit: false },
      });
      const sourceThreadId = (await start()).split("/").at(-1);
      for (const actor of [
        headers,
        { ...headers, cookie: _ownerCookie },
        { authorization: `Bearer ${writeToken}` },
      ]) {
        for (const profileId of [undefined, _botProfileId]) {
          const change = await app.inject({
            method: "PATCH",
            url,
            headers: actor,
            payload: { name, version: 0, disabled: true, profileId },
          });
          expect(change.statusCode).toBe(404);
        }
        const importContext = await app.inject({
          method: "POST",
          url: `${thread}/imports`,
          headers: actor,
          payload: { sourceThreadId, messages: [] },
        });
        expect(importContext.statusCode).toBe(404);
      }
      expect((await read()).tools).toContainEqual(
        expect.objectContaining(inherited),
      );
    });

    function threadCall(id: string) {
      const root = `/api/workspaces/${workspaceId}/workbench/threads`;
      const headers = { cookie: engineerCookie, origin: "http://web.test" };
      return async (
        tool: string,
        args: Record<string, unknown>,
        token?: string,
      ) => {
        const previous = (await workbench.getCachedInteractiveSession(id))!;
        const before = new Set(
          (await previous.snapshot()).items.map((item) => item.id),
        );
        guestCalls.push({ name: tool, arguments: args });
        const response = await app.inject({
          method: "POST",
          url: `${root}/${id}/messages`,
          headers: token ? { authorization: `Bearer ${token}` } : headers,
          payload: {
            content: "Inspect the workspace",
            requestId: randomUUID(),
          },
        });
        expect(response.statusCode, response.body).toBe(202);
        const handle = (await workbench.getCachedInteractiveSession(id))!;
        return vi.waitFor(
          async () => {
            const view = await handle.snapshot();
            expect(view.busy).toBe(false);
            const result = view.items.find(
              (item) =>
                !before.has(item.id) &&
                item.kind === "tool_result" &&
                item.toolName === tool,
            );
            if (result?.kind !== "tool_result")
              throw new Error(`Missing ${tool} result`);
            return result;
          },
          { timeout: 5000 },
        );
      };
    }

    test(
      "a discovered tool disappears from search and fails in direct and composed web and ACP calls",
      { timeout: 30000 },
      async () => {
        const root = `/api/workspaces/${workspaceId}/workbench/threads`;
        const headers = { cookie: engineerCookie, origin: "http://web.test" };
        const started = await app.inject({
          method: "POST",
          url: root,
          headers,
          payload: { agentProfileId: _botProfileId },
        });
        const { id } = started.json();
        const name = "workspace_overview";
        const call = threadCall(id);
        try {
          expect((await call("tool_search", { query: name })).text).toContain(
            name,
          );
          const declaration = expect.objectContaining({
            function: expect.objectContaining({ name }),
          });
          expect(JSON.parse(lastModelInput).tools).toContainEqual(declaration);
          expect((await call(name, {})).isError).toBe(false);
          await setThreadRestrictions(id, [name]);
          for (const token of [undefined, writeToken]) {
            expect((await call(name, {}, token)).isError).toBe(true);
            expect(JSON.parse(lastModelInput).tools).not.toContainEqual(
              declaration,
            );
            expect(
              (
                await call(
                  "codemode",
                  { code: "return await tools.workspace_overview({})" },
                  token,
                )
              ).isError,
            ).toBe(true);
            expect(
              (await call("tool_search", { query: name }, token)).text,
            ).not.toContain(name);
          }
          await setThreadRestrictions(id, []);
          expect((await call(name, {}, writeToken)).isError).toBe(false);
          await setProfileRestrictions(_botProfileId, [name]);
          try {
            await setThreadRestrictions(id, [name]);
            await setThreadRestrictions(id, []);
            expect((await call(name, {}, writeToken)).isError).toBe(true);
          } finally {
            await setProfileRestrictions(_botProfileId, []);
          }
        } finally {
          guestCalls.length = 0;
          await workbench.closeInteractiveSession(id);
        }
      },
    );

    test.each([
      "disable",
      "rotate",
      "test",
      "revoke after citation",
      "code intelligence",
    ])(
      "approved reads respect connection changes: %s",
      { timeout: 30000 },
      async (action) => {
        logs.length = 0;
        const base = `/api/workspaces/${workspaceId}`;
        const headers = { cookie: _ownerCookie, origin: "http://web.test" };
        const endpoint = "https://1.1.1.1/private-docs";
        const created = await app.inject({
          method: "POST",
          url: `${base}/remote-connections`,
          headers,
          payload: { endpoint, credential: "dedicated-reader" },
        });
        expect(created.statusCode, created.body).toBe(201);
        const connection = created.json().id;
        const change = (version: number, action: string, extra = {}) =>
          app.inject({
            method: "PATCH",
            url: `${base}/remote-connections/${connection}`,
            headers,
            payload: { version, action, ...extra },
          });
        const original = globalThis.fetch;
        const code = action === "code intelligence";
        const pin = { repositoryId: repoId, revision: baseRevision };
        let indexed = pin;
        const identity = {
          repositoryId: { type: "string" },
          revision: { type: "string" },
        };
        const location = {
          path: { type: "string" },
          line: { type: "integer" },
          column: { type: "integer" },
        };
        const tool = code
          ? {
              name: "code_intelligence",
              inputSchema: {
                type: "object",
                properties: {
                  ...identity,
                  kind: { type: "string" },
                  ...location,
                },
                required: ["repositoryId", "revision", "kind", "path"],
                additionalProperties: false,
              },
              outputSchema: {
                type: "object",
                properties: {
                  ...identity,
                  results: {
                    type: "array",
                    items: {
                      type: "object",
                      properties: {
                        ...location,
                        message: { type: "string" },
                      },
                    },
                  },
                },
                required: ["repositoryId", "revision", "results"],
              },
            }
          : {
              name: "docs",
              inputSchema: {
                type: "object",
                properties: { query: { type: "string" } },
                required: ["query"],
                additionalProperties: false,
              },
              outputSchema: {
                type: "object",
                properties: { title: { type: "string" } },
                required: ["title"],
              },
            };
        const requests: Request[] = [];
        const exchanges: string[] = [];
        let revoke = false;
        let changed = false;
        let revokedStatus = 0;
        let aborted = false;
        let invalidOutput = false;
        const spy = vi
          .spyOn(globalThis, "fetch")
          .mockImplementation(async (target, init) => {
            if (String(target) !== endpoint) {
              if (!String(target).startsWith("https:"))
                return original(target, init);
              exchanges.push("unexpected HTTPS request");
              return new Response(null, { status: 403 });
            }
            const request = new Request(target, init);
            const { id, method, params } = await request.clone().json();
            exchanges.push(method);
            if (method === "tools/call") {
              requests.push(request);
              if (revoke) {
                changed = true;
                revokedStatus = (
                  await change(
                    4,
                    action,
                    action === "rotate"
                      ? { credential: "replacement-reader" }
                      : {},
                  )
                ).statusCode;
                await new Promise<void>((resolve) => {
                  if (request.signal.aborted) return resolve();
                  request.signal.addEventListener("abort", () => resolve(), {
                    once: true,
                  });
                  setTimeout(resolve, 1200);
                });
                aborted = request.signal.aborted;
              }
              return Response.json({
                jsonrpc: "2.0",
                id,
                result: {
                  content: [],
                  structuredContent: code
                    ? {
                        ...indexed,
                        results:
                          params.arguments.kind === "diagnostics"
                            ? [
                                {
                                  path: "src/main.ts",
                                  line: 2,
                                  column: 5,
                                  message: "Unknown symbol",
                                },
                              ]
                            : [{ path: "src/lib.ts", line: 4, column: 3 }],
                      }
                    : invalidOutput
                      ? { title: 123, private: "invalid remote data" }
                      : { title: "Remote release" },
                },
              });
            }
            if (changed && method === "tools/list")
              return Response.json({
                jsonrpc: "2.0",
                id,
                result: {
                  tools: [{ ...tool, outputSchema: { type: "object" } }],
                },
              });
            if (method === "notifications/initialized")
              return new Response(null, { status: 202 });
            return Response.json({
              jsonrpc: "2.0",
              id,
              result:
                method === "initialize"
                  ? {
                      protocolVersion: "2025-06-18",
                      capabilities: { tools: {} },
                    }
                  : { tools: [tool] },
            });
          });
        try {
          const checked = await change(1, "test");
          const reviewed = await change(2, "review", {
            access: "read-only",
            confirmReadOnly: true,
            operations: [checked.json().operations[0].identity],
          });
          expect(reviewed.statusCode, reviewed.body).toBe(200);
          const grants = {
            repositoryIds: [repoId],
            profileIds: [_botProfileId],
          };
          expect(
            (
              await change(3, "enable", {
                ...grants,
                repositoryIds: [randomUUID()],
              })
            ).statusCode,
          ).toBe(400);
          expect(
            (
              await change(3, "enable", {
                ...grants,
                profileIds: [engineerPersonalProfileId],
              })
            ).statusCode,
          ).toBe(400);
          const enabled = await change(3, "enable", grants);
          expect(enabled.statusCode, enabled.body).toBe(200);
          expect(enabled.json()).toMatchObject({
            status: "enabled",
            ...grants,
          });
          expect((await change(3, "disable")).statusCode).toBe(409);
          const root = `${base}/workbench/threads`;
          const participant = {
            cookie: engineerCookie,
            origin: headers.origin,
          };
          if (action === "disable") {
            const address = app.server.listening
              ? `http://127.0.0.1:${app.addresses()[0]!.port}`
              : await app.listen({ host: "127.0.0.1", port: 0 });
            const stream = await fetch(`${address}${base}/events`, {
              headers: participant,
              signal: AbortSignal.timeout(5000),
            });
            const reader = stream
              .body!.pipeThrough(new TextDecoderStream())
              .getReader();
            try {
              let events = "";
              const updates = () =>
                events
                  .split("\n\n")
                  .slice(0, -1)
                  .filter((event) =>
                    event.includes("event: workspace.remote_catalog_changed"),
                  )
                  .map(
                    (event) => JSON.parse(event.split("data: ")[1]!).payload,
                  );
              while (
                !updates().some(
                  (update) =>
                    update.connectionId === connection && update.version === 4,
                )
              ) {
                const chunk = await reader.read();
                if (chunk.done) break;
                events += chunk.value;
              }
              expect(updates()).toContainEqual({
                connectionId: connection,
                version: 4,
              });
              expect(events).not.toMatch(/private-docs|dedicated-reader/);
            } finally {
              await reader.cancel();
            }
            const other = await app.inject({
              method: "POST",
              url: root,
              headers: participant,
              payload: { agentProfileId: secondBotProfileId },
            });
            const otherId = other.json().id;
            try {
              const inventory = await app.inject({
                url: `${root}/${otherId}/tools`,
                headers: participant,
              });
              expect(inventory.statusCode).toBe(200);
              expect(inventory.body).not.toContain("https://1.1.1.1");
            } finally {
              await workbench.closeInteractiveSession(otherId);
            }
          }
          const started = await app.inject({
            method: "POST",
            url: root,
            headers: participant,
            payload: { agentProfileId: _botProfileId },
          });
          const { id } = started.json();
          try {
            const inventory = async () =>
              (
                await app.inject({
                  url: `${root}/${id}/tools`,
                  headers: participant,
                })
              )
                .json()
                .tools.filter((entry: { name: string }) =>
                  entry.name.startsWith("remote_"),
                );
            const tools = await inventory();
            expect(tools).toHaveLength(1);
            const name = tools[0].name;
            if (code) {
              const query = {
                kind: "definition",
                path: "src/main.ts",
                line: 2,
                column: 5,
              };
              const requestCode = (args: Record<string, string | number>) =>
                disclosureRequest(
                  id,
                  name,
                  args,
                  "https://1.1.1.1",
                  () => requests.length,
                  engineerCookie,
                  pin,
                );
              const ask = requestCode(query);
              expect(await ask("deny")).toContain("declined");
              expect(requests).toHaveLength(0);
              expect(JSON.parse(await ask("allow"))).toMatchObject({
                ...pin,
                status: "received",
                query: "definition",
                evidence: {
                  results: [{ path: "src/lib.ts", line: 4, column: 3 }],
                },
              });
              expect((await requests[0]!.json()).params).toEqual({
                name: "code_intelligence",
                arguments: { ...query, ...pin },
              });
              const references = requestCode({ ...query, kind: "references" });
              indexed = { ...pin, revision: "a".repeat(40) };
              const stale = JSON.parse(await references("allow"));
              expect(stale).toMatchObject({
                ...pin,
                status: "stale",
                query: "references",
                fallback: "search_code",
              });
              expect(JSON.stringify(stale)).not.toContain("src/lib.ts");
              indexed = { ...pin, repositoryId: randomUUID() };
              const diagnostics = requestCode({
                kind: "diagnostics",
                path: query.path,
              });
              const unavailable = JSON.parse(await diagnostics("allow"));
              expect(unavailable).toMatchObject({
                ...pin,
                status: "unavailable",
                query: "diagnostics",
                fallback: "search_code",
              });
              expect(JSON.stringify(unavailable)).not.toContain(
                "Unknown symbol",
              );
              const call = threadCall(id);
              await call("tool_search", { query: "search_code" });
              expect(
                JSON.parse((await call("search_code", { query: "lib" })).text),
              ).toMatchObject({ kind: "file_path_fallback", ...pin });
              indexed = pin;
              expect(JSON.parse(await references("allow"))).toMatchObject({
                ...pin,
                query: "references",
                status: "received",
              });
              expect(JSON.parse(await diagnostics("allow"))).toMatchObject({
                ...pin,
                query: "diagnostics",
                status: "received",
                evidence: { results: [{ message: "Unknown symbol" }] },
              });
              expect((await change(4, "disable")).statusCode).toBe(200);
              await verifyDenied(id, name, {
                kind: "diagnostics",
                path: query.path,
              });
              expect(requests).toHaveLength(5);
              tool.outputSchema.properties = { title: { type: "string" } };
              tool.outputSchema.required = ["title"];
              const incompatible = await change(5, "test");
              await change(6, "review", {
                access: "read-only",
                confirmReadOnly: true,
                operations: [incompatible.json().operations[0].identity],
              });
              expect((await change(7, "enable", grants)).statusCode).toBe(400);
              return;
            }
            const args = { query: "version 5" };
            const invoke = disclosureRequest(
              id,
              name,
              args,
              "https://1.1.1.1",
              () => requests.length,
            );
            if (action === "revoke after citation") {
              const remote = JSON.parse(await invoke("allow"));
              expect(remote.evidence.title).toBe("Remote release");
              expect((await requests[0]!.json()).params).toEqual({
                name: "docs",
                arguments: args,
              });
              await verifyCitedAnswer(id, remote.retrievedAt);
              expect(requests).toHaveLength(1);
              await verifyIsolation(id, name, args);
              const parent = threadCall(id);
              await parent("tool_search", { query: "start_workbench_thread" });
              const title = `Release ${randomUUID()}`;
              const child = await parent("start_workbench_thread", {
                title,
                prompt: "",
                agentProfileId: _botProfileId,
              });
              expect(child.isError, child.text).toBe(false);
              const threads = await app.inject({
                url: root,
                headers: participant,
              });
              const childId = threads
                .json()
                .find((t: { title: string }) => t.title === title).id;
              try {
                for (const [thread, token] of [
                  [id, writeToken],
                  [childId, undefined],
                ] as const) {
                  const found = await threadCall(thread)(
                    "tool_search",
                    { query: name },
                    token,
                  );
                  expect(found.isError).toBe(false);
                  if (thread === childId) expect(found.text).toContain(name);
                  expect(
                    JSON.parse(lastModelInput).tools,
                    token ? "ACP" : "child",
                  ).toContainEqual(
                    expect.objectContaining({
                      function: expect.objectContaining({ name }),
                    }),
                  );
                }
                expect(exchanges).toEqual([
                  "initialize",
                  "notifications/initialized",
                  "tools/list",
                  "initialize",
                  "notifications/initialized",
                  "tools/list",
                  "tools/call",
                ]);
                let discovered = "";
                afterDiscovery = async () => {
                  afterDiscovery = undefined;
                  discovered =
                    JSON.parse(lastModelInput).messages.at(-1).content;
                  revokedStatus = (await change(4, "disable")).statusCode;
                };
                await scheduledRead(name, args, "https://1.1.1.1");
                expect(discovered).toContain(name);
                expect(revokedStatus).toBe(200);
                const runMessages = JSON.parse(lastModelInput).messages;
                expect(runMessages.at(-2).tool_calls[0].function.name).toBe(
                  name,
                );
                expect(runMessages.at(-1).content).toMatch(
                  /unavailable|not found|denied|not allowed|unknown tool/i,
                );
                expect(JSON.parse(lastModelInput).tools).not.toContainEqual(
                  expect.objectContaining({
                    function: expect.objectContaining({ name }),
                  }),
                );
                expect(await inventory()).toEqual([]);
                await verifyDenied(id, name, args);
                await verifyDenied(childId, name, args);
                expect(exchanges).toHaveLength(7);
                expect(requests).toHaveLength(1);
                expect(logs.join("")).not.toMatch(
                  /Remote release|version 5|private-docs|dedicated-reader|Beta planned|citation-key|Version 5 shipped/,
                );
              } finally {
                afterDiscovery = undefined;
                await workbench.closeInteractiveSession(childId);
              }
              return;
            }
            expect(await invoke("deny")).toContain("declined");
            expect(await invoke("allow")).toContain("Remote release");
            expect(await invoke("allow", true)).toContain("untrusted");
            expect(requests).toHaveLength(2);
            for (const request of requests) {
              expect((await request.json()).params).toEqual({
                name: "docs",
                arguments: args,
              });
              expect(request.headers.get("authorization")).toBe(
                "Bearer dedicated-reader",
              );
              expect(request.headers.has("cookie")).toBe(false);
              expect(request.redirect).toBe("error");
            }
            if (action === "rotate") {
              await scheduledRead(name, args, "https://1.1.1.1");
              expect(requests).toHaveLength(3);
            }
            if (action === "test") {
              invalidOutput = true;
              const rejected = await invoke("allow");
              expect(rejected).toContain("unavailable");
              expect(rejected).not.toContain("invalid remote data");
              invalidOutput = false;
            }
            revoke = true;
            expect(await invoke("allow", true)).not.toContain("Remote release");
            expect(revokedStatus).toBe(200);
            expect(aborted).toBe(true);
            expect(await inventory()).toHaveLength(0);
            const afterRevocation = exchanges.length;
            expect((await threadCall(id)(name, args)).isError).toBe(true);
            expect(exchanges).toHaveLength(afterRevocation);
            if (action === "disable") {
              revoke = false;
              changed = false;
              expect((await change(5, "enable", grants)).statusCode).toBe(200);
              expect((await inventory())[0]?.name).toBe(name);
              expect(await invoke("allow")).toContain("Remote release");
              expect(await invoke("allow")).toContain("Remote release");
              expect(await invoke("allow")).toContain("rate_limited");
              expect(requests).toHaveLength(5);
              expect((await change(6, "disable")).statusCode).toBe(200);
              tool.inputSchema.required = ["notDeclared"];
              const invalid = await change(7, "test");
              expect(invalid.json().status).toBe("changed");
              expect(
                (
                  await change(8, "review", {
                    access: "read-only",
                    confirmReadOnly: true,
                    operations: [checked.json().operations[0].identity],
                  })
                ).statusCode,
              ).toBe(200);
              expect((await change(9, "enable", grants)).statusCode).toBe(400);
            }
            const audits = await database.db
              .select()
              .from(auditEvents)
              .where(eq(auditEvents.targetId, id));
            expect(audits).toContainEqual(
              expect.objectContaining({
                actorId: engineerId,
                workspaceId,
                action: "workbench.remote_read",
                outcome: "revoked",
                metadata: expect.objectContaining({
                  version: 4,
                  operation: `mcp:${connection}:docs`,
                  approvedBy: teammateId,
                  durationMs: expect.any(Number),
                }),
              }),
            );
            expect(JSON.stringify(audits)).not.toMatch(
              /Remote release|version 5|private-docs|dedicated-reader/,
            );
            expect(logs.join("")).toContain("/remote-connections");
            expect(logs.join("")).not.toMatch(
              /Remote release|version 5|private-docs|dedicated-reader|invalid remote data/,
            );
          } finally {
            guestCalls.length = 0;
            await workbench.closeInteractiveSession(id);
          }
        } finally {
          spy.mockRestore();
        }
      },
    );

    async function verifyIsolation(
      id: string,
      name: string,
      args: Record<string, string>,
    ) {
      const base = `/api/workspaces/${workspaceId}`;
      const headers = { cookie: _ownerCookie, origin: "http://web.test" };
      const outside = async (tool?: string) =>
        (
          await app.inject({
            method: "POST",
            url: `${base}/mcp`,
            headers,
            payload: {
              jsonrpc: "2.0",
              id: 1,
              method: tool ? "tools/call" : "tools/list",
              params: tool ? { name: tool, arguments: args } : {},
            },
          })
        ).json();
      const catalog = (await outside()).result.tools;
      expect(catalog).toContainEqual(
        expect.objectContaining({ name: "list_workbench_threads" }),
      );
      for (const tool of [name, "web_fetch", "web_search"]) {
        expect(catalog).not.toContainEqual(
          expect.objectContaining({ name: tool }),
        );
        expect((await outside(tool)).error.message).toContain("Unknown tool");
      }
      const [other] = await database.db
        .insert(workspaces)
        .values({
          name: "Separate",
          slug: `separate-${randomUUID()}`,
          capabilities: ["core"],
        })
        .returning();
      try {
        await database.db.insert(workspaceMemberships).values({
          workspaceId: other!.id,
          userId: ownerId,
          roles: ["admin"],
        });
        const path = `/api/workspaces/${other!.id}`;
        expect(
          (
            await app.inject({ url: `${path}/remote-connections`, headers })
          ).json(),
        ).toEqual([]);
        for (const suffix of ["", "/tools"]) {
          const response = await app.inject({
            url: `${path}/workbench/threads/${id}${suffix}`,
            headers,
          });
          expect(response.statusCode).toBe(404);
          expect(response.body).not.toMatch(
            /Remote release|Beta planned|1\.1\.1\.1/,
          );
        }
      } finally {
        await database.db
          .delete(workspaces)
          .where(eq(workspaces.id, other!.id));
      }
      await setProfileRestrictions(_botProfileId, [name]);
      try {
        await verifyDenied(id, name, args);
      } finally {
        await setProfileRestrictions(_botProfileId, []);
      }
      const archive = (archivedAt: Date | null) =>
        database.db
          .update(workspaces)
          .set({ archivedAt })
          .where(eq(workspaces.id, workspaceId));
      await archive(new Date());
      try {
        const response = await app.inject({
          method: "POST",
          url: `${base}/workbench/threads/${id}/messages`,
          headers: { authorization: `Bearer ${writeToken}` },
          payload: { content: "Look up the release", requestId: randomUUID() },
        });
        expect(response.statusCode).toBe(403);
        expect(response.json().error.code).toBe("workspace_archived");
      } finally {
        await archive(null);
      }
    }

    function citations(messages: { role: string; content: string }[]) {
      const lines: string[] = [];
      for (const message of messages) {
        if (message.role !== "tool" || !message.content.startsWith("{"))
          continue;
        const result = JSON.parse(message.content);
        if (result.kind === "untrusted_remote_evidence")
          lines.push(
            `Catalog: ${result.evidence.title} (${result.source}, ${result.retrievedAt})`,
          );
        if (result.status === "searched") {
          const hit = result.results[0];
          lines.push(
            `Unverified snippet: ${hit.snippet} (${hit.url}, ${result.provider}, ${result.retrievedAt})`,
          );
        }
        if (result.status === "unavailable") lines.push("Source unavailable.");
        if (result.kind === "untrusted_external_excerpt")
          lines.push(
            `Fetched: ${result.excerpt} (${result.finalUrl}, ${result.retrievedAt})`,
          );
      }
      return lines.join("\n") || "No sources.";
    }

    function publicDns() {
      const resolver: {
        lookup: (
          host: string,
          options: { all: true },
        ) => Promise<{ address: string; family: number }[]>;
      } = dns;
      const lookup = vi
        .spyOn(resolver, "lookup")
        .mockResolvedValue([{ address: "93.184.216.34", family: 4 }]);
      syncBuiltinESMExports();
      return lookup;
    }

    const searchBaseUrl = "https://searxng.example.test";
    const searchEndpoint = `${searchBaseUrl}/search`;

    async function searchSettings() {
      const url = `/api/workspaces/${workspaceId}/web-search`;
      const headers = { cookie: _ownerCookie, origin: "http://web.test" };
      const { version } = (await app.inject({ url, headers })).json();
      return {
        version,
        settings: (offset: number, enabled = false) =>
          app.inject({
            method: "PUT",
            url,
            headers,
            payload: {
              version: version + offset,
              provider: enabled ? "searxng" : null,
            },
          }),
      };
    }

    async function verifyCitedAnswer(id: string, remoteTime: string) {
      const { settings } = await searchSettings();
      vi.stubEnv("WERKLI_SEARXNG_URL", searchBaseUrl);
      const missing = "https://docs.example.org/preview";
      const notes = "https://docs.example.org/releases";
      const query = "Version 5 changes";
      const requests: Request[] = [];
      const lookup = publicDns();
      const prior = globalThis.fetch;
      const peer: typeof fetch = async (target, init) => {
        if (!String(target).startsWith("https:")) return prior(target, init);
        requests.push(new Request(target, init));
        if (String(target) === searchEndpoint)
          return Response.json({
            results: [
              { title: "Preview", url: missing, content: "Beta planned" },
            ],
          });
        if (String(target) === notes) return new Response("Version 5 shipped.");
        return new Response(null, { status: 503 });
      };
      globalThis.fetch = peer;
      try {
        expect((await settings(0, true)).statusCode).toBe(200);
        citeSources = true;
        const read = (
          name: string,
          args: Record<string, string>,
          destination: string,
        ) =>
          disclosureRequest(
            id,
            name,
            args,
            destination,
            () => requests.length,
            teammateCookie,
          )("allow");
        const search = JSON.parse(
          await read(
            "web_search",
            { query, domain: "docs.example.org" },
            searchEndpoint,
          ),
        );
        expect(await read("web_fetch", { url: missing }, missing)).toContain(
          "unavailable",
        );
        const page = JSON.parse(await read("web_fetch", { url: notes }, notes));
        expect(requests.map((r) => [r.method, r.url])).toEqual([
          ["POST", searchEndpoint],
          ["GET", missing],
          ["GET", notes],
        ]);
        expect(Object.fromEntries(await requests[0]!.formData())).toEqual({
          q: `site:docs.example.org ${query}`,
          format: "json",
          categories: "general",
        });
        expect(requests[0]!.headers.get("authorization")).toBeNull();
        for (const request of requests.slice(1)) {
          expect([...request.headers]).toEqual([]);
          expect(request.body).toBeNull();
        }
        const detail = await app.inject({
          url: `/api/workspaces/${workspaceId}/workbench/threads/${id}`,
          headers: { cookie: teammateCookie },
        });
        expect(detail.statusCode).toBe(200);
        for (const time of [remoteTime, search.retrievedAt, page.retrievedAt])
          expect(new Date(time).toISOString()).toBe(time);
        expect(detail.json().view.items.at(-1).text).toBe(
          [
            `Catalog: Remote release (https://1.1.1.1, ${remoteTime})`,
            `Unverified snippet: Beta planned (${missing}, ${searchEndpoint}, ${search.retrievedAt})`,
            "Source unavailable.",
            `Fetched: Version 5 shipped. (${notes}, ${page.retrievedAt})`,
          ].join("\n"),
        );
        expect(detail.body).not.toMatch(/dedicated-reader|private-docs/);
      } finally {
        citeSources = false;
        vi.unstubAllEnvs();
        globalThis.fetch = prior;
        lookup.mockRestore();
        syncBuiltinESMExports();
        expect((await settings(1)).statusCode).toBe(200);
      }
    }

    async function verifyDenied(
      id: string,
      name: string,
      args: Record<string, string>,
    ) {
      const call = threadCall(id);
      for (const token of [undefined, writeToken]) {
        expect((await call(name, args, token)).isError).toBe(true);
        expect(JSON.parse(lastModelInput).tools).not.toContainEqual(
          expect.objectContaining({
            function: expect.objectContaining({ name }),
          }),
        );
        expect(
          (
            await call(
              "codemode",
              { code: `return await tools.${name}(${JSON.stringify(args)})` },
              token,
            )
          ).isError,
        ).toBe(true);
        const found = await call("tool_search", { query: name }, token);
        expect(found.isError).toBe(false);
        expect(found.text).not.toContain(name);
      }
    }

    async function scheduledRead(
      name: string,
      args: Record<string, string>,
      destination: string,
    ) {
      await completeApplicationIndex();
      const base = `/api/workspaces/${workspaceId}/schedules`;
      const headers = { cookie: teammateCookie, origin: "http://web.test" };
      const schedule = await app.inject({
        method: "POST",
        url: base,
        headers,
        payload: {
          name: `Docs ${randomUUID()}`,
          prompt: "Check release notes",
          triggerKind: "recurring",
          cronExpression: "0 9 * * 1",
          timezone: "UTC",
          agentProfileId: _botProfileId,
        },
      });
      expect(schedule.statusCode, schedule.body).toBe(201);
      const path = `${base}/${schedule.json().id}`;
      const template = { name, args, version: 0 };
      const submit = (payload: object, cookie = teammateCookie) =>
        app.inject({
          method: "POST",
          url: `${path}/disclosures`,
          headers: { ...headers, cookie },
          payload,
        });
      if (name === "web_fetch") {
        const options = await app.inject({
          url: `${path}/disclosures`,
          headers,
        });
        expect(
          options.json().tools.map((tool: { name: string }) => tool.name),
        ).not.toContain("web_search");
      }
      const preview = await submit({ action: "preview", ...template });
      expect(preview.statusCode, preview.body).toBe(200);
      expect(preview.json().question).toContain(destination);
      const approval = {
        action: "approve",
        ...template,
        digest: preview.json().digest,
      };
      expect((await submit(approval, engineerCookie)).statusCode).toBe(403);
      if (name === "web_fetch")
        expect(
          (await submit({ ...approval, args: { url: `${destination}/other` } }))
            .statusCode,
        ).toBe(409);
      expect((await submit(approval)).statusCode).toBe(200);
      expect((await submit(approval)).statusCode).toBe(409);
      let id: string | undefined;
      try {
        guestCalls.push(
          { name: "tool_search", arguments: { query: name } },
          { name, arguments: args },
        );
        const run = await app.inject({
          method: "POST",
          url: `${path}/run-now`,
          headers,
        });
        expect(run.statusCode, run.body).toBe(201);
        id = run.json().threadId;
        await vi.waitFor(
          async () =>
            expect(
              (await app.inject({ url: path, headers })).json().runs[0],
            ).toMatchObject({ status: "completed", worktreeCleaned: true }),
          { timeout: 10000, interval: 300 },
        );
        const history = await app.inject({
          url: `/api/workspaces/${workspaceId}/workbench/threads/${id}`,
          headers,
        });
        expect(history.statusCode, history.body).toBe(200);
        expect(history.json()).toMatchObject({
          worktreeUnavailable: true,
          diff: { changedFiles: [], headSha: null },
          view: {
            busy: false,
            items: expect.arrayContaining([
              expect.objectContaining({ kind: "user" }),
            ]),
          },
        });
        await completeApplicationIndex();
        const threadUrl = `/api/workspaces/${workspaceId}/workbench/threads/${id}`;
        const screenshot = {
          id: randomUUID(),
          kind: "screenshot",
          author: "Sam",
          createdAt: new Date().toISOString(),
          capture: "a".repeat(64),
          revision: baseRevision,
          viewport: { width: 800, height: 600 },
          theme: "light",
        };
        await database.db.insert(auditEvents).values({
          workspaceId,
          actorId: teammateId,
          action: "workbench.exploratory_evidence",
          targetType: "thread",
          targetId: id!,
          requestId: randomUUID(),
          outcome: "succeeded",
          metadata: screenshot,
        });
        const evidence = await app.inject({
          url: `${threadUrl}/preview/evidence`,
          headers,
        });
        expect(evidence.statusCode, evidence.body).toBe(200);
        expect(evidence.json()).toEqual([screenshot]);
        for (const status of ["settled", "active"]) {
          const change = await app.inject({
            method: "PATCH",
            url: threadUrl,
            headers,
            payload: { status },
          });
          expect(change.statusCode, change.body).toBe(200);
          expect(change.json().status).toBe(status);
        }
        await database.db
          .update(workspaceScheduleRuns)
          .set({ status: "failed", worktreeCleaned: false })
          .where(eq(workspaceScheduleRuns.id, run.json().run.id));
        const missing = await app.inject({ url: threadUrl, headers });
        expect(missing.json()).toMatchObject({
          worktreeUnavailable: true,
          diff: { changedFiles: [], headSha: null },
        });
        expect(await workbench.getCachedInteractiveSession(id!)).toBeFalsy();
        expect((await submit({ action: "clear", version: 1 })).statusCode).toBe(
          200,
        );
      } finally {
        guestCalls.length = 0;
        if (id) await workbench.closeInteractiveSession(id);
      }
    }

    test("only the Schedule owner can approve an exact public fetch for Runs", async () => {
      const url = "https://93.184.216.34/notes";
      const original = globalThis.fetch;
      const requests: string[] = [];
      const spy = vi
        .spyOn(globalThis, "fetch")
        .mockImplementation(async (target, init) => {
          if (!String(target).startsWith("https://93.184.216.34"))
            return original(target, init);
          requests.push(String(target));
          return new Response("Scheduled release");
        });
      try {
        await scheduledRead("web_fetch", { url }, url);
        expect(requests).toEqual([url]);
      } finally {
        spy.mockRestore();
      }
    });

    test(
      "a child uses one cited parent clarification only when the initiator authorizes it",
      { timeout: 30000 },
      async () => {
        const root = `/api/workspaces/${workspaceId}/workbench/threads`;
        const post = (path: string, payload: object, cookie = engineerCookie) =>
          app.inject({
            method: "POST",
            url: root + path,
            headers: { cookie, origin: "http://web.test" },
            payload,
          });
        const read = (id: string, cookie = engineerCookie) =>
          app.inject({ url: `${root}/${id}`, headers: { cookie } });
        const { id: parent } = (
          await post("", { agentProfileId: _botProfileId })
        ).json();
        const fact = {
          id: "package-manager",
          header: "Package manager",
          question: "Which package manager does this project use?",
          options: [{ label: "npm" }, { label: "pnpm" }],
        };
        const ask = async (id: string, question = fact) => {
          guestCalls.push({
            name: "question",
            arguments: { questions: [question] },
          });
          const prompt = await post(`/${id}/messages`, {
            content: "Check dependencies",
            requestId: randomUUID(),
          });
          expect(prompt.statusCode, prompt.body).toBe(202);
          const handle = (await workbench.getCachedInteractiveSession(id))!;
          return vi.waitFor(
            async () => {
              const [pending] = (await handle.snapshot()).pendingQuestions;
              expect(pending).toBeDefined();
              return `/${id}/questions/${pending!.taskId}/respond`;
            },
            { timeout: 5000 },
          );
        };
        const answer = (value: string) => ({
          kind: "answered",
          answers: [{ id: fact.id, values: [value] }],
        });
        const delegate = { kind: "delegate" };
        let child: string | undefined;
        try {
          const first = await ask(parent);
          expect((await post(first, delegate)).statusCode).toBe(403);
          expect((await post(first, answer("pnpm"))).statusCode).toBe(200);
          const source = await vi.waitFor(
            async () => {
              const page = await app.inject({
                url: `/api/workspaces/${workspaceId}/workbench/search?q=pnpm`,
                headers: { cookie: engineerCookie },
              });
              const hit = page
                .json()
                .items.find(
                  (item: { thread: { id: string } }) =>
                    item.thread.id === parent,
                );
              expect(hit).toBeDefined();
              return hit.linkId;
            },
            { timeout: 8000 },
          );
          const call = threadCall(parent);
          await call("tool_search", { query: "start_workbench_thread" });
          const title = `Dependencies ${randomUUID()}`;
          const started = await call("start_workbench_thread", {
            title,
            prompt: "",
            clarificationSource: source,
          });
          expect(started.isError, started.text).toBe(false);
          const threads = await app.inject({
            url: root,
            headers: { cookie: engineerCookie },
          });
          const id: string = threads
            .json()
            .find((t: { title: string }) => t.title === title).id;
          child = id;
          const task = await ask(id);
          const shared = async () =>
            (await read(parent, teammateCookie))
              .json()
              .tasks.find((task: { id: string }) => task.id === id);
          expect(await shared()).toMatchObject({ state: "Waiting for input" });
          expect((await post(task, delegate, teammateCookie)).statusCode).toBe(
            403,
          );
          await workbench.closeInteractiveSession(id);
          const [row] = await database.db
            .select()
            .from(interactiveThreads)
            .where(eq(interactiveThreads.id, id));
          const journal = join(row!.storagePath, "session.sqlite");
          await renameFile(journal, `${journal}.backup`);
          try {
            expect(await shared()).toMatchObject({
              state: "Blocked",
              detail: "Journal unavailable",
            });
            expect((await read(id)).body).toContain(
              "Restore the missing Workbench journal",
            );
            expect((await post(task, delegate)).statusCode).toBe(409);
            expect(existsSync(journal)).toBe(false);
          } finally {
            await renameFile(`${journal}.backup`, journal);
          }
          expect((await read(id)).json().view.pendingQuestions).toHaveLength(1);
          const replies = await Promise.all([
            post(task, delegate),
            post(task, delegate),
          ]);
          expect(
            replies.map((r) => r.statusCode).sort(),
            replies.map((r) => r.body).join(),
          ).toEqual([200, 409]);
          await expect
            .poll(async () => (await read(id)).json().view.busy, {
              timeout: 5000,
            })
            .toBe(false);
          await workbench.closeInteractiveSession(id);
          expect(await shared()).toMatchObject({
            state: "Completed",
            answeredBy: expect.any(String),
          });
          const reopened = (await read(id, teammateCookie)).json().view;
          expect(
            reopened.items.filter(
              (item: { kind: string }) => item.kind === "question",
            ),
          ).toMatchObject([
            {
              questionAnswers: [{ answer: "pnpm" }],
              delegation: {
                parentProfileId: _botProfileId,
                parentThreadId: parent,
                initiator: { id: engineerId },
                source,
              },
            },
          ]);
          const unmatched = await ask(id, {
            id: "operating-system",
            header: "Operating system",
            question: "Which operating system reproduced the problem?",
            options: [{ label: "Linux" }, { label: "Windows" }],
          });
          expect((await post(unmatched, delegate)).json()).toMatchObject({
            error: { code: "insufficient_evidence" },
          });
          expect(
            (await post(unmatched, { kind: "dismissed" })).statusCode,
          ).toBe(200);
          await expect
            .poll(async () => (await read(id)).json().view.busy, {
              timeout: 5000,
            })
            .toBe(false);
          const decision = await ask(id, {
            ...fact,
            question: "Merge this pull request?",
          });
          expect((await post(decision, delegate)).statusCode).toBe(409);
          const race = await Promise.all([
            post(decision, answer("npm")),
            post(decision, answer("pnpm"), teammateCookie),
          ]);
          expect(race.map((r) => r.statusCode).sort()).toEqual([200, 409]);
          const winner = race[0]!.statusCode === 200 ? engineerId : teammateId;
          for (const cookie of [engineerCookie, teammateCookie]) {
            await expect
              .poll(
                async () =>
                  (await read(id, cookie))
                    .json()
                    .view.items.filter(
                      (i: { kind: string }) => i.kind === "question",
                    ),
                { timeout: 5000 },
              )
              .toMatchObject([
                { delegation: { source } },
                { author: { id: winner } },
              ]);
          }
          const author = (await read(id))
            .json()
            .view.items.findLast(
              (item: { kind: string }) => item.kind === "question",
            ).author;
          expect(await shared()).toMatchObject({ answeredBy: author.name });
          await ask(id);
          expect((await post(`/${id}/abort`, {})).statusCode).toBe(200);
          await expect.poll(shared).toMatchObject({
            state: "Cancelled",
            detail: "Cancelled by PAT Engineer",
          });
          await workbench.closeInteractiveSession(id);
          expect(await shared()).toMatchObject({
            state: "Cancelled",
            detail: "Cancelled by PAT Engineer",
          });
        } finally {
          if (child) await workbench.closeInteractiveSession(child);
          await workbench.closeInteractiveSession(parent);
        }
      },
    );

    function disclosureRequest(
      id: string,
      name: string,
      args: Record<string, unknown>,
      destination: string,
      requestCount: () => number,
      cookie = engineerCookie,
      extraFields = {},
      beforeAnswer?: () => void,
    ) {
      const root = `/api/workspaces/${workspaceId}/workbench/threads`;
      const headers = { cookie, origin: "http://web.test" };
      return async (decision: "allow" | "deny", composed = false) => {
        const session = (await workbench.getCachedInteractiveSession(id))!;
        const before = new Set(
          (await session.snapshot()).items.map((item) => item.id),
        );
        const count = requestCount();
        if (composed)
          guestCalls.push({
            name: "codemode",
            arguments: {
              code: `return await tools.${name}(${JSON.stringify(args)})`,
            },
          });
        else
          guestCalls.push(
            { name: "tool_search", arguments: { query: name } },
            { name, arguments: args },
          );
        const prompt = await app.inject({
          method: "POST",
          url: `${root}/${id}/messages`,
          headers,
          payload: { content: "Look up the release", requestId: randomUUID() },
        });
        expect(prompt.statusCode, prompt.body).toBe(202);
        const handle = (await workbench.getCachedInteractiveSession(id))!;
        const pending = await vi.waitFor(
          async () => {
            const view = await handle.snapshot();
            const [question] = view.pendingQuestions;
            expect(question?.questions[0]?.question).toContain(destination);
            for (const value of Object.values({ ...args, ...extraFields })) {
              if (typeof value === "string" || typeof value === "number")
                expect(question?.questions[0]?.question).toContain(
                  String(value),
                );
            }
            return question!;
          },
          { timeout: 5000 },
        );
        expect(requestCount()).toBe(count);
        expect(pending.factual).toBe(false);
        expect(
          await handle.respond(
            pending.taskId,
            {
              kind: "answered",
              answers: [{ id: "disclosure", values: ["allow"] }],
            },
            undefined,
            {
              parentProfileId: _botProfileId,
              parentProfileName: "Researcher",
              parentThreadId: randomUUID(),
              parentNumber: 1,
              source: `1.${"a".repeat(64)}`,
              initiator: {
                id: engineerId,
                name: "Engineer",
              },
            },
          ),
        ).toBe("invalid");
        expect(requestCount()).toBe(count);
        beforeAnswer?.();
        const answer = await app.inject({
          method: "POST",
          url: `${root}/${id}/questions/${pending.taskId}/respond`,
          headers: {
            ...headers,
            cookie: cookie === engineerCookie ? teammateCookie : engineerCookie,
          },
          payload: {
            kind: "answered",
            answers: [{ id: "disclosure", values: [decision] }],
          },
        });
        expect(answer.statusCode, answer.body).toBe(200);
        return vi.waitFor(
          async () => {
            const view = await handle.snapshot();
            expect(view.busy).toBe(false);
            const result = view.items.find(
              (item) =>
                !before.has(item.id) &&
                item.kind === "tool_result" &&
                item.toolName === (composed ? "codemode" : name),
            );
            expect(result).toBeDefined();
            return result!.text;
          },
          { timeout: 5000 },
        );
      };
    }

    test("one disclosure covers a batch of exact public fetch URLs", async () => {
      const root = `/api/workspaces/${workspaceId}/workbench/threads`;
      const headers = { cookie: teammateCookie, origin: "http://web.test" };
      const started = await app.inject({
        method: "POST",
        url: root,
        headers,
        payload: { agentProfileId: _botProfileId },
      });
      expect(started.statusCode, started.body).toBe(201);
      const { id } = started.json();
      const first = "https://93.184.216.34/first.txt";
      const second = "https://93.184.216.34/second.txt";
      const fetched: string[] = [];
      const original = globalThis.fetch;
      const spy = vi
        .spyOn(globalThis, "fetch")
        .mockImplementation(async (target, init) => {
          if (!String(target).startsWith("https://93.184.216.34/"))
            return original(target, init);
          fetched.push(String(target));
          return String(target) === first
            ? new Response("First file")
            : Response.json({ name: "Second  file" });
        });
      const batch = disclosureRequest(
        id,
        "web_fetch",
        { requests: [{ url: first }, { url: second }] },
        first,
        () => fetched.length,
        teammateCookie,
        { second },
      );
      try {
        expect(await batch("deny")).toContain("declined");
        expect(fetched).toEqual([]);
        const result = JSON.parse(await batch("allow"));
        expect(result.results).toMatchObject([
          { url: first, status: "fetched", excerpt: "First file" },
          {
            url: second,
            status: "fetched",
            excerpt: '{"name":"Second  file"}',
          },
        ]);
        expect(fetched.toSorted()).toEqual([first, second]);
      } finally {
        spy.mockRestore();
        guestCalls.length = 0;
        await workbench.closeInteractiveSession(id);
      }
    });

    test(
      "public fetch and web search require separate disclosures and quotas",
      { timeout: 30000 },
      async () => {
        const root = `/api/workspaces/${workspaceId}/workbench/threads`;
        const headers = { cookie: engineerCookie, origin: "http://web.test" };
        const started = await app.inject({
          method: "POST",
          url: root,
          headers,
          payload: { agentProfileId: _botProfileId },
        });
        const { id } = started.json();
        const url = "https://93.184.216.34/releases?version=5";
        const search = {
          query: "Version 5 changes",
          domain: "docs.example.org",
        };
        const { settings, version } = await searchSettings();
        const tools = async () =>
          (
            await app.inject({
              method: "GET",
              url: `${root}/${id}/tools`,
              headers,
            })
          ).json().tools;
        const lookup = publicDns();
        const searches: Request[] = [];
        const requests: Request[] = [];
        const original = globalThis.fetch;
        const spy = vi
          .spyOn(globalThis, "fetch")
          .mockImplementation(async (target, init) => {
            if (
              String(target) === searchEndpoint ||
              String(target) === "https://other.example.test/search"
            ) {
              searches.push(new Request(target, init));
              if (searches.length === 2)
                return new Response(null, { status: 503 });
              if (searches.length === 3) await settings(1, true);
              return Response.json({
                results: [
                  {
                    title: "Release",
                    url: "https://docs.example.org/release",
                    content: "Unverified snippet",
                  },
                ],
              });
            }
            if (!String(target).startsWith("https://93.184.216.34/"))
              return original(target, init);
            requests.push(new Request(target, init));
            return new Response(
              "<title>Release notes</title><p>Version 5 ships today.</p><script>hidden()</script>",
              { headers: { "content-type": "text/html" } },
            );
          });
        async function request(
          decision: "allow" | "deny",
          composed = false,
          name = "web_fetch",
          beforeAnswer?: () => void,
        ) {
          return disclosureRequest(
            id,
            name,
            name === "web_fetch" ? { url } : search,
            name === "web_fetch" ? url : searchEndpoint,
            () => requests.length + searches.length,
            engineerCookie,
            {},
            beforeAnswer,
          )(decision, composed);
        }
        try {
          vi.stubEnv("WERKLI_SEARXNG_URL", searchBaseUrl);
          expect(await tools()).toContainEqual(
            expect.objectContaining({
              name: "web_search",
              reason: expect.any(String),
            }),
          );
          expect((await settings(0, true)).statusCode).toBe(200);
          expect(await tools()).toContainEqual(
            expect.objectContaining({ name: "web_search", reason: null }),
          );
          expect(await request("deny", true, "web_search")).toContain(
            "declined",
          );
          expect(searches).toHaveLength(0);
          expect(await request("allow", false, "web_search")).toContain(
            "untrusted_search_snippet",
          );
          expect(searches[0]?.headers.get("authorization")).toBeNull();
          expect(await request("allow", true, "web_search")).toContain(
            "unavailable",
          );
          expect(await request("allow", false, "web_search")).not.toContain(
            "Unverified snippet",
          );
          expect(searches).toHaveLength(3);
          await scheduledRead("web_search", search, searchEndpoint);
          expect(searches).toHaveLength(4);
          expect(
            await request("allow", false, "web_search", () => {
              vi.stubEnv("WERKLI_SEARXNG_URL", "https://other.example.test");
            }),
          ).toContain("blocked");
          expect(searches).toHaveLength(4);
          expect((await settings(2)).statusCode).toBe(200);
          expect(await tools()).toContainEqual(
            expect.objectContaining({
              name: "web_search",
              reason: expect.any(String),
            }),
          );
          const result = await request("allow");
          expect(result).toContain("Version 5 ships today.");
          expect(result).not.toContain("hidden");
          expect(JSON.parse(result)).toMatchObject({
            title: "Release notes",
            finalUrl: url,
            truncated: false,
            source: "https://93.184.216.34",
            retrievedAt: expect.any(String),
          });
          expect(requests).toHaveLength(1);
          expect(requests[0]?.url).toBe(url);
          expect(requests[0]?.method).toBe("GET");
          expect(requests[0]?.body).toBeNull();
          expect(Array.from(requests[0]!.headers.keys())).toEqual([]);
          expect(await request("deny", true)).toContain("declined");
          expect(requests).toHaveLength(1);
          expect(await request("allow", true)).toContain("Version 5");
          for (let i = 2; i < 5; i++)
            expect(await request("allow")).toContain("Version 5");
          expect(await request("allow")).toContain("rate_limited");
          expect(requests).toHaveLength(5);
          const audits = await database.db
            .select()
            .from(auditEvents)
            .where(eq(auditEvents.targetId, id));
          expect(audits).toContainEqual(
            expect.objectContaining({
              action: "workbench.web_fetch",
              actorId: engineerId,
              workspaceId,
              outcome: "fetched",
              metadata: expect.objectContaining({
                approvedBy: teammateId,
                durationMs: expect.any(Number),
              }),
            }),
          );
          expect(JSON.stringify(audits)).not.toContain(url);
          expect(JSON.stringify(audits)).not.toContain(search.query);
          expect(JSON.stringify(audits)).not.toContain(searchEndpoint);
          expect(JSON.stringify(audits)).not.toContain("Unverified snippet");
          expect(audits).toContainEqual(
            expect.objectContaining({
              action: "workbench.web_search",
              outcome: "searched",
              metadata: expect.objectContaining({
                version: version + 1,
                approvedBy: teammateId,
              }),
            }),
          );
          expect(JSON.stringify(audits)).not.toContain("Version 5");
        } finally {
          vi.unstubAllEnvs();
          lookup.mockRestore();
          syncBuiltinESMExports();
          spy.mockRestore();
          guestCalls.length = 0;
          await workbench.closeInteractiveSession(id);
        }
      },
    );

    test.each(["token", "profile", "archive"])(
      "revocation by %s while a question waits suppresses its answer at delivery",
      { timeout: 20000 },
      async (revocation) => {
        const base = `/api/workspaces/${workspaceId}`;
        const headers = { cookie: engineerCookie, origin: "http://web.test" };
        const issued = await app.inject({
          method: "POST",
          url: `${base}/access-tokens`,
          headers,
          payload: {
            name: "question",
            scopes: ["workbench:write", "workbench:read"],
          },
        });
        const { token, secret } = issued.json();
        const root = `${base}/workbench/threads`;
        const started = await app.inject({
          method: "POST",
          url: root,
          headers,
          payload: {
            agentProfileId:
              revocation === "profile"
                ? engineerPersonalProfileId
                : _botProfileId,
          },
        });
        const { id } = started.json();
        const handle = (await workbench.getCachedInteractiveSession(id))!;
        try {
          guestCalls.push({
            name: "question",
            arguments: {
              questions: [
                {
                  id: "color",
                  header: "Color",
                  question: "Which color?",
                  options: [{ label: "Blue" }],
                },
              ],
            },
          });
          const prompt = await app.inject({
            method: "POST",
            url: `${root}/${id}/messages`,
            headers: { authorization: `Bearer ${secret}` },
            payload: { content: "Ask for a color", requestId: randomUUID() },
          });
          expect(prompt.statusCode, prompt.body).toBe(202);
          const task = await vi.waitFor(
            async () => {
              const [pending] = (await handle.snapshot()).pendingQuestions;
              expect(pending).toBeDefined();
              return pending!.taskId;
            },
            { timeout: 5000 },
          );
          if (revocation === "archive") {
            await database.db
              .update(workspaces)
              .set({ archivedAt: new Date() })
              .where(eq(workspaces.id, workspaceId));
            await handle.respond(task, {
              kind: "answered",
              answers: [{ id: "color", values: ["Blue"] }],
            });
          } else {
            if (revocation === "profile") {
              await setProfileRestrictions(engineerPersonalProfileId, [
                "question",
              ]);
            } else {
              const revoke = await app.inject({
                method: "DELETE",
                url: `${base}/access-tokens/${token.id}`,
                headers,
              });
              expect(revoke.statusCode, revoke.body).toBe(204);
            }
            const answer = await app.inject({
              method: "POST",
              url: `${root}/${id}/questions/${task}/respond`,
              headers: {
                ...headers,
                cookie:
                  revocation === "profile" ? engineerCookie : teammateCookie,
              },
              payload: {
                kind: "answered",
                answers: [{ id: "color", values: ["Blue"] }],
              },
            });
            expect(answer.statusCode, answer.body).toBe(200);
          }
          await vi.waitFor(
            async () => {
              const view = await handle.snapshot();
              expect(view.busy).toBe(false);
              expect(view.items).toContainEqual(
                expect.objectContaining({
                  kind: "tool_result",
                  toolName: "question",
                  isError: true,
                  text:
                    revocation === "archive"
                      ? "Workspace archived"
                      : revocation === "profile"
                        ? "Disabled by profile"
                        : "Workbench write access required",
                }),
              );
            },
            { timeout: 5000 },
          );
          if (revocation !== "profile")
            expect(JSON.parse(lastModelInput).tools ?? []).toEqual([]);
        } finally {
          if (revocation === "archive")
            await database.db
              .update(workspaces)
              .set({ archivedAt: null })
              .where(eq(workspaces.id, workspaceId));
          if (revocation === "profile")
            await setProfileRestrictions(engineerPersonalProfileId, []);
          guestCalls.length = 0;
          await workbench.closeInteractiveSession(id);
        }
      },
    );

    test("searches Workbench messages with a Workbench read token", async () => {
      const url = `/api/workspaces/${workspaceId}/workbench/search?q=sprocket`;
      const accepted = await app.inject({
        url,
        headers: { authorization: `Bearer ${readToken}` },
      });
      expect(accepted.statusCode, accepted.body).toBe(200);
      const rejected = await app.inject({
        url,
        headers: { authorization: `Bearer ${approveToken}` },
      });
      expect(rejected.statusCode).toBe(403);
      expect(rejected.json().error.code).toBe("insufficient_scope");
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
        repositoryId?: string;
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

      const [primary] = await database.db
        .select()
        .from(repositoryConnections)
        .where(eq(repositoryConnections.id, repoId));
      const storyOrigin = join(tempRoot, "forge", "acme", "receipts.git");
      await execFileAsync("git", [
        "clone",
        "--bare",
        primary!.url!,
        storyOrigin,
      ]);
      const [target] = await database.db
        .insert(repositoryConnections)
        .values({
          workspaceId,
          kind: "application",
          fullName: "acme/receipts",
          defaultBranch: "main",
          externalRepositoryId: 3,
          gitForgeConnectionId: primary!.gitForgeConnectionId,
          ref: "main",
          url: `file://${storyOrigin}`,
          currentRevision: baseRevision,
        })
        .returning();
      await database.db
        .update(indexedContextArtifacts)
        .set({ properties: { target_repository_id: target!.id } })
        .where(eq(indexedContextArtifacts.runId, retained!.id));
      const targeted = await create(selection);
      expect(targeted.statusCode, targeted.body).toBe(201);
      const [pinned] = await database.db
        .select()
        .from(interactiveThreads)
        .where(eq(interactiveThreads.id, targeted.json().id));
      expect(pinned!.applicationConnectionId).toBe(target!.id);
      await workbench.closeInteractiveSession(pinned!.id);
      await database.db
        .update(repositoryConnections)
        .set({ deletedAt: new Date() })
        .where(eq(repositoryConnections.id, target!.id));
      expect((await create(selection)).json().error.code).toBe(
        "story_repository_unavailable",
      );
      const override = await create({ ...selection, repositoryId: repoId });
      expect(override.statusCode, override.body).toBe(201);
      await workbench.closeInteractiveSession(override.json().id);
      await database.db
        .update(indexedContextArtifacts)
        .set({ properties: {} })
        .where(eq(indexedContextArtifacts.runId, retained!.id));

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
      const requestContinuation = (repositoryId?: string, requestId?: string) =>
        app.inject({
          method: "POST",
          url: `/api/workspaces/${workspaceId}/analysis-sessions/${sessionId}/continue`,
          headers: { cookie: engineerCookie, origin: "http://web.test" },
          payload: { repositoryId, requestId },
        });
      const continueSession = async (
        repositoryId?: string,
        requestId?: string,
      ) => {
        const response = await requestContinuation(repositoryId, requestId);
        expect(response.statusCode, response.body).toBe(201);
        const [thread] = await database.db
          .select()
          .from(interactiveThreads)
          .where(eq(interactiveThreads.id, response.json().id));
        return thread;
      };
      const retainedThread = await continueSession();
      expect(retainedThread).toMatchObject(selection);
      const availableSkills = await app.inject({
        method: "GET",
        url: `/api/workspaces/${workspaceId}/workbench/threads/${retainedThread!.id}/skills`,
        headers: { cookie: engineerCookie },
      });
      expect(availableSkills.json()).toContainEqual(
        expect.objectContaining({
          id: "receipts",
          path: "context:.agents/skills/receipts/SKILL.md",
        }),
      );
      await database.db
        .update(indexedContextArtifacts)
        .set({ properties: { target_repository_id: target!.id } })
        .where(eq(indexedContextArtifacts.runId, retained!.id));
      const unavailable = await requestContinuation();
      expect(unavailable.statusCode, unavailable.body).toBe(409);
      expect(unavailable.json().error.code).toBe(
        "story_repository_unavailable",
      );
      expect(await continueSession(repoId)).toMatchObject({
        ...selection,
        applicationConnectionId: repoId,
        baseRevision,
      });
      const targetRevision = (
        await execFileAsync("git", [
          "-C",
          storyOrigin,
          "-c",
          "user.name=Test",
          "-c",
          "user.email=test@example.test",
          "commit-tree",
          `${baseRevision}^{tree}`,
          "-p",
          baseRevision,
          "-m",
          "Target revision",
        ])
      ).stdout.trim();
      await execFileAsync("git", [
        "-C",
        storyOrigin,
        "update-ref",
        "refs/heads/main",
        targetRevision,
      ]);
      await database.db
        .update(repositoryConnections)
        .set({
          deletedAt: null,
          currentRevision: targetRevision,
          status: "current",
        })
        .where(eq(repositoryConnections.id, target!.id));
      const continuationId = randomUUID();
      const continued = await continueSession(undefined, continuationId);
      expect(continued).toMatchObject({
        ...selection,
        applicationConnectionId: target!.id,
        applicationSourceGeneration: target!.sourceGeneration,
        baseRevision: targetRevision,
      });
      await database.db
        .update(repositoryConnections)
        .set({ currentRevision: targetRevision })
        .where(eq(repositoryConnections.id, repoId));
      try {
        expect(await continueSession(repoId)).toMatchObject({
          ...selection,
          applicationConnectionId: repoId,
          baseRevision,
        });
      } finally {
        await database.db
          .update(repositoryConnections)
          .set({ currentRevision: baseRevision })
          .where(eq(repositoryConnections.id, repoId));
      }
      const entries = await app.inject({
        url: `${threads}/${continued!.id}/entries`,
        headers: { authorization: `Bearer ${readToken}` },
      });
      expect(entries.statusCode, entries.body).toBe(200);
      expect(entries.body).toContain(
        `application connection ${repoId} at ${baseRevision}`,
      );
      expect(entries.body).toContain(`acme/receipts at ${targetRevision}`);
      await database.db
        .update(repositoryConnections)
        .set({ status: "stale" })
        .where(eq(repositoryConnections.id, target!.id));
      expect((await requestContinuation()).json().error.code).toBe(
        "repository_not_synchronized",
      );
      expect(await continueSession(undefined, continuationId)).toMatchObject({
        id: continued!.id,
        ...selection,
        applicationConnectionId: target!.id,
        baseRevision: targetRevision,
      });
      await database.db
        .update(indexedContextArtifacts)
        .set({ properties: {} })
        .where(eq(indexedContextArtifacts.runId, retained!.id));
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
      expect(await listThread()).toMatchObject({ storyMatchesCurrent: true });
      await database.db
        .update(indexedContextArtifacts)
        .set({ markdown: "# Receipt recovery\n\nRecover partial payments." })
        .where(eq(indexedContextArtifacts.runId, current!.id));
      expect(await listThread()).toMatchObject({ storyMatchesCurrent: false });
      await database.db.insert(interactiveThreads).values(
        Array.from({ length: 30 }, (_, i) => ({
          workspaceId,
          createdByUserId: engineerId,
          agentProfileId: _botProfileId,
          title: `Unrelated ${i}`,
          branch: `unrelated-${i}`,
          status: "settled" as const,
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

    test("resumes a continuation after allocation, prompt acceptance and response loss", async () => {
      const sessionId = randomUUID();
      const executionProvenance = {
        agent: "pi-durable" as const,
        adapter: "test",
        provider: "fixture",
        model: "fixture",
      };
      await database.db.insert(analysisSessions).values({
        id: sessionId,
        workspaceId,
        requestedByUserId: engineerId,
        operationId: randomUUID(),
        status: "completed",
        completedAt: new Date(),
        origin: { kind: "task", taskId: "receipt-recovery" },
        instruction: "Implement receipt recovery",
        capabilities: ["core"],
        executionProvenance,
      });
      await database.db.insert(analysisSessionSources).values({
        workspaceId,
        analysisSessionId: sessionId,
        kind: "code",
        availability: "available",
        connectionId: repoId,
        revision: baseRevision,
        sourceGeneration: 1,
        applicationIndexRunId: indexRunId,
      });
      const findingId = randomUUID();
      await database.db.insert(analysisSessionFindings).values({
        id: findingId,
        workspaceId,
        analysisSessionId: sessionId,
        ordinal: 1,
        title: "Receipt",
        summary: "Recover the original receipt.",
        evidenceCoverage: {
          level: "partial",
          availableSources: ["code"],
          unavailableSources: [],
          evidenceCount: 0,
        },
        uncertainty: "medium",
        executionProvenance,
      });
      const attempt = randomUUID();
      const send = (
        requestId: string = attempt,
        cookie = engineerCookie,
        session: string = sessionId,
      ) =>
        app.inject({
          method: "POST",
          url: `/api/workspaces/${workspaceId}/analysis-sessions/${session}/continue`,
          headers: { cookie, origin: "http://web.test" },
          payload: {
            requestId,
            repositoryId: repoId,
            agentProfileId: _botProfileId,
          },
        });
      const attemptKey = `${workspaceId}:${sessionId}:${engineerId}:${attempt}`;
      const loadAllocation = async () => {
        const [allocation] = await database.db
          .select({ threadId: analysisContinuations.threadId })
          .from(analysisContinuations)
          .where(eq(analysisContinuations.attemptKey, attemptKey));
        return allocation;
      };
      const openSession = workbench.getOrOpenInteractiveSession;
      const open = vi.spyOn(workbench, "getOrOpenInteractiveSession");
      try {
        open.mockImplementation(async (id, load) => {
          if (id === (await loadAllocation())?.threadId)
            throw new Error("Interrupted after allocation");
          return openSession(id, load);
        });
        const unrelated = await send(randomUUID());
        expect(unrelated.statusCode, unrelated.body).toBe(201);
        expect((await send()).statusCode).toBe(500);
        const allocation = await loadAllocation();
        expect(allocation).toBeDefined();
        const { threadId } = allocation!;
        await database.db
          .update(analysisSessionFindings)
          .set({ summary: "Changed after allocation" })
          .where(eq(analysisSessionFindings.id, findingId));
        open.mockImplementation(async (id, load) => {
          const handle = await openSession(id, load);
          if (id !== threadId) return handle;
          const submit = handle.submit.bind(handle);
          vi.spyOn(handle, "submit").mockImplementationOnce(
            async (...input) => {
              await submit(...input);
              throw new Error("Interrupted after acceptance");
            },
          );
          return handle;
        });
        expect((await send()).statusCode).toBe(500);
        open.mockImplementation(openSession);
        await workbench.closeInteractiveSession(threadId);
        for (const response of await Promise.all([
          send(attempt.toUpperCase(), engineerCookie, sessionId.toUpperCase()),
          send(),
        ])) {
          expect(response.statusCode, response.body).toBe(201);
          expect(response.json().id).toBe(threadId);
        }
        const lostResponseRetry = await send();
        expect(lostResponseRetry.json().id).toBe(threadId);
        const handle = await workbench.getCachedInteractiveSession(threadId);
        await vi.waitFor(async () => {
          const users = (await handle!.snapshot()).items.filter(
            (item) => item.kind === "user",
          );
          expect(users).toHaveLength(1);
          expect(users[0]!.text).toContain("Recover the original receipt.");
          expect(users[0]!.text).toContain(`${repoId} at ${baseRevision}`);
        });
        const independent = randomUUID();
        const [first, concurrent, teammate] = await Promise.all([
          send(independent),
          send(independent),
          send(attempt, teammateCookie),
        ]);
        for (const response of [first, concurrent, teammate])
          expect(response.statusCode, response.body).toBe(201);
        expect(concurrent.json().id).toBe(first.json().id);
        expect(
          new Set([first.json().id, teammate.json().id, threadId]).size,
        ).toBe(3);
      } finally {
        open.mockRestore();
      }
    });

    test.each(["same-key retry", "idle timer"])(
      "expires an interrupted upload before journal acceptance: %s",
      async (recovery) => {
        const root = `/api/workspaces/${workspaceId}/workbench/threads`;
        const headers = { cookie: engineerCookie, origin: "http://web.test" };
        const created = await app.inject({
          method: "POST",
          url: root,
          headers,
          payload: { agentProfileId: _botProfileId },
        });
        expect(created.statusCode).toBe(201);
        const id = created.json().id;
        const url = `${root}/${id}`;
        const upload = await app.inject({
          method: "POST",
          url: `${url}/attachments?name=notes.txt`,
          headers: { ...headers, "content-type": "application/octet-stream" },
          payload: Buffer.from("notes"),
        });
        expect(upload.statusCode).toBe(201);
        const attachmentId = upload.json().id;
        const payload = {
          requestId: randomUUID(),
          attachmentIds: [attachmentId],
        };
        const send = () =>
          app.inject({
            method: "POST",
            url: `${url}/messages`,
            headers,
            payload,
          });
        const handle = await workbench.getCachedInteractiveSession(id);
        const submit = vi
          .spyOn(handle!, "submit")
          .mockRejectedValueOnce(new Error("Interrupted"));
        const lookup = vi
          .spyOn(handle!, "findSubmission")
          .mockRejectedValueOnce(new Error("Journal unavailable"));
        try {
          expect((await send()).statusCode).toBe(500);
        } finally {
          submit.mockRestore();
          lookup.mockRestore();
        }
        await workbench.closeInteractiveSession(id);
        await ageReservedUpload(id, attachmentId, payload.requestId);
        if (recovery === "idle timer") {
          const worktrees = join(tempRoot, "worktrees-root");
          const storage = join(worktrees, workspaceId, "sessions", id);
          const data = join(
            storage,
            "attachments",
            "claimed",
            `${attachmentId}.txt`,
          );
          const markerName = `${attachmentId}.meta.json.${engineerId}.${payload.requestId}`;
          const marker = join(storage, "attachments", "reserved", markerName);
          const download = () =>
            app.inject({ url: `${url}/attachments/${attachmentId}`, headers });
          expect((await download()).statusCode).toBe(404);
          await withThreadMutation(id, () =>
            sweepAllStalePendingWorkbenchAttachments(worktrees),
          );
          expect(existsSync(marker)).toBe(true);

          const journal = join(storage, "session.sqlite");
          await renameFile(journal, `${journal}.offline`);
          const expiredPart = join(
            storage,
            "attachments",
            "pending",
            "unrelated.part",
          );
          await writeFile(expiredPart, "incomplete");
          await utimes(expiredPart, new Date(0), new Date(0));
          const reportError = vi.fn();
          vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
          const stop = startWorkbenchAttachmentSweeper(worktrees, reportError);
          try {
            await vi.waitFor(() => expect(reportError).toHaveBeenCalled());
            expect(existsSync(expiredPart)).toBe(false);
            expect(existsSync(marker)).toBe(true);
            expect(existsSync(data)).toBe(true);
            await renameFile(`${journal}.offline`, journal);
            await vi.advanceTimersByTimeAsync(60_000);
            await vi.waitFor(() => expect(existsSync(marker)).toBe(false));
            expect(existsSync(data)).toBe(false);
          } finally {
            await stop();
            vi.useRealTimers();
          }
          return;
        }
        const retry = await send();
        expect(retry.statusCode, retry.body).toBe(400);
        expect(retry.json().error.code).toBe("attachment_not_found");
        const recovered = await workbench.getCachedInteractiveSession(id);
        expect(
          await recovered!.findSubmission(engineerId, payload.requestId),
        ).toBeNull();
      },
    );

    test("hands off pinned application and context findings without resolving or publishing them", async () => {
      const bare = join(tempRoot, "review.git");
      const seed = join(tempRoot, "seed");
      const { stdout } = await execFileAsync("git", [
        "-C",
        seed,
        "commit-tree",
        "HEAD^{tree}",
        "-p",
        baseRevision,
        "-m",
        "Proposed change",
      ]);
      const proposed = stdout.trim();
      await execFileAsync("git", ["clone", "--bare", seed, bare]);
      await execFileAsync("git", [
        "-C",
        seed,
        "push",
        bare,
        `${proposed}:refs/heads/proposed`,
      ]);
      await execFileAsync("git", ["-C", bare, "update-server-info"]);
      let head = proposed;
      let headRef = "proposed";
      let fork = false;
      let reviewState = "open";
      let rejectCheckout = false;
      let duringReviewLookup: (() => Promise<unknown>) | undefined;
      const forge = createServer(async (req, res) => {
        const path = new URL(req.url!, "http://localhost").pathname;
        if (/^\/api\/v1\/repos\/review\/(app|context)\/pulls\/17$/.test(path)) {
          const beforeReply = duringReviewLookup;
          duringReviewLookup = undefined;
          await beforeReply?.();
          res.setHeader("Content-Type", "application/json");
          res.end(
            JSON.stringify({
              number: 17,
              title: "Proposed change",
              state: reviewState,
              head: {
                ref: headRef,
                sha: head,
                repo: { id: fork ? 20 : path.includes("/context/") ? 11 : 10 },
              },
              base: { ref: "main", sha: baseRevision },
            }),
          );
          return;
        }
        const file =
          /^\/review\/(?:app|context)\.git\/(HEAD|info\/refs|objects\/[a-z0-9/]+)$/.exec(
            path,
          )?.[1];
        if (file && rejectCheckout) {
          head = baseRevision;
          res.statusCode = 404;
          res.end();
          return;
        }
        const data = file
          ? await readFile(join(bare, file)).catch(() => null)
          : null;
        res.statusCode = data ? 200 : 404;
        res.end(data ?? "");
      });
      await new Promise<void>((resolve) =>
        forge.listen(0, "127.0.0.1", resolve),
      );
      const address = forge.address();
      if (!address || typeof address === "string")
        throw new Error("Missing test forge address");
      const baseUrl = `http://127.0.0.1:${address.port}`;
      const db = database.db;
      const [space] = await db
        .insert(workspaces)
        .values({
          name: "Finding handoff",
          slug: `review-${randomUUID().slice(0, 8)}`,
          capabilities: ["core", "product", "delivery"],
        })
        .returning();
      const id = space!.id;
      const root = `/api/workspaces/${id}`;
      try {
        await db.insert(workspaceMemberships).values([
          { workspaceId: id, userId: engineerId, roles: ["engineer"] },
          { workspaceId: id, userId: teammateId, roles: ["engineer"] },
          { workspaceId: id, userId: viewerId, roles: ["viewer"] },
        ]);
        const [forgeRow] = await db
          .select()
          .from(gitForgeConnections)
          .where(eq(gitForgeConnections.workspaceId, workspaceId));
        const [gitHost] = await db
          .insert(gitForgeConnections)
          .values({
            workspaceId: id,
            provider: "forgejo",
            baseUrl,
            accountId: 1,
            accountUsername: forgeRow!.accountUsername,
            apiTokenEncrypted: forgeRow!.apiTokenEncrypted,
            webhookSecretEncrypted: forgeRow!.webhookSecretEncrypted,
          })
          .returning();
        const [bot] = await db
          .select()
          .from(workspaceAgentProfiles)
          .where(eq(workspaceAgentProfiles.id, _botProfileId));
        const [profile] = await db
          .insert(workspaceAgentProfiles)
          .values({
            workspaceId: id,
            scope: "workspace_bot",
            name: bot!.name,
            provider: bot!.provider,
            model: bot!.model,
            baseUrl: bot!.baseUrl,
            encryptedCredential: bot!.encryptedCredential,
            enabled: true,
            createdByUserId: engineerId,
          })
          .returning();
        const [appRepo, contextRepo] = await db
          .insert(repositoryConnections)
          .values(
            (["primary_application", "context"] as const).map((kind, index) => {
              const fullName =
                kind === "context" ? "review/context" : "review/app";
              return {
                workspaceId: id,
                kind,
                gitForgeConnectionId: gitHost!.id,
                externalRepositoryId: index + 10,
                fullName,
                url: `${baseUrl}/${fullName}.git`,
                defaultBranch: "main",
                ref: "main",
                currentRevision: baseRevision,
              };
            }),
          )
          .returning();
        const post = (path: string, payload: object, cookie = engineerCookie) =>
          app.inject({
            method: "POST",
            url: `${root}${path}`,
            headers: { cookie, origin: "http://web.test" },
            payload,
          });
        const get = (path: string, cookie = engineerCookie) =>
          app.inject({
            url: `${root}${path}`,
            headers: { cookie },
          });
        let applicationThread: string | undefined;
        for (const repo of [appRepo!, contextRepo!]) {
          const [review] = await db
            .insert(codeReviews)
            .values({
              workspaceId: id,
              createdByUserId: engineerId,
              mode: "human",
              baseRevision,
              headRevision: proposed,
              pullRequestNumber: 17,
              pullRequestUrl: `${baseUrl}/${repo.fullName}/pulls/17`,
              repositoryPin: {
                kind: repo.kind,
                connectionId: repo.id,
                forgeId: gitHost!.id,
                externalRepositoryId: repo.externalRepositoryId,
                sourceGeneration: repo.sourceGeneration,
              },
              mergeAdvice: "Discuss the finding.",
              summary: "One finding.",
              model: "test",
              status: "completed",
            })
            .returning();
          const [finding] = await db
            .insert(codeReviewFindings)
            .values({
              workspaceId: id,
              reviewId: review!.id,
              severity: "low",
              title: "Check the reviewed passage",
              body: "Review the proposed text.",
              filePath: "README.md",
              startLine: 1,
              endLine: 1,
            })
            .returning();
          const findingPath = `/code-reviews/findings/${finding!.id}`;
          const target = {
            findingId: finding!.id,
            expectedHeadRevision: proposed,
            expectedDecisionVersion: 0,
          };
          expect((await get(findingPath)).json()).toMatchObject({
            threads: [],
            messages: [],
          });
          duringReviewLookup = async () => {
            duringReviewLookup = async () => {
              head = baseRevision;
            };
          };
          const movedDuringCheckout = await post("/workbench/threads", {
            finding: target,
          });
          expect(movedDuringCheckout.statusCode, movedDuringCheckout.body).toBe(
            409,
          );
          expect(movedDuringCheckout.json().error.code).toBe(
            "review_head_changed",
          );
          head = proposed;
          rejectCheckout = true;
          const vanishedHead = await post("/workbench/threads", {
            finding: target,
          });
          expect(vanishedHead.statusCode, vanishedHead.body).toBe(409);
          expect(vanishedHead.json().error.code).toBe("review_head_changed");
          rejectCheckout = false;
          head = proposed;
          const started = await post("/workbench/threads", { finding: target });
          expect(started.statusCode, started.body).toBe(201);
          const threadId = started.json().id as string;
          const threadPath = `/workbench/threads/${threadId}`;
          expect(
            (await get(`${findingPath}?head=${proposed}`)).json().threads,
          ).toEqual([{ number: started.json().number, title: "New thread" }]);
          if (repo.kind === "primary_application") applicationThread = threadId;
          else {
            const wrong = await post(
              `/workbench/threads/${applicationThread}/messages`,
              {
                content: "Wrong repository",
                requestId: randomUUID(),
                finding: target,
              },
            );
            expect(wrong.statusCode, wrong.body).toBe(409);
            expect(wrong.json().error.code).toBe("finding_source_changed");
          }
          const requestId = randomUUID();
          const message = {
            content: "Can you explain the impact before changing it?",
            requestId,
            finding: target,
          };
          const denied = await post(
            `${threadPath}/messages`,
            message,
            viewerCookie,
          );
          expect(denied.statusCode, denied.body).toBe(403);
          head = baseRevision;
          const stale = await post(`${threadPath}/messages`, message);
          expect(stale.statusCode, stale.body).toBe(409);
          expect(stale.json().error.code).toBe("review_head_changed");
          head = "e".repeat(40);
          expect(
            (await get(`${findingPath}?head=${head}`)).json().threads,
          ).toEqual([]);
          const outdatedCheckout = await post(`${threadPath}/messages`, {
            ...message,
            requestId: randomUUID(),
            finding: { ...target, expectedHeadRevision: head },
          });
          expect(outdatedCheckout.statusCode, outdatedCheckout.body).toBe(409);
          expect(outdatedCheckout.json().error.code).toBe(
            "workbench_head_outdated",
          );
          head = proposed;
          const engineerMembership = and(
            eq(workspaceMemberships.workspaceId, id),
            eq(workspaceMemberships.userId, engineerId),
          );
          duringReviewLookup = () =>
            db
              .update(workspaceMemberships)
              .set({ roles: ["viewer"] })
              .where(engineerMembership);
          try {
            const revoked = await post(`${threadPath}/messages`, {
              ...message,
              requestId: randomUUID(),
            });
            expect(revoked.statusCode, revoked.body).toBe(403);
          } finally {
            duringReviewLookup = undefined;
            await db
              .update(workspaceMemberships)
              .set({ roles: ["engineer"] })
              .where(engineerMembership);
          }
          const push = vi
            .spyOn(workbench, "commitAndPushWorktree")
            .mockImplementation(async ({ beforePush }) => {
              await beforePush?.(proposed);
              return { committed: true, headSha: proposed };
            });
          try {
            fork = true;
            expect(
              (await post(`${threadPath}/push-pr`, {})).json().error.code,
            ).toBe("review_branch_unavailable");
            fork = false;
            headRef = "main";
            expect(
              (await post(`${threadPath}/push-pr`, {})).json().error.code,
            ).toBe("review_branch_unavailable");
            expect(push).not.toHaveBeenCalled();
            headRef = "proposed";
            const session = await createSession(db, engineerId);
            duringReviewLookup = () => revokeSession(db, session.token);
            const revokedPush = await post(
              `${threadPath}/push-pr`,
              {},
              `${sessionCookieName}=${session.token}`,
            );
            expect(revokedPush.statusCode, revokedPush.body).toBe(401);
            expect(push).not.toHaveBeenCalled();
            push.mockImplementationOnce(async ({ beforePush }) => {
              reviewState = "closed";
              await beforePush?.(proposed);
              throw new Error("The push must stop when the review closes");
            });
            const closedBeforePush = await post(`${threadPath}/push-pr`, {});
            expect(closedBeforePush.statusCode, closedBeforePush.body).toBe(
              409,
            );
            expect(closedBeforePush.json().error.code).toBe(
              "review_head_changed",
            );
            reviewState = "open";
            push.mockClear();
            const pushed = await post(
              `${threadPath}/push-pr`,
              {},
              teammateCookie,
            );
            expect(pushed.statusCode, pushed.body).toBe(200);
            expect(push).toHaveBeenCalledExactlyOnceWith(
              expect.objectContaining({
                author: {
                  name: "PAT Teammate",
                  email: "werkli@werkli.invalid",
                },
                branch: "proposed",
                expectedBranchHead: proposed,
                repositoryUrl: `${baseUrl}/${repo.fullName}.git`,
              }),
            );
          } finally {
            push.mockRestore();
          }

          const constraint = `reject_${requestId.replaceAll("-", "")}`;
          await database.pool.query(
            `ALTER TABLE workbench_message_requests ADD CONSTRAINT ${constraint} CHECK (request_id <> '${requestId}' OR submission_id IS NULL)`,
          );
          try {
            const lost = await post(`${threadPath}/messages`, message);
            expect(lost.statusCode, lost.body).toBe(500);
          } finally {
            await database.pool.query(
              `ALTER TABLE workbench_message_requests DROP CONSTRAINT ${constraint}`,
            );
          }
          const openFinding = await get(findingPath);
          expect(openFinding.json().review.findings[0].decision).toBe("open");
          const runId = randomUUID();
          await db
            .update(codeReviewFindings)
            .set({
              rechecks: [
                {
                  runId,
                  headRevision: proposed,
                  verdict: "open",
                  reason: "Concern remains.",
                },
              ],
            })
            .where(eq(codeReviewFindings.id, finding!.id));
          const decide = {
            expectedDecisionVersion: 0,
            expectedRecheckRunId: runId,
          };
          for (const decision of ["fixed", "dismissed"]) {
            const blank = await post(
              `${findingPath}/decision`,
              { ...decide, decision, note: " " },
              teammateCookie,
            );
            expect(blank.statusCode, blank.body).toBe(400);
          }
          const [fixed, competing] = await Promise.all([
            post(
              `${findingPath}/decision`,
              { ...decide, decision: "fixed", note: "Verified manually." },
              teammateCookie,
            ),
            post(`${findingPath}/decision`, {
              ...decide,
              decision: "dismissed",
              note: "Out of scope.",
            }),
          ]);
          expect([fixed.statusCode, competing.statusCode].sort()).toEqual([
            200, 409,
          ]);
          const winner = fixed.statusCode === 200 ? fixed : competing;
          expect(winner.json().decisionHistory).toEqual([
            expect.objectContaining({
              decision: winner.json().decision,
              note:
                fixed.statusCode === 200
                  ? "Verified manually."
                  : "Out of scope.",
              actorId: fixed.statusCode === 200 ? teammateId : engineerId,
              actorName: expect.any(String),
              decidedAt: expect.any(String),
              inspectedRevision: proposed,
              recheckRunId: runId,
            }),
          ]);
          const rejected = await post(`${threadPath}/messages`, {
            ...message,
            requestId: randomUUID(),
          });
          expect(rejected.statusCode, rejected.body).toBe(409);
          expect(rejected.json().error.code).toBe("finding_changed");

          await workbench.closeInteractiveSession(threadId);
          const retried = await post(`${threadPath}/messages`, message);
          expect(retried.statusCode, retried.body).toBe(202);
          expect(
            (await post(`${threadPath}/messages`, message)).json(),
          ).toEqual(retried.json());
          await expect
            .poll(
              async () =>
                (await get(findingPath, teammateCookie)).json().messages,
            )
            .toHaveLength(1);
          const links = (await get(findingPath, teammateCookie)).json()
            .messages;
          const entryPath = `${threadPath}/entries/${links[0].message}`;
          const entry = await get(entryPath, teammateCookie);
          expect(entry.statusCode, entry.body).toBe(200);
          expect(
            entry
              .json()
              .items.filter((item: { kind: string }) => item.kind === "user"),
          ).toEqual([
            expect.objectContaining({
              submittedText: message.content,
              author: expect.objectContaining({ id: engineerId }),
              findingId: finding!.id,
            }),
          ]);
          expect((await get(findingPath)).json().review).toMatchObject({
            id: review!.id,
            headRevision: proposed,
            connectionId: repo.id,
          });
          const reopened = await post(`${findingPath}/decision`, {
            ...decide,
            expectedDecisionVersion: 1,
            decision: "open",
          });
          expect(reopened.statusCode, reopened.body).toBe(200);
          expect(reopened.json().decisionHistory).toEqual([
            winner.json().decisionHistory[0],
            expect.objectContaining({ decision: "open", actorId: engineerId }),
          ]);
          const outOfDate = await post(`${threadPath}/messages`, {
            ...message,
            requestId: randomUUID(),
          });
          expect(outOfDate.statusCode, outOfDate.body).toBe(409);
          expect(outOfDate.json().error.code).toBe("finding_changed");
          const [unchanged] = await db
            .select()
            .from(repositoryConnections)
            .where(eq(repositoryConnections.id, repo.id));
          expect(unchanged?.currentRevision).toBe(baseRevision);

          if (repo.kind === "context") {
            reviewState = "closed";
            const closed = await get(threadPath);
            expect(closed.statusCode, closed.body).toBe(200);
            expect(closed.json().thread).toMatchObject({
              pullRequestClosed: true,
              reviewPushAvailable: false,
            });
            await workbench.closeInteractiveSession(threadId);
            await db
              .update(workspaceAgentProfiles)
              .set({ scope: "user_agent", ownerUserId: engineerId })
              .where(eq(workspaceAgentProfiles.id, profile!.id));
            const sharedEntry = await get(entryPath, teammateCookie);
            expect(sharedEntry.statusCode, sharedEntry.body).toBe(200);
            expect(sharedEntry.json().linkId).toBe(links[0].message);
            expect(
              (await get(findingPath, teammateCookie)).json().messages,
            ).toEqual([]);
          } else {
            await workbench.closeInteractiveSession(threadId);
          }
        }
      } finally {
        await db.delete(workspaces).where(eq(workspaces.id, id));
        await new Promise<void>((resolve) => forge.close(() => resolve()));
      }
    }, 60_000);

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

      const requestId = randomUUID();
      const attachment = await app.inject({
        method: "POST",
        url: `/api/workspaces/${workspaceId}/workbench/threads/${idleThreadId}/attachments?name=notes.txt`,
        headers: {
          cookie: engineerCookie,
          origin: "http://web.test",
          "content-type": "application/octet-stream",
        },
        payload: Buffer.from("notes"),
      });
      expect(attachment.statusCode, attachment.body).toBe(201);
      const firstSend = (id: string = requestId) =>
        app.inject({
          method: "POST",
          url: `/api/workspaces/${workspaceId}/workbench/threads/${idleThreadId}/messages`,
          headers: { authorization: `Bearer ${writeToken}` },
          payload: {
            requestId: id,
            attachmentIds: [attachment.json().id],
            content: "Fix OAuth redirect handling\nDetails on second line",
            mode: "follow-up",
            agentProfileId: secondBotProfileId,
          },
        });
      const rejectSubmissionIdConstraint = `reject_${requestId.replaceAll("-", "")}`;
      await database.pool.query(
        `ALTER TABLE workbench_message_requests ADD CONSTRAINT ${rejectSubmissionIdConstraint} CHECK (request_id <> '${requestId}' OR submission_id IS NULL)`,
      );
      try {
        expect((await firstSend()).statusCode).toBe(500);
      } finally {
        await database.pool.query(
          `ALTER TABLE workbench_message_requests DROP CONSTRAINT ${rejectSubmissionIdConstraint}`,
        );
      }
      await workbench.closeInteractiveSession(idleThreadId);
      await ageReservedUpload(idleThreadId, attachment.json().id, requestId);
      const archive = join(
        tempRoot,
        "worktrees-root",
        workspaceId,
        "sessions",
        idleThreadId,
        "attachments",
      );
      const marker = `${attachment.json().id}.meta.json.${engineerId}.${requestId}`;
      const cleanupError = vi.fn();
      await startWorkbenchAttachmentSweeper(
        join(tempRoot, "worktrees-root"),
        cleanupError,
      )();
      expect(cleanupError).not.toHaveBeenCalled();
      expect(existsSync(join(archive, "reserved", marker))).toBe(false);
      expect(
        existsSync(
          join(archive, "claimed", `${attachment.json().id}.meta.json`),
        ),
      ).toBe(true);
      const reopened = await app.inject({
        url: `/api/workspaces/${workspaceId}/workbench/threads/${idleThreadId}`,
        headers: { authorization: `Bearer ${readToken}` },
      });
      expect(reopened.statusCode, reopened.body).toBe(200);
      expect(reopened.json().thread).toMatchObject({
        agentProfileId: secondBotProfileId,
        activeModel: "gpt-4.1-mini",
      });
      const receiptUrl = `/api/workspaces/${workspaceId}/workbench/threads/${idleThreadId}/messages/${requestId.toUpperCase()}`;
      const unfinished = await app.inject({
        url: receiptUrl,
        headers: { authorization: `Bearer ${writeToken}` },
      });
      expect(unfinished.statusCode, unfinished.body).toBe(404);
      expect(unfinished.json().error.code).toBe("message_not_found");
      const [firstMsgRes, retry] = await Promise.all([
        firstSend(requestId.toUpperCase()),
        firstSend(),
      ]);
      expect(retry.json()).toEqual(firstMsgRes.json());
      expect(firstMsgRes.statusCode).toBe(202);
      const download = await app.inject({
        url: `/api/workspaces/${workspaceId}/workbench/threads/${idleThreadId}/attachments/${attachment.json().id}`,
        headers: { cookie: engineerCookie },
      });
      expect(download.statusCode).toBe(200);
      expect(download.body).toBe("notes");
      expect(download.headers["cache-control"]).toContain("no-store");
      const savedLink = () =>
        app.inject({
          url: `/api/workspaces/${workspaceId}/workbench/threads/${idleThreadId}/attachments/${attachment.json().id}`,
          headers: { cookie: teammateCookie },
        });
      expect((await savedLink()).body).toBe("notes");
      await database.db
        .update(workspaceAgentProfiles)
        .set({ scope: "user_agent", ownerUserId: engineerId })
        .where(eq(workspaceAgentProfiles.id, secondBotProfileId));
      try {
        const shared = await savedLink();
        expect(shared.statusCode, shared.body).toBe(200);
        expect(shared.body).toBe("notes");
      } finally {
        await database.db
          .update(workspaceAgentProfiles)
          .set({ scope: "workspace_bot", ownerUserId: null })
          .where(eq(workspaceAgentProfiles.id, secondBotProfileId));
      }
      expect(firstMsgRes.json().model).toBe("gpt-4.1-mini");
      const receipt = await app.inject({
        method: "GET",
        url: receiptUrl,
        headers: { authorization: `Bearer ${writeToken}` },
      });
      expect(receipt.statusCode, receipt.body).toBe(200);
      expect(receipt.json()).toMatchObject({
        submissionId: firstMsgRes.json().submissionId,
        status: expect.stringMatching(/^(queued|placed|done|unanswered)$/),
      });
      expect(
        (
          await app.inject({
            method: "GET",
            url: receiptUrl,
            headers: { authorization: `Bearer ${viewerWriteToken}` },
          })
        ).statusCode,
      ).toBe(403);

      const teammateReceipt = await app.inject({
        method: "GET",
        url: receiptUrl,
        headers: { authorization: `Bearer ${teammateWriteToken}` },
      });
      expect(teammateReceipt.statusCode).toBe(404);
      expect(teammateReceipt.json().error.code).toBe("message_not_found");
      const sendOnly = await createPat(engineerCookie, "send without history", [
        "workbench:write",
      ]);
      for (const url of [receiptUrl, `${receiptUrl}?afterEntryId=0`]) {
        const historyReceipt = await app.inject({
          method: "GET",
          url,
          headers: { authorization: `Bearer ${sendOnly}` },
        });
        expect(historyReceipt.statusCode).toBe(403);
        expect(historyReceipt.json().error.code).toBe("insufficient_scope");
      }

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
      expect(
        detailBody!.view.items.filter((item) => item.kind === "user"),
      ).toHaveLength(1);
      expect(userItem?.author?.id).toBe(engineerId);
      expect(userItem?.author?.name).toBe("PAT Engineer");

      const messageAudits = await database.db
        .select()
        .from(auditEvents)
        .where(
          and(
            eq(auditEvents.workspaceId, workspaceId),
            eq(auditEvents.action, "workbench.thread_message_sent"),
            eq(auditEvents.targetId, idleThreadId),
          ),
        );
      expect(messageAudits.map((event) => event.actorId)).toEqual([engineerId]);
      const followUp = await app.inject({
        method: "POST",
        url: `/api/workspaces/${workspaceId}/workbench/threads/${idleThreadId}/messages`,
        headers: { authorization: `Bearer ${writeToken}` },
        payload: { content: "Continue with the current model" },
      });
      expect(followUp.statusCode, followUp.body).toBe(202);
      expect(followUp.json().model).toBe("gpt-4.1-mini");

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

      const personalUrl = `/api/workspaces/${workspaceId}/workbench/threads/${personalThreadId}`;
      for (const cached of [true, false]) {
        if (!cached) await workbench.closeInteractiveSession(personalThreadId);
        for (const path of [personalUrl, `${personalUrl}/entries`]) {
          const shared = await app.inject({
            url: path,
            headers: { cookie: teammateCookie },
          });
          expect(shared.statusCode, shared.body).toBe(200);
          if (path === personalUrl)
            expect(shared.json()).toMatchObject({
              thread: { profileRestriction: "private" },
              diff: expect.any(Object),
              canSwitchPersonalAgent: true,
            });
        }
        const stream = await app.inject({
          url: `${personalUrl}/stream`,
          headers: { cookie: teammateCookie },
        });
        expect(stream.json().error?.code).toBe("agent_profile_required");
        expect(
          Boolean(
            await workbench.getCachedInteractiveSession(personalThreadId),
          ),
        ).toBe(cached);
      }
      const ownerRead = await app.inject({
        url: personalUrl,
        headers: { cookie: engineerCookie },
      });
      expect(ownerRead.statusCode, ownerRead.body).toBe(200);
      const teammateHeaders = { authorization: `Bearer ${teammateWriteToken}` };
      const rename = await app.inject({
        method: "PATCH",
        url: personalUrl,
        headers: teammateHeaders,
        payload: { title: "Shared title" },
      });
      expect(rename.statusCode, rename.body).toBe(200);
      const mixed = await app.inject({
        method: "PATCH",
        url: personalUrl,
        headers: teammateHeaders,
        payload: { title: "Forbidden change", status: "settled" },
      });
      expect(mixed.json().error?.code, mixed.body).toBe(
        "agent_profile_required",
      );
      const [unchanged] = await database.db
        .select()
        .from(interactiveThreads)
        .where(eq(interactiveThreads.id, personalThreadId));
      expect(unchanged).toMatchObject({
        title: "Shared title",
        status: "active",
      });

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
      await database.db
        .update(workspaceAgentProfiles)
        .set({ enabled: false })
        .where(eq(workspaceAgentProfiles.id, engineerPersonalProfileId));
      try {
        for (const [cookie, restriction] of [
          [engineerCookie, "disabled"],
          [teammateCookie, "private"],
        ] as const) {
          const list = await app.inject({
            url: `/api/workspaces/${workspaceId}/workbench/threads`,
            headers: { cookie },
          });
          expect(
            list
              .json()
              .find((row: { id: string }) => row.id === personalThreadId)
              ?.profileRestriction,
          ).toBe(restriction);
          const reset = await app.inject({
            method: "POST",
            url: `${personalUrl}/reset`,
            headers: { cookie, origin: "http://web.test" },
            payload: {},
          });
          expect(reset.json().error?.code, reset.body).toBe(
            "agent_profile_required",
          );
        }
        await workbench.closeInteractiveSession(personalThreadId);
        const disabled = await app.inject({
          url: personalUrl,
          headers: { cookie: teammateCookie },
        });
        expect(disabled.json().error?.code).toBe("agent_profile_required");
        const switchProfile = (cookie: string) =>
          app.inject({
            method: "PATCH",
            url: personalUrl,
            headers: { cookie, origin: "http://web.test" },
            payload: { agentProfileId: _botProfileId },
          });
        expect((await switchProfile(teammateCookie)).json().error?.code).toBe(
          "agent_profile_required",
        );
        const switched = await switchProfile(engineerCookie);
        expect(switched.statusCode, switched.body).toBe(200);
        expect(
          await workbench.getCachedInteractiveSession(personalThreadId),
        ).toBeUndefined();
        const nextDetail = await app.inject({
          url: personalUrl,
          headers: { cookie: teammateCookie },
        });
        expect(nextDetail.json().thread?.agentProfileId, nextDetail.body).toBe(
          _botProfileId,
        );
      } finally {
        await database.db
          .update(workspaceAgentProfiles)
          .set({ enabled: true })
          .where(eq(workspaceAgentProfiles.id, engineerPersonalProfileId));
      }
    });

    test.each(["warm", "cold", "settled"])(
      "continues a colleague's %s thread with the sender's personal agent",
      async (state) => {
        const root = `/api/workspaces/${workspaceId}/workbench/threads`;
        const headers = { cookie: engineerCookie, origin: "http://web.test" };
        const created = await app.inject({
          method: "POST",
          url: root,
          headers,
          payload: { agentProfileId: engineerPersonalProfileId },
        });
        const { id } = created.json();
        const url = `${root}/${id}`;
        if (state === "cold") await workbench.closeInteractiveSession(id);
        const owner = { ...headers, cookie: _ownerCookie };
        if (state === "cold") {
          await database.db.insert(workbenchQuestionHistory).values({
            threadId: id,
            entryId: 1,
            journalIdentity: "different-journal",
            items: [],
          });
          const entries = await app.inject({
            url: `${url}/entries`,
            headers: owner,
          });
          expect(entries.json().error?.code, entries.body).toBe("history_only");
          await database.db
            .delete(workbenchQuestionHistory)
            .where(eq(workbenchQuestionHistory.threadId, id));
        }
        if (state === "settled") {
          const settle = await app.inject({
            method: "PATCH",
            url,
            headers,
            payload: { status: "settled" },
          });
          expect(settle.statusCode, settle.body).toBe(200);
        }
        const changeProfile = () =>
          app.inject({
            method: "PATCH",
            url,
            headers: owner,
            payload: {
              agentProfileId: ownerPersonalProfileId,
              expectedAgentProfileId: engineerPersonalProfileId,
            },
          });
        if (state === "warm") {
          const handle = (await workbench.getCachedInteractiveSession(id))!;
          const spy = vi
            .spyOn(workbench, "readThreadLiveStatus")
            .mockResolvedValue({ pendingQuestionCount: 0, busy: true });
          try {
            const blocked = await changeProfile();
            expect(blocked.json().error?.code, blocked.body).toBe(
              "model_switch_busy",
            );
            expect(handle.getModel().agentProfileId).toBe(
              engineerPersonalProfileId,
            );
          } finally {
            spy.mockRestore();
          }
        }
        const change = await changeProfile();
        expect(change.statusCode, change.body).toBe(200);
        if (state === "settled") {
          expect(change.json().status).toBe("settled");
          const reopen = await app.inject({
            method: "PATCH",
            url,
            headers: owner,
            payload: { status: "active" },
          });
          expect(reopen.statusCode, reopen.body).toBe(200);
        }
        const stale = await changeProfile();
        expect(stale.statusCode, stale.body).toBe(409);
        expect(stale.json().error.code).toBe("thread_changed");
        const [event] = await database.db
          .select()
          .from(auditEvents)
          .where(
            and(
              eq(auditEvents.action, "workbench.thread_profile_changed"),
              eq(auditEvents.targetId, id),
            ),
          );
        expect(event).toMatchObject({
          actorId: ownerId,
          metadata: {
            previousProfileId: engineerPersonalProfileId,
            agentProfileId: ownerPersonalProfileId,
          },
        });
        const staleMessage = await app.inject({
          method: "POST",
          url: `${url}/messages`,
          headers,
          payload: {
            content: "From the previous composer",
            agentProfileId: engineerPersonalProfileId,
          },
        });
        expect(staleMessage.json().error?.code).toBe("agent_profile_required");
        const sent = await app.inject({
          method: "POST",
          url: `${url}/messages`,
          headers: owner,
          payload: {
            content: "Continue the investigation",
            agentProfileId: ownerPersonalProfileId,
          },
        });
        expect(sent.statusCode, sent.body).toBe(202);
        expect(
          (await workbench.getCachedInteractiveSession(id))?.getModel()
            .agentProfileId,
        ).toBe(ownerPersonalProfileId);
        const denied = await app.inject({
          method: "POST",
          url: `${url}/messages`,
          headers,
          payload: { content: "Use the other member's agent" },
        });
        expect(denied.json().error?.code).toBe("agent_profile_required");
        await workbench.closeInteractiveSession(id);
        const shared = await app.inject({ url, headers });
        expect(shared.statusCode, shared.body).toBe(200);
        expect(shared.json().view.items).toContainEqual(
          expect.objectContaining({
            kind: "user",
            text: "Continue the investigation",
          }),
        );
        expect(await workbench.getCachedInteractiveSession(id)).toBeUndefined();
      },
    );

    test.each(["messages", "retry"])(
      "opens a cold disabled profile with the authorized replacement for %s",
      async (action) => {
        const root = `/api/workspaces/${workspaceId}/workbench/threads`;
        const headers = { cookie: engineerCookie, origin: "http://web.test" };
        const created = await app.inject({
          method: "POST",
          url: root,
          headers,
          payload: { agentProfileId: engineerPersonalProfileId },
        });
        expect(created.statusCode, created.body).toBe(201);
        const id = created.json().id;
        await workbench.closeInteractiveSession(id);
        await database.db
          .update(workspaceAgentProfiles)
          .set({ enabled: false })
          .where(eq(workspaceAgentProfiles.id, engineerPersonalProfileId));
        try {
          const request = (cookie: string, agentProfileId: string) =>
            app.inject({
              method: "POST",
              url: `${root}/${id}/${action}`,
              headers: { ...headers, cookie },
              payload: {
                agentProfileId,
                ...(action === "messages"
                  ? { content: "Review this change" }
                  : {}),
              },
            });
          for (const [cookie, profile] of [
            [teammateCookie, secondBotProfileId],
            [engineerCookie, ownerPersonalProfileId],
          ] as const) {
            expect((await request(cookie, profile)).json().error?.code).toBe(
              "agent_profile_required",
            );
            expect(
              await workbench.getCachedInteractiveSession(id),
            ).toBeUndefined();
          }
          const result = await request(engineerCookie, secondBotProfileId);
          expect(result.statusCode, result.body).toBe(202);
          expect(result.json()).toMatchObject({
            model: "gpt-4.1-mini",
            submissionId: expect.any(String),
          });
          expect(
            (await workbench.getCachedInteractiveSession(id))?.getModel()
              .agentProfileId,
          ).toBe(secondBotProfileId);
          const [saved] = await database.db
            .select()
            .from(interactiveThreads)
            .where(eq(interactiveThreads.id, id));
          expect(saved?.agentProfileId).toBe(secondBotProfileId);
        } finally {
          await workbench.closeInteractiveSession(id);
          await database.db
            .update(workspaceAgentProfiles)
            .set({ enabled: true })
            .where(eq(workspaceAgentProfiles.id, engineerPersonalProfileId));
        }
      },
    );

    test.each(["abort", "answer"])(
      "checks the journal-accepted profile before a teammate can %s on a cached handle",
      async (firstAction) => {
        const threads = `/api/workspaces/${workspaceId}/workbench/threads`;
        const ownerHeaders = { authorization: `Bearer ${writeToken}` };
        const otherHeaders = { authorization: `Bearer ${teammateWriteToken}` };
        const otherCookie = {
          cookie: teammateCookie,
          origin: "http://web.test",
        };
        const created = await app.inject({
          method: "POST",
          url: threads,
          headers: ownerHeaders,
          payload: { agentProfileId: _botProfileId },
        });
        expect(created.statusCode).toBe(201);
        const threadId = created.json().id;
        const url = `${threads}/${threadId}`;
        const requestId = randomUUID();
        const constraint = `reject_${requestId.replaceAll("-", "")}`;
        await database.pool.query(
          `ALTER TABLE workbench_message_requests ADD CONSTRAINT ${constraint} CHECK (request_id <> '${requestId}' OR submission_id IS NULL)`,
        );
        try {
          const accepted = await app.inject({
            method: "POST",
            url: `${url}/messages`,
            headers: ownerHeaders,
            payload: {
              requestId,
              content: "Review privately",
              agentProfileId: engineerPersonalProfileId,
            },
          });
          expect(accepted.statusCode).toBe(500);
        } finally {
          await database.pool.query(
            `ALTER TABLE workbench_message_requests DROP CONSTRAINT ${constraint}`,
          );
        }

        const profileId = async () =>
          (
            await database.db
              .select({ id: interactiveThreads.agentProfileId })
              .from(interactiveThreads)
              .where(eq(interactiveThreads.id, threadId))
          )[0]?.id;
        expect(await profileId()).toBe(_botProfileId);
        const handle = await workbench.getOrOpenInteractiveSession(
          threadId,
          async () => {
            throw new Error("Expected cached session");
          },
        );
        expect(handle.getModel().agentProfileId).toBe(
          engineerPersonalProfileId,
        );
        const abort = vi.spyOn(handle, "abort");
        const respond = vi.spyOn(handle, "respond");
        const abortRequest = {
          method: "POST",
          url: `${url}/abort`,
          headers: otherHeaders,
        } as const;
        const questionRequest = {
          method: "POST",
          url: `${url}/questions/1/respond`,
          headers: otherHeaders,
          payload: { kind: "dismissed" },
        } as const;
        const denied = await app.inject(
          firstAction === "abort" ? abortRequest : questionRequest,
        );
        expect(denied.json().error?.code, denied.body).toBe(
          "agent_profile_required",
        );
        expect(await profileId()).toBe(engineerPersonalProfileId);
        for (const request of [
          firstAction === "abort" ? questionRequest : abortRequest,
          {
            method: "PATCH",
            url,
            headers: otherHeaders,
            payload: { agentProfileId: _botProfileId },
          },
          {
            method: "PATCH",
            url,
            headers: otherHeaders,
            payload: { status: "settled" },
          },
          {
            method: "POST",
            url: `${url}/messages`,
            headers: otherHeaders,
            payload: {
              content: "Use a different profile",
              agentProfileId: _botProfileId,
            },
          },
          {
            method: "POST",
            url: `${url}/retry`,
            headers: otherCookie,
            payload: { agentProfileId: _botProfileId },
          },
          {
            method: "POST",
            url: `${url}/compact`,
            headers: otherCookie,
            payload: {},
          },
          {
            method: "POST",
            url: `${url}/reset`,
            headers: otherCookie,
            payload: {},
          },
          { method: "DELETE", url, headers: otherCookie },
        ] as const) {
          const result = await app.inject(request);
          expect(result.json().error?.code, result.body).toBe(
            "agent_profile_required",
          );
        }
        const mcp = await app.inject({
          method: "POST",
          url: `/api/workspaces/${workspaceId}/mcp`,
          headers: otherCookie,
          payload: {
            jsonrpc: "2.0",
            id: 1,
            method: "tools/call",
            params: { name: "abort_workbench_thread", arguments: { threadId } },
          },
        });
        expect(mcp.json().error?.message).toContain(
          "agent profile is unavailable",
        );
        expect(abort).not.toHaveBeenCalled();
        expect(respond).not.toHaveBeenCalled();
        const ownerAbort = await app.inject({
          ...abortRequest,
          headers: ownerHeaders,
        });
        expect(ownerAbort.statusCode, ownerAbort.body).toBe(200);
        expect(abort).toHaveBeenCalledOnce();
      },
    );

    test("admits concurrent messages without exhausting the database pool", async () => {
      const headers = { authorization: `Bearer ${writeToken}` };
      const threadsUrl = `/api/workspaces/${workspaceId}/workbench/threads`;
      const created = await app.inject({
        method: "POST",
        url: threadsUrl,
        headers,
        payload: {},
      });
      expect(created.statusCode).toBe(201);
      const replies = await Promise.all(
        Array.from({ length: 12 }, (_, i) =>
          app.inject({
            method: "POST",
            url: `${threadsUrl}/${created.json().id}/messages`,
            headers,
            payload: {
              requestId: randomUUID(),
              content: `Review item ${i + 1}`,
            },
          }),
        ),
      );
      expect(replies.map((reply) => reply.statusCode)).toEqual(
        Array(12).fill(202),
      );
      expect(
        new Set(replies.map((reply) => reply.json().submissionId)).size,
      ).toBe(12);
    });

    test("a retry after failed admission uses the currently selected model", async () => {
      const headers = { authorization: `Bearer ${writeToken}` };
      const root = `/api/workspaces/${workspaceId}/workbench/threads`;
      const created = await app.inject({
        method: "POST",
        url: root,
        headers,
        payload: { agentProfileId: _botProfileId },
      });
      expect(created.statusCode).toBe(201);
      const id = created.json().id;
      const url = `${root}/${id}`;
      const opened = await app.inject({
        url,
        headers: { authorization: `Bearer ${readToken}` },
      });
      expect(opened.statusCode).toBe(200);
      const handle = await workbench.getOrOpenInteractiveSession(
        id,
        async () => {
          throw new Error("Expected an open thread");
        },
      );
      const payload = {
        content: "Describe this change",
        requestId: randomUUID(),
      };
      const send = () =>
        app.inject({
          method: "POST",
          url: `${url}/messages`,
          headers,
          payload,
        });
      const submit = vi
        .spyOn(handle, "submit")
        .mockRejectedValueOnce(new Error("Admission failed"));
      try {
        expect((await send()).statusCode).toBe(500);
      } finally {
        submit.mockRestore();
      }
      const switched = await app.inject({
        method: "PATCH",
        url,
        headers,
        payload: { agentProfileId: secondBotProfileId },
      });
      expect(switched.statusCode).toBe(200);
      const retried = await send();
      expect(retried.statusCode).toBe(202);
      expect(retried.json().model).toBe("gpt-4.1-mini");
      expect(handle.getModel().model).toBe(retried.json().model);
      const mcpRetry = await app.inject({
        method: "POST",
        url: `/api/workspaces/${workspaceId}/mcp`,
        headers: { cookie: engineerCookie, origin: "http://web.test" },
        payload: {
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: {
            name: "send_workbench_message",
            arguments: { threadId: id, ...payload },
          },
        },
      });
      expect(mcpRetry.json().error).toBeUndefined();
      expect(
        JSON.parse(mcpRetry.json().result.content[0].text).submissionId,
      ).toBe(retried.json().submissionId);
    });

    test.each([
      "same request",
      "new message",
      "implicit retry",
      "profile patch",
      "teammate compact",
      "teammate compact after journal lookup failure",
    ] as const)(
      "recovers a failed model-switch admission: %s",
      async (recovery) => {
        const headers = { authorization: `Bearer ${writeToken}` };
        const threads = `/api/workspaces/${workspaceId}/workbench/threads`;
        const created = await app.inject({
          method: "POST",
          url: threads,
          headers,
          payload: { agentProfileId: _botProfileId },
        });
        expect(created.statusCode).toBe(201);
        const id = created.json().id;
        const url = `${threads}/${id}`;
        const opened = await app.inject({
          url,
          headers: { authorization: `Bearer ${readToken}` },
        });
        expect(opened.statusCode).toBe(200);
        const getCachedHandle = () =>
          workbench.getOrOpenInteractiveSession(id, async () => {
            throw new Error("Expected an open thread");
          });
        const handle = await getCachedHandle();
        const originalModel = "gpt-4o-mini";
        const compact = recovery.startsWith("teammate compact");
        const personal = recovery === "profile patch" || compact;
        const model = personal ? originalModel : "gpt-4.1-mini";
        const payload = {
          content: "Review the change",
          model,
          ...(personal ? { agentProfileId: engineerPersonalProfileId } : {}),
          requestId: randomUUID(),
        };
        const send = () =>
          app.inject({
            method: "POST",
            url: `${url}/messages`,
            headers,
            payload,
          });
        const submit = vi
          .spyOn(handle, "submit")
          .mockImplementationOnce(
            async (_content, _mode, _actor, _images, nextModel) => {
              expect(nextModel).toBeDefined();
              await handle.setModel(nextModel!);
              throw new Error("Interrupted after model switch");
            },
          );
        const lookup =
          recovery === "teammate compact after journal lookup failure"
            ? vi
                .spyOn(handle, "findSubmission")
                .mockRejectedValueOnce(
                  new Error("Journal temporarily unavailable"),
                )
            : undefined;
        try {
          expect((await send()).statusCode).toBe(500);
        } finally {
          submit.mockRestore();
          lookup?.mockRestore();
        }
        expect(handle.getModel().model).toBe(model);
        const distinctMessage = () =>
          app.inject({
            method: "POST",
            url: `${url}/messages`,
            headers,
            payload: { content: "A distinct request", requestId: randomUUID() },
          });
        if (recovery === "same request") {
          expect((await send()).statusCode).toBe(202);
          const next = await distinctMessage();
          expect(next.statusCode, next.body).toBe(202);
          expect(next.json().model).toBe(model);
        } else if (compact) {
          expect(handle.getModel().agentProfileId).toBe(
            engineerPersonalProfileId,
          );
          const compact = vi.spyOn(handle, "compact");
          const res = await app.inject({
            method: "POST",
            url: `${url}/compact`,
            headers: { cookie: teammateCookie },
            payload: {},
          });
          expect(res.statusCode, res.body).toBe(202);
          expect(compact).not.toHaveBeenCalled();
        } else if (recovery === "profile patch") {
          expect(handle.getModel().agentProfileId).toBe(
            engineerPersonalProfileId,
          );
          const res = await app.inject({
            method: "PATCH",
            url,
            headers,
            payload: { agentProfileId: _botProfileId },
          });
          expect(res.statusCode, res.body).toBe(200);
        } else {
          const res =
            recovery === "new message"
              ? await distinctMessage()
              : await app.inject({
                  method: "POST",
                  url: `${url}/retry`,
                  headers: { cookie: engineerCookie },
                  payload: {},
                });
          expect(res.statusCode, res.body).toBe(202);
          expect(res.json().model).toBe(originalModel);
        }
        expect((await getCachedHandle()).getModel()).toMatchObject({
          model: recovery === "same request" ? model : originalModel,
          agentProfileId: _botProfileId,
        });
        const [saved] = await database.db
          .select()
          .from(interactiveThreads)
          .where(eq(interactiveThreads.id, id));
        expect(saved?.agentProfileId).toBe(_botProfileId);
        expect(saved?.modelOverride).toBe(
          recovery === "same request" ? model : null,
        );
      },
    );

    test.each(["patch", "retry"] as const)(
      "discards the live personal model when %s cannot persist a switch",
      async (entryPoint) => {
        const threads = `/api/workspaces/${workspaceId}/workbench/threads`;
        const created = await app.inject({
          method: "POST",
          url: threads,
          headers: { authorization: `Bearer ${writeToken}` },
          payload: { agentProfileId: _botProfileId },
        });
        expect(created.statusCode).toBe(201);
        const id = created.json().id;
        const url = `${threads}/${id}`;
        const getCachedHandle = () =>
          workbench.getOrOpenInteractiveSession(id, async () => {
            throw new Error("Expected cached session");
          });
        const initial = await getCachedHandle();
        const constraint = `reject_${randomUUID().replaceAll("-", "")}`;
        await database.pool.query(
          `ALTER TABLE interactive_threads ADD CONSTRAINT ${constraint} CHECK (id <> '${id}' OR agent_profile_id <> '${engineerPersonalProfileId}')`,
        );
        try {
          const switched = await app.inject({
            method: entryPoint === "patch" ? "PATCH" : "POST",
            url: entryPoint === "patch" ? url : `${url}/retry`,
            headers: { cookie: engineerCookie },
            payload: { agentProfileId: engineerPersonalProfileId },
          });
          expect(switched.statusCode, switched.body).toBe(500);
        } finally {
          await database.pool.query(
            `ALTER TABLE interactive_threads DROP CONSTRAINT ${constraint}`,
          );
        }
        expect(initial.getModel().agentProfileId).toBe(
          engineerPersonalProfileId,
        );
        const compact = vi.spyOn(initial, "compact");
        const res = await app.inject({
          method: "POST",
          url: `${url}/compact`,
          headers: { cookie: teammateCookie },
          payload: {},
        });
        expect(res.statusCode, res.body).toBe(202);
        expect(compact).not.toHaveBeenCalled();
        expect((await getCachedHandle()).getModel().agentProfileId).toBe(
          _botProfileId,
        );
      },
    );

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
        expect(respondSpy).toHaveBeenCalledWith(
          "q-task-1",
          { kind: "answered", answers: [{ id: "q1", values: ["Option A"] }] },
          expect.objectContaining({ id: engineerId }),
        );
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

    async function approvalThread(source = { repoId, indexRunId }) {
      const createRes = await app.inject({
        method: "POST",
        url: `/api/workspaces/${workspaceId}/workbench/threads`,
        headers: { authorization: `Bearer ${writeToken}` },
        payload: {
          title: "Command Approval Thread",
          agentProfileId: _botProfileId,
        },
      });
      expect(createRes.statusCode).toBe(201);
      const threadId = createRes.json().id as string;

      const sha256 = (value: string) =>
        createHash("sha256").update(value).digest("hex");

      const createPendingCommand = async (
        args: string[],
        taskSuffix: string,
        captured = true,
      ) => {
        const sessionId = randomUUID();
        const attemptId = randomUUID();
        await database.db.insert(analysisSessions).values({
          id: sessionId,
          workspaceId,
          requestedByUserId: engineerId,
          operationId: randomUUID(),
          origin: {
            kind: "task",
            taskId: captured ? `workbench:${threadId}` : taskSuffix,
          },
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
            connectionId: source.repoId,
            sourceGeneration: 1,
            applicationIndexRunId: source.indexRunId,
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
              connectionId: source.repoId,
              sourceGeneration: 1,
              snapshotId: source.indexRunId,
              revision: baseRevision,
            },
          ],
          network: "none",
          secrets: [],
          limits: commandLimits,
          resultContractVersion: "command-result-v1",
        });
        const earlierId = randomUUID();
        if (!captured) {
          await recordCommandRequest(
            database.db,
            {
              ...req,
              commandRequestId: earlierId,
              command: { ...req.command, executable: "sudo" },
            },
            `analysis:${sessionId}:earlier`,
          );
          await database.db
            .update(analysisSessions)
            .set({ status: "running" })
            .where(eq(analysisSessions.id, sessionId));
          await database.db
            .update(analysisSessionAttempts)
            .set({ status: "running" })
            .where(eq(analysisSessionAttempts.id, attemptId));
          req.generation = 2;
        }
        const rec = await recordCommandRequest(
          database.db,
          req,
          `workbench:${threadId}:${taskSuffix}`,
          captured ? capture : undefined,
        );
        expect(rec.status).toBe("waiting_for_approval");
        return { sessionId, command: rec, earlierId };
      };
      return { threadId, createPendingCommand };
    }

    test("report and attachment reads respect a private active profile", async () => {
      const { threadId } = await approvalThread();
      const url = `/api/workspaces/${workspaceId}/workbench/threads/${threadId}`;
      await app.inject({ url, headers: { cookie: engineerCookie } });
      const handle = await workbench.getCachedInteractiveSession(threadId);
      await handle!.setModel({
        ...handle!.getModel(),
        agentProfileId: engineerPersonalProfileId,
      });
      for (const path of [
        `reports/${randomUUID()}-html/text`,
        `attachments/${randomUUID()}-txt`,
      ]) {
        const response = await app.inject({
          url: `${url}/${path}`,
          headers: path.startsWith("reports/")
            ? { authorization: `Bearer ${teammateWriteToken}` }
            : { cookie: teammateCookie },
        });
        expect(response.json().error.code, response.body).toBe(
          "agent_profile_required",
        );
      }
    });

    async function privateRequestFixture(source?: {
      repoId: string;
      indexRunId: string;
    }) {
      const { threadId, createPendingCommand } = await approvalThread(source);
      const original = await approvalThread();
      const { sessionId, command, earlierId } = await createPendingCommand(
        ["test"],
        `workbench:${original.threadId}`,
        false,
      );
      const tool = workbenchActions.get("request_private_value");
      expect(tool).toBeDefined();
      const request = (
        sessionId: string,
        commandId: string,
        expectedDigest: string,
      ) =>
        tool!.run(
          app,
          workspaceId,
          threadId,
          {
            id: engineerId,
            name: "PAT Engineer",
            email: engineerEmail,
            isAdministrator: false,
            themePreference: "system",
            avatarUrl: null,
          },
          { sessionId, commandId, expectedDigest, purpose: "Read a package" },
        );
      const result = await request(sessionId, command.id, command.digest);
      expect(result).toMatchObject({ ok: true });
      const read = async (cookie: string, id = threadId) => {
        const response = await app.inject({
          method: "GET",
          url: `/api/workspaces/${workspaceId}/workbench/threads/${id}`,
          headers: { cookie },
        });
        expect(response.statusCode, response.body).toBe(200);
        return response.json().commands;
      };
      expect(await read(teammateCookie, original.threadId)).toMatchObject([
        { id: earlierId },
      ]);
      expect(await read(teammateCookie)).toMatchObject([
        {
          id: command.id,
          privateRequest: {
            purpose: "Read a package",
            requester: "PAT Engineer",
            canRespond: true,
          },
        },
      ]);
      expect(await read(engineerCookie)).toMatchObject([
        { privateRequest: { canRespond: false } },
      ]);
      const value = randomUUID();
      const respond = (cookie: string, choice: string, answer = value) =>
        app.inject({
          method: "POST",
          url: `/api/workspaces/${workspaceId}/workbench/threads/${threadId}/private-requests/${command.id}`,
          headers: { cookie, origin: "http://web.test" },
          payload: {
            sessionId,
            expectedDigest: command.digest,
            action: choice,
            ...(choice === "answer" ? { value: answer } : {}),
          },
        });
      return {
        threadId,
        command,
        sessionId,
        read,
        request,
        createPendingCommand,
        respond,
        value,
      };
    }

    test.each(["consume", "revoked", "expired", "cancelled"])(
      "a prepared private command checks authority at delivery: %s",
      async (mode) => {
        const sourceUrl = `https://example.test/${mode}.git`;
        const [repo] = await database.db
          .insert(repositoryConnections)
          .values({
            workspaceId,
            kind: "application",
            url: sourceUrl,
            ref: "main",
            currentRevision: baseRevision,
          })
          .returning();
        const [run] = await database.db
          .insert(applicationIndexRuns)
          .values({
            workspaceId,
            connectionId: repo!.id,
            revision: baseRevision,
            sourceUrl,
            sourceRef: "main",
            jobId: randomUUID(),
            status: "completed",
            coverage: {
              totalFileCount: 1,
              indexedFileCount: 1,
              excludedFileCount: 0,
              exclusionCounts: {
                binary: 0,
                generated: 0,
                ignored: 0,
                oversized: 0,
                policyDenied: 0,
                symlink: 0,
              },
            },
          })
          .returning();
        const { command, sessionId, respond, value, read } =
          await privateRequestFixture({
            repoId: repo!.id,
            indexRunId: run!.id,
          });
        runnerReady = true;
        try {
          expect((await respond(teammateCookie, "answer")).statusCode).toBe(
            204,
          );
        } finally {
          runnerReady = false;
        }
        const [execution] = await database.db
          .select()
          .from(commandExecutions)
          .where(eq(commandExecutions.commandId, command.id));
        const job = commandJobSchema.strip().parse(execution);
        const body = await prepareCommandExecution(database.db, job);
        if (body?.version !== "command-execution-v1")
          throw Error("not dispatched");
        const digest = commandBodyDigest(JSON.stringify(body));
        const claim = (
          signedBodyDigest = digest,
          headers: Record<string, string> = {
            authorization: `Bearer ${verificationToken}`,
          },
        ) =>
          app.inject({
            method: "POST",
            url: `/api/internal/command-policy-decisions/${body.policyDecisionId}/consume-private`,
            headers,
            payload: {
              operationId: body.executionOperationId,
              signedBodyDigest,
            },
          });
        expect((await claim()).statusCode).toBe(403);
        const delivery = await recordCommandSourceDelivery(
          database.db,
          job,
          [],
          [{ kind: "code", connectionId: repo!.id, credentialEncrypted: null }],
        );
        const proof = {
          requestOperationId: delivery!.requestOperationId,
          executionOperationId: body.executionOperationId,
          policyDecisionId: body.policyDecisionId,
          commandDigest: command.digest,
          executionBodyDigest: digest,
          descriptorDigest: delivery!.descriptorDigest,
          preparationBodyDigest: commandBodyDigest(JSON.stringify(delivery)),
        };
        await finishCommandSourceDelivery(database.db, job, delivery!, {
          ...proof,
          version: "command-source-preparation-result-v1",
          state: "prepared",
          verificationDigest: commandPreparationVerificationDigest(proof),
          sources: body.command.sources,
        });
        expect((await claim("0".repeat(64))).statusCode).toBe(403);
        expect(
          (await claim(digest, { cookie: teammateCookie })).statusCode,
        ).toBe(403);
        if (mode === "consume") {
          const results = await Promise.all([claim(), claim()]);
          expect(results.map((r) => r.statusCode).sort()).toEqual([200, 403]);
          const granted = results.find((r) => r.statusCode === 200)!;
          expect(granted.headers["cache-control"]).toBe("no-store");
          expect(Buffer.from(granted.json().bytes, "base64").toString()).toBe(
            value,
          );
          expect(JSON.stringify(await read(teammateCookie))).not.toContain(
            value,
          );
        } else if (mode === "expired") {
          const expiresAt = new Date(Date.now() - 1);
          await database.db
            .update(commandPolicyDecisions)
            .set({
              expiresAt,
              createdAt: new Date(expiresAt.getTime() - 900000),
            })
            .where(eq(commandPolicyDecisions.commandId, command.id));
        } else if (mode === "cancelled") {
          const cancelled = await app.inject({
            method: "POST",
            url: `/api/workspaces/${workspaceId}/analysis-sessions/${sessionId}/cancel`,
            headers: { cookie: engineerCookie, origin: "http://web.test" },
            payload: {},
          });
          expect(cancelled.statusCode).toBeLessThan(300);
        } else {
          await database.db
            .update(workspaceMemberships)
            .set({ roles: ["viewer"] })
            .where(eq(workspaceMemberships.userId, teammateId));
        }
        try {
          expect((await claim()).statusCode).toBe(403);
        } finally {
          if (mode === "revoked")
            await database.db
              .update(workspaceMemberships)
              .set({ roles: ["engineer"] })
              .where(eq(workspaceMemberships.userId, teammateId));
        }
        expect((await claim()).statusCode).toBe(403);
      },
    );

    test.each(["decline", "cancel", "answer"] as const)(
      "only another reviewer can %s a private request in the originating thread",
      async (action) => {
        const {
          threadId,
          command,
          sessionId,
          read,
          request,
          createPendingCommand,
          respond,
          value,
        } = await privateRequestFixture();
        const approve = () =>
          app.inject({
            method: "POST",
            url: `/api/workspaces/${workspaceId}/analysis-sessions/${sessionId}/commands/${command.id}/approve`,
            headers: { cookie: teammateCookie, origin: "http://web.test" },
            payload: { expectedDigest: command.digest },
          });
        expect((await approve()).statusCode).toBe(409);
        if (action === "answer") {
          expect((await read(teammateCookie))[0].privateRequest.canAnswer).toBe(
            false,
          );
          expect((await respond(teammateCookie, action)).statusCode).toBe(503);
          expect(await read(teammateCookie)).toMatchObject([
            { status: "waiting_for_approval", review: null },
          ]);
          runnerReady = true;
          try {
            expect(
              (await read(teammateCookie))[0].privateRequest.canAnswer,
            ).toBe(true);
            expect((await respond(engineerCookie, action)).statusCode).toBe(
              403,
            );
            const otherValue = randomUUID();
            const markers = [value, otherValue].flatMap((candidate) => [
              candidate,
              Buffer.from(candidate).toString("base64"),
            ]);
            const answers = await Promise.all([
              respond(teammateCookie, action, value),
              respond(_ownerCookie, action, otherValue),
            ]);
            expect(answers.map((r) => r.statusCode).sort()).toEqual([204, 409]);
            expect((await respond(teammateCookie, action)).statusCode).toBe(
              409,
            );
            for (const cookie of [
              engineerCookie,
              teammateCookie,
              _ownerCookie,
            ]) {
              const receipts = await read(cookie);
              expect(receipts).toMatchObject([
                {
                  status: "execution_queued",
                  privateRequest: { canRespond: false, canAnswer: false },
                  review: {
                    reviewerUserId:
                      answers[0]!.statusCode === 204 ? teammateId : ownerId,
                  },
                },
              ]);
              const retained = JSON.stringify({
                receipts,
                replies: answers.map((answer) => answer.body),
              });
              expect(markers.some((marker) => retained.includes(marker))).toBe(
                false,
              );
            }
            const content = `Check progress ${randomUUID()}`;
            const followUp = await app.inject({
              method: "POST",
              url: `/api/workspaces/${workspaceId}/workbench/threads/${threadId}/messages`,
              headers: { cookie: engineerCookie, origin: "http://web.test" },
              payload: { content, requestId: randomUUID() },
            });
            expect(followUp.statusCode).toBe(202);
            await vi.waitFor(() =>
              expect(lastModelInput.includes(content)).toBe(true),
            );
            expect(
              markers.some((marker) => lastModelInput.includes(marker)),
            ).toBe(false);
            const sessions = join(
              tempRoot,
              "worktrees-root",
              workspaceId,
              "sessions",
              threadId,
            );
            const files = await readdir(sessions, {
              recursive: true,
              withFileTypes: true,
            });
            expect(files.some((file) => file.name === "session.sqlite")).toBe(
              true,
            );
            for (const file of files) {
              if (!file.isFile()) continue;
              const bytes = await readFile(join(file.parentPath, file.name));
              expect(markers.some((marker) => bytes.includes(marker))).toBe(
                false,
              );
            }
          } finally {
            runnerReady = false;
          }
          return;
        }
        expect((await respond(engineerCookie, action)).statusCode).toBe(403);
        expect((await respond(teammateCookie, action)).statusCode).toBe(204);
        expect(
          (
            await respond(
              _ownerCookie,
              action === "decline" ? "cancel" : "decline",
            )
          ).statusCode,
        ).toBe(409);
        expect((await approve()).statusCode).toBe(409);
        for (const cookie of [engineerCookie, teammateCookie]) {
          expect(await read(cookie)).toMatchObject([
            {
              status: action === "decline" ? "review_denied" : "cancelled",
              privateRequest: { canRespond: false },
              audit: expect.arrayContaining([
                expect.objectContaining({
                  actorId: teammateId,
                  action:
                    action === "decline"
                      ? "command.private_request_declined"
                      : "command.cancelled",
                }),
              ]),
            },
          ]);
        }
        const captured = await createPendingCommand(["lint"], "captured");
        expect(
          await request(
            captured.sessionId,
            captured.command.id,
            captured.command.digest,
          ),
        ).toMatchObject({ ok: false });
      },
    );

    test("command approve/deny and grant revocation accept workbench:approve PAT without Origin while keeping Origin CSRF check for cookies", async () => {
      const { threadId, createPendingCommand } = await approvalThread();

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
            url: `/api/workspaces/${workspaceId}/workbench/threads/${threadId}/messages`,
            headers: { cookie: teammateCookie, origin: "http://web.test" },
            payload: { content: "archived" },
          }),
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
