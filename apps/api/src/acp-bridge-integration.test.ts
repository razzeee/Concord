import { execFile, spawn } from "node:child_process";
import { createHash, generateKeyPairSync, randomUUID, sign } from "node:crypto";
import { existsSync } from "node:fs";
import {
  cp,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { prepareAgentsViewArchive } from "./agentsview-archive.js";
import { hasPendingTurn, latestRunnerEvent } from "./runner-turns.js";
import * as runnerAccess from "./personal-runner-access.js";
import { createServer, type Server, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { and, eq, inArray, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { z } from "zod";
import {
  consumeSseStream,
  createAcpBridge,
  type InteractiveThreadView,
} from "@concord/acp-bridge";
import {
  bootstrapAdministrator,
  createSession,
  sessionCookieName,
} from "@concord/auth";
import { recordCommandRequest } from "@concord/commands";
import { scheduleDispatchToken } from "@concord/commands/protocol";
import { readInteractivePendingQuestions } from "@concord/agents/interactive";
import {
  commandLimits,
  commandRequestSchema,
  defaultRunnerSettings,
  runnerTurnSchema,
  workbenchReportPageSchema,
} from "@concord/contracts";
import {
  analysisSessionAttempts,
  analysisSessions,
  analysisSessionSources,
  applicationIndexRuns,
  contextIndexRuns,
  createDatabase,
  gitForgeConnections,
  indexedContextArtifacts,
  interactiveThreads,
  migrateDatabase,
  organizations,
  organizationMemberships,
  workspaceOwners,
  personalRunnerGrants,
  personalRunnerPreferences,
  personalRunners,
  workspaceScheduleRuns,
  repositoryConnections,
  users,
  workspaceAgentProfiles,
  workspaceMemberships,
  workspaces,
} from "@concord/database";
import { encryptRepositoryCredential } from "@concord/git";
import { createApp } from "./app.js";
import { completedApplicationIndex } from "./application-index.test-support.js";
import { prepareWorkbenchFile } from "./workbench-files.js";
import {
  closeInteractiveSession,
  getCachedInteractiveSession,
} from "./interactive-workbench.js";

const execFileAsync = promisify(execFile);
const providerMessageSchema = z.object({
  role: z.string(),
  content: z.unknown().optional(),
});
const providerRequestSchema = z.object({
  model: z.string(),
  messages: z.array(providerMessageSchema),
});
const acpMessageSchema = z.object({ jsonrpc: z.literal("2.0") }).passthrough();
type ProviderMessage = z.infer<typeof providerMessageSchema>;
const url = process.env.TEST_DATABASE_URL;
const cliPath = fileURLToPath(
  new URL("../../../packages/acp-bridge/dist/cli.js", import.meta.url),
);

function createBridgeDriver(config: {
  url: string;
  workspaceId: string;
  token: string;
}) {
  const input = new PassThrough();
  const output = new PassThrough();
  const stderr = new PassThrough();
  const bridge = createAcpBridge({ config, input, output, stderr });
  return {
    ...createProtocolDriver(input, output),
    bridge,
    close: async () => {
      input.end();
      await bridge.close();
    },
  };
}

function createProtocolDriver(
  input: NodeJS.WritableStream,
  output: NodeJS.ReadableStream,
) {
  let buffer = "";
  const received: Record<string, unknown>[] = [];
  const waiters: Array<() => void> = [];

  output.setEncoding("utf8");
  output.on("data", (chunk: string) => {
    buffer += chunk;
    let idx = buffer.indexOf("\n");
    while (idx >= 0) {
      const line = buffer.slice(0, idx).trim();
      buffer = buffer.slice(idx + 1);
      if (line.length > 0) {
        received.push(acpMessageSchema.parse(JSON.parse(line)));
        while (waiters.length > 0) waiters.shift()!();
      }
      idx = buffer.indexOf("\n");
    }
  });

  const send = (msg: unknown) => {
    input.write(`${JSON.stringify(msg)}\n`);
  };

  const waitForMessage = async (
    predicate: (msg: Record<string, unknown>) => boolean,
    timeoutMs = 5_000,
  ): Promise<Record<string, unknown>> => {
    const deadline = Date.now() + timeoutMs;
    while (true) {
      const found = received.find(predicate);
      if (found) return found;
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        throw new Error(
          `Timed out waiting for ACP message. Received: ${JSON.stringify(received)}`,
        );
      }
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => {
          reject(
            new Error(
              `Timed out waiting for ACP message. Received: ${JSON.stringify(received)}`,
            ),
          );
        }, remaining);
        waiters.push(() => {
          clearTimeout(timer);
          resolve();
        });
      });
    }
  };

  return {
    received,
    send,
    waitForMessage,
  };
}

