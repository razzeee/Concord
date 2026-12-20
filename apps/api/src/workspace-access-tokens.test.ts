import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { and, desc, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import {
  auditEvents,
  createDatabase,
  interactiveThreads,
  mcpTokens,
  migrateDatabase,
  users,
  workspaceAccessTokens,
  workspaceAgentProfiles,
  workspaceMemberships,
  workspaceSchedules,
  workspaceScheduleRuns,
  workspaces,
} from "@werkli/database";
import {
  bootstrapAdministrator,
  createSession,
  sessionCookieName,
} from "@werkli/auth";
import { createApp } from "./app.js";
import { authenticateWorkspaceAccessToken } from "./workspace-access-token-auth.js";

const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)("Workspace Access Tokens & Bearer Auth", () => {
  const encryptionKey = Buffer.alloc(32, 7).toString("base64");
  const database = createDatabase(url ?? "postgres://unused@localhost/unused");
  let app: Awaited<ReturnType<typeof createApp>>;
  const ownerEmail = `pat-owner-${randomUUID()}@example.test`;
  const engineerEmail = `pat-eng-${randomUUID()}@example.test`;
  const password = "correct-horse-battery-staple";
  let ownerId = "";
  let engineerId = "";
  let ownerCookie = "";
  let engineerCookie = "";
  let workspaceId = "";
  let otherWorkspaceId = "";
  let address = "";

  beforeAll(async () => {
    await migrateDatabase(url!);
    await bootstrapAdministrator(database.db, ownerEmail, password);
    const [owner] = await database.db
      .select()
      .from(users)
      .where(eq(users.email, ownerEmail));
    const [engineer] = await database.db
      .insert(users)
      .values({
        name: "PAT Engineer",
        email: engineerEmail,
        passwordHash: owner!.passwordHash,
        isAdministrator: false,
      })
      .returning();
    const [ws] = await database.db
      .insert(workspaces)
      .values({
        name: "PAT Workspace",
        slug: `pat-ws-${randomUUID().slice(0, 8)}`,
        capabilities: ["core", "product", "design"],
      })
      .returning();
    const [other] = await database.db
      .insert(workspaces)
      .values({
        name: "PAT Other Workspace",
        slug: `pat-other-${randomUUID().slice(0, 8)}`,
        capabilities: ["core"],
      })
      .returning();

    ownerId = owner!.id;
    engineerId = engineer!.id;
    workspaceId = ws!.id;
    otherWorkspaceId = other!.id;

    await database.db.insert(workspaceMemberships).values([
      { workspaceId, userId: ownerId, roles: ["admin"] },
      { workspaceId, userId: engineerId, roles: ["engineer"] },
      { workspaceId: otherWorkspaceId, userId: ownerId, roles: ["admin"] },
      {
        workspaceId: otherWorkspaceId,
        userId: engineerId,
        roles: ["engineer"],
      },
    ]);

    app = await createApp({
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

    address = await app.listen({ port: 0, host: "127.0.0.1" });
    const ownerSession = await createSession(database.db, ownerId);
    ownerCookie = `${sessionCookieName}=${ownerSession.token}`;
    const engineerSession = await createSession(database.db, engineerId);
    engineerCookie = `${sessionCookieName}=${engineerSession.token}`;
  });

  afterAll(async () => {
    app?.server.closeAllConnections();
    await app?.close();
    await database.pool.end();
  });

  test("member can create, list, and self-revoke a scoped Workspace Access Token with audit events", async () => {
    const expiresAt = new Date(
      Date.now() + 7 * 24 * 60 * 60 * 1000,
    ).toISOString();

    const createRes = await app.inject({
      method: "POST",
      url: `/api/workspaces/${workspaceId}/access-tokens`,
      headers: { cookie: engineerCookie },
      payload: {
        name: "T3 Code Laptop",
        scopes: ["workbench:read", "workbench:write"],
        expiresAt,
      },
    });
    expect(createRes.statusCode).toBe(201);
    const created = createRes.json();
    expect(created.secret).toMatch(/^werkli_pat_[0-9a-f]{48}$/);
    expect(created.token).toMatchObject({
      workspaceId,
      userId: engineerId,
      userName: "PAT Engineer",
      name: "T3 Code Laptop",
      tokenPrefix: created.secret.slice(0, 18),
      scopes: ["workbench:read", "workbench:write"],
      expiresAt,
      lastUsedAt: null,
      revokedAt: null,
      revokedByUserId: null,
    });
    expect(created.token).not.toHaveProperty("userEmail");

    const listRes = await app.inject({
      method: "GET",
      url: `/api/workspaces/${workspaceId}/access-tokens`,
      headers: { cookie: engineerCookie },
    });
    expect(listRes.statusCode).toBe(200);
    const listed = listRes.json();
    expect(listed).toHaveLength(1);
    expect(listed[0].id).toBe(created.token.id);
    expect(listed[0].secret).toBeUndefined();
    expect(listed[0]).not.toHaveProperty("userEmail");

    const revokeRes = await app.inject({
      method: "DELETE",
      url: `/api/workspaces/${workspaceId}/access-tokens/${created.token.id}`,
      headers: { cookie: engineerCookie },
    });
    expect(revokeRes.statusCode).toBe(204);

    const listAfterRevoke = await app.inject({
      method: "GET",
      url: `/api/workspaces/${workspaceId}/access-tokens`,
      headers: { cookie: engineerCookie },
    });
    expect(listAfterRevoke.statusCode).toBe(200);
    const afterRows = listAfterRevoke.json();
    expect(afterRows[0].revokedAt).toBeTruthy();
    expect(afterRows[0].revokedByUserId).toBe(engineerId);

    const audits = await database.db
      .select()
      .from(auditEvents)
      .where(
        and(
          eq(auditEvents.workspaceId, workspaceId),
          eq(auditEvents.targetId, created.token.id),
        ),
      )
      .orderBy(desc(auditEvents.id));

    const actions = audits.map((row) => row.action);
    expect(actions).toContain("workspace_access_token.created");
    expect(actions).toContain("workspace_access_token.revoked");
    for (const row of audits) {
      expect(JSON.stringify(row.metadata ?? {})).not.toContain(created.secret);
    }
  });

  test("admin with members.manage can list and revoke another member's token, while non-admins cannot", async () => {
    const pastExpiryRes = await app.inject({
      method: "POST",
      url: `/api/workspaces/${workspaceId}/access-tokens`,
      headers: { cookie: engineerCookie },
      payload: {
        name: "Past Expiry",
        scopes: ["workbench:read"],
        expiresAt: new Date(Date.now() - 60_000).toISOString(),
      },
    });
    expect(pastExpiryRes.statusCode).toBe(400);

    const engTokenRes = await app.inject({
      method: "POST",
      url: `/api/workspaces/${workspaceId}/access-tokens`,
      headers: { cookie: engineerCookie },
      payload: {
        name: "Engineer Zed",
        scopes: ["workbench:read"],
      },
    });
    expect(engTokenRes.statusCode).toBe(201);
    const engToken = engTokenRes.json();

    const ownerTokenRes = await app.inject({
      method: "POST",
      url: `/api/workspaces/${workspaceId}/access-tokens`,
      headers: { cookie: ownerCookie },
      payload: {
        name: "Owner T3",
        scopes: ["workbench:read"],
      },
    });
    expect(ownerTokenRes.statusCode).toBe(201);
    const ownerToken = ownerTokenRes.json();

    const engListRes = await app.inject({
      method: "GET",
      url: `/api/workspaces/${workspaceId}/access-tokens`,
      headers: { cookie: engineerCookie },
    });
    expect(engListRes.statusCode).toBe(200);
    expect(
      engListRes
        .json()
        .some((item: { id: string }) => item.id === ownerToken.token.id),
    ).toBe(false);

    const engRevokeOwnerRes = await app.inject({
      method: "DELETE",
      url: `/api/workspaces/${workspaceId}/access-tokens/${ownerToken.token.id}`,
      headers: { cookie: engineerCookie },
    });
    expect(engRevokeOwnerRes.statusCode).toBe(404);

    const adminListRes = await app.inject({
      method: "GET",
      url: `/api/workspaces/${workspaceId}/access-tokens`,
      headers: { cookie: ownerCookie },
    });
    expect(adminListRes.statusCode).toBe(200);
    const adminIds = adminListRes.json().map((item: { id: string }) => item.id);
    expect(adminIds).toContain(engToken.token.id);
    expect(adminIds).toContain(ownerToken.token.id);

    const adminRevokeRes = await app.inject({
      method: "DELETE",
      url: `/api/workspaces/${workspaceId}/access-tokens/${engToken.token.id}`,
      headers: { cookie: ownerCookie },
    });
    expect(adminRevokeRes.statusCode).toBe(204);

    const [revokedAudit] = await database.db
      .select()
      .from(auditEvents)
      .where(
        and(
          eq(auditEvents.workspaceId, workspaceId),
          eq(auditEvents.targetId, engToken.token.id),
          eq(auditEvents.action, "workspace_access_token.revoked"),
        ),
      )
      .limit(1);
    expect(revokedAudit?.actorId).toBe(ownerId);
    expect(revokedAudit?.metadata).toMatchObject({
      ownerUserId: engineerId,
      revokedByAdmin: true,
    });
  });

  test.each(["concord", "werkli"])(
    "workbench read endpoints and SSE stream accept %s PATs, update lastUsedAt, and preserve MCP tokens",
    async (brand) => {
      const patRes = await app.inject({
        method: "POST",
        url: `/api/workspaces/${workspaceId}/access-tokens`,
        headers: { cookie: engineerCookie },
        payload: {
          name: "Read Only Bridge",
          scopes: ["workbench:read"],
        },
      });
      expect(patRes.statusCode).toBe(201);
      const pat = patRes.json();

      const mcpTokenRes = await app.inject({
        method: "POST",
        url: `/api/workspaces/${workspaceId}/mcp/tokens`,
        headers: { cookie: engineerCookie },
        payload: { name: "Existing MCP" },
      });
      expect(mcpTokenRes.statusCode).toBe(201);
      const mcp = mcpTokenRes.json();
      const mcpSecret: string = mcp.secret.replace(/^werkli_/, `${brand}_`);
      if (brand === "concord") {
        pat.secret = pat.secret.replace(/^werkli_/, "concord_");
        await database.db
          .update(workspaceAccessTokens)
          .set({
            tokenHash: createHash("sha256").update(pat.secret).digest("hex"),
            tokenPrefix: pat.secret.slice(0, 18),
          })
          .where(eq(workspaceAccessTokens.id, pat.token.id));
        await database.db
          .update(mcpTokens)
          .set({
            tokenHash: createHash("sha256").update(mcpSecret).digest("hex"),
          })
          .where(eq(mcpTokens.id, mcp.token.id));
      }

      const mcpOk = await app.inject({
        method: "POST",
        url: `/api/workspaces/${workspaceId}/mcp`,
        headers: { authorization: `Bearer ${mcpSecret}` },
        payload: { jsonrpc: "2.0", id: 1, method: "initialize", params: {} },
      });
      expect(mcpOk.statusCode).toBe(200);

      const mcpOnWorkbench = await app.inject({
        method: "GET",
        url: `/api/workspaces/${workspaceId}/workbench/threads`,
        headers: { authorization: `Bearer ${mcpSecret}` },
      });
      expect(mcpOnWorkbench.statusCode).toBe(401);

      const patOnMcp = await app.inject({
        method: "POST",
        url: `/api/workspaces/${workspaceId}/mcp`,
        headers: { authorization: `Bearer ${pat.secret}` },
        payload: { jsonrpc: "2.0", id: 1, method: "initialize", params: {} },
      });
      expect(patOnMcp.statusCode).toBe(401);

      const patOnTokenMgmt = await app.inject({
        method: "GET",
        url: `/api/workspaces/${workspaceId}/access-tokens`,
        headers: { authorization: `Bearer ${pat.secret}` },
      });
      expect(patOnTokenMgmt.statusCode).toBe(401);

      const tempDir = await mkdtemp(join(tmpdir(), "concord-pat-thread-"));
      try {
        const [profile] = await database.db
          .insert(workspaceAgentProfiles)
          .values({
            workspaceId,
            scope: "workspace_bot",
            name: "PAT Test Bot",
            provider: "openai",
            model: "gpt-4o-mini",
            enabled: true,
            createdByUserId: ownerId,
          })
          .returning();

        const [thread] = await database.db
          .insert(interactiveThreads)
          .values({
            workspaceId,
            createdByUserId: engineerId,
            agentProfileId: profile!.id,
            title: "PAT Readable Thread",
            branch: "concord/pat-test",
            baseBranch: "main",
            baseRevision: "0".repeat(40),
            worktreePath: tempDir,
            storagePath: join(tempDir, "storage"),
            status: "active",
          })
          .returning();

        const listThreadsRes = await app.inject({
          method: "GET",
          url: `/api/workspaces/${workspaceId}/workbench/threads`,
          headers: { authorization: `Bearer ${pat.secret}` },
        });
        expect(listThreadsRes.statusCode).toBe(200);
        expect(
          listThreadsRes
            .json()
            .some((t: { id: string }) => t.id === thread!.id),
        ).toBe(true);

        const skillsRes = await app.inject({
          method: "GET",
          url: `/api/workspaces/${workspaceId}/workbench/threads/${thread!.id}/skills`,
          headers: { authorization: `Bearer ${pat.secret}` },
        });
        expect(skillsRes.statusCode).toBe(200);
        expect(Array.isArray(skillsRes.json())).toBe(true);

        const agentsRes = await app.inject({
          method: "GET",
          url: `/api/workspaces/${workspaceId}/agents`,
          headers: { authorization: `Bearer ${pat.secret}` },
        });
        expect(agentsRes.statusCode).toBe(200);

        const agentModelsRes = await app.inject({
          method: "GET",
          url: `/api/workspaces/${workspaceId}/agents/models`,
          headers: { authorization: `Bearer ${pat.secret}` },
        });
        expect(agentModelsRes.statusCode).toBe(401);

        const detailRes = await app.inject({
          method: "GET",
          url: `/api/workspaces/${workspaceId}/workbench/threads/${thread!.id}`,
          headers: { authorization: `Bearer ${pat.secret}` },
        });
        expect(detailRes.statusCode).toBe(200);
        expect(detailRes.json().thread.id).toBe(thread!.id);
        const milestones = await fetch(
          `${address}/api/workspaces/${workspaceId}/workbench/milestones/thread/${thread!.id}`,
          { headers: { authorization: `Bearer ${pat.secret}` } },
        );
        expect(milestones.status).toBe(403);

        const imageRes = await app.inject({
          method: "GET",
          url: `/api/workspaces/${workspaceId}/workbench/threads/${thread!.id}/entries/missing-entry/images/0`,
          headers: { authorization: `Bearer ${pat.secret}` },
        });
        expect(imageRes.statusCode).toBe(404);

        const abortController = new AbortController();
        const sseRes = await fetch(
          `${address}/api/workspaces/${workspaceId}/workbench/threads/${thread!.id}/stream`,
          {
            headers: { authorization: `Bearer ${pat.secret}` },
            signal: abortController.signal,
          },
        );
        expect(sseRes.status).toBe(200);
        expect(sseRes.headers.get("content-type")).toContain(
          "text/event-stream",
        );
        const reader = sseRes.body!.getReader();
        const firstChunk = await reader.read();
        const text = new TextDecoder().decode(firstChunk.value);
        expect(text).toContain("event: update");
        abortController.abort();

        const [tokenRow] = await database.db
          .select()
          .from(workspaceAccessTokens)
          .where(eq(workspaceAccessTokens.id, pat.token.id))
          .limit(1);
        expect(tokenRow?.lastUsedAt).not.toBeNull();
      } finally {
        await rm(tempDir, { recursive: true, force: true });
      }
    },
  );

  async function subscriber() {
    const response = await fetch(
      `${address}/api/workspaces/${workspaceId}/access-tokens`,
      {
        method: "POST",
        headers: { cookie: engineerCookie, "content-type": "application/json" },
        body: JSON.stringify({
          name: "Progress",
          scopes: ["workbench:milestones"],
        }),
      },
    );
    expect(response.status).toBe(201);
    const { secret, token } = await response.json();
    const headers = { authorization: `Bearer ${secret}` };
    return {
      headers,
      connect: (
        resource: string,
        cursor?: string,
        workspace = workspaceId,
        signal = AbortSignal.timeout(6000),
      ) =>
        fetch(
          `${address}/api/workspaces/${workspace}/workbench/milestones/${resource}`,
          {
            headers: { ...headers, ...(cursor && { "Last-Event-ID": cursor }) },
            signal,
          },
        ),
      revoke: () =>
        fetch(
          `${address}/api/workspaces/${workspaceId}/access-tokens/${token.id}`,
          {
            method: "DELETE",
            headers: { cookie: engineerCookie },
          },
        ),
    };
  }

  test("milestone-only subscribers see one thread state without history and lose the open stream on revocation", async () => {
    const mixed = await app.inject({
      method: "POST",
      url: `/api/workspaces/${workspaceId}/access-tokens`,
      headers: { cookie: engineerCookie },
      payload: {
        name: "Mixed token",
        scopes: ["workbench:read", "workbench:milestones"],
      },
    });
    expect(mixed.statusCode).toBe(400);
    const client = await subscriber();
    const [profile] = await database.db
      .insert(workspaceAgentProfiles)
      .values({
        workspaceId,
        scope: "workspace_bot",
        name: "Progress",
        provider: "openai",
        model: "gpt-4o-mini",
        createdByUserId: ownerId,
      })
      .returning();
    const [thread] = await database.db
      .insert(interactiveThreads)
      .values({
        workspaceId,
        createdByUserId: engineerId,
        agentProfileId: profile!.id,
        title: "Private prompt",
        branch: "private",
        worktreePath: "private",
        storagePath: "private",
      })
      .returning();
    const resource = `thread/${thread!.id}`;
    expect(
      (await client.connect(resource, undefined, otherWorkspaceId)).status,
    ).toBe(401);
    expect(
      (
        await fetch(
          `${address}/api/workspaces/${workspaceId}/workbench/threads`,
          { headers: client.headers },
        )
      ).status,
    ).toBe(403);
    const response = await client.connect(resource);
    expect(response.status).toBe(200);
    const reader = response
      .body!.pipeThrough(new TextDecoderStream())
      .getReader();
    const first = await reader.read();
    expect(first.value).toMatch(/^id: [\da-f-]+\nevent: milestone\ndata: /);
    const event = JSON.parse(first.value!.split("data: ")[1]!);
    expect(event).toEqual({
      id: first.value!.split("\n")[0]!.slice(4),
      resource: "thread",
      resourceId: thread!.id,
      state: "active",
      time: expect.stringMatching(/Z$/),
    });
    expect((await client.revoke()).status).toBe(204);
    await database.db
      .update(interactiveThreads)
      .set({ status: "settled" })
      .where(eq(interactiveThreads.id, thread!.id));
    expect(await reader.read()).toEqual({ done: true, value: undefined });
    expect((await client.connect(resource, event.id)).status).toBe(401);
  });

  test("Run milestones resume after the last processed event and resynchronize from current state", async () => {
    const client = await subscriber();
    const [schedule] = await database.db
      .insert(workspaceSchedules)
      .values({
        workspaceId,
        name: "Private",
        prompt: "Private input",
        triggerKind: "once",
        runAt: new Date(),
        timezone: "UTC",
      })
      .returning();
    const [run] = await database.db
      .insert(workspaceScheduleRuns)
      .values({
        workspaceId,
        scheduleId: schedule!.id,
        triggerSource: "scheduled",
        scheduledFor: new Date(),
        status: "queued",
        statusReason: "https://private.test",
      })
      .returning();
    const resource = `run/${run!.id}`;
    async function read(count: number, cursor?: string) {
      const controller = new AbortController();
      const response = await client.connect(
        resource,
        cursor,
        workspaceId,
        AbortSignal.any([controller.signal, AbortSignal.timeout(4000)]),
      );
      expect(response.status).toBe(200);
      const reader = response
        .body!.pipeThrough(new TextDecoderStream())
        .getReader();
      let buffer = "";
      try {
        while (buffer.split("\n\n").length <= count) {
          const chunk = await reader.read();
          expect(chunk.done).toBe(false);
          buffer += chunk.value;
        }
        return buffer
          .trim()
          .split("\n\n")
          .map((frame) => JSON.parse(frame.split("data: ")[1]!));
      } finally {
        controller.abort();
      }
    }
    const [initial] = await read(1);
    expect(initial.state).toBe("queued");
    for (const status of ["running", "running", "completed"] as const) {
      await database.db
        .update(workspaceScheduleRuns)
        .set({ status })
        .where(eq(workspaceScheduleRuns.id, run!.id));
    }
    const events = await read(2, initial.id);
    expect(events).toEqual(
      ["running", "completed"].map((state) => ({
        id: expect.any(String),
        resource: "run",
        resourceId: run!.id,
        state,
        time: expect.stringMatching(/Z$/),
      })),
    );
    expect(await read(1, events[0].id)).toEqual([events[1]]);
    await database.db.transaction(async (tx) => {
      for (let i = 0; i < 100; i++) {
        await tx
          .update(workspaceScheduleRuns)
          .set({ status: i % 2 === 0 ? "running" : "waiting_for_attention" })
          .where(eq(workspaceScheduleRuns.id, run!.id));
      }
    });
    const expired = await client.connect(resource, initial.id);
    expect(expired.status).toBe(410);
    expect((await expired.json()).error.code).toBe("cursor_expired");
    expect(await read(1)).toMatchObject([{ state: "waiting_for_attention" }]);
  });

  test("bearer auth fails closed on revoked, expired, missing scope, cross-workspace, removed member, deactivated user, missing capability, and archived workspace", async () => {
    const continuationUrl = `/api/workspaces/${workspaceId}/workbench/threads?cursor=2026-01-01T00:00:00.000000Z~${randomUUID()}`;
    const writeOnlyRes = await app.inject({
      method: "POST",
      url: `/api/workspaces/${workspaceId}/access-tokens`,
      headers: { cookie: engineerCookie },
      payload: {
        name: "Write Only",
        scopes: ["workbench:write"],
      },
    });
    expect(writeOnlyRes.statusCode).toBe(201);
    const writeOnlySecret: string = writeOnlyRes.json().secret;

    const missingScopeRes = await app.inject({
      method: "GET",
      url: continuationUrl,
      headers: { authorization: `Bearer ${writeOnlySecret}` },
    });
    expect(missingScopeRes.statusCode).toBe(403);
    expect(missingScopeRes.json().error.code).toBe("insufficient_scope");

    const otherWsTokenRes = await app.inject({
      method: "POST",
      url: `/api/workspaces/${otherWorkspaceId}/access-tokens`,
      headers: { cookie: engineerCookie },
      payload: {
        name: "Other WS Token",
        scopes: ["workbench:read"],
      },
    });
    expect(otherWsTokenRes.statusCode).toBe(201);
    const otherWsSecret: string = otherWsTokenRes.json().secret;

    const crossWsRes = await app.inject({
      method: "GET",
      url: continuationUrl,
      headers: { authorization: `Bearer ${otherWsSecret}` },
    });
    expect(crossWsRes.statusCode).toBe(401);

    const revocableRes = await app.inject({
      method: "POST",
      url: `/api/workspaces/${workspaceId}/access-tokens`,
      headers: { cookie: engineerCookie },
      payload: {
        name: "Revocable",
        scopes: ["workbench:read"],
      },
    });
    const revocable = revocableRes.json();
    await app.inject({
      method: "DELETE",
      url: `/api/workspaces/${workspaceId}/access-tokens/${revocable.token.id}`,
      headers: { cookie: engineerCookie },
    });
    const revokedUseRes = await app.inject({
      method: "GET",
      url: `/api/workspaces/${workspaceId}/workbench/threads`,
      headers: { authorization: `Bearer ${revocable.secret}` },
    });
    expect(revokedUseRes.statusCode).toBe(401);

    const expirableRes = await app.inject({
      method: "POST",
      url: `/api/workspaces/${workspaceId}/access-tokens`,
      headers: { cookie: engineerCookie },
      payload: {
        name: "Expirable",
        scopes: ["workbench:read"],
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
      },
    });
    const expirable = expirableRes.json();
    await database.db
      .update(workspaceAccessTokens)
      .set({ expiresAt: new Date(Date.now() - 5_000) })
      .where(eq(workspaceAccessTokens.id, expirable.token.id));
    const expiredUseRes = await app.inject({
      method: "GET",
      url: `/api/workspaces/${workspaceId}/workbench/threads`,
      headers: { authorization: `Bearer ${expirable.secret}` },
    });
    expect(expiredUseRes.statusCode).toBe(401);
    expect(expiredUseRes.json().error.code).toBe("token_expired");

    const [archWs] = await database.db
      .insert(workspaces)
      .values({
        name: "Archived PAT WS",
        slug: `arch-pat-${randomUUID().slice(0, 8)}`,
        capabilities: ["core"],
      })
      .returning();
    await database.db.insert(workspaceMemberships).values({
      workspaceId: archWs!.id,
      userId: engineerId,
      roles: ["engineer"],
    });
    const archTokenRes = await app.inject({
      method: "POST",
      url: `/api/workspaces/${archWs!.id}/access-tokens`,
      headers: { cookie: engineerCookie },
      payload: {
        name: "Arch Token",
        scopes: ["workbench:read"],
      },
    });
    expect(archTokenRes.statusCode).toBe(201);
    const archSecret: string = archTokenRes.json().secret;

    await database.db
      .update(workspaces)
      .set({ archivedAt: new Date() })
      .where(eq(workspaces.id, archWs!.id));

    const archivedUseRes = await app.inject({
      method: "GET",
      url: `/api/workspaces/${archWs!.id}/workbench/threads`,
      headers: { authorization: `Bearer ${archSecret}` },
    });
    expect(archivedUseRes.statusCode).toBe(403);
    expect(archivedUseRes.json().error.code).toBe("workspace_archived");

    await database.db
      .update(workspaces)
      .set({ archivedAt: null })
      .where(eq(workspaces.id, archWs!.id));
    const missingCapResult = await authenticateWorkspaceAccessToken(
      database.db,
      {
        workspaceId: archWs!.id,
        authorizationHeader: `Bearer ${archSecret}`,
        requiredScope: "workbench:read",
        requiredAction: "delivery.use",
      },
    );
    expect(missingCapResult).toMatchObject({
      ok: false,
      status: 403,
      code: "capability_disabled",
    });

    await database.db
      .update(workspaceMemberships)
      .set({ roles: ["viewer"] })
      .where(
        and(
          eq(workspaceMemberships.workspaceId, archWs!.id),
          eq(workspaceMemberships.userId, engineerId),
        ),
      );
    const demotedResult = await authenticateWorkspaceAccessToken(database.db, {
      workspaceId: archWs!.id,
      authorizationHeader: `Bearer ${archSecret}`,
      requiredScope: "workbench:read",
      requiredAction: "engineering.use",
    });
    expect(demotedResult).toMatchObject({
      ok: false,
      status: 403,
      code: "role_forbidden",
    });

    await database.db
      .delete(workspaceMemberships)
      .where(
        and(
          eq(workspaceMemberships.workspaceId, archWs!.id),
          eq(workspaceMemberships.userId, engineerId),
        ),
      );
    const removedMemberRes = await app.inject({
      method: "GET",
      url: `/api/workspaces/${archWs!.id}/workbench/threads`,
      headers: { authorization: `Bearer ${archSecret}` },
    });
    expect(removedMemberRes.statusCode).toBe(404);

    const [tempUser] = await database.db
      .insert(users)
      .values({
        name: "Deactivating User",
        email: `deact-${randomUUID()}@example.test`,
        passwordHash: "unused",
        isAdministrator: false,
      })
      .returning();
    await database.db.insert(workspaceMemberships).values({
      workspaceId,
      userId: tempUser!.id,
      roles: ["engineer"],
    });
    const tempSession = await createSession(database.db, tempUser!.id);
    const tempCookie = `${sessionCookieName}=${tempSession.token}`;
    const tempPatRes = await app.inject({
      method: "POST",
      url: `/api/workspaces/${workspaceId}/access-tokens`,
      headers: { cookie: tempCookie },
      payload: { name: "Temp User Token", scopes: ["workbench:read"] },
    });
    expect(tempPatRes.statusCode).toBe(201);
    const tempSecret: string = tempPatRes.json().secret;

    await database.db
      .update(users)
      .set({ deactivatedAt: new Date() })
      .where(eq(users.id, tempUser!.id));

    const deactivatedRes = await app.inject({
      method: "GET",
      url: `/api/workspaces/${workspaceId}/workbench/threads`,
      headers: { authorization: `Bearer ${tempSecret}` },
    });
    expect(deactivatedRes.statusCode).toBe(401);
  });
});
