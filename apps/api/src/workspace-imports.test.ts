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
  contextIndexRuns,
  createDatabase,
  gitForgeConnections,
  indexedContextArtifacts,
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
import {
  encryptRepositoryCredential,
  type GitForgePullRequestDetail,
} from "@concord/git";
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
  const getPullRequest =
    vi.fn<() => Promise<GitForgePullRequestDetail | null>>();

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
        listRepositories: async () => [
          {
            id: 91,
            fullName: "acme/app",
            cloneUrl: "https://github.com/acme/app.git",
            defaultBranch: "main",
            public: true,
            permissions: { push: false, admin: false },
          },
        ],
        ensureWorkspaceRepository: async () => {
          throw new Error("unused");
        },
        ensureRepositoryWebhook: async () => ({ id: 1 }),
        ensurePullRequest: async () => {
          throw new Error("unused");
        },
        getPullRequest,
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
    getPullRequest.mockReset();
    getPullRequest.mockResolvedValue(null);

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

  test("cancels a run that started while the request was in flight but refuses cancellation after publication starts", async () => {
    const [run] = await database.db
      .insert(workspaceImports)
      .values({ workspaceId, kind: "stories", provider: "github" })
      .returning();
    const cancel = () =>
      app.inject({
        method: "POST",
        url: `/api/workspaces/${workspaceId}/imports/${run!.id}/cancel`,
        headers: { cookie: poCookie },
      });

    for (const stage of ["validating", "publishing"] as const) {
      await database.db
        .update(workspaceImports)
        .set({ status: "queued", stage: "queued", cancelRequestedAt: null })
        .where(eq(workspaceImports.id, run!.id));
      let request!: Promise<Awaited<ReturnType<typeof cancel>>>;
      await database.db.transaction(async (tx) => {
        await tx
          .update(workspaceImports)
          .set({ status: "running", stage })
          .where(eq(workspaceImports.id, run!.id));
        request = Promise.resolve(cancel());
        await vi.waitFor(async () => {
          const waiting = await database.db.execute(sql`
            select pid from pg_stat_activity
            where wait_event_type = 'Lock' and query like '%"workspace_imports"%'
          `);
          expect(waiting.rows).toHaveLength(1);
        });
      });
      const response = await request;
      if (stage === "validating") {
        expect(response.statusCode).toBe(200);
        expect(response.json()).toMatchObject({
          stage,
          canCancel: false,
          cancelRequestedAt: expect.any(String),
        });
      } else {
        expect(response.statusCode).toBe(409);
        expect(response.json().error.code).toBe("import_publication_started");
        const [current] = await database.db
          .select()
          .from(workspaceImports)
          .where(eq(workspaceImports.id, run!.id));
        expect(current?.cancelRequestedAt).toBeNull();
      }
    }
  });

  test("replays review recovery by its import ID without duplicating jobs or returning the pinned forge details", async () => {
    const [run] = await database.db
      .insert(workspaceImports)
      .values({
        workspaceId,
        kind: "stories",
        provider: "github",
        status: "failed",
        stage: "failed",
        createdAt: new Date(0),
        errorCode: "review_result_uncertain",
        sourceConfig: {
          baseUrl: "https://api.github.com",
          repository: "acme/app",
        },
        summary: {
          publicationMode: "forge_review",
          commitSha: SEED_SHA,
          reviewSource: {
            connectionId: crypto.randomUUID(),
            forgeUrl: "https://forge.example",
            provider: "forgejo",
            fullName: "concord/context",
            ref: "main",
          },
        },
      })
      .returning();
    const url = `/api/workspaces/${workspaceId}/imports`;
    const history = await app.inject({ url, headers: { cookie: poCookie } });
    expect(history.json().imports[0]).toMatchObject({
      id: run!.id,
      canRecoverReview: true,
      canCancel: false,
    });
    expect(history.json().imports[0].summary).not.toHaveProperty(
      "reviewSource",
    );
    const replay = await app.inject({
      method: "POST",
      url: `${url}/stories`,
      headers: { cookie: poCookie },
      payload: {
        provider: "github",
        baseUrl: "https://github.com/",
        repository: "Acme/App",
        token: "unused-replay-token",
      },
    });
    expect(replay.statusCode).toBe(202);
    expect(replay.json()).toMatchObject({
      id: run!.id,
      canRecoverReview: true,
    });
    expect(await database.db.select().from(jobOutbox)).toEqual([]);
    expect(
      await database.db
        .select({
          id: workspaceImports.id,
          credentialEncrypted: workspaceImports.credentialEncrypted,
        })
        .from(workspaceImports),
    ).toEqual([{ id: run!.id, credentialEncrypted: null }]);
    await database.db.insert(workspaceImports).values(
      Array.from({ length: 51 }, () => ({
        workspaceId,
        kind: "stories" as const,
        provider: "github" as const,
        status: "failed" as const,
        stage: "failed" as const,
      })),
    );
    const olderHistory = await app.inject({
      url,
      headers: { cookie: poCookie },
    });
    expect(olderHistory.json().imports).toContainEqual(
      expect.objectContaining({ id: run!.id, canRecoverReview: true }),
    );
    const recover = (cookie: string) =>
      app.inject({
        method: "POST",
        url: `${url}/${run!.id}/recover-review`,
        headers: { cookie },
      });
    expect((await recover(viewerCookie)).statusCode).toBe(403);
    for (const result of await Promise.all([
      recover(poCookie),
      recover(poCookie),
    ])) {
      expect(result.statusCode).toBe(204);
    }
    const jobs = await database.db
      .select()
      .from(jobOutbox)
      .where(eq(jobOutbox.queue, "workspace-import"));
    expect(jobs.map((job) => job.payload)).toEqual([
      { workspaceId, importId: run!.id },
    ]);
    await database.db
      .update(workspaceImports)
      .set({
        status: "succeeded",
        stage: "completed",
        finishedAt: new Date(),
        summary: {
          ...run!.summary,
          pullRequestUrl: "https://forge.example/concord/context/pulls/4",
        },
      })
      .where(eq(workspaceImports.id, run!.id));
    const reloaded = await app.inject({ url, headers: { cookie: poCookie } });
    expect(reloaded.json().imports).toContainEqual(
      expect.objectContaining({
        id: run!.id,
        summary: expect.objectContaining({
          pullRequestUrl: "https://forge.example/concord/context/pulls/4",
        }),
      }),
    );
  });

  test("reloads a direct Story receipt with the status of its context revision and sees a successful retry", async () => {
    await seedReadyWorkspaceRepos();
    const [context] = await database.db
      .select()
      .from(repositoryConnections)
      .where(eq(repositoryConnections.kind, "context"));
    const [run] = await database.db
      .insert(workspaceImports)
      .values({
        workspaceId,
        kind: "stories",
        provider: "github",
        status: "succeeded",
        stage: "completed",
        summary: {
          publicationMode: "direct",
          commitSha: SEED_SHA,
          contextArtifacts: [
            {
              stableId: "imported",
              kind: "story",
              externalId: "#10",
              externalUrl: "https://github.com/acme/app/issues/10",
            },
          ],
        },
      })
      .returning();
    await database.db.insert(repositoryRevisions).values({
      connectionId: context!.id,
      operationId: run!.id,
      revision: SEED_SHA,
      url: context!.url!,
      ref: "main",
      sourceGeneration: 1,
      sourceTimestamp: new Date(),
      synchronizedAt: new Date(),
    });
    const receipt = async () => {
      const response = await app.inject({
        url: `/api/workspaces/${workspaceId}/imports`,
        headers: { cookie: poCookie },
      });
      expect(response.statusCode).toBe(200);
      return response.json().imports[0];
    };
    expect(await receipt()).toMatchObject({ contextIndexStatus: "pending" });
    const attempt = {
      workspaceId,
      connectionId: context!.id,
      revision: SEED_SHA,
    };
    await database.db.insert(contextIndexRuns).values([
      {
        ...attempt,
        jobId: "other-revision",
        revision: OTHER_SHA,
        status: "completed",
      },
      { ...attempt, jobId: "failed", status: "failed", attempts: 1 },
    ]);
    expect(await receipt()).toMatchObject({ contextIndexStatus: "failed" });
    const [recovered] = await database.db
      .insert(contextIndexRuns)
      .values({
        ...attempt,
        jobId: "recovered",
        status: "completed",
        current: true,
        attempts: 2,
      })
      .returning();
    const properties = {
      external_source: "github",
      external_id: "#10",
      external_url: "https://github.com/acme/app/issues/10",
    };
    await database.db.insert(indexedContextArtifacts).values({
      runId: recovered!.id,
      path: "context/product/stories/imported.md",
      stableId: "imported",
      type: "story",
      properties,
      authoritative: true,
      markdown: "# Imported",
      searchDocument: "Imported",
    });
    expect(await receipt()).toMatchObject({ contextIndexStatus: "completed" });
    await database.db
      .delete(indexedContextArtifacts)
      .where(eq(indexedContextArtifacts.runId, recovered!.id));
    expect(await receipt()).toMatchObject({
      contextIndexStatus: "unavailable",
      missingContextIds: ["imported"],
    });

    await database.db
      .update(repositoryConnections)
      .set({ currentRevision: OTHER_SHA })
      .where(eq(repositoryConnections.id, context!.id));
    await database.db
      .update(contextIndexRuns)
      .set({ current: false })
      .where(eq(contextIndexRuns.revision, SEED_SHA));
    const [later] = await database.db
      .update(contextIndexRuns)
      .set({ current: true })
      .where(eq(contextIndexRuns.revision, OTHER_SHA))
      .returning();
    expect(await receipt()).toMatchObject({
      contextIndexStatus: "unavailable",
    });
    await database.db.insert(indexedContextArtifacts).values({
      runId: later!.id,
      path: "context/product/stories/imported.md",
      stableId: "replacement",
      type: "story",
      authoritative: true,
      markdown: "# Imported",
      searchDocument: "Imported",
    });
    expect(await receipt()).toMatchObject({
      contextIndexStatus: "unavailable",
    });
    await database.db
      .update(indexedContextArtifacts)
      .set({
        path: "context/product/stories/renamed.md",
        stableId: "imported",
        properties,
      })
      .where(eq(indexedContextArtifacts.runId, later!.id));
    expect(await receipt()).toMatchObject({ contextIndexStatus: "completed" });
  });

  test.each(["pinned", "legacy"] as const)(
    "reuses a %s open Story review and allows a new import once it closes",
    async (receiptType) => {
      await seedReadyWorkspaceRepos();
      const [forge] = await database.db.select().from(gitForgeConnections);
      const [original] = await database.db
        .insert(workspaceImports)
        .values({
          workspaceId,
          kind: "stories",
          provider: "gitlab",
          status: "succeeded",
          stage: "completed",
          createdAt: new Date(0),
          updatedAt: new Date(0),
          finishedAt: new Date(0),
          sourceConfig: {
            baseUrl: "https://gitlab.example",
            project: "acme/app",
          },
          summary: {
            publicationMode: "forge_review",
            reviewBranch: "concord/imports/original",
            pullRequestUrl: "https://git.example/concord/context/pulls/4",
            pullRequestNumber: 4,
            ...(receiptType === "pinned"
              ? {
                  projectReferences: ["42", "acme/app"],
                  reviewSource: {
                    connectionId: forge!.id,
                    forgeUrl: forge!.baseUrl,
                    provider: forge!.provider,
                    fullName: "concord/context",
                    ref: "main",
                  },
                }
              : {}),
          },
        })
        .returning();
      await database.db.insert(workspaceImports).values(
        Array.from({ length: 51 }, () => ({
          workspaceId,
          kind: "stories" as const,
          provider: "gitlab" as const,
          status: "failed" as const,
          stage: "failed" as const,
        })),
      );
      const review: GitForgePullRequestDetail = {
        number: 4,
        title: "Original review",
        body: "Edited description",
        url: "https://git.example/concord/context/pulls/4",
        state: "open",
        headRef: "concord/imports/original",
        headSha: OTHER_SHA,
        baseRef: "main",
        baseSha: SEED_SHA,
        merged: false,
        mergeRevision: null,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      const replay = () =>
        app.inject({
          method: "POST",
          url: `/api/workspaces/${workspaceId}/imports/stories`,
          headers: { cookie: poCookie },
          payload: {
            provider: "gitlab",
            baseUrl: "https://gitlab.example/api/v4",
            project: receiptType === "pinned" ? "42" : "acme/app",
            token: "unused",
          },
        });
      getPullRequest.mockResolvedValueOnce(review);
      const open = await replay();
      expect(open.statusCode).toBe(202);
      expect(open.json()).toMatchObject({
        id: original!.id,
        status: "succeeded",
      });
      const reloaded = await app.inject({
        url: `/api/workspaces/${workspaceId}/imports`,
        headers: { cookie: poCookie },
      });
      expect(reloaded.json().imports).toContainEqual(
        expect.objectContaining({ id: original!.id }),
      );
      expect(await database.db.select().from(jobOutbox)).toEqual([]);
      expect(getPullRequest).toHaveBeenCalledWith("concord/context", 4);
      getPullRequest.mockResolvedValueOnce({
        ...review,
        state: "closed",
      });
      const closed = await replay();
      expect(closed.statusCode).toBe(202);
      expect(closed.json()).toMatchObject({ status: "queued" });
      expect(closed.json().id).not.toBe(original!.id);
      await database.db
        .update(workspaceImports)
        .set({ status: "failed", stage: "failed" })
        .where(eq(workspaceImports.id, closed.json().id));
      getPullRequest.mockResolvedValueOnce(review);
      const reopened = await replay();
      expect(reopened.statusCode).toBe(202);
      expect(reopened.json().id).toBe(original!.id);
    },
  );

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

  test("Story import access does not expose or allow changes to Code imports", async () => {
    const [code] = await database.db
      .insert(workspaceImports)
      .values({ workspaceId, kind: "code", provider: "git" })
      .returning();
    const url = `/api/workspaces/${workspaceId}/imports`;
    const headers = { cookie: poCookie };
    const history = await app.inject({ url, headers });
    expect(history.statusCode).toBe(200);
    expect(history.json().imports).toEqual([]);
    for (const action of ["cancel", "recover-review"]) {
      const result = await app.inject({
        method: "POST",
        url: `${url}/${code!.id}/${action}`,
        headers,
      });
      expect(result.statusCode).toBe(403);
      expect(result.json().error.code).toBe("role_forbidden");
    }
  });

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
    const denied = await app.inject({
      method: "POST",
      url: `/api/workspaces/${workspaceId}/imports/code`,
      headers: { cookie: adminCookie },
      payload: { sourceUrl: "https://github.com/acme/app.git", token: secret },
    });
    expect(denied.statusCode).toBe(404);
    await database.db.insert(gitForgeConnections).values({
      workspaceId,
      provider: "github",
      baseUrl: "https://github.com",
      apiTokenEncrypted: encryptRepositoryCredential(
        { token: "service" },
        encryptionKey,
      ),
      webhookSecretEncrypted: encryptRepositoryCredential(
        { token: "callback" },
        encryptionKey,
      ),
      accountId: 7,
      accountUsername: "service",
    });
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