describe.skipIf(!url)("concord-acp live API integration", () => {
  const encryptionKey = Buffer.alloc(32, 9).toString("base64");
  const database = createDatabase(url ?? "postgres://unused@localhost/unused");
  let app: Awaited<ReturnType<typeof createApp>>;
  let serverUrl = "";
  let workspaceId = "";
  let workspaceSlug = "";
  let ownerUserId = "";
  let ownerCookie = "";
  let teammateUserId = "";
  let teammateCookie = "";
  let repoConnectionId = "";
  let baseRevision = "";
  let threadId = "";
  let threadNumber = 0;
  let botProfileId = "";
  let ownerPersonalProfileId = "";
  let teammatePersonalProfileId = "";
  let patSecret = "";
  let writePatSecret = "";
  let approvePatSecret = "";
  let tempDir = "";
  let prevWorktreeRoot: string | undefined;
  let fakeLlmServer: Server | null = null;
  let llmMode: "fast" | "hold" | "question" = "fast";
  let llmRequests: Array<{
    model?: string;
    messages?: ProviderMessage[];
    release: () => void;
  }> = [];
  const storyId = "STORY-ACP";
  const storyPath = "context/product/stories/acp.md";
  const storyRevision = "a".repeat(40);
  function startApi() {
    return createApp({
      databaseUrl: url!,
      rateLimitEnabled: false,
      webOrigin: "http://web.test",
      publicApiUrl: "https://api.test",
      cookieSecure: false,
      repositoryEncryptionKey: encryptionKey,
      gitForgeProviderFactory: () => {
        throw new Error("unused");
      },
      logger: false,
    });
  }
  const storyText = "Keep the same story when reconnecting.";
  let contextConnectionId: string;

  beforeAll(async () => {
    await migrateDatabase(url!);

    tempDir = await mkdtemp(join(tmpdir(), "concord-acp-e2e-"));
    prevWorktreeRoot = process.env.CONCORD_WORKTREE_ROOT;
    process.env.CONCORD_WORKTREE_ROOT = join(tempDir, "worktrees-root");

    const forgeRoot = join(tempDir, "forge");
    const seedRepo = join(tempDir, "seed");
    const bareOrigin = join(forgeRoot, "acme", "app.git");
    await mkdir(join(forgeRoot, "acme"), { recursive: true });
    await execFileAsync("git", ["init", "-b", "main", seedRepo]);
    await execFileAsync("git", ["-C", seedRepo, "config", "user.name", "Test"]);
    await execFileAsync("git", [
      "-C",
      seedRepo,
      "config",
      "user.email",
      "test@example.test",
    ]);
    await writeFile(join(seedRepo, "README.md"), "# ACP E2E App\n", "utf8");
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

    fakeLlmServer = createServer((req, res: ServerResponse) => {
      let body = "";
      req.on("data", (chunk) => {
        body += chunk;
      });
      req.on("end", () => {
        let parsed: z.infer<typeof providerRequestSchema>;
        try {
          parsed = providerRequestSchema.parse(JSON.parse(body));
        } catch {
          res.writeHead(400);
          res.end("Invalid provider request");
          return;
        }
        const { model, messages } = parsed;

        res.writeHead(200, {
          "Content-Type": "text/event-stream",
          "Cache-Control": "no-cache",
          Connection: "keep-alive",
        });

        const sendChunksAndEnd = (text: string) => {
          if (res.writableEnded || res.destroyed) return;
          const chunk1 = {
            id: `chatcmpl-${randomUUID().slice(0, 8)}`,
            object: "chat.completion.chunk",
            created: Math.floor(Date.now() / 1000),
            model,
            choices: [
              {
                index: 0,
                delta: { role: "assistant", content: text },
                finish_reason: null,
              },
            ],
          };
          const chunk2 = {
            id: `chatcmpl-${randomUUID().slice(0, 8)}`,
            object: "chat.completion.chunk",
            created: Math.floor(Date.now() / 1000),
            model,
            choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
          };
          res.write(`data: ${JSON.stringify(chunk1)}\n\n`);
          res.write(`data: ${JSON.stringify(chunk2)}\n\n`);
          res.write("data: [DONE]\n\n");
          res.end();
        };

        if (llmMode === "question") {
          const toolMessage = messages.find((m) => m.role === "tool");
          if (!toolMessage) {
            const callId = `call_q_${randomUUID().slice(0, 8)}`;
            const toolChunk = {
              id: `chatcmpl-${randomUUID().slice(0, 8)}`,
              object: "chat.completion.chunk",
              created: Math.floor(Date.now() / 1000),
              model,
              choices: [
                {
                  index: 0,
                  delta: {
                    role: "assistant",
                    content: null,
                    tool_calls: [
                      {
                        index: 0,
                        id: callId,
                        type: "function",
                        function: {
                          name: "question",
                          arguments: JSON.stringify({
                            questions: [
                              {
                                id: "framework",
                                header: "Test runner",
                                question: "Which test runner should we use?",
                                options: [
                                  { label: "Vitest", value: "vitest" },
                                  { label: "Node test", value: "node" },
                                ],
                              },
                            ],
                          }),
                        },
                      },
                    ],
                  },
                  finish_reason: null,
                },
              ],
            };
            const doneChunk = {
              id: `chatcmpl-${randomUUID().slice(0, 8)}`,
              object: "chat.completion.chunk",
              created: Math.floor(Date.now() / 1000),
              model,
              choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }],
            };
            res.write(`data: ${JSON.stringify(toolChunk)}\n\n`);
            res.write(`data: ${JSON.stringify(doneChunk)}\n\n`);
            res.write("data: [DONE]\n\n");
            res.end();
            return;
          }
          const rawTool =
            typeof toolMessage.content === "string"
              ? toolMessage.content
              : JSON.stringify(toolMessage.content ?? "");
          sendChunksAndEnd(`Question resolved: ${rawTool}`);
          return;
        }

        if (llmMode === "hold") {
          const partial = {
            id: `chatcmpl-${randomUUID().slice(0, 8)}`,
            object: "chat.completion.chunk",
            created: Math.floor(Date.now() / 1000),
            model,
            choices: [
              {
                index: 0,
                delta: { role: "assistant", content: "Working... " },
                finish_reason: null,
              },
            ],
          };
          res.write(`data: ${JSON.stringify(partial)}\n\n`);
          llmRequests.push({
            model,
            release: () => sendChunksAndEnd(`done (${model})`),
          });
          req.on("close", () => {
            if (!res.writableEnded) res.end();
          });
          return;
        }

        llmRequests.push({ model, messages, release: () => {} });
        const latestUser = messages.findLast(
          (message) => message.role === "user",
        );
        sendChunksAndEnd(
          JSON.stringify(latestUser?.content)?.includes(
            "Web teammate follow-up",
          )
            ? "Reply to web follow-up."
            : `Reply from ${model}.`,
        );
      });
    });
    await new Promise<void>((resolve) => {
      fakeLlmServer!.listen(0, "127.0.0.1", () => resolve());
    });
    const llmAddr = fakeLlmServer.address();
    if (!llmAddr || typeof llmAddr === "string") {
      throw new Error("Failed to bind fake LLM server");
    }
    const fakeLlmUrl = `http://127.0.0.1:${llmAddr.port}/v1`;

    const ownerEmail = `acp-e2e-${randomUUID()}@example.test`;
    const teammateEmail = `acp-e2e-mate-${randomUUID()}@example.test`;
    await bootstrapAdministrator(
      database.db,
      ownerEmail,
      "correct-horse-battery-staple",
    );
    const [owner] = await database.db
      .select()
      .from(users)
      .where(eq(users.email, ownerEmail));
    ownerUserId = owner!.id;
    const [teammate] = await database.db
      .insert(users)
      .values({
        name: "ACP Teammate",
        email: teammateEmail,
        passwordHash: owner!.passwordHash,
        isAdministrator: false,
      })
      .returning();
    teammateUserId = teammate!.id;

    const [ws] = await database.db
      .insert(workspaces)
      .values({
        name: "ACP Bridge E2E Workspace",
        slug: `acp-e2e-${randomUUID().slice(0, 8)}`,
        capabilities: ["core", "product"],
      })
      .returning();
    workspaceId = ws!.id;
    workspaceSlug = ws!.slug;

    await database.db.insert(workspaceMemberships).values([
      { workspaceId, userId: owner!.id, roles: ["admin"] },
      { workspaceId, userId: teammate!.id, roles: ["engineer"] },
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
        status: "current",
        url: `file://${bareOrigin}`,
      })
      .returning();
    repoConnectionId = repo!.id;
    await database.db.insert(applicationIndexRuns).values(
      completedApplicationIndex(
        {
          workspaceId,
          connectionId: repoConnectionId,
          revision: baseRevision,
          sourceUrl: `file://${bareOrigin}`,
        },
        1,
      ),
    );

    const [contextRepo] = await database.db
      .insert(repositoryConnections)
      .values({ workspaceId, kind: "context" })
      .returning();
    contextConnectionId = contextRepo!.id;
    const [contextRun] = await database.db
      .insert(contextIndexRuns)
      .values({
        workspaceId,
        connectionId: contextRepo!.id,
        revision: storyRevision,
        jobId: randomUUID(),
        status: "completed",
        current: true,
      })
      .returning();
    await database.db.insert(indexedContextArtifacts).values({
      runId: contextRun!.id,
      path: storyPath,
      stableId: storyId,
      type: "story",
      title: "ACP Continuation",
      capabilities: ["product"],
      markdown: storyText,
      searchDocument: storyText,
      authoritative: true,
    });

    const encryptedKey = encryptRepositoryCredential(
      { token: "sk-test-fake" },
      encryptionKey,
    );
    const [profile, ownerPersonal, teammatePersonal] = await database.db
      .insert(workspaceAgentProfiles)
      .values([
        {
          workspaceId,
          scope: "workspace_bot",
          name: "ACP E2E Bot",
          provider: "openai-completions",
          model: "gpt-4o-mini",
          baseUrl: fakeLlmUrl,
          encryptedCredential: encryptedKey,
          enabled: true,
          createdByUserId: owner!.id,
        },
        {
          workspaceId,
          scope: "user_agent",
          ownerUserId: owner!.id,
          name: "Owner Personal Agent",
          provider: "openai-completions",
          model: "gpt-4.1-mini",
          baseUrl: fakeLlmUrl,
          encryptedCredential: encryptedKey,
          enabled: true,
          createdByUserId: owner!.id,
        },
        {
          workspaceId,
          scope: "user_agent",
          ownerUserId: teammate!.id,
          name: "Teammate Private Agent",
          provider: "openai-completions",
          model: "gpt-4o-mini",
          baseUrl: fakeLlmUrl,
          encryptedCredential: encryptedKey,
          enabled: true,
          createdByUserId: teammate!.id,
        },
      ])
      .returning();
    botProfileId = profile!.id;
    ownerPersonalProfileId = ownerPersonal!.id;
    teammatePersonalProfileId = teammatePersonal!.id;

    const worktreePath = join(tempDir, "worktree");
    const storagePath = join(tempDir, "storage");
    await mkdir(worktreePath, { recursive: true });
    await mkdir(storagePath, { recursive: true });
    const skillDir = join(worktreePath, ".agents", "skills", "acp-fixture");
    await mkdir(skillDir, { recursive: true });
    await writeFile(
      join(worktreePath, "notes.md"),
      "Mentioned worktree fixture.",
    );
    await writeFile(
      join(worktreePath, "AGENTS.md"),
      "Use the ACP repository guidance.",
    );
    await writeFile(
      join(skillDir, "SKILL.md"),
      "---\nname: acp-fixture\ndescription: Fixture skill\n---\nApply the explicitly invoked ACP skill.",
    );

    const [thread] = await database.db
      .insert(interactiveThreads)
      .values({
        workspaceId,
        createdByUserId: owner!.id,
        agentProfileId: botProfileId,
        title: "Live ACP Bridge Thread",
        branch: "workbench/acp-live",
        baseBranch: "main",
        baseRevision,
        storyArtifactId: storyId,
        storyPath,
        worktreePath,
        storagePath,
        status: "active",
      })
      .returning();
    threadId = thread!.id;
    threadNumber = thread!.number;

    app = await startApi();

    const session = await createSession(database.db, owner!.id);
    ownerCookie = `${sessionCookieName}=${session.token}`;
    const teammateSession = await createSession(database.db, teammateUserId);
    teammateCookie = `${sessionCookieName}=${teammateSession.token}`;
    const tokenRes = await app.inject({
      method: "POST",
      url: `/api/workspaces/${workspaceId}/access-tokens`,
      headers: { cookie: ownerCookie },
      payload: {
        name: "ACP Bridge E2E Read Token",
        scopes: ["workbench:read"],
      },
    });
    expect(tokenRes.statusCode).toBe(201);
    patSecret = tokenRes.json().secret;

    const writeTokenRes = await app.inject({
      method: "POST",
      url: `/api/workspaces/${workspaceId}/access-tokens`,
      headers: { cookie: ownerCookie },
      payload: {
        name: "ACP Bridge E2E Write Token",
        scopes: ["workbench:read", "workbench:write"],
      },
    });
    expect(writeTokenRes.statusCode).toBe(201);
    writePatSecret = writeTokenRes.json().secret;

    const approveTokenRes = await app.inject({
      method: "POST",
      url: `/api/workspaces/${workspaceId}/access-tokens`,
      headers: { cookie: ownerCookie },
      payload: {
        name: "ACP Bridge E2E Approve Token",
        scopes: ["workbench:read", "workbench:write", "workbench:approve"],
      },
    });
    expect(approveTokenRes.statusCode).toBe(201);
    approvePatSecret = approveTokenRes.json().secret;

    const address = await app.listen({ port: 0, host: "127.0.0.1" });
    serverUrl = address;
  });

  afterAll(async () => {
    app?.server.closeAllConnections();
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
    await database.pool.end();
    if (tempDir) {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  test("migrates only owned legacy transcripts and preserves newer exports", async () => {
    const root = join(tempDir, "migration");
    const source = join(root, "agentsview-pi", workspaceId);
    const destination = join(root, "scoped-agentsview", workspaceId);
    const name = `${threadId}.jsonl`;
    await mkdir(source, { recursive: true });
    await writeFile(join(source, name), "legacy");
    await writeFile(join(source, `${randomUUID()}.jsonl`), "unowned");
    await prepareAgentsViewArchive(url!, root, workspaceId);
    expect(await readdir(destination)).toEqual([name]);
    expect(await readFile(join(destination, name), "utf8")).toBe("legacy");
    await writeFile(join(destination, name), "current");
    await prepareAgentsViewArchive(url!, root, workspaceId);
    expect(await readFile(join(destination, name), "utf8")).toBe("current");
  });

  test("session/list finds an older teammate thread past a page of tied activity", async () => {
    const tokenUrl = `/api/workspaces/${workspaceId}/access-tokens`;
    const issued = await app.inject({
      method: "POST",
      url: tokenUrl,
      headers: { cookie: ownerCookie },
      payload: { name: "Thread discovery", scopes: ["workbench:read"] },
    });
    expect(issued.statusCode).toBe(201);
    const { token, secret } = issued.json();
    const fixtures = Array.from({ length: 32 }, (_, i) => ({
      id: randomUUID(),
      workspaceId,
      createdByUserId: i === 0 ? teammateUserId : ownerUserId,
      agentProfileId: botProfileId,
      title: i === 0 ? "Teammate investigation" : `Thread ${i}`,
      branch: `workbench/discovery-${i}`,
      worktreePath: join(tempDir, `worktree-${i}`),
      storagePath: join(tempDir, `storage-${i}`),
      status: "settled" as const,
      updatedAt: new Date("2020-01-01T00:00:00Z"),
    }));
    const inserted = await database.db
      .insert(interactiveThreads)
      .values(fixtures)
      .returning({
        id: interactiveThreads.id,
        number: interactiveThreads.number,
      });
    const older = inserted.find((thread) => thread.id === fixtures[0]!.id)!;
    const driver = createBridgeDriver({
      url: serverUrl,
      workspaceId,
      token: secret,
    });
    const listSessions = (id: number, cursor?: string) => {
      driver.send({
        jsonrpc: "2.0",
        id,
        method: "session/list",
        params: { cursor },
      });
      return driver.waitForMessage((m) => m.id === id);
    };
    try {
      await database.db
        .update(interactiveThreads)
        .set({ updatedAt: sql`'2021-01-01T00:00:00.123456Z'::timestamptz` })
        .where(
          inArray(
            interactiveThreads.id,
            fixtures.slice(1).map((f) => f.id),
          ),
        );
      const page = z.object({
        sessions: z.array(z.object({ sessionId: z.string() }).passthrough()),
        nextCursor: z.string().optional(),
      });
      const first = page.parse((await listSessions(1)).result);
      expect(first.sessions).toHaveLength(30);
      expect(first.nextCursor).toEqual(expect.any(String));
      expect(first.sessions.map((s) => s.sessionId)).not.toContain(older.id);
      const second = page.parse(
        (await listSessions(2, first.nextCursor)).result,
      );
      expect(second.nextCursor).toBeUndefined();
      expect(second.sessions.at(-1)).toMatchObject({
        sessionId: older.id,
        title: "Teammate investigation",
        updatedAt: "2020-01-01T00:00:00.000Z",
        _meta: {
          concord: {
            workspaceId,
            threadNumber: older.number,
            createdBy: { id: teammateUserId, name: "ACP Teammate" },
          },
        },
      });
      expect(
        [...first.sessions, ...second.sessions].map((s) => s.sessionId).sort(),
      ).toEqual([threadId, ...fixtures.map((f) => f.id)].sort());

      const invalidCursor = await app.inject({
        method: "GET",
        url: `/api/workspaces/${workspaceId}/workbench/threads?cursor=0000-01-01T00:00:00.000000Z~${threadId}`,
        headers: { authorization: `Bearer ${secret}` },
      });
      expect(invalidCursor.statusCode).toBe(400);
      const revoked = await app.inject({
        method: "DELETE",
        url: `${tokenUrl}/${token.id}`,
        headers: { cookie: ownerCookie },
      });
      expect(revoked.statusCode).toBe(204);
      const denied = await listSessions(3, first.nextCursor);
      expect(denied.error).toMatchObject({
        code: -32000,
        data: { status: 401 },
      });
      expect(denied).not.toHaveProperty("result");
    } finally {
      await driver.close();
      await database.db.delete(interactiveThreads).where(
        inArray(
          interactiveThreads.id,
          fixtures.map((f) => f.id),
        ),
      );
    }
  });

  test("shared report pages follow the author's access changes after restart", async () => {
    const tool = (
      actorId: string,
      name: string,
      args: Record<string, unknown>,
    ) =>
      prepareWorkbenchFile(
        name,
        args,
        { actorId, workspaceId, threadId, webOrigin: "http://web.test" },
        async (id) => ({ id, storagePath: join(tempDir, "storage") }),
      );
    const prefix = "Build\n\n<script>alert(1)</script>\n\nResults\n";
    const text = "A".repeat(7999 - prefix.length) + "🔎";
    const report = {
      title: "Build",
      summary: "<script>alert(1)</script>",
      sections: [
        { heading: "Results", text },
        {
          heading: "Jobs",
          text: "B".repeat(8000),
          columns: ["Job", "Result"],
          rows: [["Unit", "OK"]],
        },
      ],
      sources: ["https://example.test/build"],
    };
    const preview = z
      .object({
        previewId: z.string(),
        digest: z.string(),
        previewUrl: z.url(),
      })
      .parse(await tool(teammateUserId, "render_html_report", report));
    const share = {
      ...report,
      previewId: preview.previewId,
      shareDigest: preview.digest,
    };
    await expect(
      tool(teammateUserId, "render_html_report", {
        ...report,
        shareDigest: preview.digest,
      }),
    ).rejects.toThrow("Preview this report");
    const read = (url: string, cookie = ownerCookie) =>
      app.inject({ url, headers: { cookie } });
    expect((await read(preview.previewUrl)).statusCode).toBe(404);
    expect((await read(preview.previewUrl, teammateCookie)).statusCode).toBe(
      200,
    );
    await expect(
      tool(ownerUserId, "render_html_report", share),
    ).rejects.toThrow("Preview this report");
    await expect(
      tool(teammateUserId, "render_html_report", {
        ...share,
        title: "Changed",
      }),
    ).rejects.toThrow("Preview this report");
    const { attachmentId, url: link } = z
      .object({ attachmentId: z.string(), url: z.url() })
      .parse(await tool(teammateUserId, "render_html_report", share));

    await app.close();
    app = await startApi();
    serverUrl = await app.listen({ port: 0, host: "127.0.0.1" });
    const html = await read(link);
    expect(html.statusCode).toBe(200);
    expect(html.headers["content-security-policy"]).toContain(
      "sandbox allow-scripts;",
    );
    expect(html.headers["cache-control"]).toContain("no-store");
    expect(html.body).toContain('sandbox="allow-scripts"');
    expect(html.body).toContain("&amp;lt;script&amp;gt;alert(1)");
    expect(html.body).toContain(text);
    const token = await app.inject({
      method: "POST",
      url: `/api/workspaces/${workspaceId}/access-tokens`,
      headers: { cookie: ownerCookie },
      payload: { name: "Write only", scopes: ["workbench:write"] },
    });
    expect(token.statusCode).toBe(201);
    const denied = await app.inject({
      url: `/api/workspaces/${workspaceId}/workbench/threads/${threadId}/reports/${attachmentId}/text`,
      headers: { authorization: `Bearer ${token.json().secret}` },
    });
    expect(denied.statusCode).toBe(403);
    const driver = createBridgeDriver({
      url: serverUrl,
      workspaceId,
      token: patSecret,
    });
    let id = 0;
    const page = async (textOffset = 0) => {
      driver.send({
        jsonrpc: "2.0",
        id: ++id,
        method: "_concord/read_report",
        params: { sessionId: threadId, attachmentId, textOffset },
      });
      return driver.waitForMessage((message) => message.id === id);
    };
    try {
      const first = await page();
      expect(first).toMatchObject({
        result: { digest: preview.digest, nextTextOffset: 7999 },
      });
      const change = (shared: boolean, sharingVersion: number) =>
        tool(teammateUserId, "set_report_sharing", {
          attachmentId,
          shared,
          sharingVersion,
        });
      expect(
        await tool(ownerUserId, "set_report_sharing", {
          attachmentId,
          shared: false,
          sharingVersion: 0,
        }),
      ).toBeNull();
      expect(await Promise.all([change(false, 0), change(false, 0)])).toEqual(
        expect.arrayContaining([
          { attachmentId, shared: false, sharingVersion: 1 },
          { attachmentId, conflict: true, shared: false, sharingVersion: 1 },
        ]),
      );
      expect(await change(true, 0)).toMatchObject({
        conflict: true,
        shared: false,
        sharingVersion: 1,
      });
      expect((await read(link)).statusCode).toBe(404);
      expect(await page(7999)).toMatchObject({
        error: { data: { status: 404 } },
      });
      expect(await change(true, 1)).toMatchObject({
        shared: true,
        sharingVersion: 2,
      });
      expect((await read(link)).body).toBe(html.body);
      const expected = `${prefix}${text}\n\nJobs\n${report.sections[1]!.text}\nJob | Result\nUnit | OK\n\nhttps://example.test/build`;
      let output = "";
      for (;;) {
        const result = workbenchReportPageSchema.parse(
          (await page(output.length)).result,
        );
        expect(result.digest).toBe(preview.digest);
        expect(result.text.length).toBeGreaterThan(0);
        expect(result.text).not.toMatch(/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/);
        output += result.text;
        if (result.nextTextOffset === undefined) break;
        expect(result.nextTextOffset).toBe(output.length);
        expect(output.length).toBeLessThan(expected.length);
      }
      expect(output).toBe(expected);
    } finally {
      await driver.close();
    }
  });

  test("an open ACP bridge and web session lose access when a teammate leaves", async () => {
    const root = `/api/workspaces/${workspaceId}`;
    const issued = await app.inject({
      method: "POST",
      url: `${root}/access-tokens`,
      headers: { cookie: teammateCookie },
      payload: { name: "Teammate", scopes: ["workbench:read"] },
    });
    expect(issued.statusCode).toBe(201);
    const driver = createBridgeDriver({
      url: serverUrl,
      workspaceId,
      token: issued.json().secret,
    });
    const list = (id: number) => {
      driver.send({ jsonrpc: "2.0", id, method: "session/list", params: {} });
      return driver.waitForMessage((message) => message.id === id);
    };
    const web = (cookie: string) =>
      app.inject({ url: `${root}/workbench/threads`, headers: { cookie } });
    try {
      expect((await list(1)).result).toMatchObject({
        sessions: [{ sessionId: threadId }],
      });
      expect((await web(teammateCookie)).body).toContain(threadId);
      expect((await web(ownerCookie)).body).toContain(threadId);
      const removed = await database.db
        .delete(workspaceMemberships)
        .where(
          and(
            eq(workspaceMemberships.workspaceId, workspaceId),
            eq(workspaceMemberships.userId, teammateUserId),
          ),
        )
        .returning();
      try {
        const denied = await list(2);
        expect(denied.error).toBeDefined();
        expect(denied).not.toHaveProperty("result");
        const response = await web(teammateCookie);
        expect(response.statusCode).toBe(404);
        for (const value of [response.body, JSON.stringify(denied)]) {
          expect(value).not.toContain(threadId);
          expect(value).not.toContain("Live ACP Bridge Thread");
        }
        expect((await web(ownerCookie)).body).toContain(threadId);
      } finally {
        await database.db.insert(workspaceMemberships).values(removed);
      }
    } finally {
      await driver.close();
    }
  });

  test("accepts a binary attachment with its declared file type", async () => {
    const url = `/api/workspaces/${workspaceId}/workbench/threads/${threadId}/attachments`;
    const headers = { cookie: teammateCookie, origin: "http://web.test" };
    const response = await app.inject({
      method: "POST",
      url: `${url}?name=report.csv&mimeType=text%2Fcsv`,
      headers: { ...headers, "content-type": "application/octet-stream" },
      payload: Buffer.from("a,b\n1,2\n"),
    });
    expect(response.statusCode).toBe(201);
    const uploaded = response.json();
    expect(uploaded).toMatchObject({
      name: "report.csv",
      mimeType: "text/csv",
      sizeBytes: 8,
    });
    expect(
      (
        await app.inject({
          method: "DELETE",
          url: `${url}/${uploaded.id}`,
          headers,
        })
      ).statusCode,
    ).toBe(204);
  });

  test("initialize, session/list, and session/load work end-to-end over stdio against live Concord API", async () => {
    const driver = createBridgeDriver({
      url: serverUrl,
      workspaceId,
      token: patSecret,
    });

    try {
      driver.send({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: { protocolVersion: 1 },
      });
      const initRes = await driver.waitForMessage((m) => m.id === 1);
      expect(initRes).toMatchObject({
        jsonrpc: "2.0",
        id: 1,
        result: {
          protocolVersion: 1,
          agentCapabilities: {
            loadSession: true,
            sessionCapabilities: { list: {} },
          },
        },
      });

      driver.send({
        jsonrpc: "2.0",
        id: 2,
        method: "session/list",
        params: { cwd: "/Users/dev/ignored-local-dir" },
      });
      const listRes = await driver.waitForMessage((m) => m.id === 2);
      expect(listRes).toMatchObject({
        jsonrpc: "2.0",
        id: 2,
        result: {
          sessions: expect.arrayContaining([
            expect.objectContaining({
              sessionId: threadId,
              cwd: "/",
              title: "Live ACP Bridge Thread",
            }),
          ]),
        },
      });
      expect(driver.bridge.getSession(threadId)).toBeUndefined();

      driver.send({
        jsonrpc: "2.0",
        id: 3,
        method: "session/load",
        params: {
          sessionId: threadId,
          cwd: "/Users/dev/ignored-local-dir",
          mcpServers: [],
        },
      });
      const loadRes = await driver.waitForMessage((m) => m.id === 3);
      expect(loadRes).toMatchObject({
        jsonrpc: "2.0",
        id: 3,
        result: {
          configOptions: [
            {
              id: "model",
              category: "model",
              type: "select",
              currentValue: botProfileId,
            },
          ],
        },
      });
      const options = (
        (
          loadRes.result as {
            configOptions: Array<{ options: Array<{ value: string }> }>;
          }
        ).configOptions[0]?.options ?? []
      ).map((o) => o.value);
      expect(options).toContain(botProfileId);
      expect(options).toContain(ownerPersonalProfileId);
      expect(options).not.toContain(teammatePersonalProfileId);
      expect(driver.bridge.getSession(threadId)?.subscription).not.toBeNull();
      const entries = await app.inject({
        method: "GET",
        url: `/api/workspaces/${workspaceId}/workbench/threads/${threadId}/entries?limit=1`,
        headers: { authorization: `Bearer ${patSecret}` },
      });
      expect(entries.statusCode).toBe(200);
      expect(entries.json().items).toBeInstanceOf(Array);
    } finally {
      await driver.close();
    }
  });

  test.skipIf(!existsSync(cliPath))(
    "continues the same story-linked thread across ACP and web sessions",
    async () => {
      const createDriver = () => {
        const child = spawn(process.execPath, [cliPath], {
          env: {
            ...process.env,
            CONCORD_URL: serverUrl,
            CONCORD_WORKSPACE_ID: workspaceId,
            CONCORD_TOKEN: writePatSecret,
          },
          stdio: ["pipe", "pipe", "inherit"],
        });
        const exited = once(child, "close");
        return {
          ...createProtocolDriver(child.stdin, child.stdout),
          close: async () => {
            child.stdin.end();
            const timeout = setTimeout(() => child.kill("SIGKILL"), 1_000);
            try {
              await exited;
            } finally {
              clearTimeout(timeout);
            }
          },
        };
      };
      const load = async (driver: ReturnType<typeof createDriver>) => {
        driver.send({
          jsonrpc: "2.0",
          id: 1,
          method: "session/load",
          params: {
            sessionId: threadId,
            cwd: "/client/worktree",
            mcpServers: [],
          },
        });
        expect(await driver.waitForMessage((m) => m.id === 1)).toHaveProperty(
          "result",
        );
      };
      const driver = createDriver();
      try {
        await load(driver);
        driver.send({
          jsonrpc: "2.0",
          id: 2,
          method: "session/prompt",
          params: {
            sessionId: threadId,
            prompt: [{ type: "text", text: "ACP turn @notes.md $acp-fixture" }],
          },
        });
        expect(await driver.waitForMessage((m) => m.id === 2)).toMatchObject({
          result: { stopReason: "end_turn" },
        });
        const initialReply = await driver.waitForMessage(
          (m) =>
            m.method === "session/update" &&
            JSON.stringify(m.params).includes(
              `Reply from ${llmRequests.at(-1)?.model}.`,
            ),
        );
        expect(initialReply.params).toMatchObject({
          sessionId: threadId,
          update: { sessionUpdate: "agent_message_chunk" },
        });
        const messages = llmRequests.at(-1)?.messages ?? [];
        const system = messages.filter((message) => message.role === "system");
        expect(system).toHaveLength(1);
        expect(system[0]?.content).toEqual(
          expect.stringContaining(`Current Workbench thread ID: ${threadId}`),
        );
        expect(system[0]?.content).toEqual(
          expect.stringContaining(`Indexed revision: ${storyRevision}`),
        );
        expect(system[0]?.content).toEqual(expect.stringContaining(storyText));
        expect(system[0]?.content).toEqual(
          expect.stringContaining("Use the ACP repository guidance."),
        );
        expect(system[0]?.content).toEqual(
          expect.stringContaining("Fixture skill"),
        );
        expect(system[0]?.content).not.toEqual(
          expect.stringContaining("Apply the explicitly invoked ACP skill."),
        );
        const user = JSON.stringify(
          messages.find((message) => message.role === "user")?.content,
        );
        expect(user).toContain("Mentioned worktree fixture.");
        expect(user).toContain("Apply the explicitly invoked ACP skill.");
      } finally {
        await driver.close();
      }

      const updatedRevision = "b".repeat(40);
      const updatedStory = "Use the newly indexed story after reconnecting.";
      await database.db.transaction(async (tx) => {
        await tx
          .update(contextIndexRuns)
          .set({ current: false })
          .where(eq(contextIndexRuns.connectionId, contextConnectionId));
        const [run] = await tx
          .insert(contextIndexRuns)
          .values({
            workspaceId,
            connectionId: contextConnectionId,
            revision: updatedRevision,
            jobId: randomUUID(),
            status: "completed",
            current: true,
          })
          .returning({ id: contextIndexRuns.id });
        await tx.insert(indexedContextArtifacts).values({
          runId: run!.id,
          path: storyPath,
          stableId: storyId,
          type: "story",
          capabilities: ["product"],
          markdown: updatedStory,
          searchDocument: updatedStory,
          authoritative: true,
        });
      });

      let reconnected: ReturnType<typeof createDriver> | undefined;
      try {
        const webResponse = await app.inject({
          method: "POST",
          url: `/api/workspaces/${workspaceId}/workbench/threads/${threadId}/messages`,
          headers: { cookie: teammateCookie },
          payload: { content: "Web teammate follow-up" },
        });
        expect(webResponse.statusCode).toBe(202);
        reconnected = createDriver();
        await load(reconnected);
        for (const [text, authorId] of [
          ["ACP turn", ownerUserId],
          ["Web teammate follow-up", teammateUserId],
        ]) {
          const message = await reconnected.waitForMessage(
            (m) =>
              m.method === "session/update" &&
              JSON.stringify(m.params).includes(text!),
          );
          expect(message.params).toMatchObject({
            sessionId: threadId,
            update: {
              sessionUpdate: "user_message_chunk",
              _meta: { concord: { author: { id: authorId } } },
            },
          });
        }
        const reply = await reconnected.waitForMessage(
          (m) =>
            m.method === "session/update" &&
            JSON.stringify(m.params).includes("Reply to web follow-up."),
        );
        expect(reply.params).toMatchObject({
          sessionId: threadId,
          update: { sessionUpdate: "agent_message_chunk" },
        });
        const system = llmRequests
          .at(-1)
          ?.messages?.filter(({ role }) => role === "system");
        expect(system).toHaveLength(1);
        expect(system?.[0]?.content).toEqual(
          expect.stringContaining(updatedStory),
        );
        expect(system?.[0]?.content).toEqual(
          expect.stringContaining(`Indexed revision: ${updatedRevision}`),
        );
        expect(system?.[0]?.content).not.toEqual(
          expect.stringContaining(storyText),
        );
      } finally {
        await reconnected?.close();
      }
    },
  );

  test("session/new, session/set_config_option, session/prompt (idle & busy follow-up), session/cancel, and read-only rejection work end-to-end against live Concord API", async () => {
    const readDriver = createBridgeDriver({
      url: serverUrl,
      workspaceId,
      token: patSecret,
    });
    try {
      readDriver.send({
        jsonrpc: "2.0",
        id: 1,
        method: "session/new",
        params: { cwd: "/tmp", mcpServers: [] },
      });
      expect(await readDriver.waitForMessage((m) => m.id === 1)).toMatchObject({
        jsonrpc: "2.0",
        id: 1,
        error: {
          code: -32000,
          data: { status: 403, code: "insufficient_scope" },
        },
      });

      readDriver.send({
        jsonrpc: "2.0",
        id: 2,
        method: "session/set_config_option",
        params: {
          sessionId: threadId,
          configId: "model",
          value: ownerPersonalProfileId,
        },
      });
      expect(await readDriver.waitForMessage((m) => m.id === 2)).toMatchObject({
        jsonrpc: "2.0",
        id: 2,
        error: {
          code: -32000,
          data: { status: 403, code: "insufficient_scope" },
        },
      });

      readDriver.send({
        jsonrpc: "2.0",
        id: 3,
        method: "session/prompt",
        params: {
          sessionId: threadId,
          prompt: [{ type: "text", text: "Blocked read-only prompt" }],
        },
      });
      expect(await readDriver.waitForMessage((m) => m.id === 3)).toMatchObject({
        jsonrpc: "2.0",
        id: 3,
        error: {
          code: -32000,
          data: { status: 403, code: "insufficient_scope" },
        },
      });

      readDriver.send({
        jsonrpc: "2.0",
        id: 4,
        method: "session/cancel",
        params: { sessionId: threadId },
      });
      expect(await readDriver.waitForMessage((m) => m.id === 4)).toMatchObject({
        jsonrpc: "2.0",
        id: 4,
        error: {
          code: -32000,
          data: { status: 403, code: "insufficient_scope" },
        },
      });
    } finally {
      await readDriver.close();
    }

    llmMode = "fast";
    llmRequests = [];
    const driver = createBridgeDriver({
      url: serverUrl,
      workspaceId,
      token: writePatSecret,
    });
    try {
      driver.send({
        jsonrpc: "2.0",
        id: 10,
        method: "session/new",
        params: { cwd: "/Users/dev/ignored", mcpServers: [] },
      });
      const newRes = await driver.waitForMessage((m) => m.id === 10, 10_000);
      const newSessionId = (newRes.result as { sessionId: string }).sessionId;
      expect(newSessionId).toBeTruthy();
      expect(newRes).toMatchObject({
        jsonrpc: "2.0",
        id: 10,
        result: {
          sessionId: newSessionId,
          configOptions: [
            {
              id: "model",
              category: "model",
              type: "select",
              currentValue: ownerPersonalProfileId,
            },
          ],
        },
      });

      driver.send({
        jsonrpc: "2.0",
        id: 11,
        method: "session/set_config_option",
        params: {
          sessionId: newSessionId,
          configId: "model",
          value: botProfileId,
        },
      });
      const setRes = await driver.waitForMessage((m) => m.id === 11);
      expect(setRes).toMatchObject({
        jsonrpc: "2.0",
        id: 11,
        result: {
          configOptions: [
            {
              id: "model",
              currentValue: botProfileId,
            },
          ],
        },
      });

      driver.send({
        jsonrpc: "2.0",
        id: 12,
        method: "session/prompt",
        params: {
          sessionId: newSessionId,
          prompt: [{ type: "text", text: "Hello live Concord ACP" }],
        },
      });
      const promptRes = await driver.waitForMessage((m) => m.id === 12, 10_000);
      expect(promptRes).toEqual({
        jsonrpc: "2.0",
        id: 12,
        result: { stopReason: "end_turn" },
      });

      const assistantChunks = driver.received
        .filter(
          (m) =>
            m.method === "session/update" &&
            (m.params as { update: { sessionUpdate?: string } }).update
              .sessionUpdate === "agent_message_chunk",
        )
        .map(
          (m) =>
            (m.params as { update: { content?: { text?: string } } }).update
              .content?.text ?? "",
        )
        .join("");
      expect(assistantChunks).toContain("Reply from gpt-4o-mini.");

      const [dbThread] = await database.db
        .select()
        .from(interactiveThreads)
        .where(eq(interactiveThreads.id, newSessionId));
      expect(dbThread?.title).toBe("Hello live Concord ACP");

      llmMode = "hold";
      llmRequests = [];
      driver.send({
        jsonrpc: "2.0",
        id: 13,
        method: "session/prompt",
        params: {
          sessionId: newSessionId,
          prompt: [{ type: "text", text: "First held turn" }],
        },
      });
      for (let i = 0; i < 40 && llmRequests.length < 1; i++) {
        await new Promise((r) => setTimeout(r, 50));
      }
      expect(llmRequests.length).toBe(1);

      driver.send({
        jsonrpc: "2.0",
        id: 14,
        method: "session/prompt",
        params: {
          sessionId: newSessionId,
          prompt: [{ type: "text", text: "Queued follow-up turn" }],
        },
      });
      await new Promise((r) => setTimeout(r, 100));
      llmMode = "fast";
      llmRequests[0]!.release();

      const followUpRes = await driver.waitForMessage(
        (m) => m.id === 14,
        10_000,
      );
      expect(followUpRes).toEqual({
        jsonrpc: "2.0",
        id: 14,
        result: { stopReason: "end_turn" },
      });

      llmMode = "hold";
      llmRequests = [];
      driver.send({
        jsonrpc: "2.0",
        id: 15,
        method: "session/prompt",
        params: {
          sessionId: newSessionId,
          prompt: [{ type: "text", text: "Turn to cancel" }],
        },
      });
      for (let i = 0; i < 40 && llmRequests.length < 1; i++) {
        await new Promise((r) => setTimeout(r, 50));
      }
      expect(llmRequests.length).toBe(1);

      driver.send({
        jsonrpc: "2.0",
        method: "session/cancel",
        params: { sessionId: newSessionId },
      });
      const cancelRes = await driver.waitForMessage((m) => m.id === 15, 10_000);
      expect(cancelRes).toEqual({
        jsonrpc: "2.0",
        id: 15,
        result: { stopReason: "cancelled" },
      });
    } finally {
      llmMode = "fast";
      for (const req of llmRequests) req.release();
      await driver.close();
    }
  }, 15_000);

  test("verifies end-to-end command approval (allow_always) and no-approve fallback through concord-acp against live Concord API", async () => {
    const sha256 = (value: string) =>
      createHash("sha256").update(value).digest("hex");

    const [indexRun] = await database.db
      .insert(applicationIndexRuns)
      .values({
        workspaceId,
        connectionId: repoConnectionId,
        revision: baseRevision,
        sourceUrl: "https://example.test/app",
        sourceRef: "main",
        jobId: `acp-index-${randomUUID().slice(0, 8)}`,
      })
      .returning();

    const submitWorkbenchCommand = async (
      tag: string,
      executable: string,
      args: string[],
    ) => {
      const sessionId = randomUUID();
      const attemptId = randomUUID();
      await database.db.insert(analysisSessions).values({
        id: sessionId,
        workspaceId,
        operationId: randomUUID(),
        instruction: `Run ${executable} ${args.join(" ")}`,
        origin: { kind: "task", taskId: `workbench:${threadId}` },
        requestedByUserId: ownerUserId,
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
          connectionId: repoConnectionId,
          sourceGeneration: 1,
          applicationIndexRunId: indexRun!.id,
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
        command: {
          executable,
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
            connectionId: repoConnectionId,
            sourceGeneration: 1,
            snapshotId: indexRun!.id,
            revision: baseRevision,
          },
        ],
        network: "none",
        secrets: [],
        limits: commandLimits,
        resultContractVersion: "command-result-v1",
      });

      return recordCommandRequest(
        database.db,
        request,
        `workbench:${threadId}:${tag}`,
        capture,
      );
    };

    const firstCmd = await submitWorkbenchCommand("acp-cmd-1", "pnpm", [
      "test",
    ]);
    expect(firstCmd.status).toBe("waiting_for_approval");

    const noApproveDriver = createBridgeDriver({
      url: serverUrl,
      workspaceId,
      token: writePatSecret,
    });
    try {
      noApproveDriver.send({
        jsonrpc: "2.0",
        id: 1,
        method: "session/load",
        params: { sessionId: threadId, cwd: "/tmp", mcpServers: [] },
      });
      await noApproveDriver.waitForMessage((m) => m.id === 1);

      const notice = await noApproveDriver.waitForMessage(
        (m) =>
          m.method === "session/update" &&
          (
            m.params as { update: { content?: { text?: string } } }
          ).update.content?.text?.includes("pnpm test") === true,
      );
      expect(
        (notice.params as { update: { content: { text: string } } }).update
          .content.text,
      ).toContain(`${serverUrl}/${workspaceSlug}/workbench/${threadNumber}`);
      expect(
        noApproveDriver.received.some(
          (m) => m.method === "session/request_permission",
        ),
      ).toBe(false);
    } finally {
      await noApproveDriver.close();
    }

    const approveDriver = createBridgeDriver({
      url: serverUrl,
      workspaceId,
      token: approvePatSecret,
    });
    try {
      approveDriver.send({
        jsonrpc: "2.0",
        id: 1,
        method: "session/load",
        params: { sessionId: threadId, cwd: "/tmp", mcpServers: [] },
      });
      await approveDriver.waitForMessage((m) => m.id === 1);

      const permReq = await approveDriver.waitForMessage(
        (m) =>
          m.method === "session/request_permission" &&
          (m.params as { toolCall?: { toolCallId?: string } }).toolCall
            ?.toolCallId === `command:${firstCmd.id}`,
      );
      approveDriver.send({
        jsonrpc: "2.0",
        id: permReq.id,
        result: { outcome: { outcome: "selected", optionId: "allow_always" } },
      });

      let grants: Array<{ commandPattern: string }> = [];
      for (let i = 0; i < 40; i++) {
        const res = await app.inject({
          method: "GET",
          url: `/api/workspaces/${workspaceId}/workbench/threads/${threadId}`,
          headers: { authorization: `Bearer ${approvePatSecret}` },
        });
        const json = res.json() as {
          commandGrants: Array<{ commandPattern: string }>;
          canApproveCommands: boolean;
        };
        expect(json.canApproveCommands).toBe(true);
        if (json.commandGrants.length > 0) {
          grants = json.commandGrants;
          break;
        }
        await new Promise((r) => setTimeout(r, 50));
      }
      expect(grants).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ commandPattern: "pnpm test" }),
        ]),
      );

      const secondCmd = await submitWorkbenchCommand("acp-cmd-2", "pnpm", [
        "test",
      ]);
      expect(secondCmd.status).not.toBe("waiting_for_approval");
    } finally {
      await approveDriver.close();
    }
  });

  test("verifies end-to-end parked question resolution via elicitation/create through concord-acp against live Concord API", async () => {
    llmMode = "question";
    const driver = createBridgeDriver({
      url: serverUrl,
      workspaceId,
      token: writePatSecret,
    });
    try {
      driver.send({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: 1,
          clientCapabilities: { elicitation: { form: {} } },
        },
      });
      await driver.waitForMessage((m) => m.id === 1);

      driver.send({
        jsonrpc: "2.0",
        id: 2,
        method: "session/new",
        params: { cwd: "/tmp", mcpServers: [] },
      });
      const newRes = await driver.waitForMessage((m) => m.id === 2, 10_000);
      const qSessionId = (newRes.result as { sessionId: string }).sessionId;

      driver.send({
        jsonrpc: "2.0",
        id: 3,
        method: "session/prompt",
        params: {
          sessionId: qSessionId,
          prompt: [{ type: "text", text: "Ask me which test runner to use" }],
        },
      });

      const elicitReq = await driver.waitForMessage(
        (m) => m.method === "elicitation/create",
        10_000,
      );
      expect(elicitReq).toMatchObject({
        jsonrpc: "2.0",
        method: "elicitation/create",
        params: {
          sessionId: qSessionId,
          mode: "form",
          message: expect.stringContaining("Which test runner should we use?"),
        },
      });

      driver.send({
        jsonrpc: "2.0",
        id: elicitReq.id,
        result: {
          action: "accept",
          content: { framework: "vitest" },
        },
      });

      const promptRes = await driver.waitForMessage((m) => m.id === 3, 10_000);
      expect(promptRes).toEqual({
        jsonrpc: "2.0",
        id: 3,
        result: { stopReason: "end_turn" },
      });

      const assistantText = driver.received
        .filter(
          (m) =>
            m.method === "session/update" &&
            (m.params as { update: { sessionUpdate?: string } }).update
              .sessionUpdate === "agent_message_chunk",
        )
        .map(
          (m) =>
            (m.params as { update: { content?: { text?: string } } }).update
              .content?.text ?? "",
        )
        .join("");
      expect(assistantText).toContain("Question resolved:");
      expect(assistantText).toContain("vitest");
    } finally {
      llmMode = "fast";
      await driver.close();
    }
  }, 15_000);

  async function runnerFixture(
    kind: "Personal" | "Organization",
    reply: (request: string) => object,
  ) {
    const runnerId = randomUUID();
    const organizationId = kind === "Organization" ? randomUUID() : null;
    if (organizationId) {
      await database.db
        .insert(organizations)
        .values({ id: organizationId, name: "Studio" });
      await database.db
        .insert(organizationMemberships)
        .values({ organizationId, userId: ownerUserId, role: "owner" });
      await database.db
        .insert(workspaceOwners)
        .values({ workspaceId, organizationId });
    }
    const { publicKey, privateKey } = generateKeyPairSync("ed25519");
    const state = join(tempDir, "concord", "runners");
    await mkdir(state, { recursive: true });
    await writeFile(
      join(state, runnerId),
      JSON.stringify({
        origin: serverUrl,
        localKey: privateKey.export({ format: "pem", type: "pkcs8" }),
      }),
    );
    await database.db.insert(personalRunners).values({
      id: runnerId,
      name: "Laptop",
      ownerId: organizationId ? null : ownerUserId,
      organizationId,
      publicKey: publicKey.export({ format: "jwk" }).x!,
      expiresAt: new Date(),
    });
    const grant = { workspaceId, runnerId, userId: ownerUserId };
    const grantId = randomUUID();
    await database.db.insert(personalRunnerGrants).values({
      id: grantId,
      ...grant,
      userId: organizationId ? null : ownerUserId,
    });
    const calls: string[] = [];
    const model = createServer(async (req, res) => {
      let raw = "";
      for await (const chunk of req) raw += chunk;
      calls.push(raw);
      res.end(JSON.stringify({ choices: [{ message: await reply(raw) }] }));
    });
    model.listen(0, "127.0.0.1");
    await once(model, "listening");
    const address = model.address();
    if (!address || typeof address === "string")
      throw new Error("Missing model address");
    const connect = (...nodeArgs: string[]) =>
      spawn(
        process.execPath,
        [
          ...nodeArgs,
          fileURLToPath(
            new URL("../../../scripts/personal-runner.mjs", import.meta.url),
          ),
          "connect",
          runnerId,
        ],
        {
          env: {
            PATH: process.env.PATH,
            TMPDIR: tempDir,
            XDG_STATE_HOME: tempDir,
            CONCORD_RUNNER_MODEL: "gpt-4o-mini",
            CONCORD_RUNNER_MODEL_URL: `http://127.0.0.1:${address.port}/v1`,
          },
        },
      );
    return {
      runnerId,
      organizationId,
      grantId,
      grant,
      privateKey,
      state,
      model,
      calls,
      connect,
    };
  }

  test("an unattended Run uses its original Runner grant once", async () => {
    function gate() {
      let resolve!: () => void;
      const promise = new Promise<void>((done) => {
        resolve = done;
      });
      return { promise, resolve };
    }
    const finish = gate();
    const { runnerId, grant, model, calls, connect } = await runnerFixture(
      "Personal",
      async () => {
        await finish.promise;
        return { content: "Review complete" };
      },
    );
    const cli = connect();
    const headers = { cookie: ownerCookie, origin: "http://web.test" };
    const root = `/api/workspaces/${workspaceId}/schedules`;
    let threadId = "";
    try {
      await expect
        .poll(
          async () => {
            const response = await app.inject({
              url: `/api/workspaces/${workspaceId}/personal-runners`,
              headers,
            });
            return response
              .json()
              .available.some(
                (r: { id: string; worktree: boolean }) =>
                  r.id === runnerId && r.worktree,
              );
          },
          { timeout: 5000 },
        )
        .toBe(true);
      const created = await app.inject({
        method: "POST",
        url: root,
        headers,
        payload: {
          name: "Review",
          prompt: "Check dependencies",
          triggerKind: "recurring",
          cronExpression: "0 2 * * *",
          timezone: "UTC",
          agentProfileId: botProfileId,
          runnerId,
        },
      });
      expect(created.statusCode, created.body).toBe(201);
      const scheduleId = created.json().id;
      const queue = async () => {
        const id = randomUUID();
        await database.db.insert(workspaceScheduleRuns).values({
          id,
          workspaceId,
          scheduleId,
          triggerSource: "scheduled",
          scheduledFor: new Date(),
          status: "queued",
        });
        return () =>
          app.inject({
            method: "POST",
            url: `/api/internal/schedules/runs/${id}/execute`,
            headers: {
              authorization: `Bearer ${scheduleDispatchToken(encryptionKey)}`,
            },
            payload: {},
          });
      };
      const pause = async (paused: boolean) => {
        const account = await app.inject({
          url: "/api/account/runners",
          headers,
        });
        const { limits, revision } = account
          .json()
          .find((r: { id: string }) => r.id === runnerId).capacity;
        const response = await app.inject({
          method: "POST",
          url: `/api/account/runners/${runnerId}/limits`,
          headers,
          payload: { limits: { ...limits, paused }, revision },
        });
        expect(response.statusCode, response.body).toBe(204);
      };
      const dispatch = await queue();
      const latest = async () =>
        (await app.inject({ url: `${root}/${scheduleId}`, headers })).json()
          .runs[0];
      const checking = gate();
      const resume = gate();
      const connectRunner = runnerAccess.runnerConnection;
      const check = vi
        .spyOn(runnerAccess, "runnerConnection")
        .mockImplementationOnce(async (...args) => {
          checking.resolve();
          await resume.promise;
          return connectRunner(...args);
        });
      try {
        const duplicate = dispatch().then((response) => response);
        await checking.promise;
        const result = await dispatch();
        expect(result.statusCode, result.body).toBe(200);
        threadId = result.json().threadId;
        await expect.poll(() => calls.length, { timeout: 10000 }).toBe(1);
        await pause(true);
        resume.resolve();
        expect((await duplicate).json().error).toContain("paused");
        expect(await latest()).toMatchObject({ status: "running", threadId });
        await pause(false);
      } finally {
        check.mockRestore();
        resume.resolve();
        finish.resolve();
      }
      await expect
        .poll(latest, { timeout: 10000 })
        .toMatchObject({ status: "completed", threadId });
      expect((await dispatch()).json().threadId).toBe(threadId);
      expect(calls).toHaveLength(1);
      expect(calls[0]).toContain("Check dependencies");
      const blocked = await queue();
      await pause(true);
      await blocked();
      expect(await latest()).toMatchObject({
        status: "failed",
        threadId: null,
        statusReason: expect.stringContaining("paused"),
      });
      await pause(false);
      expect((await blocked()).json().run.status).toBe("failed");
      const revoked = await queue();
      await database.db
        .delete(personalRunnerGrants)
        .where(eq(personalRunnerGrants.runnerId, runnerId));
      await database.db.insert(personalRunnerGrants).values(grant);
      await revoked();
      expect(await latest()).toMatchObject({
        status: "failed",
        threadId: null,
        statusReason: expect.stringContaining("Runner"),
      });
      expect(calls).toHaveLength(1);
    } finally {
      cli.kill();
      model.close();
      if (threadId) await closeInteractiveSession(threadId);
    }
  }, 30000);

  test("a Personal runner resumes a Structured question once after a device restart", async () => {
    const { runnerId, grant, state, model, calls, connect } =
      await runnerFixture("Personal", (raw) =>
        raw.includes('"role":"tool"')
          ? { content: "Selected Vitest" }
          : {
              tool_calls: [
                {
                  id: "choose",
                  type: "function",
                  function: {
                    name: "question",
                    arguments: JSON.stringify({
                      questions: [
                        {
                          id: "framework",
                          header: "Test runner",
                          question:
                            "Which framework? /home/device/private sk-secret",
                          options: [{ label: "Vitest", value: "vitest" }],
                        },
                      ],
                    }),
                  },
                },
              ],
            },
      );
    const interrupt = join(tempDir, "interrupt.mjs");
    await writeFile(
      interrupt,
      `import { StatementSync } from "node:sqlite";
const run = StatementSync.prototype.run;
StatementSync.prototype.run = function (...args) {
  const result = run.apply(this, args);
  if (this.sourceSQL.startsWith("INSERT INTO questions")) process.exit(42);
  return result;
};`,
    );
    let cli = connect("--import", interrupt);
    const interrupted = once(cli, "exit");
    const headers = { authorization: `Bearer ${writePatSecret}` };
    const threads = `/api/workspaces/${workspaceId}/workbench/threads`;
    let id = "";
    try {
      await expect
        .poll(
          async () =>
            (
              await app.inject({
                url: `/api/workspaces/${workspaceId}/personal-runners`,
                headers: { cookie: ownerCookie },
              })
            )
              .json()
              .available.some(
                (r: { id: string; worktree: boolean }) =>
                  r.id === runnerId && r.worktree,
              ),
          { timeout: 5000 },
        )
        .toBe(true);
      await database.db.insert(personalRunnerPreferences).values(grant);
      const created = await app.inject({
        method: "POST",
        url: threads,
        headers,
        payload: { agentProfileId: botProfileId },
      });
      expect(created.statusCode, created.body).toBe(201);
      id = created.json().id;
      const path = `${threads}/${id}`;
      const view = async () =>
        (await app.inject({ url: path, headers })).json().view;
      const posted = await app.inject({
        method: "POST",
        url: `${path}/messages`,
        headers,
        payload: { content: "Ask me about tests" },
      });
      expect(posted.statusCode, posted.body).toBe(202);
      expect((await interrupted)[0]).toBe(42);
      cli = connect();
      await expect
        .poll(async () => (await view()).pendingQuestions.length, {
          timeout: 10000,
        })
        .toBe(1);
      const taskId = (await view()).pendingQuestions[0].taskId;
      const answer = () =>
        app.inject({
          method: "POST",
          url: `${path}/questions/${taskId}/respond`,
          headers,
          payload: {
            kind: "answered",
            answers: [{ id: "framework", values: ["vitest"] }],
          },
        });
      cli.kill();
      await once(cli, "exit");
      await closeInteractiveSession(id);
      const journal = join(state, "journals", runnerId, id);
      const [operation] = await readdir(journal);
      const local = join(journal, operation!);
      expect(await readInteractivePendingQuestions(local)).toMatchObject([
        { questions: [{ id: "framework" }] },
      ]);
      await rename(journal, `${journal}.parked`);
      cli = connect();
      await expect
        .poll(async () => (await view()).runFailure?.reason, { timeout: 5000 })
        .toBe("history_only");
      const history = await view();
      expect(JSON.stringify(history.items)).toContain("Which framework?");
      expect(JSON.stringify(history)).not.toMatch(/private|sk-secret/);
      expect(history.pendingQuestions).toEqual([]);
      expect((await answer()).statusCode).toBe(409);
      await rename(`${journal}.parked`, journal);
      await expect
        .poll(async () => (await view()).pendingQuestions.length, {
          timeout: 8000,
        })
        .toBe(1);
      const [row] = await database.db
        .select()
        .from(interactiveThreads)
        .where(eq(interactiveThreads.id, id));
      await rename(local, `${local}.backup`);
      await cp(row!.storagePath, local, { recursive: true });
      expect((await answer()).statusCode).toBe(409);
      expect((await view()).runFailure?.reason).toBe("history_only");
      await rm(local, { recursive: true });
      await cp(`${local}.backup`, local, { recursive: true });
      await expect
        .poll(async () => (await view()).pendingQuestions.length, {
          timeout: 5000,
        })
        .toBe(1);
      const [originalGrant] = await database.db
        .delete(personalRunnerGrants)
        .where(eq(personalRunnerGrants.runnerId, runnerId))
        .returning();
      await database.db.insert(personalRunnerGrants).values(grant);
      expect((await answer()).statusCode).toBe(403);
      await database.db
        .delete(personalRunnerGrants)
        .where(eq(personalRunnerGrants.runnerId, runnerId));
      await database.db.insert(personalRunnerGrants).values(originalGrant!);
      expect(calls).toHaveLength(1);
      const pause = async (paused: boolean) =>
        database.db
          .update(personalRunners)
          .set({
            settings: {
              revision: paused ? 1 : 2,
              limits: { ...defaultRunnerSettings.limits, paused },
            },
          })
          .where(eq(personalRunners.id, runnerId));
      const check = runnerAccess.runnerConnection;
      const admission = vi
        .spyOn(runnerAccess, "runnerConnection")
        .mockImplementationOnce(async (...args) => {
          const lease = await check(...args);
          await pause(true);
          return lease;
        });
      try {
        const response = await answer();
        expect(response.statusCode, response.body).toBe(200);
        await expect
          .poll(
            async () => {
              const event = await latestRunnerEvent(database.db, id);
              return event && hasPendingTurn(runnerId, event.id);
            },
            { timeout: 5000 },
          )
          .toBe(true);
        expect(calls).toHaveLength(1);
      } finally {
        admission.mockRestore();
        await pause(false);
      }
      expect([404, 409]).toContain((await answer()).statusCode);
      await expect
        .poll(async () => JSON.stringify((await view()).items), {
          timeout: 10000,
        })
        .toContain("Selected Vitest");
      expect(calls).toHaveLength(2);
      expect(calls[1]).toContain("vitest");
      expect(calls[1]).not.toContain(tempDir);
      expect(
        JSON.parse(calls[1]!).messages.map(
          (message: { role: string }) => message.role,
        ),
      ).toEqual(["user", "assistant", "tool"]);
      expect(await readInteractivePendingQuestions(local)).toEqual([]);
      await rename(local, `${local}.finished`);
      await rename(`${local}.backup`, local);
      await closeInteractiveSession(id);
      expect([404, 409]).toContain((await answer()).statusCode);
      expect(calls).toHaveLength(2);
    } finally {
      cli.kill();
      model.close();
      if (id) await closeInteractiveSession(id);
      await database.db
        .delete(personalRunnerPreferences)
        .where(eq(personalRunnerPreferences.runnerId, runnerId));
    }
  }, 40000);

  test.each(["Personal", "Organization"] as const)(
    "ACP prompts stay on the selected read-only %s runner after a preference change",
    exerciseSelectedRunner,
    20000,
  );
  async function exerciseSelectedRunner(kind: "Personal" | "Organization") {
    const {
      runnerId,
      organizationId,
      grantId,
      grant,
      privateKey,
      state,
      model,
      calls,
      connect,
    } = await runnerFixture(kind, () => ({ content: "Read-only answer" }));
    const cli = connect();
    const driver = createBridgeDriver({
      url: serverUrl,
      workspaceId,
      token: writePatSecret,
    });
    const threads = `/api/workspaces/${workspaceId}/workbench/threads`;
    const headers = { authorization: `Bearer ${writePatSecret}` };
    const create = () =>
      app.inject({
        method: "POST",
        url: threads,
        headers,
        payload: { agentProfileId: botProfileId },
      });
    try {
      const original = await create();
      expect(original.statusCode, original.body).toBe(201);
      await expect
        .poll(
          async () =>
            (
              await app.inject({
                url: `/api/workspaces/${workspaceId}/personal-runners`,
                headers: { cookie: ownerCookie },
              })
            )
              .json()
              .available.some(
                (r: { id: string; worktree: boolean }) =>
                  r.id === runnerId && r.worktree,
              ),
          { timeout: 5000 },
        )
        .toBe(true);
      await database.db.insert(personalRunnerPreferences).values(grant);
      const created = await create();
      expect(created.statusCode, created.body).toBe(201);
      const id = created.json().id;
      const path = `${threads}/${id}`;
      await database.db
        .delete(personalRunnerPreferences)
        .where(eq(personalRunnerPreferences.runnerId, runnerId));
      await closeInteractiveSession(id);
      expect(
        (
          await app.inject({
            method: "POST",
            url: `${path}/messages`,
            headers: { authorization: `Bearer ${patSecret}` },
            payload: { content: "Denied" },
          })
        ).statusCode,
      ).toBe(403);
      driver.send({
        jsonrpc: "2.0",
        id: 1,
        method: "session/load",
        params: { sessionId: id, cwd: state, mcpServers: [] },
      });
      expect(await driver.waitForMessage((m) => m.id === 1)).toHaveProperty(
        "result",
      );
      driver.send({
        jsonrpc: "2.0",
        id: 2,
        method: "session/prompt",
        params: {
          sessionId: id,
          prompt: [{ type: "text", text: "Explain @README.md" }],
        },
      });
      expect(await driver.waitForMessage((m) => m.id === 2)).toMatchObject({
        result: { stopReason: "end_turn" },
      });
      expect(calls).toHaveLength(1);
      expect(calls[0]).toContain("ACP E2E App");
      expect(calls[0]).not.toContain(tempDir);
      expect(JSON.stringify(driver.received)).toContain("Read-only answer");
      expect(JSON.stringify(driver.received)).not.toContain(tempDir);
      const sessionHeaders = { cookie: ownerCookie, origin: "http://web.test" };
      for (const suffix of ["preview", "push-pr", "attachments"]) {
        const denied = await app.inject({
          method: "POST",
          url: `${path}/${suffix}`,
          headers: sessionHeaders,
          payload: {},
        });
        expect(denied.statusCode, denied.body).toBe(403);
      }
      expect(
        (
          await app.inject({
            method: "PATCH",
            url: path,
            headers: { authorization: `Bearer ${approvePatSecret}` },
            payload: { permissionMode: "full_access" },
          })
        ).statusCode,
      ).toBe(403);
      expect(
        (await app.inject({ url: `${path}/journal`, headers })).statusCode,
      ).toBe(404);
      cli.kill();
      await once(cli, "exit");
      let at = Date.now();
      const pulse = async (
        connectionId: string | null,
        result?: { id: string; text: string },
      ) => {
        const model = "gpt-4o-mini";
        at = Math.max(at + 1, Date.now());
        const signature = sign(
          null,
          Buffer.from(
            JSON.stringify([
              "https",
              runnerId,
              connectionId,
              at,
              "worktree",
              model,
              result ?? null,
            ]),
          ),
          privateKey,
        ).toString("base64url");
        const response = await app.inject({
          method: "POST",
          url: "/api/runner-devices/connect",
          payload: {
            id: runnerId,
            connectionId,
            model,
            at,
            worktree: true,
            result,
            signature,
          },
        });
        expect(response.statusCode, response.body).toBe(200);
        return response.json();
      };
      const connected = await pulse(null);
      const followup = await app.inject({
        method: "POST",
        url: `${path}/messages`,
        headers,
        payload: {
          content: "Continue",
          agentProfileId: botProfileId,
          model: "gpt-4o-mini",
        },
      });
      expect(followup.statusCode, followup.body).toBe(202);
      const capacity = async () =>
        (
          await app.inject({
            url: "/api/account/runners",
            headers: sessionHeaders,
          })
        )
          .json()
          .find((r: { id: string }) => r.id === runnerId).capacity;
      const pause = async (paused: boolean) => {
        const { limits, revision } = await capacity();
        const response = await app.inject({
          method: "POST",
          url: `/api/account/runners/${runnerId}/limits`,
          headers: sessionHeaders,
          payload: { limits: { ...limits, paused }, revision },
        });
        expect(response.statusCode, response.body).toBe(204);
      };
      await expect
        .poll(async () => {
          const event = await latestRunnerEvent(database.db, id);
          return event && hasPendingTurn(runnerId, event.id);
        })
        .toBe(true);
      const submitted = await latestRunnerEvent(database.db, id);
      await pause(true);
      expect((await pulse(connected.connectionId)).turn).toBeUndefined();
      expect((await capacity()).active).toEqual([]);
      await pause(false);
      const turn = runnerTurnSchema.parse(
        (await pulse(connected.connectionId)).turn,
      );
      expect(turn.id).toBe(submitted!.id);
      expect(JSON.stringify(turn)).toContain("Read-only answer");
      expect((await pulse(connected.connectionId)).turn).toBeUndefined();
      expect((await capacity()).active).toEqual(["turn"]);
      await pause(true);
      const usageTotals = async () =>
        (
          await app.inject({
            url: `/api/workspaces/${workspaceId}/ai-usage?scope=workspace_bot&runId=${id}`,
            headers: { cookie: ownerCookie },
          })
        ).json().totals;
      expect(await usageTotals()).toMatchObject({
        calls: 2,
        inputTokens: null,
        missingInput: 2,
      });
      const result = {
        id: turn.id,
        text: "Second reply /home/device/private",
        usage: {
          workspaceId,
          revision: 1,
          inputTokens: 7,
          outputTokens: 2,
          cacheReadTokens: 2,
          cacheWriteTokens: null,
          costUsd: 0,
        },
      };
      await database.db
        .update(personalRunners)
        .set({ expiresAt: new Date(0) })
        .where(eq(personalRunners.id, runnerId));
      const offline = await app.inject({ url: path, headers });
      expect(offline.body).toContain("Read-only answer");
      expect(offline.json().view.runFailure?.detail).toContain(
        "unsynchronized",
      );
      const reconnect = await pulse(null);
      expect(reconnect.turn).toBeUndefined();
      expect(await capacity()).toMatchObject({
        active: ["turn"],
        blocked: "paused",
      });
      const foreign = {
        ...result,
        usage: { ...result.usage, workspaceId: randomUUID() },
      };
      expect((await pulse(reconnect.connectionId, foreign)).rejected).toBe(
        result.id,
      );
      expect((await pulse(reconnect.connectionId, result)).acknowledged).toBe(
        result.id,
      );
      expect((await pulse(null, result)).acknowledged).toBe(result.id);
      const updated = {
        ...result,
        usage: {
          ...result.usage,
          revision: 3,
          inputTokens: 11,
          outputTokens: 4,
          costUsd: 0.25,
        },
      };
      expect((await pulse(null, updated)).acknowledged).toBe(result.id);
      expect((await pulse(null, result)).acknowledged).toBe(result.id);
      expect((await pulse(null, foreign)).rejected).toBe(result.id);
      expect(await usageTotals()).toMatchObject({
        calls: 2,
        inputTokens: 11,
        outputTokens: 4,
        cacheReadTokens: 2,
        cacheWriteTokens: null,
        costUsd: 0.25,
      });
      const archive = join(tempDir, runnerId);
      const file = join(
        archive,
        "scoped-agentsview",
        workspaceId,
        `${id}.jsonl`,
      );
      await prepareAgentsViewArchive(url!, archive, workspaceId);
      const exported = await readFile(file, "utf8");
      expect(exported).not.toContain("/home/device/private");
      expect(
        exported
          .trim()
          .split("\n")
          .map((line) => JSON.parse(line))
          .filter((entry) => entry.message?.usage),
      ).toMatchObject([
        {
          message: {
            usage: {
              input: null,
              output: null,
              cacheRead: null,
              cost: { total: null },
            },
          },
        },
        {
          id: result.id,
          actorId: ownerUserId,
          runnerId,
          workspaceId,
          message: {
            provider: "openai-completions",
            model: "gpt-4o-mini",
            usage: {
              input: 9,
              output: 4,
              cacheRead: 2,
              cacheWrite: null,
              cost: { total: 0.25 },
            },
          },
        },
      ]);
      await rm(file);
      await prepareAgentsViewArchive(url!, archive, workspaceId);
      expect(await readFile(file, "utf8")).toBe(exported);
      expect(
        (await pulse(null, { ...result, text: "changed" })).acknowledged,
      ).toBeUndefined();
      await expect
        .poll(
          async () =>
            (await app.inject({ url: path, headers })).json().view.busy,
          { timeout: 5000 },
        )
        .toBe(false);
      await closeInteractiveSession(id);
      expect(
        (await app.inject({ url: path, headers })).json().view.runFailure,
      ).toBeFalsy();
      expect(await capacity()).toMatchObject({ active: [], blocked: "paused" });
      const denied = await app.inject({
        method: "POST",
        url: `${path}/messages`,
        headers,
        payload: { content: "Wait" },
      });
      expect(denied.statusCode, denied.body).toBe(409);
      expect(denied.body).toContain("paused");
      await pause(false);
      const another = await app.inject({
        method: "POST",
        url: `${path}/messages`,
        headers,
        payload: { content: "Last request" },
      });
      expect(another.statusCode, another.body).toBe(202);
      let stale: z.infer<typeof runnerTurnSchema> | undefined;
      await expect
        .poll(async () => {
          stale = (await pulse(null)).turn;
          return stale;
        })
        .toBeDefined();
      expect((await pulse(null, result)).acknowledged).toBe(result.id);
      if (organizationId) {
        for (const current of [grantId, null]) {
          const change = await app.inject({
            method: "POST",
            url: `/api/account/runners/${runnerId}/workspaces`,
            headers: sessionHeaders,
            payload: { workspaceId, grantId: current },
          });
          expect(change.statusCode, change.body).toBe(204);
        }
      } else
        await database.db
          .delete(personalRunnerGrants)
          .where(eq(personalRunnerGrants.runnerId, runnerId));
      const refused = await pulse(null, { id: stale!.id, text: "Stale reply" });
      expect(refused.acknowledged).toBeUndefined();
      expect(refused.rejected).toBe(stale!.id);
      expect((await capacity()).failures).toEqual([
        { kind: "turn", at: expect.any(String) },
      ]);
      expect(JSON.stringify(await capacity())).not.toMatch(
        /Stale reply|private|\/home\//,
      );
      const revoked = { ...result, usage: { ...result.usage, revision: 4 } };
      expect((await pulse(null, revoked)).rejected).toBe(result.id);
      expect(await usageTotals()).toMatchObject({
        calls: 3,
        inputTokens: 11,
        costUsd: 0.25,
      });
      if (organizationId)
        await database.db
          .delete(personalRunnerGrants)
          .where(eq(personalRunnerGrants.runnerId, runnerId));
      await closeInteractiveSession(id);
      const [row] = await database.db
        .select()
        .from(interactiveThreads)
        .where(eq(interactiveThreads.id, id));
      await rename(row!.storagePath, `${row!.storagePath}.lost`);
      const history = await app.inject({ url: path, headers });
      expect(history.statusCode, history.body).toBe(200);
      expect(
        history.json().view.items.map((item: { text: string }) => item.text),
      ).toEqual([
        "Explain @README.md",
        "Read-only answer",
        "Continue",
        "Second reply [local path]",
        "Last request",
      ]);
      expect(history.json().view.runFailure.detail).toMatch(
        /journal.*unsynchronized/i,
      );
      expect(history.body).not.toMatch(/Stale reply|private/);
      expect(
        (
          await app.inject({
            method: "POST",
            url: `${path}/messages`,
            headers,
            payload: { content: "Denied" },
          })
        ).statusCode,
      ).toBe(403);
      await database.db.insert(personalRunnerPreferences).values(grant);
      expect((await create()).statusCode).toBe(403);
      const mcp = await app.inject({
        method: "POST",
        url: `/api/workspaces/${workspaceId}/mcp`,
        headers: { cookie: ownerCookie },
        payload: {
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: {
            name: "start_workbench_thread",
            arguments: { agentProfileId: botProfileId, prompt: "Denied" },
          },
        },
      });
      expect(mcp.json().error, mcp.body).toMatchObject({
        code: -32001,
        message: expect.stringContaining("selected Personal runner"),
      });
      const count = llmRequests.length;
      expect(
        (
          await app.inject({
            method: "POST",
            url: `${threads}/${original.json().id}/messages`,
            headers,
            payload: { content: "Original executor" },
          })
        ).statusCode,
      ).toBe(202);
      await expect.poll(() => llmRequests.length).toBe(count + 1);
    } finally {
      await driver.close();
      cli.kill();
      model.close();
      if (organizationId) {
        await database.db
          .delete(workspaceOwners)
          .where(eq(workspaceOwners.organizationId, organizationId));
        await database.db
          .delete(organizations)
          .where(eq(organizations.id, organizationId));
      }
      await database.db
        .delete(personalRunnerPreferences)
        .where(eq(personalRunnerPreferences.runnerId, runnerId));
    }
  }

  test("answers a parked question through HTTP after reopening the thread journal", async () => {
    llmMode = "question";
    const threads = `/api/workspaces/${workspaceId}/workbench/threads`;
    const headers = { authorization: `Bearer ${writePatSecret}` };
    const created = await app.inject({
      method: "POST",
      url: threads,
      headers,
      payload: {},
    });
    expect(created.statusCode, created.body).toBe(201);
    const { id: createdId } = created.json<{ id: string }>();
    const thread = `${threads}/${createdId}`;
    try {
      const posted = await app.inject({
        method: "POST",
        url: `${thread}/messages`,
        headers,
        payload: { content: "Ask me which test runner to use" },
      });
      expect(posted.statusCode, posted.body).toBe(202);
      const snapshot = async () =>
        (await getCachedInteractiveSession(createdId))?.snapshot();
      await expect
        .poll(async () => (await snapshot())?.pendingQuestions.length)
        .toBe(1);
      const taskId = (await snapshot())!.pendingQuestions[0]!.taskId;
      expect(
        (await app.inject({ url: thread, headers })).json().view
          .pendingQuestions,
      ).toHaveLength(1);
      await closeInteractiveSession(createdId);
      expect(await getCachedInteractiveSession(createdId)).toBeUndefined();

      const answer = () =>
        app.inject({
          method: "POST",
          url: `${thread}/questions/${taskId}/respond`,
          headers,
          payload: {
            kind: "answered",
            answers: [{ id: "framework", values: ["vitest"] }],
          },
        });
      const [row] = await database.db
        .select()
        .from(interactiveThreads)
        .where(eq(interactiveThreads.id, createdId));
      const storage = row!.storagePath;
      await rename(storage, `${storage}.parked`);
      const history = await app.inject({ url: thread, headers });
      expect(history.statusCode, history.body).toBe(200);
      expect(history.body).toContain("Ask me which test runner to use");
      expect(history.json().view.runFailure.detail).toContain("journal");
      expect(history.json().view.pendingQuestions).toEqual([]);
      expect((await answer()).statusCode).toBe(409);
      const [other] = await database.db
        .select()
        .from(interactiveThreads)
        .where(eq(interactiveThreads.id, threadId));
      await cp(other!.storagePath, storage, { recursive: true });
      expect((await answer()).statusCode).toBe(409);
      expect(
        (await app.inject({ url: thread, headers })).json().view.runFailure
          .reason,
      ).toBe("history_only");
      await rm(storage, { recursive: true });
      await rename(`${storage}.parked`, storage);
      await cp(storage, `${storage}.backup`, { recursive: true });
      const response = await answer();
      expect(response.statusCode, response.body).toBe(200);
      expect([404, 409]).toContain((await answer()).statusCode);
      await expect
        .poll(async () => (await snapshot())?.items)
        .toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              kind: "assistant",
              text: expect.stringMatching(/Question resolved:.*vitest/s),
            }),
          ]),
        );
      await closeInteractiveSession(createdId);
      await rename(storage, `${storage}.answered`);
      await rename(`${storage}.backup`, storage);
      expect((await answer()).statusCode).toBe(409);
    } finally {
      await closeInteractiveSession(createdId);
      llmMode = "fast";
    }
  }, 15_000);

  async function loadExistingThread(
    driver: ReturnType<typeof createBridgeDriver>,
  ) {
    driver.send({
      jsonrpc: "2.0",
      id: 1,
      method: "session/load",
      params: { sessionId: threadId, cwd: "/", mcpServers: [] },
    });
    expect(await driver.waitForMessage((m) => m.id === 1)).toHaveProperty(
      "result",
    );
  }

  test("lost admission acknowledgments resolve one ACP reply through the scoped API", async () => {
    const driver = createBridgeDriver({
      url: serverUrl,
      workspaceId,
      token: writePatSecret,
    });
    const path = `/api/workspaces/${workspaceId}/workbench/threads/${threadId}`;
    const text = "Reply with a lost acknowledgment";
    const viewer = new AbortController();
    const fetch = globalThis.fetch;
    let lostAcknowledgment = false;
    const transport = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async (url, init) => {
        const response = await fetch(url, init);
        if (
          url === `${serverUrl}${path}/messages` &&
          init?.method === "POST" &&
          response.ok
        ) {
          await response.arrayBuffer();
          lostAcknowledgment = true;
          throw new TypeError("Connection lost before confirmation");
        }
        return response;
      });
    try {
      await loadExistingThread(driver);
      const stream = await fetch(`${serverUrl}${path}/stream`, {
        headers: { cookie: teammateCookie },
        signal: AbortSignal.any([viewer.signal, AbortSignal.timeout(5000)]),
      });
      expect(stream.status).toBe(200);
      const executions = llmRequests.length;
      driver.send({
        jsonrpc: "2.0",
        id: 2,
        method: "session/prompt",
        params: { sessionId: threadId, prompt: [{ type: "text", text }] },
      });
      expect(await driver.waitForMessage((m) => m.id === 2)).toMatchObject({
        result: { stopReason: "end_turn" },
      });
      expect(lostAcknowledgment).toBe(true);
      expect(llmRequests.length - executions).toBe(1);
      let delivered: InteractiveThreadView["items"] = [];
      await consumeSseStream(
        stream.body!,
        ({ event, data }) => {
          if (event !== "update") return;
          const view: InteractiveThreadView = JSON.parse(data);
          const matches = view.items.filter((item) => item.text === text);
          if (!view.busy && matches.length) {
            delivered = matches;
            viewer.abort();
          }
        },
        viewer.signal,
      );
      expect(delivered).toEqual([
        expect.objectContaining({
          kind: "user",
          author: expect.objectContaining({ id: ownerUserId }),
        }),
      ]);
    } finally {
      viewer.abort();
      transport.mockRestore();
      await driver.close();
    }
  });

  test("an idle loaded session catches up with teammate replies after the API connection drops", async () => {
    const driver = createBridgeDriver({
      url: serverUrl,
      workspaceId,
      token: patSecret,
    });
    const replies = [
      "Before disconnect",
      "First missed reply",
      "Second missed reply",
      "After reconnect",
    ] as const;
    const teammateReply = z.object({
      update: z.object({
        sessionUpdate: z.literal("user_message_chunk"),
        content: z.object({ text: z.enum(replies) }),
      }),
    });
    const path = `/api/workspaces/${workspaceId}/workbench/threads/${threadId}`;
    const post = async (text: string) => {
      const response = await app.inject({
        method: "POST",
        url: `${path}/messages`,
        headers: { cookie: teammateCookie },
        payload: { content: text },
      });
      expect(response.statusCode).toBe(202);
    };
    const observe = (text: string) =>
      driver.waitForMessage(
        (message) =>
          teammateReply.safeParse(message.params).data?.update.content.text ===
          text,
      );
    const fetch = globalThis.fetch;
    let disconnected = false;
    const transport = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation((url, init) => {
        if (disconnected && url === `${serverUrl}${path}/stream`)
          throw new TypeError("Stream unavailable");
        return fetch(url, init);
      });
    try {
      await loadExistingThread(driver);
      await post(replies[0]);
      await observe(replies[0]);
      disconnected = true;
      app.server.closeAllConnections();
      await post(replies[1]);
      await post(replies[2]);
      await vi.waitFor(async () => {
        const detail = await app.inject({
          method: "GET",
          url: path,
          headers: { authorization: `Bearer ${patSecret}` },
        });
        expect(detail.statusCode).toBe(200);
        expect(detail.json().view.items).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ text: replies[1] }),
            expect.objectContaining({ text: replies[2] }),
          ]),
        );
      });
      disconnected = false;
      await observe(replies[2]);
      await post(replies[3]);
      await observe(replies[3]);
      expect(
        driver.received.flatMap(({ params }) => {
          const reply = teammateReply.safeParse(params);
          return reply.success ? [params] : [];
        }),
      ).toMatchObject(
        replies.map((text) => ({
          sessionId: threadId,
          update: {
            content: { text },
            _meta: { concord: { author: { id: teammateUserId } } },
          },
        })),
      );
    } finally {
      transport.mockRestore();
      await driver.close();
    }
  });

  test.skipIf(!existsSync(cliPath))(
    "spawned concord-acp CLI binary connects over real OS stdio to live Concord API",
    async () => {
      const child = spawn(process.execPath, [cliPath], {
        env: {
          PATH: process.env.PATH,
          CONCORD_URL: serverUrl,
          CONCORD_WORKSPACE_ID: workspaceId,
          CONCORD_TOKEN: patSecret,
        },
        stdio: ["pipe", "pipe", "pipe"],
      });

      let stdout = "";
      let stderr = "";
      child.stdout.setEncoding("utf8");
      child.stderr.setEncoding("utf8");
      child.stdout.on("data", (chunk: string) => {
        stdout += chunk;
      });
      child.stderr.on("data", (chunk: string) => {
        stderr += chunk;
      });

      child.stdin.write(
        `${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: 1 } })}\n`,
      );
      child.stdin.write(
        `${JSON.stringify({ jsonrpc: "2.0", id: 2, method: "session/list", params: {} })}\n`,
      );
      child.stdin.end();

      const exitCode = await new Promise<number | null>((resolve) => {
        child.on("exit", resolve);
      });

      expect(exitCode).toBe(0);
      expect(stderr).toBe("");
      const messages = stdout
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as Record<string, unknown>);
      expect(messages).toHaveLength(2);
      expect(messages[1]).toMatchObject({
        jsonrpc: "2.0",
        id: 2,
        result: {
          sessions: expect.arrayContaining([
            expect.objectContaining({
              sessionId: threadId,
              title: "Live ACP Bridge Thread",
            }),
          ]),
        },
      });
    },
  );
});
