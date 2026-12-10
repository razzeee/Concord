import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from "vitest";
import { eq, sql } from "drizzle-orm";
import { hashPassword } from "@concord/auth";
import {
  applicationIndexRuns,
  auditEvents,
  createDatabase,
  gitForgeConnections,
  jobOutbox,
  migrateDatabase,
  repositoryConnections,
  repositoryRevisions,
  users,
  workspaceImports,
  workspaceMemberships,
  workspaceProvisioning,
  workspaces,
} from "@concord/database";
import { encryptRepositoryCredential } from "@concord/git";
import { createApp } from "./app.js";

const url = process.env.TEST_DATABASE_URL;
const SEED_SHA = "1".repeat(40);
const OTHER_SHA = "2".repeat(40);

describe.skipIf(!url)("Workspace Imports API", () => {
  const database = createDatabase(url ?? "postgres://unused@localhost/unused");
  const encryptionKey = Buffer.alloc(32, 9).toString("base64");
  const listRepositoryBranches = vi.fn(async () => [
    { name: "main", revision: SEED_SHA },
  ]);
  const listRepositoryTags = vi.fn(
    async () => [] as Array<{ name: string; revision: string }>,
  );

  let app: Awaited<ReturnType<typeof createApp>>;
  let adminCookie: string;
  let poCookie: string;
  let viewerCookie: string;
  let workspaceId: string;

  async function loginAs(email: string, password: string) {
    const res = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      payload: { email, password },
    });
    expect(res.statusCode).toBe(200);
    const setCookie = res.headers["set-cookie"];
    return Array.isArray(setCookie)
      ? setCookie[0]!.split(";")[0]!
      : String(setCookie).split(";")[0]!;
  }

  beforeAll(async () => {
    await migrateDatabase(url!);
    app = await createApp({
      databaseUrl: url!,
      webOrigin: "http://web.test",
      publicApiUrl: "https://api.test",
      cookieSecure: false,
      repositoryEncryptionKey: encryptionKey,
      gitForgeProviderFactory: () => ({
        testConnection: async () => ({ id: 1, username: "concord" }),
        listRepositories: async () => [],
        ensureWorkspaceRepository: async () => {
          throw new Error("unused");
        },
        ensureRepositoryWebhook: async () => ({ id: 1 }),
        ensurePullRequest: async () => {
          throw new Error("unused");
        },
        listRepositoryBranches,
        listRepositoryTags,
      }),
    });
  });

  afterAll(async () => {
    await app?.close();
    await database.pool.end();
  });

  beforeEach(async () => {
    listRepositoryBranches.mockReset();
    listRepositoryBranches.mockResolvedValue([
      { name: "main", revision: SEED_SHA },
    ]);
    listRepositoryTags.mockReset();
    listRepositoryTags.mockResolvedValue([]);

    await database.db.execute(
      sql`truncate table workspace_imports, job_outbox, audit_events, repository_revisions, repository_connections, git_forge_connections, workspace_provisioning, workspace_memberships, workspaces, sessions, users restart identity cascade`,
    );

    const adminHash = await hashPassword("AdminPassword123!");
    const [admin] = await database.db
      .insert(users)
      .values({
        email: "admin@import.test",
        name: "Admin",
        passwordHash: adminHash,
        isAdministrator: true,
      })
      .returning();
    const passwordHash = await hashPassword("MemberPassword123!");
    const [po] = await database.db
      .insert(users)
      .values({
        email: "po@import.test",
        name: "PO",
        passwordHash,
        isAdministrator: false,
      })
      .returning();
    const [viewer] = await database.db
      .insert(users)
      .values({
        email: "viewer@import.test",
        name: "Viewer",
        passwordHash,
        isAdministrator: false,
      })
      .returning();

    const [ws] = await database.db
      .insert(workspaces)
      .values({
        name: "Import Test WS",
        slug: "import-test-ws",
        capabilities: ["core", "product"],
        contextPublicationMode: "direct",
      })
      .returning();
    workspaceId = ws!.id;

    await database.db.insert(workspaceMemberships).values([
      { workspaceId, userId: admin!.id, roles: ["admin"] },
      { workspaceId, userId: po!.id, roles: ["product_owner"] },
      { workspaceId, userId: viewer!.id, roles: ["viewer"] },
    ]);

    adminCookie = await loginAs("admin@import.test", "AdminPassword123!");
    poCookie = await loginAs("po@import.test", "MemberPassword123!");
    viewerCookie = await loginAs("viewer@import.test", "MemberPassword123!");
  });

  async function seedReadyWorkspaceRepos() {
    await database.db.insert(workspaceProvisioning).values({
      workspaceId,
      operationId: crypto.randomUUID(),
      status: "ready",
      step: "ready",
      attempts: 1,
    });
    const [fj] = await database.db
      .insert(gitForgeConnections)
      .values({
        workspaceId,
        provider: "forgejo",
        managed: true,
        baseUrl: "http://forgejo:3000",
        apiTokenEncrypted: encryptRepositoryCredential(
          { token: "fj-token" },
          encryptionKey,
        ),
        webhookSecretEncrypted: encryptRepositoryCredential(
          { token: "wh-secret" },
          encryptionKey,
        ),
        webhookId: crypto.randomUUID(),
        accountId: 1,
        accountUsername: "concord",
        status: "current",
      })
      .returning();
    const [appRepo] = await database.db
      .insert(repositoryConnections)
      .values({
        workspaceId,
        kind: "primary_application",
        managed: true,
        gitForgeConnectionId: fj!.id,
        externalRepositoryId: 10,
        fullName: "concord/app",
        defaultBranch: "main",
        url: "http://forgejo:3000/concord/app.git",
        ref: "main",
        status: "current",
        currentRevision: SEED_SHA,
        sourceGeneration: 1,
        generation: 1,
      })
      .returning();
    await database.db.insert(repositoryRevisions).values({
      connectionId: appRepo!.id,
      operationId: appRepo!.id,
      revision: SEED_SHA,
      url: appRepo!.url!,
      ref: "main",
      sourceGeneration: 1,
      sourceTimestamp: new Date(),
      synchronizedAt: new Date(),
    });
    await database.db.insert(repositoryConnections).values({
      workspaceId,
      kind: "context",
      managed: true,
      gitForgeConnectionId: fj!.id,
      externalRepositoryId: 11,
      fullName: "concord/context",
      defaultBranch: "main",
      url: "http://forgejo:3000/concord/context.git",
      ref: "main",
      status: "current",
      currentRevision: SEED_SHA,
      sourceGeneration: 1,
      generation: 1,
    });
  }

  test("import history includes an active story import older than the newest 50 runs", async () => {
    const [active] = await database.db
      .insert(workspaceImports)
      .values({
        workspaceId,
        kind: "stories",
        provider: "github",
        status: "running",
        createdAt: new Date(0),
      })
      .returning();
    await database.db.insert(workspaceImports).values(
      Array.from({ length: 51 }, () => ({
        workspaceId,
        kind: "code" as const,
        provider: "git" as const,
        status: "succeeded" as const,
      })),
    );
    const response = await app.inject({
      method: "GET",
      url: `/api/workspaces/${workspaceId}/imports`,
      headers: { cookie: adminCookie },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json().imports).toHaveLength(51);
    expect(response.json().imports.at(-1).id).toBe(active!.id);
  });

  test("import history keeps its index status when a new primary contains the same revision", async () => {
    await seedReadyWorkspaceRepos();
    const [original] = await database.db
      .update(repositoryConnections)
      .set({ deletedAt: new Date() })
      .where(eq(repositoryConnections.kind, "primary_application"))
      .returning();
    const [replacement] = await database.db
      .insert(repositoryConnections)
      .values({ workspaceId, kind: "primary_application" })
      .returning();
    const [imported] = await database.db
      .insert(workspaceImports)
      .values({
        workspaceId,
        kind: "code",
        provider: "git",
        status: "succeeded",
        summary: { revision: OTHER_SHA, sourceGeneration: 2 },
      })
      .returning();
    await database.db.insert(repositoryRevisions).values({
      connectionId: original!.id,
      operationId: imported!.id,
      revision: OTHER_SHA,
      sourceGeneration: 2,
      url: original!.url!,
      ref: "main",
      sourceTimestamp: new Date(),
    });
    const run = {
      workspaceId,
      revision: OTHER_SHA,
      sourceGeneration: 2,
      sourceRef: "main",
      sourceUrl: original!.url!,
    };
    await database.db.insert(applicationIndexRuns).values([
      {
        ...run,
        connectionId: original!.id,
        jobId: "original",
        status: "failed",
      },
      {
        ...run,
        connectionId: replacement!.id,
        jobId: "replacement",
        status: "pending",
        createdAt: new Date(Date.now() + 1000),
      },
    ]);
    const list = await app.inject({
      method: "GET",
      url: `/api/workspaces/${workspaceId}/imports`,
      headers: { cookie: adminCookie },
    });
    expect(list.statusCode, list.body).toBe(200);
    expect(list.json().imports).toMatchObject([
      {
        id: imported!.id,
        applicationIndexStatus: "failed",
        currentIndexErrorCode: null,
        browsableRevision: null,
      },
    ]);
  });

  test.each([SEED_SHA, OTHER_SHA])(
    "synchronizing %s preserves the initial index outcome",
    async (syncedRevision) => {
      await seedReadyWorkspaceRepos();
      const [source] = await database.db
        .update(repositoryConnections)
        .set({ sourceGeneration: 2, currentRevision: SEED_SHA })
        .where(eq(repositoryConnections.kind, "primary_application"))
        .returning();
      const [imported] = await database.db
        .insert(workspaceImports)
        .values({
          workspaceId,
          kind: "code",
          provider: "git",
          status: "succeeded",
          summary: { revision: SEED_SHA, sourceGeneration: 2 },
        })
        .returning();
      await database.db.insert(repositoryRevisions).values({
        connectionId: source!.id,
        operationId: imported!.id,
        revision: SEED_SHA,
        sourceGeneration: 2,
        url: source!.url!,
        ref: "main",
        sourceTimestamp: new Date(),
      });
      const common = {
        workspaceId,
        connectionId: source!.id,
        sourceGeneration: 2,
        sourceUrl: source!.url!,
        sourceRef: "main",
      };
      await database.db.insert(applicationIndexRuns).values({
        ...common,
        revision: SEED_SHA,
        jobId: "import",
        status: "failed",
        errorCode: "application_index_failed",
      });
      const receipt = async () => {
        const response = await app.inject({
          method: "GET",
          url: `/api/workspaces/${workspaceId}/imports`,
          headers: { cookie: adminCookie },
        });
        expect(response.statusCode).toBe(200);
        return response.json().imports[0];
      };
      expect(await receipt()).toMatchObject({
        currentIndexErrorCode: "application_index_failed",
        browsableRevision: null,
      });
      await database.db
        .update(repositoryConnections)
        .set({ currentRevision: syncedRevision })
        .where(eq(repositoryConnections.id, source!.id));
      await database.db.insert(applicationIndexRuns).values({
        ...common,
        revision: syncedRevision,
        jobId: "oversized",
        attempts: 2,
        status: "failed",
        errorCode: "snapshot_too_large",
      });
      expect(await receipt()).toMatchObject({
        applicationIndexErrorCode: "application_index_failed",
        currentIndexErrorCode: "snapshot_too_large",
      });
      await database.db.insert(applicationIndexRuns).values({
        ...common,
        revision: syncedRevision,
        jobId: "sync",
        attempts: 3,
        status: "completed",
        current: true,
        coverage: {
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
        },
      });
      expect(await receipt()).toMatchObject({
        applicationIndexStatus: "failed",
        summary: { revision: SEED_SHA },
        currentIndexErrorCode: null,
        browsableRevision: syncedRevision,
      });
      await database.db
        .update(repositoryConnections)
        .set({
          pendingUrl: "https://git.example/replacement.git",
          pendingRef: "main",
        })
        .where(eq(repositoryConnections.id, source!.id));
      expect(await receipt()).toMatchObject({
        currentIndexErrorCode: null,
        browsableRevision: syncedRevision,
      });
      if (syncedRevision !== SEED_SHA) {
        await database.db
          .delete(applicationIndexRuns)
          .where(eq(applicationIndexRuns.jobId, "import"));
        expect(await receipt()).toMatchObject({
          applicationIndexStatus: null,
          browsableRevision: syncedRevision,
        });
      }
      const storyEditor = await app.inject({
        method: "GET",
        url: `/api/workspaces/${workspaceId}/imports`,
        headers: { cookie: poCookie },
      });
      expect(storyEditor.statusCode).toBe(200);
      expect(storyEditor.json().imports).toEqual([]);
    },
  );

  test("enforces RBAC and capability gating across Code and Story import endpoints", async () => {
    await seedReadyWorkspaceRepos();

    const viewerList = await app.inject({
      method: "GET",
      url: `/api/workspaces/${workspaceId}/imports`,
      headers: { cookie: viewerCookie },
    });
    expect(viewerList.statusCode).toBe(403);

    const poPreflight = await app.inject({
      method: "GET",
      url: `/api/workspaces/${workspaceId}/imports/code/preflight`,
      headers: { cookie: poCookie },
    });
    expect(poPreflight.statusCode).toBe(403);

    const poCode = await app.inject({
      method: "POST",
      url: `/api/workspaces/${workspaceId}/imports/code`,
      headers: { cookie: poCookie },
      payload: { sourceUrl: "https://github.com/acme/app.git" },
    });
    expect(poCode.statusCode).toBe(403);

    const poStories = await app.inject({
      method: "POST",
      url: `/api/workspaces/${workspaceId}/imports/stories`,
      headers: { cookie: poCookie },
      payload: {
        provider: "github",
        repository: "acme/app",
        token: "ghp_secret_123",
      },
    });
    expect(poStories.statusCode).toBe(202);
    expect(poStories.body).not.toContain("ghp_secret_123");

    await database.db
      .update(workspaces)
      .set({ capabilities: ["core"] })
      .where(eq(workspaces.id, workspaceId));

    const disabledCap = await app.inject({
      method: "POST",
      url: `/api/workspaces/${workspaceId}/imports/stories`,
      headers: { cookie: poCookie },
      payload: {
        provider: "github",
        repository: "acme/app",
        token: "ghp_secret_456",
      },
    });
    expect(disabledCap.statusCode).toBe(403);
    expect(disabledCap.json().error.code).toBe("capability_disabled");
  });

  test("enforces preconditions, live preflight, concurrency, credential-free outbox, and cancellation wipe", async () => {
    const preNotReady = await app.inject({
      method: "GET",
      url: `/api/workspaces/${workspaceId}/imports/code/preflight`,
      headers: { cookie: adminCookie },
    });
    expect(preNotReady.statusCode).toBe(200);
    expect(preNotReady.json()).toMatchObject({
      ready: false,
      reason: "provisioning_disabled",
    });

    const codeNotReady = await app.inject({
      method: "POST",
      url: `/api/workspaces/${workspaceId}/imports/code`,
      headers: { cookie: adminCookie },
      payload: { sourceUrl: "https://github.com/acme/app.git" },
    });
    expect(codeNotReady.statusCode).toBe(409);
    expect(codeNotReady.json().error.code).toBe("provisioning_not_ready");

    await seedReadyWorkspaceRepos();

    const preSeed = await app.inject({
      method: "GET",
      url: `/api/workspaces/${workspaceId}/imports/code/preflight`,
      headers: { cookie: adminCookie },
    });
    expect(preSeed.json()).toMatchObject({
      ready: true,
      state: "seed_only",
      seedRevision: SEED_SHA,
    });

    listRepositoryBranches.mockResolvedValueOnce([
      { name: "main", revision: OTHER_SHA },
    ]);
    const preNonEmpty = await app.inject({
      method: "GET",
      url: `/api/workspaces/${workspaceId}/imports/code/preflight`,
      headers: { cookie: adminCookie },
    });
    expect(preNonEmpty.json()).toMatchObject({
      ready: true,
      state: "has_existing_commits",
    });

    const secret = "ghp_one_time_code_secret_999";
    const started = await app.inject({
      method: "POST",
      url: `/api/workspaces/${workspaceId}/imports/code`,
      headers: { cookie: adminCookie },
      payload: { sourceUrl: "https://github.com/acme/app.git", token: secret },
    });
    expect(started.statusCode).toBe(202);
    const importId = started.json().id as string;
    expect(started.body).not.toContain(secret);

    const [outboxRow] = await database.db
      .select()
      .from(jobOutbox)
      .where(eq(jobOutbox.id, importId));
    expect(outboxRow?.payload).toEqual({ workspaceId, importId });
    expect(JSON.stringify(outboxRow?.payload)).not.toContain(secret);

    const dup = await app.inject({
      method: "POST",
      url: `/api/workspaces/${workspaceId}/imports/code`,
      headers: { cookie: adminCookie },
      payload: { sourceUrl: "https://github.com/acme/other.git" },
    });
    expect(dup.statusCode).toBe(409);
    expect(dup.json().error.code).toBe("import_already_running");

    const storyRes = await app.inject({
      method: "POST",
      url: `/api/workspaces/${workspaceId}/imports/stories`,
      headers: { cookie: adminCookie },
      payload: {
        provider: "github",
        repository: "acme/app",
        token: "ghp_story_tok",
      },
    });
    expect(storyRes.statusCode).toBe(202);

    const cancelled = await app.inject({
      method: "POST",
      url: `/api/workspaces/${workspaceId}/imports/${importId}/cancel`,
      headers: { cookie: adminCookie },
    });
    expect(cancelled.statusCode).toBe(200);
    expect(cancelled.json().status).toBe("cancelled");

    const [dbRow] = await database.db
      .select()
      .from(workspaceImports)
      .where(eq(workspaceImports.id, importId));
    expect(dbRow?.credentialEncrypted).toBeNull();

    const audits = await database.db
      .select()
      .from(auditEvents)
      .where(eq(auditEvents.targetId, importId));
    expect(audits).toHaveLength(1);
    expect(JSON.stringify(audits[0])).not.toContain(secret);
  });
});
