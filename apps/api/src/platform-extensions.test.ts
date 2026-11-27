import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { eq } from "drizzle-orm";
import { createDatabase, migrateDatabase, users, workspaceAgentProfiles, workspaceMemberships, workspaces } from "@concord/database";
import { decryptRepositoryCredential } from "@concord/git";
import { bootstrapAdministrator, createSession, sessionCookieName } from "@concord/auth";
import { createApp } from "./app.js";

const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)("Platform extensions: Agents, MCP, RevEngine, AgentsView", () => {
  const encryptionKey = Buffer.alloc(32, 9).toString("base64");
  const database = createDatabase(url ?? "postgres://unused@localhost/unused");
  let app: Awaited<ReturnType<typeof createApp>>;
  const ownerEmail = `owner-${randomUUID()}@example.test`;
  const engineerEmail = `eng-${randomUUID()}@example.test`;
  const password = "correct-horse-battery-staple";
  let ownerCookie = "";
  let engineerCookie = "";
  let workspaceId = "";
  let otherWorkspaceId = "";

  beforeAll(async () => {
    await migrateDatabase(url!);
    await bootstrapAdministrator(database.db, ownerEmail, password);
    const [owner] = await database.db.select().from(users).where(eq(users.email, ownerEmail));
    const [engineer] = await database.db.insert(users).values({ name: "Engineer", email: engineerEmail, passwordHash: owner!.passwordHash, isAdministrator: false }).returning();
    const [ws] = await database.db.insert(workspaces).values({ name: "Ext WS", slug: `ext-${randomUUID().slice(0, 8)}`, capabilities: ["core", "product", "design"] }).returning();
    const [other] = await database.db.insert(workspaces).values({ name: "Other WS", slug: `other-${randomUUID().slice(0, 8)}`, capabilities: ["core"] }).returning();
    workspaceId = ws!.id;
    otherWorkspaceId = other!.id;
    await database.db.insert(workspaceMemberships).values([
      { workspaceId, userId: owner!.id, role: "owner" },
      { workspaceId, userId: engineer!.id, role: "engineer" },
      { workspaceId: otherWorkspaceId, userId: owner!.id, role: "owner" },
    ]);

    app = await createApp({
      databaseUrl: url!,
      webOrigin: "http://web.test",
      publicApiUrl: "https://api.test",
      cookieSecure: false,
      repositoryEncryptionKey: encryptionKey,
      forgejoProviderFactory: () => { throw new Error("unused"); },
      logger: false,
    });

    const ownerSession = await createSession(database.db, owner!.id);
    ownerCookie = `${sessionCookieName}=${ownerSession.token}`;
    const engineerSession = await createSession(database.db, engineer!.id);
    engineerCookie = `${sessionCookieName}=${engineerSession.token}`;
  });

  afterAll(async () => {
    await app?.close();
    if (workspaceId) await database.db.delete(workspaces).where(eq(workspaces.id, workspaceId));
    if (otherWorkspaceId) await database.db.delete(workspaces).where(eq(workspaces.id, otherWorkspaceId));
    await database.db.delete(users).where(eq(users.email, ownerEmail));
    await database.db.delete(users).where(eq(users.email, engineerEmail));
    await database.pool.end();
  });

  test("manages workspace bot and user-specific agents with encrypted credentials and cross-user isolation", async () => {
    // Engineer cannot create workspace_bot
    const forbiddenBot = await app.inject({
      method: "POST",
      url: `/api/workspaces/${workspaceId}/agents`,
      headers: { cookie: engineerCookie },
      payload: { scope: "workspace_bot", name: "Bot", provider: "anthropic", model: "claude-sonnet", credential: "sk-bot-secret" },
    });
    expect(forbiddenBot.statusCode).toBe(403);

    // Owner creates workspace_bot
    const createdBot = await app.inject({
      method: "POST",
      url: `/api/workspaces/${workspaceId}/agents`,
      headers: { cookie: ownerCookie },
      payload: { scope: "workspace_bot", name: "Workspace Bot", provider: "anthropic", model: "claude-sonnet", credential: "sk-bot-secret" },
    });
    expect(createdBot.statusCode).toBe(201);
    const bot = createdBot.json();
    expect(bot.hasCredential).toBe(true);
    expect(JSON.stringify(bot)).not.toContain("sk-bot-secret");

    // Verify encrypted at rest
    const [storedBot] = await database.db.select().from(workspaceAgentProfiles).where(eq(workspaceAgentProfiles.id, bot.id));
    expect(decryptRepositoryCredential(storedBot!.encryptedCredential!, encryptionKey).token).toBe("sk-bot-secret");

    // Engineer creates personal user_agent
    const createdPersonal = await app.inject({
      method: "POST",
      url: `/api/workspaces/${workspaceId}/agents`,
      headers: { cookie: engineerCookie },
      payload: { scope: "user_agent", name: "My Personal Agent", provider: "openrouter", model: "openai/gpt-5", credential: "sk-user-secret" },
    });
    expect(createdPersonal.statusCode).toBe(201);
    const personal = createdPersonal.json();

    // Owner sees workspace_bot, but NEVER engineer's personal agent
    const ownerList = await app.inject({ method: "GET", url: `/api/workspaces/${workspaceId}/agents`, headers: { cookie: ownerCookie } });
    expect(ownerList.statusCode).toBe(200);
    expect(ownerList.json().map((a: { id: string }) => a.id)).toEqual([bot.id]);

    // Engineer sees both workspace_bot and their own personal agent
    const engList = await app.inject({ method: "GET", url: `/api/workspaces/${workspaceId}/agents`, headers: { cookie: engineerCookie } });
    expect(engList.statusCode).toBe(200);
    expect(engList.json().map((a: { id: string }) => a.id)).toEqual([personal.id, bot.id]);

    // Owner cannot edit or delete engineer's personal agent
    const ownerDeletePersonal = await app.inject({ method: "DELETE", url: `/api/workspaces/${workspaceId}/agents/${personal.id}`, headers: { cookie: ownerCookie } });
    expect(ownerDeletePersonal.statusCode).toBe(404);
  });

  test("records RevEngine reviews, decides findings, and reflects them in AgentsView analytics & MCP", async () => {
    const createReview = await app.inject({
      method: "POST",
      url: `/api/workspaces/${workspaceId}/rev-engine/reviews`,
      headers: { cookie: engineerCookie },
      payload: {
        mode: "human",
        baseRevision: "a".repeat(40),
        headRevision: "b".repeat(40),
        pullRequestNumber: 12,
        mergeAdvice: "Address 1 high-severity finding before merging.",
        summary: "Found one unchecked edge case in payment retry.",
        model: "anthropic/claude-opus-5.5",
        verifierModel: "anthropic/claude-opus-5.5",
        findings: [{
          filePath: "src/receipt.ts",
          startLine: 14,
          endLine: 22,
          severity: "high",
          verifiersConfirmed: 3,
          title: "Missing idempotency guard on retry",
          body: "Retrying after a partial timeout can emit duplicate receipts.",
        }],
      },
    });
    expect(createReview.statusCode).toBe(201);
    const review = createReview.json();
    expect(review.findings).toHaveLength(1);
    const findingId = review.findings[0].id;

    // Mark finding fixed
    const decided = await app.inject({
      method: "POST",
      url: `/api/workspaces/${workspaceId}/rev-engine/findings/${findingId}/decision`,
      headers: { cookie: ownerCookie },
      payload: { decision: "fixed", note: "Added idempotency key in commit cccc" },
    });
    expect(decided.statusCode).toBe(200);
    expect(decided.json().decision).toBe("fixed");

    // AgentsView analytics & export
    const analytics = await app.inject({ method: "GET", url: `/api/workspaces/${workspaceId}/agentsview/analytics`, headers: { cookie: ownerCookie } });
    expect(analytics.statusCode).toBe(200);
    expect(analytics.json().totals.revEngineReviews).toBe(1);
    expect(analytics.json().totals.revEngineFixedFindings).toBe(1);

    const exported = await app.inject({ method: "GET", url: `/api/workspaces/${workspaceId}/agentsview/export`, headers: { cookie: ownerCookie } });
    expect(exported.statusCode).toBe(200);
    expect(exported.json().format).toBe("concord-agentsview-v1");

    // MCP initialize, tools/list, and tools/call
    const mcpInit = await app.inject({
      method: "POST",
      url: `/api/workspaces/${workspaceId}/mcp`,
      headers: { cookie: engineerCookie },
      payload: { jsonrpc: "2.0", id: 1, method: "initialize", params: {} },
    });
    expect(mcpInit.statusCode).toBe(200);
    expect(mcpInit.json().result.serverInfo.name).toBe("concord-mcp");

    const mcpTools = await app.inject({
      method: "POST",
      url: `/api/workspaces/${workspaceId}/mcp`,
      headers: { cookie: engineerCookie },
      payload: { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} },
    });
    expect(mcpTools.statusCode).toBe(200);
    expect(mcpTools.json().result.tools.map((t: { name: string }) => t.name)).toContain("list_rev_engine_reviews");

    const mcpCall = await app.inject({
      method: "POST",
      url: `/api/workspaces/${workspaceId}/mcp`,
      headers: { cookie: engineerCookie },
      payload: { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "list_rev_engine_reviews", arguments: {} } },
    });
    expect(mcpCall.statusCode).toBe(200);
    const parsed = JSON.parse(mcpCall.json().result.content[0].text);
    expect(parsed.reviews).toHaveLength(1);
    expect(parsed.reviews[0].findings[0].decision).toBe("fixed");

    // Cross-workspace MCP access denied for non-member engineer
    const mcpCross = await app.inject({
      method: "POST",
      url: `/api/workspaces/${otherWorkspaceId}/mcp`,
      headers: { cookie: engineerCookie },
      payload: { jsonrpc: "2.0", id: 4, method: "tools/list", params: {} },
    });
    expect(mcpCross.statusCode).toBe(404);

    // MCP write tools: start_analysis_session, record_rev_engine_review, decide_rev_engine_finding
    const mcpStart = await app.inject({
      method: "POST",
      url: `/api/workspaces/${workspaceId}/mcp`,
      headers: { cookie: engineerCookie },
      payload: { jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "start_analysis_session", arguments: { originKind: "task", reference: "mcp-task-1", instruction: "Review via MCP" } } },
    });
    expect(mcpStart.statusCode).toBe(200);
    const started = JSON.parse(mcpStart.json().result.content[0].text);
    expect(started.status).toBe("queued");

    const mcpRecord = await app.inject({
      method: "POST",
      url: `/api/workspaces/${workspaceId}/mcp`,
      headers: { cookie: engineerCookie },
      payload: {
        jsonrpc: "2.0",
        id: 6,
        method: "tools/call",
        params: {
          name: "record_rev_engine_review",
          arguments: {
            analysisSessionId: started.sessionId,
            mode: "agent",
            baseRevision: "c".repeat(40),
            headRevision: "d".repeat(40),
            mergeAdvice: "Ready after minor fix",
            summary: "Agent swarm review",
            model: "deepseek/deepseek-v4.1-flash",
            findings: [{ filePath: "src/app.ts", startLine: 5, endLine: 8, severity: "medium", title: "Unused branch", body: "Remove dead branch" }],
          },
        },
      },
    });
    expect(mcpRecord.statusCode).toBe(200);
    expect(JSON.parse(mcpRecord.json().result.content[0].text).findingsCount).toBe(1);

    // AgentsView transcript search finds the MCP-started session
    const searchRes = await app.inject({
      method: "GET",
      url: `/api/workspaces/${workspaceId}/agentsview/search?q=Review+via+MCP`,
      headers: { cookie: engineerCookie },
    });
    expect(searchRes.statusCode).toBe(200);
    expect(searchRes.json().length).toBeGreaterThanOrEqual(1);
    expect(searchRes.json()[0].sessionId).toBe(started.sessionId);

    // MCP personal Bearer token: create, authenticate without cookie, block cross-workspace, revoke
    const createTok = await app.inject({
      method: "POST",
      url: `/api/workspaces/${workspaceId}/mcp/tokens`,
      headers: { cookie: engineerCookie },
      payload: { name: "CLI token" },
    });
    expect(createTok.statusCode).toBe(201);
    const { token: tokMeta, secret: tokSecret } = createTok.json();
    expect(tokSecret.startsWith("concord_mcp_")).toBe(true);

    const mcpBearer = await app.inject({
      method: "POST",
      url: `/api/workspaces/${workspaceId}/mcp`,
      headers: { authorization: `Bearer ${tokSecret}` },
      payload: { jsonrpc: "2.0", id: 7, method: "tools/list", params: {} },
    });
    expect(mcpBearer.statusCode).toBe(200);
    expect(mcpBearer.json().result.tools.length).toBe(9);

    const mcpBearerOtherWs = await app.inject({
      method: "POST",
      url: `/api/workspaces/${otherWorkspaceId}/mcp`,
      headers: { authorization: `Bearer ${tokSecret}` },
      payload: { jsonrpc: "2.0", id: 8, method: "tools/list", params: {} },
    });
    expect(mcpBearerOtherWs.statusCode).toBe(401);

    const revokeTok = await app.inject({
      method: "DELETE",
      url: `/api/workspaces/${workspaceId}/mcp/tokens/${tokMeta.id}`,
      headers: { cookie: engineerCookie },
    });
    expect(revokeTok.statusCode).toBe(204);

    const mcpBearerAfterRevoke = await app.inject({
      method: "POST",
      url: `/api/workspaces/${workspaceId}/mcp`,
      headers: { authorization: `Bearer ${tokSecret}` },
      payload: { jsonrpc: "2.0", id: 9, method: "tools/list", params: {} },
    });
    expect(mcpBearerAfterRevoke.statusCode).toBe(401);
  });

  test("auto-discovers provider and models from an OpenAI-compatible endpoint", async () => {
    let seenAuth = "";
    const mockServer = createServer((req, res) => {
      seenAuth = String(req.headers.authorization ?? "");
      if (req.url === "/v1/models") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ data: [{ id: "model-b", name: "Model B" }, { id: "model-a" }] }));
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise<void>((resolve) => mockServer.listen(0, "127.0.0.1", resolve));
    const port = (mockServer.address() as { port: number }).port;
    try {
      const res = await app.inject({
        method: "POST",
        url: `/api/workspaces/${workspaceId}/agents/discover`,
        headers: { cookie: engineerCookie },
        payload: { baseUrl: `http://127.0.0.1:${port}`, credential: "sk-discover-test" },
      });
      expect(res.statusCode).toBe(200);
      expect(seenAuth).toBe("Bearer sk-discover-test");
      expect(res.json()).toEqual({
        provider: "openai-compatible",
        baseUrl: `http://127.0.0.1:${port}/v1`,
        models: [
          { id: "model-a", name: "model-a" },
          { id: "model-b", name: "Model B" },
        ],
      });
    } finally {
      mockServer.close();
    }
  });
});
