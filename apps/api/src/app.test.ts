import { afterAll, beforeAll, beforeEach, describe, expect, test } from "vitest";
import { eq, sql } from "drizzle-orm";
import { bootstrapAdministrator } from "@concord/auth";
import {
  auditEvents,
  createDatabase,
  jobOutbox,
  migrateDatabase,
  repositoryConnections,
  sessionEvents,
  users,
  workspaceMemberships,
  workspaces,
} from "@concord/database";
import { createApp } from "./app.js";

const databaseUrl = process.env.TEST_DATABASE_URL;
const integration = databaseUrl ? describe : describe.skip;

integration("walking-skeleton API", () => {
  const origin = "http://localhost:4180";
  const password = "acceptance-password";
  const database = createDatabase(databaseUrl ?? "postgres://unused:unused@127.0.0.1:1/unused");
  const pinnedRevision = "a".repeat(40);
  let repositoryFiles: { path: string; content: string }[] = [];
  let app: Awaited<ReturnType<typeof createApp>>;

  beforeAll(async () => {
    await migrateDatabase(databaseUrl!);
    app = await createApp({
      databaseUrl: databaseUrl!,
      webOrigin: origin,
      cookieSecure: false,
      repositoryEncryptionKey: Buffer.alloc(32, 7).toString("base64"),
      repositorySnapshotReader: async (input) => ({ revision: input.revision, files: repositoryFiles }),
      logger: false,
    });
  });

  beforeEach(async () => {
    repositoryFiles = [];
    await database.db.execute(sql`truncate table repository_revisions, repository_connections, login_attempts, job_outbox, session_events, audit_events, workspace_memberships, workspaces, sessions, users restart identity cascade`);
  });

  afterAll(async () => {
    await app?.close();
    await database.pool.end();
  });

  async function signIn(email = "admin@example.com") {
    await bootstrapAdministrator(database.db, email, password);
    const response = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      headers: { origin },
      payload: { email, password },
    });
    expect(response.statusCode).toBe(200);
    const setCookie = response.headers["set-cookie"];
    return (Array.isArray(setCookie) ? setCookie[0] : setCookie)!.split(";", 1)[0]!;
  }

  test("bootstrap is idempotent and its administrator can sign in", async () => {
    expect(await bootstrapAdministrator(database.db, "Admin@example.com", password)).toBe(true);
    expect(await bootstrapAdministrator(database.db, "admin@example.com", password)).toBe(false);
    expect(await database.db.select().from(users)).toMatchObject([{ email: "admin@example.com", isAdministrator: true }]);

    const response = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      headers: { origin },
      payload: { email: "admin@example.com", password },
    });
    expect(response.statusCode).toBe(200);
    expect(response.headers["set-cookie"]).toContain("HttpOnly");
  });

  test("workspace creation commits its owner, audit, activity, and outbox together", async () => {
    const cookie = await signIn();
    const response = await app.inject({
      method: "POST",
      url: "/api/workspaces",
      headers: { cookie, origin },
      payload: { name: "Acceptance", slug: "acceptance", capabilities: ["core"] },
    });
    expect(response.statusCode).toBe(201);
    const workspaceId = response.json<{ id: string }>().id;

    expect(await database.db.select().from(workspaces).where(eq(workspaces.id, workspaceId))).toHaveLength(1);
    expect(await database.db.select().from(workspaceMemberships).where(eq(workspaceMemberships.workspaceId, workspaceId))).toMatchObject([{ role: "owner" }]);
    expect(await database.db.select().from(auditEvents).where(eq(auditEvents.workspaceId, workspaceId))).toMatchObject([{ action: "workspace.created", outcome: "succeeded" }]);
    expect(await database.db.select().from(sessionEvents).where(eq(sessionEvents.workspaceId, workspaceId))).toMatchObject([{ type: "workspace.created" }]);
    const outbox = await database.db.select().from(jobOutbox);
    expect(outbox).toHaveLength(1);
    expect(outbox[0]?.payload).toMatchObject({ workspaceId, operationId: outbox[0]?.id });
  });

  test("workspace creation rolls every record back when a late write fails", async () => {
    const cookie = await signIn();
    await database.db.execute(sql`
      create function reject_acceptance_outbox() returns trigger language plpgsql as $$
      begin raise exception 'forced outbox failure'; end $$;
    `);
    await database.db.execute(sql`create trigger reject_acceptance_outbox before insert on job_outbox for each row execute function reject_acceptance_outbox()`);
    try {
      const response = await app.inject({
        method: "POST",
        url: "/api/workspaces",
        headers: { cookie, origin },
        payload: { name: "Rollback", slug: "rollback", capabilities: ["core"] },
      });
      expect(response.statusCode).toBe(500);
      expect(await database.db.select().from(workspaces)).toHaveLength(0);
      expect(await database.db.select().from(workspaceMemberships)).toHaveLength(0);
      expect(await database.db.select().from(auditEvents)).toHaveLength(0);
      expect(await database.db.select().from(sessionEvents)).toHaveLength(0);
      expect(await database.db.select().from(jobOutbox)).toHaveLength(0);
    } finally {
      await database.db.execute(sql`drop trigger if exists reject_acceptance_outbox on job_outbox`);
      await database.db.execute(sql`drop function if exists reject_acceptance_outbox()`);
    }
  });

  test("event streams reject unauthorized and invalid-origin requests", async () => {
    const cookie = await signIn();
    const unauthorized = await app.inject({ method: "GET", url: `/api/workspaces/${crypto.randomUUID()}/events` });
    expect(unauthorized.statusCode).toBe(401);

    const invalidOrigin = await app.inject({
      method: "GET",
      url: `/api/workspaces/${crypto.randomUUID()}/events`,
      headers: { cookie, origin: "https://invalid.example" },
    });
    expect(invalidOrigin.statusCode).toBe(403);
    expect(invalidOrigin.json()).toMatchObject({ error: { code: "invalid_origin" } });
  });

  test("event streams replay only events after Last-Event-ID", async () => {
    const cookie = await signIn();
    const created = await app.inject({
      method: "POST",
      url: "/api/workspaces",
      headers: { cookie, origin },
      payload: { name: "Replay", slug: "replay", capabilities: ["core"] },
    });
    const workspaceId = created.json<{ id: string }>().id;
    const [first] = await database.db.select().from(sessionEvents).where(eq(sessionEvents.workspaceId, workspaceId));
    const [second] = await database.db.insert(sessionEvents).values({ workspaceId, type: "workspace.ready", payload: {} }).returning();
    expect(first).toBeDefined();
    expect(second).toBeDefined();

    await app.listen({ host: "127.0.0.1", port: 0 });
    const address = app.server.address();
    if (!address || typeof address === "string") throw new Error("API test server did not bind a TCP port");
    const controller = new AbortController();
    const response = await fetch(`http://127.0.0.1:${address.port}/api/workspaces/${workspaceId}/events`, {
      headers: { cookie, origin, "Last-Event-ID": String(first!.id) },
      signal: controller.signal,
    });
    const reader = response.body!.getReader();
    const chunk = new TextDecoder().decode((await reader.read()).value);
    controller.abort();
    expect(response.status).toBe(200);
    expect(chunk).toContain(`id: ${second!.id}`);
    expect(chunk).not.toContain(`id: ${first!.id}\n`);
  });

  test("owners manage members while role and capability policy remains authoritative", async () => {
    const ownerCookie = await signIn();
    await signIn("member@example.com");
    const member = (await database.db.select().from(users).where(eq(users.email, "member@example.com")))[0]!;
    const created = await app.inject({
      method: "POST",
      url: "/api/workspaces",
      headers: { cookie: ownerCookie, origin },
      payload: { name: "Policy", slug: "policy", capabilities: ["core", "product", "design", "delivery"] },
    });
    const workspaceId = created.json<{ id: string }>().id;

    const added = await app.inject({
      method: "POST",
      url: `/api/workspaces/${workspaceId}/members`,
      headers: { cookie: ownerCookie, origin },
      payload: { email: " Member@Example.com ", role: "viewer" },
    });
    expect(added.statusCode).toBe(201);
    expect(added.json()).toMatchObject({ id: member.id, role: "viewer" });
    const duplicate = await app.inject({
      method: "POST",
      url: `/api/workspaces/${workspaceId}/members`,
      headers: { cookie: ownerCookie, origin },
      payload: { email: "member@example.com", role: "viewer" },
    });
    expect(duplicate.statusCode).toBe(409);

    const memberCookie = await signIn("member@example.com");
    expect((await app.inject({ method: "GET", url: `/api/workspaces/${workspaceId}/modules/product`, headers: { cookie: memberCookie } })).statusCode).toBe(403);

    const changed = await app.inject({
      method: "PATCH",
      url: `/api/workspaces/${workspaceId}/members/${member.id}`,
      headers: { cookie: ownerCookie, origin },
      payload: { role: "product_contributor" },
    });
    expect(changed.statusCode).toBe(200);
    expect((await app.inject({ method: "GET", url: `/api/workspaces/${workspaceId}/modules/product`, headers: { cookie: memberCookie } })).statusCode).toBe(200);
    expect((await app.inject({ method: "GET", url: `/api/workspaces/${workspaceId}/modules/design`, headers: { cookie: memberCookie } })).statusCode).toBe(403);
    const outsiderCookie = await signIn("outsider@example.com");
    const outsiderWorkspace = await app.inject({ method: "POST", url: "/api/workspaces", headers: { cookie: outsiderCookie, origin }, payload: { name: "Other", slug: "other", capabilities: ["core"] } });
    expect((await app.inject({ method: "GET", url: `/api/workspaces/${outsiderWorkspace.json<{ id: string }>().id}/members`, headers: { cookie: memberCookie } })).statusCode).toBe(404);

    const removed = await app.inject({ method: "DELETE", url: `/api/workspaces/${workspaceId}/members/${member.id}`, headers: { cookie: ownerCookie, origin } });
    expect(removed.statusCode).toBe(204);
    const audits = await database.db.select().from(auditEvents).where(eq(auditEvents.workspaceId, workspaceId));
    expect(audits.map((event) => event.action)).toEqual(["workspace.created", "workspace.member_added", "workspace.member_role_changed", "workspace.member_removed"]);
  });

  test("a workspace cannot lose its final owner", async () => {
    const cookie = await signIn();
    const created = await app.inject({ method: "POST", url: "/api/workspaces", headers: { cookie, origin }, payload: { name: "Owned", slug: "owned", capabilities: ["core"] } });
    const workspaceId = created.json<{ id: string }>().id;
    const owner = (await database.db.select().from(users).where(eq(users.email, "admin@example.com")))[0]!;

    const response = await app.inject({ method: "DELETE", url: `/api/workspaces/${workspaceId}/members/${owner.id}`, headers: { cookie, origin } });
    expect(response.statusCode).toBe(409);
    expect(await database.db.select().from(workspaceMemberships).where(eq(workspaceMemberships.workspaceId, workspaceId))).toMatchObject([{ role: "owner" }]);
  });

  test("owners manage repository connections without exposing credentials", async () => {
    const ownerCookie = await signIn();
    const created = await app.inject({ method: "POST", url: "/api/workspaces", headers: { cookie: ownerCookie, origin }, payload: { name: "Sources", slug: "sources", capabilities: ["core"] } });
    const workspaceId = created.json<{ id: string }>().id;
    await signIn("viewer@example.com");
    const viewer = (await database.db.select().from(users).where(eq(users.email, "viewer@example.com")))[0]!;
    await database.db.insert(workspaceMemberships).values({ workspaceId, userId: viewer.id, role: "viewer" });
    const viewerCookie = await signIn("viewer@example.com");
    const secret = "repository-token-that-must-not-leak";

    const saved = await app.inject({
      method: "PUT",
      url: `/api/workspaces/${workspaceId}/repositories/context`,
      headers: { cookie: ownerCookie, origin },
      payload: { url: "https://git.example/context.git", ref: "main", credential: { username: "git", token: secret } },
    });
    expect(saved.statusCode).toBe(202);
    expect(saved.body).not.toContain(secret);
    expect(saved.json()).toMatchObject({ workspaceId, kind: "context", status: "never_synchronized", revision: null });

    const listed = await app.inject({ method: "GET", url: `/api/workspaces/${workspaceId}/repositories`, headers: { cookie: viewerCookie } });
    expect(listed.statusCode).toBe(200);
    expect(listed.body).not.toContain(secret);
    expect(listed.json()).toMatchObject([{ kind: "context", url: "https://git.example/context.git" }]);
    expect((await app.inject({ method: "PUT", url: `/api/workspaces/${workspaceId}/repositories/primary_application`, headers: { cookie: viewerCookie, origin }, payload: { url: "https://git.example/app.git", ref: "main" } })).statusCode).toBe(403);

    const [stored] = await database.db.select().from(repositoryConnections);
    expect(stored?.pendingCredentialEncrypted).toBeTruthy();
    expect(stored).toMatchObject({ url: null, ref: null, pendingUrl: "https://git.example/context.git", pendingRef: "main" });
    expect(JSON.stringify(stored)).not.toContain(secret);
    const audits = await database.db.select().from(auditEvents).where(eq(auditEvents.workspaceId, workspaceId));
    const outbox = await database.db.select().from(jobOutbox).where(eq(jobOutbox.queue, "repository-synchronize"));
    expect(JSON.stringify(audits)).not.toContain(secret);
    expect(JSON.stringify(outbox)).not.toContain(secret);
    expect(outbox).toHaveLength(1);

    const updated = await app.inject({ method: "PUT", url: `/api/workspaces/${workspaceId}/repositories/context`, headers: { cookie: ownerCookie, origin }, payload: { url: "https://git.example/context.git", ref: "stable" } });
    expect(updated.statusCode).toBe(202);
    expect(updated.json()).toMatchObject({ ref: "stable" });
    expect((await app.inject({ method: "DELETE", url: `/api/workspaces/${workspaceId}/repositories/context`, headers: { cookie: ownerCookie, origin } })).statusCode).toBe(204);
    expect((await app.inject({ method: "GET", url: `/api/workspaces/${workspaceId}/repositories`, headers: { cookie: ownerCookie } })).json()).toEqual([]);
    expect(await database.db.select().from(repositoryConnections)).toMatchObject([{ credentialEncrypted: null, pendingCredentialEncrypted: null, deletedAt: expect.any(Date) }]);
  });

  test("viewers browse valid and invalid artifacts from the pinned context revision", async () => {
    const ownerCookie = await signIn();
    const created = await app.inject({ method: "POST", url: "/api/workspaces", headers: { cookie: ownerCookie, origin }, payload: { name: "Context", slug: "context", capabilities: ["core", "product"] } });
    const workspaceId = created.json<{ id: string }>().id;
    await signIn("viewer@example.com");
    const [viewer] = await database.db.select().from(users).where(eq(users.email, "viewer@example.com"));
    await database.db.insert(workspaceMemberships).values({ workspaceId, userId: viewer!.id, role: "viewer" });
    await database.db.insert(repositoryConnections).values({
      workspaceId,
      kind: "context",
      url: "https://git.example/context.git",
      ref: "main",
      status: "stale",
      currentRevision: pinnedRevision,
    });
    repositoryFiles = [
      { path: "context/product/requirements/checkout.md", content: "---\nid: requirement-checkout\ntype: requirement\ntitle: Checkout\nstatus: approved\nowners: [product@example.com]\ncapabilities: [product]\n---\n# Checkout\n" },
      { path: "context/product/features/payments.md", content: "---\nid: feature-payments\ntype: feature\ntitle: Payments\nstatus: active\nowners: [product@example.com]\ncapabilities: [product]\nrelationships:\n  - type: implements\n    target: requirement-checkout\n---\nSee [[requirement-checkout]].\n" },
      { path: "context/design/screens/broken.md", content: "---\nid: [broken\n---\nStill visible\n" },
    ];
    const viewerCookie = await signIn("viewer@example.com");

    const listed = await app.inject({ method: "GET", url: `/api/workspaces/${workspaceId}/artifacts`, headers: { cookie: viewerCookie } });
    expect(listed.statusCode, listed.body).toBe(200);
    expect(listed.json()).toMatchObject({
      revision: pinnedRevision,
      sourceStatus: "stale",
      artifacts: [
        { id: "requirement-checkout", authoritative: true },
        { id: "feature-payments", authoritative: true, relationships: [{ type: "implements", targetPath: "context/product/requirements/checkout.md" }] },
        { path: "context/design/screens/broken.md", authoritative: false, errors: expect.arrayContaining([expect.objectContaining({ code: "invalid_front_matter" })]) },
      ],
    });

    const detail = await app.inject({ method: "GET", url: `/api/workspaces/${workspaceId}/artifact?path=${encodeURIComponent("context/product/features/payments.md")}`, headers: { cookie: viewerCookie } });
    expect(detail.statusCode).toBe(200);
    expect(detail.json()).toMatchObject({ revision: pinnedRevision, artifact: { title: "Payments", markdown: "See [[requirement-checkout]].\n" } });

    const outsiderCookie = await signIn("outsider@example.com");
    expect((await app.inject({ method: "GET", url: `/api/workspaces/${workspaceId}/artifacts`, headers: { cookie: outsiderCookie } })).statusCode).toBe(404);
  });
});
