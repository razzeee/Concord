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
  auditEvents,
  createDatabase,
  forgejoConnections,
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
import {
  processWorkspaceImport,
  sweepExpiredImportCredentials,
} from "./workspace-imports.js";

const url = process.env.TEST_DATABASE_URL;
const SEED_SHA = "1".repeat(40);
const IMPORTED_SHA = "a".repeat(40);
const BATCH_SHA = "b".repeat(40);

describe.skipIf(!url)("Workspace Imports Worker", () => {
  const database = createDatabase(url ?? "postgres://unused@localhost/unused");
  const encryptionKey = Buffer.alloc(32, 7).toString("base64");

  let workspaceId: string;
  let adminId: string;
  let appRepoId: string;
  let contextRepoId: string;

  beforeAll(async () => {
    await migrateDatabase(url!);
  });

  afterAll(async () => {
    await database.pool.end();
  });

  beforeEach(async () => {
    await database.db.execute(
      sql`truncate table workspace_imports, job_outbox, audit_events, repository_revisions, repository_connections, forgejo_connections, workspace_provisioning, workspace_memberships, workspaces, sessions, users restart identity cascade`,
    );

    const adminHash = await hashPassword("AdminPassword123!");
    const [admin] = await database.db
      .insert(users)
      .values({
        email: "worker-admin@import.test",
        name: "Worker Admin",
        passwordHash: adminHash,
        isAdministrator: true,
      })
      .returning();
    adminId = admin!.id;

    const [ws] = await database.db
      .insert(workspaces)
      .values({
        name: "Worker Import WS",
        slug: "worker-import-ws",
        capabilities: ["core", "product"],
        contextPublicationMode: "direct",
      })
      .returning();
    workspaceId = ws!.id;

    await database.db.insert(workspaceMemberships).values({
      workspaceId,
      userId: adminId,
      role: "admin",
    });

    await database.db.insert(workspaceProvisioning).values({
      workspaceId,
      operationId: crypto.randomUUID(),
      status: "ready",
      step: "ready",
      attempts: 1,
    });

    const [fj] = await database.db
      .insert(forgejoConnections)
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
        forgejoConnectionId: fj!.id,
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
    appRepoId = appRepo!.id;

    await database.db.insert(repositoryRevisions).values({
      connectionId: appRepoId,
      operationId: appRepoId,
      revision: SEED_SHA,
      url: appRepo!.url!,
      ref: "main",
      sourceGeneration: 1,
      sourceTimestamp: new Date(),
      synchronizedAt: new Date(),
    });

    const [ctxRepo] = await database.db
      .insert(repositoryConnections)
      .values({
        workspaceId,
        kind: "context",
        managed: true,
        forgejoConnectionId: fj!.id,
        externalRepositoryId: 11,
        fullName: "concord/context",
        defaultBranch: "main",
        url: "http://forgejo:3000/concord/context.git",
        ref: "main",
        status: "current",
        currentRevision: SEED_SHA,
        sourceGeneration: 1,
        generation: 1,
      })
      .returning();
    contextRepoId = ctxRepo!.id;
  });

  test("executes seed-only Code import, aligns default branch, bumps sourceGeneration, prunes orphaned main, and wipes credentials", async () => {
    const callOrder: string[] = [];
    const updateDefaultBranch = vi.fn(async () => {
      callOrder.push("updateDefaultBranch");
    });
    const deleteBranch = vi.fn(async (_fullName: string, branch: string) => {
      // Verify repository_connections.ref is ALREADY updated before deleting orphaned seed main
      const [conn] = await database.db
        .select({ ref: repositoryConnections.ref })
        .from(repositoryConnections)
        .where(eq(repositoryConnections.id, appRepoId));
      expect(conn?.ref).toBe("master");
      callOrder.push(`deleteBranch:${branch}`);
    });

    const secret = "ghp_code_worker_secret_001";
    const [imp] = await database.db
      .insert(workspaceImports)
      .values({
        workspaceId,
        kind: "code",
        provider: "git",
        status: "queued",
        stage: "queued",
        sourceConfig: {
          sourceUrl: "https://github.com/acme/legacy.git",
          replaceExisting: false,
        },
        createdByUserId: adminId,
        credentialEncrypted: encryptRepositoryCredential(
          { token: secret },
          encryptionKey,
        ),
        credentialExpiresAt: new Date(Date.now() + 30 * 60_000),
      })
      .returning();

    await processWorkspaceImport(
      database.db,
      { workspaceId, importId: imp!.id },
      {
        encryptionKey,
        forgejoProviderFactory: () => ({
          testConnection: async () => ({ id: 1, username: "concord" }),
          listRepositories: async () => [],
          ensureWorkspaceRepository: async () => {
            throw new Error("unused");
          },
          ensureRepositoryWebhook: async () => ({ id: 1 }),
          ensurePullRequest: async () => {
            throw new Error("unused");
          },
          listRepositoryBranches: async () => [
            { name: "main", revision: SEED_SHA },
          ],
          listRepositoryTags: async () => [],
          updateRepositoryDefaultBranch: updateDefaultBranch,
          deleteRepositoryBranch: deleteBranch,
          deleteRepositoryTag: async () => {},
        }),
        repositoryImporter: async () => ({
          defaultBranch: "master",
          revision: IMPORTED_SHA,
          sourceTimestamp: new Date().toISOString(),
          branches: ["master", "develop"],
          tags: ["v1.0.0"],
          branchCount: 2,
          tagCount: 1,
        }),
        snapshotReader: async () => ({ revision: SEED_SHA, files: [] }),
        batchPublisher: async () => ({
          branch: "main",
          revision: BATCH_SHA,
          filesWritten: 1,
        }),
      },
    );

    expect(updateDefaultBranch).toHaveBeenCalledWith("concord/app", "master");
    expect(deleteBranch).toHaveBeenCalledWith("concord/app", "main");
    expect(callOrder).toEqual(["updateDefaultBranch", "deleteBranch:main"]);

    const [updatedRepo] = await database.db
      .select()
      .from(repositoryConnections)
      .where(eq(repositoryConnections.id, appRepoId));
    expect(updatedRepo?.defaultBranch).toBe("master");
    expect(updatedRepo?.ref).toBe("master");
    expect(updatedRepo?.currentRevision).toBe(IMPORTED_SHA);
    expect(updatedRepo?.sourceGeneration).toBe(2);
    expect(updatedRepo?.generation).toBe(2);

    const outboxJobs = await database.db.select().from(jobOutbox);
    expect(outboxJobs.some((j) => j.queue === "application-reindex")).toBe(
      true,
    );

    const [doneImp] = await database.db
      .select()
      .from(workspaceImports)
      .where(eq(workspaceImports.id, imp!.id));
    expect(doneImp?.status).toBe("succeeded");
    expect(doneImp?.credentialEncrypted).toBeNull();
    expect(doneImp?.summary?.sourceGeneration).toBe(2);

    const audits = await database.db
      .select()
      .from(auditEvents)
      .where(eq(auditEvents.targetId, imp!.id));
    expect(audits).toHaveLength(1);
    expect(JSON.stringify(audits[0])).not.toContain(secret);
  });

  test("executes Story import in forgejo_review mode (single PR) and direct mode (atomic commit + context-reindex) and sweeps expired credentials", async () => {
    // Switch workspace to forgejo_review mode
    await database.db
      .update(workspaces)
      .set({ contextPublicationMode: "forgejo_review" })
      .where(eq(workspaces.id, workspaceId));

    const ensurePullRequest = vi.fn(async () => ({
      id: 99,
      number: 7,
      url: "http://forgejo:3000/concord/context/pulls/7",
      state: "open" as const,
      head: { ref: "concord/imports/x", revision: BATCH_SHA },
      base: { ref: "main", revision: SEED_SHA },
      merged: false,
      mergeRevision: null,
    }));

    const batchPublisher = vi.fn(async () => ({
      branch: "concord/imports/x",
      revision: BATCH_SHA,
      filesWritten: 1,
    }));

    const [imp] = await database.db
      .insert(workspaceImports)
      .values({
        workspaceId,
        kind: "stories",
        provider: "github",
        status: "queued",
        stage: "queued",
        sourceConfig: {
          baseUrl: "https://api.github.com",
          repository: "acme/app",
        },
        createdByUserId: adminId,
        credentialEncrypted: encryptRepositoryCredential(
          { token: "ghp_story_secret" },
          encryptionKey,
        ),
        credentialExpiresAt: new Date(Date.now() + 30 * 60_000),
      })
      .returning();

    await processWorkspaceImport(
      database.db,
      { workspaceId, importId: imp!.id },
      {
        encryptionKey,
        forgejoProviderFactory: () => ({
          testConnection: async () => ({ id: 1, username: "concord" }),
          listRepositories: async () => [],
          ensureWorkspaceRepository: async () => {
            throw new Error("unused");
          },
          ensureRepositoryWebhook: async () => ({ id: 1 }),
          ensurePullRequest,
        }),
        repositoryImporter: async () => {
          throw new Error("unused");
        },
        snapshotReader: async () => ({ revision: SEED_SHA, files: [] }),
        batchPublisher,
        providerFetchOptions: {
          assertSafeUrl: async (u) => new URL(u),
          sleep: async () => {},
          fetchImpl: async () =>
            new Response(
              JSON.stringify([
                {
                  number: 10,
                  title: "Add SSO login",
                  body: "Users need SSO\n\n## Acceptance criteria\n- SSO button works",
                  state: "open",
                  html_url: "https://github.com/acme/app/issues/10",
                  labels: ["auth"],
                  assignees: [{ login: "alice" }],
                  user: { login: "pm" },
                },
              ]),
              { status: 200, headers: { "content-type": "application/json" } },
            ),
        },
      },
    );

    expect(batchPublisher).toHaveBeenCalledWith(
      expect.objectContaining({ advanceSource: false }),
    );
    expect(ensurePullRequest).toHaveBeenCalledTimes(1);

    const [done] = await database.db
      .select()
      .from(workspaceImports)
      .where(eq(workspaceImports.id, imp!.id));
    expect(done?.status).toBe("succeeded");
    expect(done?.credentialEncrypted).toBeNull();
    expect(done?.summary?.pullRequestNumber).toBe(7);
    expect(done?.summary?.importedStoryCount).toBe(1);

    // Verify expired credential sweep
    const [expired] = await database.db
      .insert(workspaceImports)
      .values({
        workspaceId,
        kind: "stories",
        provider: "github",
        status: "queued",
        stage: "queued",
        sourceConfig: { repository: "acme/app" },
        createdByUserId: adminId,
        credentialEncrypted: encryptRepositoryCredential(
          { token: "expired_secret" },
          encryptionKey,
        ),
        credentialExpiresAt: new Date(Date.now() - 60_000),
      })
      .returning();

    await sweepExpiredImportCredentials(database.db);
    const [swept] = await database.db
      .select()
      .from(workspaceImports)
      .where(eq(workspaceImports.id, expired!.id));
    expect(swept?.status).toBe("failed");
    expect(swept?.errorCode).toBe("credential_expired");
    expect(swept?.credentialEncrypted).toBeNull();
  });

  test("handles replaceExisting pruning, mid-push fail-closed recovery, and direct idempotent Story re-import", async () => {
    const deleteBranch = vi.fn(async () => {});
    const deleteTag = vi.fn(async () => {});

    // 1. Mid-push failure records pushStarted: true
    const [midFail] = await database.db
      .insert(workspaceImports)
      .values({
        workspaceId,
        kind: "code",
        provider: "git",
        status: "queued",
        stage: "queued",
        sourceConfig: {
          sourceUrl: "https://github.com/acme/flaky.git",
          replaceExisting: false,
        },
        createdByUserId: adminId,
        credentialEncrypted: encryptRepositoryCredential(
          { token: "tok-mid" },
          encryptionKey,
        ),
        credentialExpiresAt: new Date(Date.now() + 30 * 60_000),
      })
      .returning();

    await processWorkspaceImport(
      database.db,
      { workspaceId, importId: midFail!.id },
      {
        encryptionKey,
        forgejoProviderFactory: () => ({
          testConnection: async () => ({ id: 1, username: "concord" }),
          listRepositories: async () => [],
          ensureWorkspaceRepository: async () => {
            throw new Error("unused");
          },
          ensureRepositoryWebhook: async () => ({ id: 1 }),
          ensurePullRequest: async () => {
            throw new Error("unused");
          },
          listRepositoryBranches: async () => [
            { name: "main", revision: SEED_SHA },
          ],
          listRepositoryTags: async () => [],
        }),
        repositoryImporter: async () => {
          throw new Error("network_drop_mid_push");
        },
        snapshotReader: async () => ({ revision: SEED_SHA, files: [] }),
        batchPublisher: async () => ({
          branch: "main",
          revision: BATCH_SHA,
          filesWritten: 1,
        }),
      },
    );

    const [failedRow] = await database.db
      .select()
      .from(workspaceImports)
      .where(eq(workspaceImports.id, midFail!.id));
    expect(failedRow?.status).toBe("failed");
    expect(failedRow?.summary?.pushStarted).toBe(true);
    expect(failedRow?.credentialEncrypted).toBeNull();

    // 2. replaceExisting: true prunes stale branches & tags not in source
    const [replaceImp] = await database.db
      .insert(workspaceImports)
      .values({
        workspaceId,
        kind: "code",
        provider: "git",
        status: "queued",
        stage: "queued",
        sourceConfig: {
          sourceUrl: "https://github.com/acme/new.git",
          replaceExisting: true,
        },
        createdByUserId: adminId,
      })
      .returning();

    await processWorkspaceImport(
      database.db,
      { workspaceId, importId: replaceImp!.id },
      {
        encryptionKey,
        forgejoProviderFactory: () => ({
          testConnection: async () => ({ id: 1, username: "concord" }),
          listRepositories: async () => [],
          ensureWorkspaceRepository: async () => {
            throw new Error("unused");
          },
          ensureRepositoryWebhook: async () => ({ id: 1 }),
          ensurePullRequest: async () => {
            throw new Error("unused");
          },
          listRepositoryBranches: async () => [
            { name: "main", revision: IMPORTED_SHA },
            { name: "stale-branch", revision: IMPORTED_SHA },
          ],
          listRepositoryTags: async () => [
            { name: "v0.1-old", revision: IMPORTED_SHA },
          ],
          updateRepositoryDefaultBranch: async () => {},
          deleteRepositoryBranch: deleteBranch,
          deleteRepositoryTag: deleteTag,
        }),
        repositoryImporter: async () => ({
          defaultBranch: "main",
          revision: IMPORTED_SHA,
          sourceTimestamp: new Date().toISOString(),
          branches: ["main"],
          tags: ["v2.0.0"],
          branchCount: 1,
          tagCount: 1,
        }),
        snapshotReader: async () => ({ revision: SEED_SHA, files: [] }),
        batchPublisher: async () => ({
          branch: "main",
          revision: BATCH_SHA,
          filesWritten: 1,
        }),
      },
    );

    expect(deleteBranch).toHaveBeenCalledWith("concord/app", "stale-branch");
    expect(deleteTag).toHaveBeenCalledWith("concord/app", "v0.1-old");

    // 3. Direct Story import + idempotent re-import
    const batchPublisher = vi.fn(async () => ({
      branch: "main",
      revision: BATCH_SHA,
      filesWritten: 1,
    }));
    const [directStory] = await database.db
      .insert(workspaceImports)
      .values({
        workspaceId,
        kind: "stories",
        provider: "github",
        status: "queued",
        stage: "queued",
        sourceConfig: {
          baseUrl: "https://api.github.com",
          repository: "acme/app",
        },
        createdByUserId: adminId,
        credentialEncrypted: encryptRepositoryCredential(
          { token: "ghp_direct" },
          encryptionKey,
        ),
        credentialExpiresAt: new Date(Date.now() + 30 * 60_000),
      })
      .returning();

    const ghIssue = {
      number: 55,
      title: "Direct mode story",
      body: "Body text",
      state: "open",
      html_url: "https://github.com/acme/app/issues/55",
      labels: [],
      assignees: [],
      user: { login: "pm" },
    };

    await processWorkspaceImport(
      database.db,
      { workspaceId, importId: directStory!.id },
      {
        encryptionKey,
        forgejoProviderFactory: () => ({
          testConnection: async () => ({ id: 1, username: "concord" }),
          listRepositories: async () => [],
          ensureWorkspaceRepository: async () => {
            throw new Error("unused");
          },
          ensureRepositoryWebhook: async () => ({ id: 1 }),
          ensurePullRequest: async () => {
            throw new Error("unused");
          },
        }),
        repositoryImporter: async () => {
          throw new Error("unused");
        },
        snapshotReader: async () => ({ revision: SEED_SHA, files: [] }),
        batchPublisher,
        providerFetchOptions: {
          assertSafeUrl: async (u) => new URL(u),
          sleep: async () => {},
          fetchImpl: async () =>
            new Response(JSON.stringify([ghIssue]), {
              status: 200,
              headers: { "content-type": "application/json" },
            }),
        },
      },
    );

    expect(batchPublisher).toHaveBeenCalledWith(
      expect.objectContaining({ advanceSource: true }),
    );
    const outbox = await database.db.select().from(jobOutbox);
    expect(outbox.some((j) => j.queue === "context-reindex")).toBe(true);

    // Re-import when #55 already exists in snapshot -> skippedExistingCount: 1, no new batch publish
    batchPublisher.mockClear();
    const [reimp] = await database.db
      .insert(workspaceImports)
      .values({
        workspaceId,
        kind: "stories",
        provider: "github",
        status: "queued",
        stage: "queued",
        sourceConfig: {
          baseUrl: "https://api.github.com",
          repository: "acme/app",
        },
        createdByUserId: adminId,
        credentialEncrypted: encryptRepositoryCredential(
          { token: "ghp_direct" },
          encryptionKey,
        ),
        credentialExpiresAt: new Date(Date.now() + 30 * 60_000),
      })
      .returning();

    await processWorkspaceImport(
      database.db,
      { workspaceId, importId: reimp!.id },
      {
        encryptionKey,
        forgejoProviderFactory: () => ({
          testConnection: async () => ({ id: 1, username: "concord" }),
          listRepositories: async () => [],
          ensureWorkspaceRepository: async () => {
            throw new Error("unused");
          },
          ensureRepositoryWebhook: async () => ({ id: 1 }),
          ensurePullRequest: async () => {
            throw new Error("unused");
          },
        }),
        repositoryImporter: async () => {
          throw new Error("unused");
        },
        snapshotReader: async () => ({
          revision: BATCH_SHA,
          files: [
            {
              path: "context/product/stories/gh-55-direct-mode-story.md",
              content:
                '---\nconcord_version: 1\nid: gh-55-direct-mode-story\ntype: story\ntitle: Edited\nstatus: approved\nowners:\n  - pm\ncapabilities:\n  - product\nrelationships: []\nexternal_source: github\nexternal_id: "#55"\n---\n## Description\n\nEdited\n\n## Acceptance criteria\n\n- Kept\n',
            },
          ],
        }),
        batchPublisher,
        providerFetchOptions: {
          assertSafeUrl: async (u) => new URL(u),
          sleep: async () => {},
          fetchImpl: async () =>
            new Response(JSON.stringify([ghIssue]), {
              status: 200,
              headers: { "content-type": "application/json" },
            }),
        },
      },
    );

    expect(batchPublisher).not.toHaveBeenCalled();
    const [reimpDone] = await database.db
      .select()
      .from(workspaceImports)
      .where(eq(workspaceImports.id, reimp!.id));
    expect(reimpDone?.status).toBe("succeeded");
    expect(reimpDone?.summary?.skippedExistingCount).toBe(1);
    expect(reimpDone?.summary?.importedStoryCount).toBe(0);
  });
});
