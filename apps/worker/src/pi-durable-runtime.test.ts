import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { eq } from "drizzle-orm";
import {
  aiUsageCalls,
  analysisSessionAttempts,
  analysisSessionFindings,
  analysisSessionSources,
  analysisSessions,
  createDatabase,
  migrateDatabase,
  piDurableOperations,
  users,
  workspaceAgentProfiles,
  workspaceMemberships,
  workspaces,
} from "@concord/database";
import { encryptRepositoryCredential } from "@concord/git";
import { processAnalysisSession } from "./service.js";
import { resolvePiDurableAdapter } from "./pi-durable-runtime.js";

const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)("Pi Durable live worker runtime resolution", () => {
  const encryptionKey = Buffer.alloc(32, 7).toString("base64");
  const database = createDatabase(url ?? "postgres://unused@localhost/unused");
  const workspaceId = randomUUID();
  const userId = randomUUID();
  const otherUserId = randomUUID();
  let server: ReturnType<typeof createServer>;
  let baseUrl = "";
  let seenAuthHeader = "";
  let providerCalls = 0;

  beforeAll(async () => {
    await migrateDatabase(url!);
    server = createServer((req, res) => {
      providerCalls++;
      seenAuthHeader = String(req.headers.authorization ?? "");
      res.writeHead(200, { "content-type": "text/event-stream" });
      const payload = JSON.stringify({
        findings: [
          {
            title: "Missing retry guard",
            summary: "Check idempotency before emitting a receipt.",
            uncertainty: "high",
            evidenceReferences: [],
          },
        ],
      });
      const chunk = {
        id: "chatcmpl-test",
        object: "chat.completion.chunk",
        created: Math.floor(Date.now() / 1000),
        model: "test-model",
        choices: [
          {
            index: 0,
            delta: { role: "assistant", content: payload },
            finish_reason: null,
          },
        ],
      };
      const doneChunk = {
        id: "chatcmpl-test",
        object: "chat.completion.chunk",
        created: Math.floor(Date.now() / 1000),
        model: "test-model",
        choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
        usage: { prompt_tokens: 120, completion_tokens: 21, total_tokens: 141 },
      };
      res.write(`data: ${JSON.stringify(chunk)}\n\n`);
      res.write(`data: ${JSON.stringify(doneChunk)}\n\n`);
      res.write("data: [DONE]\n\n");
      res.end();
    });
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    const address = server.address() as { port: number };
    baseUrl = `http://127.0.0.1:${address.port}/v1`;

    await database.db.insert(users).values([
      {
        id: userId,
        name: "Bot Runner",
        email: `${userId}@example.test`,
        passwordHash: "not-a-login-hash",
      },
      {
        id: otherUserId,
        name: "Other User",
        email: `${otherUserId}@example.test`,
        passwordHash: "not-a-login-hash",
      },
    ]);
    await database.db.insert(workspaces).values({
      id: workspaceId,
      name: "Pi Durable Live",
      slug: `pid-${workspaceId.slice(0, 8)}`,
      capabilities: ["core"],
    });
    await database.db
      .insert(workspaceMemberships)
      .values({ workspaceId, userId, roles: ["admin"] });
  });

  afterAll(async () => {
    server?.close();
    await database.db.delete(workspaces).where(eq(workspaces.id, workspaceId));
    await database.db.delete(users).where(eq(users.id, userId));
    await database.db.delete(users).where(eq(users.id, otherUserId));
    await database.pool.end();
  });

  test("resolves encrypted workspace bot profile, runs live Pi Durable turn, and persists findings + checkpoint", async () => {
    const [profile] = await database.db
      .insert(workspaceAgentProfiles)
      .values({
        workspaceId,
        scope: "workspace_bot",
        ownerUserId: null,
        name: "Live Mock Bot",
        provider: "openai",
        model: "test-model",
        baseUrl,
        encryptedCredential: encryptRepositoryCredential(
          { token: "sk-live-secret" },
          encryptionKey,
        ),
        enabled: true,
        allowedCapabilities: ["core"],
        createdByUserId: userId,
      })
      .returning();

    const sessionId = randomUUID();
    const attemptId = randomUUID();
    const operationId = randomUUID();
    await database.db.insert(analysisSessions).values({
      id: sessionId,
      workspaceId,
      requestedByUserId: userId,
      operationId,
      origin: { kind: "task", taskId: "live-1" },
      instruction: "Audit receipt idempotency",
      capabilities: ["core"],
      attemptCount: 1,
      executionProvenance: {
        agent: "pi-durable",
        adapter: "pi-durable-1.8.0",
        provider: "openai",
        model: "test-model",
      },
    });
    await database.db.insert(analysisSessionSources).values([
      {
        workspaceId,
        analysisSessionId: sessionId,
        kind: "context",
        availability: "unavailable",
        unavailableReason: "No context repo",
      },
      {
        workspaceId,
        analysisSessionId: sessionId,
        kind: "code",
        availability: "unavailable",
        unavailableReason: "No code repo",
      },
    ]);
    await database.db.insert(analysisSessionAttempts).values({
      id: attemptId,
      workspaceId,
      analysisSessionId: sessionId,
      attemptNumber: 1,
      operationId,
    });

    const job = {
      workspaceId,
      analysisSessionId: sessionId,
      attemptId,
      attemptNumber: 1,
      operationId,
      requestedByUserId: userId,
      action: "engineering.use" as const,
      agentProfileId: profile!.id,
    };

    const adapter = await resolvePiDurableAdapter(
      database.db,
      job,
      encryptionKey,
    );
    expect(adapter).not.toBeNull();
    await processAnalysisSession(database.db, job, "job-live-1", adapter!);

    expect(seenAuthHeader).toBe("Bearer sk-live-secret");

    const [completed] = await database.db
      .select()
      .from(analysisSessions)
      .where(eq(analysisSessions.id, sessionId));
    expect(completed?.status).toBe("completed");
    expect(completed?.executionProvenance).toMatchObject({
      agent: "pi-durable",
      provider: "openai",
      model: "test-model",
    });

    const findings = await database.db
      .select()
      .from(analysisSessionFindings)
      .where(eq(analysisSessionFindings.analysisSessionId, sessionId));
    expect(findings).toHaveLength(1);
    expect(findings[0]?.title).toBe("Missing retry guard");

    const checkpoints = await database.db
      .select()
      .from(piDurableOperations)
      .where(eq(piDurableOperations.operationId, operationId));
    expect(checkpoints).toHaveLength(1);
    // Simulate losing the worker after its model checkpoint was committed,
    // before its session and attempt were marked complete.
    await database.db
      .update(analysisSessions)
      .set({ status: "running", completedAt: null })
      .where(eq(analysisSessions.id, sessionId));
    await database.db
      .update(analysisSessionAttempts)
      .set({ status: "running", completedAt: null })
      .where(eq(analysisSessionAttempts.id, attemptId));
    const reopened = await resolvePiDurableAdapter(
      database.db,
      job,
      encryptionKey,
    );
    await processAnalysisSession(database.db, job, "redelivered", reopened!);
    expect(providerCalls).toBe(1);
    expect(
      await database.db
        .select()
        .from(aiUsageCalls)
        .where(eq(aiUsageCalls.runId, sessionId)),
    ).toMatchObject([
      {
        workspaceId,
        kind: "analysis",
        profileId: profile!.id,
        ownerUserId: null,
        inputTokens: 120,
        outputTokens: 21,
        costUsd: null,
      },
    ]);
    expect(
      await database.db
        .select()
        .from(analysisSessionFindings)
        .where(eq(analysisSessionFindings.analysisSessionId, sessionId)),
    ).toHaveLength(1);
    expect(
      await database.db
        .select()
        .from(analysisSessions)
        .where(eq(analysisSessions.id, sessionId)),
    ).toMatchObject([{ status: "completed" }]);
  });

  test("refuses another user's personal agent profile", async () => {
    const [personal] = await database.db
      .insert(workspaceAgentProfiles)
      .values({
        workspaceId,
        scope: "user_agent",
        ownerUserId: otherUserId,
        name: "Other Personal",
        provider: "openai",
        model: "test-model",
        baseUrl,
        enabled: true,
        allowedCapabilities: ["core"],
        createdByUserId: otherUserId,
      })
      .returning();

    const adapter = await resolvePiDurableAdapter(
      database.db,
      {
        workspaceId,
        analysisSessionId: randomUUID(),
        attemptId: randomUUID(),
        attemptNumber: 1,
        operationId: randomUUID(),
        requestedByUserId: userId,
        action: "engineering.use",
        agentProfileId: personal!.id,
      },
      encryptionKey,
    );
    expect(adapter).toBeNull();
  });
});
