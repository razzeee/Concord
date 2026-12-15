import { randomUUID } from "node:crypto";
import { hashPassword, sessionCookieName } from "@concord/auth";
import {
  auditEvents,
  createDatabase,
  migrateDatabase,
  sessions,
  users,
  workspaces,
} from "@concord/database";
import { createGitForgeProvider } from "@concord/git";
import { and, desc, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { createApp } from "./app.js";

const databaseUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!databaseUrl)("user impersonation", () => {
  const createdUserIds: string[] = [];
  const createdWorkspaceIds: string[] = [];
  const options = {
    databaseUrl: databaseUrl!,
    cookieSecure: false,
    webOrigin: "http://localhost:5173",
    logger: false,
    rateLimitEnabled: false,
    repositoryEncryptionKey: "test-impersonation-encryption-key",
    gitForgeProviderFactory: createGitForgeProvider,
  };

  let database: ReturnType<typeof createDatabase>;
  let app: Awaited<ReturnType<typeof createApp>>;
  let admin: { id: string; email: string; password: string };
  let secondAdmin: { id: string; email: string; password: string };
  let member: { id: string; email: string; password: string };

  async function createTestUser(input: {
    name: string;
    isAdministrator: boolean;
  }) {
    const email = `imp-${randomUUID()}@example.test`;
    const password = "impersonation-test-password";
    const passwordHash = await hashPassword(password);
    const [created] = await database.db
      .insert(users)
      .values({
        email,
        name: input.name,
        passwordHash,
        isAdministrator: input.isAdministrator,
      })
      .returning({ id: users.id, email: users.email });
    createdUserIds.push(created!.id);
    return { id: created!.id, email: created!.email, password };
  }

  async function loginAs(email: string, password: string) {
    const res = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      payload: { email, password },
    });
    expect(res.statusCode).toBe(200);
    const cookie = res.cookies.find((c) => c.name === sessionCookieName);
    expect(cookie).toBeDefined();
    return cookie!.value;
  }

  beforeAll(async () => {
    await migrateDatabase(databaseUrl!);
    database = createDatabase(databaseUrl!);
    app = await createApp(options);
    admin = await createTestUser({
      name: "Primary Admin",
      isAdministrator: true,
    });
    secondAdmin = await createTestUser({
      name: "Second Admin",
      isAdministrator: true,
    });
    member = await createTestUser({
      name: "Regular Member",
      isAdministrator: false,
    });
  });

  afterAll(async () => {
    await app.close();
    for (const workspaceId of createdWorkspaceIds) {
      await database.db
        .delete(workspaces)
        .where(eq(workspaces.id, workspaceId));
    }
    for (const userId of createdUserIds) {
      await database.db.delete(users).where(eq(users.id, userId));
    }
    await database.pool.end();
  });

  test("enforces role rules, guardrails, audit attribution, and clean stop", async () => {
    const memberToken = await loginAs(member.email, member.password);
    const adminToken = await loginAs(admin.email, admin.password);

    const nonAdminAttempt = await app.inject({
      method: "POST",
      url: `/api/admin/users/${admin.id}/impersonate`,
      cookies: { [sessionCookieName]: memberToken },
      payload: {},
    });
    expect(nonAdminAttempt.statusCode).toBe(403);

    const selfAttempt = await app.inject({
      method: "POST",
      url: `/api/admin/users/${admin.id}/impersonate`,
      cookies: { [sessionCookieName]: adminToken },
      payload: {},
    });
    expect(selfAttempt.statusCode).toBe(400);
    expect(selfAttempt.json().error.code).toBe("cannot_impersonate_self");

    const adminAttempt = await app.inject({
      method: "POST",
      url: `/api/admin/users/${secondAdmin.id}/impersonate`,
      cookies: { [sessionCookieName]: adminToken },
      payload: {},
    });
    expect(adminAttempt.statusCode).toBe(403);
    expect(adminAttempt.json().error.code).toBe(
      "cannot_impersonate_administrator",
    );

    const started = await app.inject({
      method: "POST",
      url: `/api/admin/users/${member.id}/impersonate`,
      cookies: { [sessionCookieName]: adminToken },
      payload: { reason: "Verify member permissions" },
    });
    expect(started.statusCode).toBe(200);
    const startedBody = started.json();
    expect(startedBody.user.id).toBe(member.id);
    expect(startedBody.impersonation.impersonator.id).toBe(admin.id);
    const impCookie = started.cookies.find((c) => c.name === sessionCookieName);
    expect(impCookie).toBeDefined();
    const impToken = impCookie!.value;

    const sessionRes = await app.inject({
      method: "GET",
      url: "/api/session",
      cookies: { [sessionCookieName]: impToken },
    });
    expect(sessionRes.statusCode).toBe(200);
    expect(sessionRes.json()).toMatchObject({
      user: { id: member.id, email: member.email, isAdministrator: false },
      impersonation: {
        impersonator: { id: admin.id, email: admin.email },
      },
    });

    const createdWorkspace = await app.inject({
      method: "POST",
      url: "/api/workspaces",
      cookies: { [sessionCookieName]: impToken },
      payload: {
        name: "Impersonated Workspace",
        slug: `imp-ws-${randomUUID().slice(0, 8)}`,
        capabilities: ["core"],
      },
    });
    expect(createdWorkspace.statusCode).toBe(201);
    const workspaceId = createdWorkspace.json().id as string;
    createdWorkspaceIds.push(workspaceId);
    try {
      vi.stubEnv("AGENTSVIEW_WORKSPACE_ID", workspaceId);
      const access = "/api/agentsview/access";
      expect((await app.inject(access)).statusCode).toBe(401);
      expect(
        (
          await app.inject({
            url: access,
            cookies: { [sessionCookieName]: memberToken },
          })
        ).headers["x-agentsview-workspace"],
      ).toBe(workspaceId);
      expect(
        (
          await app.inject({
            url: access,
            cookies: { [sessionCookieName]: adminToken },
          })
        ).statusCode,
      ).toBe(403);
    } finally {
      vi.unstubAllEnvs();
    }

    const [wsAudit] = await database.db
      .select()
      .from(auditEvents)
      .where(
        and(
          eq(auditEvents.workspaceId, workspaceId),
          eq(auditEvents.action, "workspace.created"),
        ),
      )
      .orderBy(desc(auditEvents.id))
      .limit(1);
    expect(wsAudit).toBeDefined();
    expect(wsAudit!.actorId).toBe(member.id);
    expect(wsAudit!.impersonatorId).toBe(admin.id);

    const blockedRequests = [
      {
        method: "GET" as const,
        url: `/api/account/suggestions/${member.id}`,
      },
      {
        method: "POST" as const,
        url: `/api/account/suggestions/${member.id}`,
        payload: { action: "save", version: 0, text: "Not my draft" },
      },
      {
        method: "POST" as const,
        url: `/api/workspaces/${workspaceId}/access-tokens`,
        payload: { name: "Blocked", scopes: ["workbench:read"] },
      },
      {
        method: "DELETE" as const,
        url: `/api/workspaces/${workspaceId}/access-tokens/${member.id}`,
      },
      {
        method: "POST" as const,
        url: "/api/account/delete",
        payload: { email: member.email },
      },
      {
        method: "PATCH" as const,
        url: "/api/account/theme",
        payload: { themePreference: "dark" },
      },
      {
        method: "PATCH" as const,
        url: "/api/account/avatar",
        payload: { avatarDataUrl: null },
      },
      {
        method: "POST" as const,
        url: "/api/account/penpot/credentials",
      },
      {
        method: "POST" as const,
        url: `/api/workspaces/${workspaceId}/mcp/tokens`,
        payload: { name: "Blocked token" },
      },
      {
        method: "GET" as const,
        url: "/api/auth/oidc/start",
      },
      {
        method: "GET" as const,
        url: "/api/auth/github/start",
      },
      {
        method: "GET" as const,
        url: "/api/auth/github/callback",
      },
      {
        method: "GET" as const,
        url: "/api/admin/users",
      },
      {
        method: "POST" as const,
        url: `/api/admin/users/${secondAdmin.id}/impersonate`,
        payload: {},
      },
    ];
    for (const req of blockedRequests) {
      const res = await app.inject({
        ...req,
        cookies: { [sessionCookieName]: impToken },
      });
      expect(res.statusCode).toBe(403);
      expect(res.json().error.code).toBe("impersonation_forbidden");
    }

    const stopped = await app.inject({
      method: "POST",
      url: "/api/session/impersonation/stop",
      cookies: { [sessionCookieName]: impToken },
    });
    expect(stopped.statusCode).toBe(200);
    expect(stopped.json()).toMatchObject({
      user: { id: admin.id, isAdministrator: true },
      impersonation: null,
    });
    const restoredCookie = stopped.cookies.find(
      (c) => c.name === sessionCookieName,
    );
    expect(restoredCookie).toBeDefined();

    const afterStopImp = await app.inject({
      method: "GET",
      url: "/api/session",
      cookies: { [sessionCookieName]: impToken },
    });
    expect(afterStopImp.statusCode).toBe(401);

    const stopAgain = await app.inject({
      method: "POST",
      url: "/api/session/impersonation/stop",
      cookies: { [sessionCookieName]: restoredCookie!.value },
    });
    expect(stopAgain.statusCode).toBe(400);
    expect(stopAgain.json().error.code).toBe("not_impersonating");

    const [startAudit] = await database.db
      .select()
      .from(auditEvents)
      .where(
        and(
          eq(auditEvents.action, "admin.impersonation_started"),
          eq(auditEvents.targetId, member.id),
        ),
      )
      .orderBy(desc(auditEvents.id))
      .limit(1);
    expect(startAudit?.impersonatorId).toBe(admin.id);
    expect(startAudit?.metadata).toMatchObject({
      reason: "Verify member permissions",
    });

    const [stopAudit] = await database.db
      .select()
      .from(auditEvents)
      .where(
        and(
          eq(auditEvents.action, "admin.impersonation_stopped"),
          eq(auditEvents.targetId, member.id),
        ),
      )
      .orderBy(desc(auditEvents.id))
      .limit(1);
    expect(stopAudit?.impersonatorId).toBe(admin.id);
  });

  test("fails closed on expiry, role change, and full sign-out", async () => {
    const adminToken = await loginAs(admin.email, admin.password);
    const started = await app.inject({
      method: "POST",
      url: `/api/admin/users/${member.id}/impersonate`,
      cookies: { [sessionCookieName]: adminToken },
      payload: {},
    });
    const impToken = started.cookies.find(
      (c) => c.name === sessionCookieName,
    )!.value;

    await database.db
      .update(users)
      .set({ isAdministrator: true })
      .where(eq(users.id, member.id));
    const afterTargetPromotion = await app.inject({
      method: "GET",
      url: "/api/session",
      cookies: { [sessionCookieName]: impToken },
    });
    expect(afterTargetPromotion.statusCode).toBe(401);

    await database.db
      .update(users)
      .set({ isAdministrator: false })
      .where(eq(users.id, member.id));

    await database.db
      .update(users)
      .set({ isAdministrator: false })
      .where(eq(users.id, admin.id));
    const afterAdminDemotion = await app.inject({
      method: "GET",
      url: "/api/session",
      cookies: { [sessionCookieName]: impToken },
    });
    expect(afterAdminDemotion.statusCode).toBe(401);

    await database.db
      .update(users)
      .set({ isAdministrator: true })
      .where(eq(users.id, admin.id));

    const logout = await app.inject({
      method: "POST",
      url: "/api/auth/logout",
      cookies: { [sessionCookieName]: impToken },
    });
    expect(logout.statusCode).toBe(204);

    const impAfterLogout = await app.inject({
      method: "GET",
      url: "/api/session",
      cookies: { [sessionCookieName]: impToken },
    });
    expect(impAfterLogout.statusCode).toBe(401);

    const originalAfterLogout = await app.inject({
      method: "GET",
      url: "/api/session",
      cookies: { [sessionCookieName]: adminToken },
    });
    expect(originalAfterLogout.statusCode).toBe(401);

    const freshAdminToken = await loginAs(admin.email, admin.password);
    const secondStart = await app.inject({
      method: "POST",
      url: `/api/admin/users/${member.id}/impersonate`,
      cookies: { [sessionCookieName]: freshAdminToken },
      payload: {},
    });
    const expiringImpToken = secondStart.cookies.find(
      (c) => c.name === sessionCookieName,
    )!.value;
    await database.db
      .update(sessions)
      .set({ expiresAt: new Date(Date.now() - 60_000) })
      .where(eq(sessions.userId, member.id));
    const afterExpiry = await app.inject({
      method: "GET",
      url: "/api/session",
      cookies: { [sessionCookieName]: expiringImpToken },
    });
    expect(afterExpiry.statusCode).toBe(401);
  });
});
