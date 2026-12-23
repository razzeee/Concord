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
import { claimHandle, hashPassword } from "@werkli/auth";
import { parseContextSnapshot } from "@werkli/context";
import { contextReindexJobSchema } from "@werkli/contracts";
import { processContextIndex } from "./service.js";
import {
  auditEvents,
  createDatabase,
  gitForgeConnections,
  indexedContextArtifacts,
  jobOutbox,
  migrateDatabase,
  personalGitAccounts,
  repositoryConnections,
  repositoryRevisions,
  users,
  workspaceImports,
  workspaceMemberships,
  workspaceProvisioning,
  workspaces,
} from "@werkli/database";
import {
  encryptRepositoryCredential,
  RepositoryImportError,
  RepositoryPublicationError,
  type GitForgePullRequestInput,
} from "@werkli/git";
import {
  processWorkspaceImport,
  failExhaustedWorkspaceImport,
  sweepExpiredImportCredentials,
  type WorkspaceImportWorkerDeps,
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

  beforeAll(async () => {
    await migrateDatabase(url!);
  });

  afterAll(async () => {
    await database.pool.end();
  });

  beforeEach(async () => {
    await database.db.execute(
      sql`truncate table workspace_imports, job_outbox, audit_events, repository_revisions, repository_connections, git_forge_connections, workspace_provisioning, workspace_memberships, workspaces, sessions, users restart identity cascade`,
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
    await claimHandle(database.db, adminId, "https://werkli.test", "importer");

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
      roles: ["admin"],
    });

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
  });

  test.each([
    "completed",
    "expired",
    "expired during cleanup",
    "rejected before push",
  ] as const)(
    "keeps Code follow-up writes with the live attempt after the runner has %s",
    async (result) => {
      const controller = new AbortController();
      const callOrder: string[] = [];
      const updateDefaultBranch = vi.fn(async () => {
        callOrder.push("updateDefaultBranch");
      });
      const deleteBranch = vi.fn(async (_fullName: string, branch: string) => {
        const [conn] = await database.db
          .select({ ref: repositoryConnections.ref })
          .from(repositoryConnections)
          .where(eq(repositoryConnections.id, appRepoId));
        expect(conn?.ref).toBe("master");
        callOrder.push(`deleteBranch:${branch}`);
        if (result === "expired during cleanup") controller.abort();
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
          signal: controller.signal,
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
            listRepositoryBranches: async () => [
              { name: "main", revision: SEED_SHA },
            ],
            listRepositoryTags: async () => [],
            updateRepositoryDefaultBranch: updateDefaultBranch,
            deleteRepositoryBranch: deleteBranch,
            deleteRepositoryTag: async () => {},
          }),
          repositoryImporter: async () => {
            if (result === "rejected before push") {
              controller.abort();
              throw new RepositoryImportError("empty_source_repository");
            }
            if (result === "expired") {
              await failExhaustedWorkspaceImport(
                database.db,
                { workspaceId, importId: imp!.id },
                imp!.id,
              );
            }
            return {
              defaultBranch: "master",
              revision: IMPORTED_SHA,
              sourceTimestamp: new Date().toISOString(),
              branches: ["master", "develop"],
              tags: ["v1.0.0"],
              branchCount: 2,
              tagCount: 1,
            };
          },
          snapshotReader: async () => ({ revision: SEED_SHA, files: [] }),
          batchPublisher: async () => ({
            branch: "main",
            revision: BATCH_SHA,
            filesWritten: 1,
          }),
        },
      );

      if (result === "expired") {
        expect(updateDefaultBranch).not.toHaveBeenCalled();
        expect(deleteBranch).not.toHaveBeenCalled();
        const [failed] = await database.db
          .select()
          .from(workspaceImports)
          .where(eq(workspaceImports.id, imp!.id));
        expect(failed).toMatchObject({
          status: "failed",
          errorCode: "publication_result_uncertain",
        });
        expect(await database.db.select().from(jobOutbox)).toEqual([]);
        return;
      }
      if (result === "rejected before push") {
        expect(updateDefaultBranch).not.toHaveBeenCalled();
        const [failed] = await database.db
          .select()
          .from(workspaceImports)
          .where(eq(workspaceImports.id, imp!.id));
        expect(failed).toMatchObject({
          status: "failed",
          errorCode: "empty_source_repository",
          summary: { pushStarted: false },
        });
        return;
      }

      expect(updateDefaultBranch).toHaveBeenCalledWith("concord/app", "master");
      expect(deleteBranch).toHaveBeenCalledWith("concord/app", "main");
      expect(callOrder).toEqual(["updateDefaultBranch", "deleteBranch:main"]);
      if (result === "expired during cleanup") {
        const [failed] = await database.db
          .select()
          .from(workspaceImports)
          .where(eq(workspaceImports.id, imp!.id));
        expect(failed).toMatchObject({
          status: "failed",
          errorCode: "publication_result_uncertain",
          summary: { pushStarted: true },
        });
        return;
      }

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
    },
  );

  test.each(["worker retry", "exhausted job"] as const)(
    "keeps an unsubmitted review retryable after %s",
    async (recovery) => {
      const [run] = await database.db
        .insert(workspaceImports)
        .values({
          workspaceId,
          kind: "stories",
          provider: "github",
          status: "running",
          stage: "publishing",
          summary: {
            reviewCreateStarted: false,
            reviewBranch: "concord/imports/before-post",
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
      const payload = { workspaceId, importId: run!.id };
      if (recovery === "worker retry") {
        await processWorkspaceImport(
          database.db,
          payload,
          directStoryDeps(vi.fn()),
        );
      } else {
        await failExhaustedWorkspaceImport(database.db, payload, run!.id);
      }
      const [failed] = await database.db
        .select()
        .from(workspaceImports)
        .where(eq(workspaceImports.id, run!.id));
      expect(failed).toMatchObject({
        status: "failed",
        errorCode: "review_not_submitted",
      });
      expect(failed?.summary?.reviewSource).toBeUndefined();
    },
  );

  test.each([
    "worker retry",
    "receipt recovery",
    "exhausted job",
    "lookup failed",
  ] as const)(
    "recovers a lost Story review from the pinned source through %s",
    async (recovery) => {
      await database.db
        .update(workspaces)
        .set({ contextPublicationMode: "forge_review" })
        .where(eq(workspaces.id, workspaceId));

      const originalReview = {
        id: 99,
        number: 7,
        url: "http://forgejo:3000/concord/context/pulls/7",
        state: "open" as const,
        head: { ref: "concord/imports/x", revision: BATCH_SHA },
        base: { ref: "main", revision: SEED_SHA },
        merged: false,
        mergeRevision: null,
      };
      let createdReview: typeof originalReview | null = null;
      const ensurePullRequest = vi.fn(
        async (input: GitForgePullRequestInput) => {
          if (recovery === "lookup failed")
            throw new Error("Forge was unavailable before submitting");
          await input.beforeCreate?.();
          createdReview = originalReview;
          throw new Error(
            "Forge accepted the proposal but its response was lost",
          );
        },
      );
      const findOperationPullRequest = vi.fn(async () => createdReview);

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

      const payload = { workspaceId, importId: imp!.id };
      const fetchImpl = vi.fn(
        async () =>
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
      );
      const deps: WorkspaceImportWorkerDeps = {
        encryptionKey,
        gitForgeProviderFactory: () => ({
          testConnection: async () => ({ id: 1, username: "concord" }),
          listRepositories: async () => [],
          ensureWorkspaceRepository: async () => {
            throw new Error("unused");
          },
          ensureRepositoryWebhook: async () => ({ id: 1 }),
          ensurePullRequest,
          findOperationPullRequest,
        }),
        repositoryImporter: async () => {
          throw new Error("unused");
        },
        snapshotReader: async () => ({ revision: SEED_SHA, files: [] }),
        batchPublisher,
        providerFetchOptions: {
          lookup: async () => [{ address: "93.184.216.34", family: 4 }],
          sleep: async () => {},
          fetchImpl,
        },
      };
      const initial = processWorkspaceImport(database.db, payload, {
        ...deps,
        canRetryTransient: recovery !== "receipt recovery",
      });
      if (recovery === "worker retry" || recovery === "exhausted job") {
        await expect(initial).rejects.toThrow("response was lost");
      } else {
        await initial;
      }

      expect(batchPublisher).toHaveBeenCalledWith(
        expect.objectContaining({ advanceSource: false }),
      );
      expect(ensurePullRequest).toHaveBeenCalledTimes(1);
      expect(ensurePullRequest).toHaveBeenCalledWith(
        expect.objectContaining({ matchOperationOnly: true }),
      );

      if (recovery === "worker retry") {
        await processWorkspaceImport(
          database.db,
          payload,
          {
            ...deps,
            canResumePublication: false,
          },
          imp!.id,
        );
      }
      if (recovery === "exhausted job")
        await failExhaustedWorkspaceImport(database.db, payload, imp!.id);
      const [interrupted] = await database.db
        .select()
        .from(workspaceImports)
        .where(eq(workspaceImports.id, imp!.id));
      expect(interrupted?.credentialEncrypted).toBeNull();
      if (recovery === "lookup failed") {
        expect(interrupted).toMatchObject({
          status: "failed",
          errorCode: "review_not_submitted",
        });
        expect(interrupted?.summary?.reviewSource).toBeUndefined();
        expect(createdReview).toBeNull();
        return;
      }
      let jobKey = imp!.id;
      if (recovery !== "worker retry") {
        expect(interrupted).toMatchObject({
          status: "failed",
          errorCode: "review_result_uncertain",
        });
        jobKey = crypto.randomUUID();
        await database.db
          .update(workspaceImports)
          .set({
            status: "running",
            stage: "publishing",
            finishedAt: null,
            summary: { ...interrupted?.summary, reviewRecoveryJobId: jobKey },
          })
          .where(eq(workspaceImports.id, imp!.id));
        await failExhaustedWorkspaceImport(database.db, payload, imp!.id);
      } else {
        expect(interrupted).toMatchObject({
          status: "running",
          stage: "publishing",
        });
      }

      await database.db
        .update(workspaces)
        .set({ contextPublicationMode: "direct" })
        .where(eq(workspaces.id, workspaceId));
      await database.db
        .update(repositoryConnections)
        .set({ ref: "new-default", fullName: "concord/replacement" })
        .where(eq(repositoryConnections.kind, "context"));
      await processWorkspaceImport(database.db, payload, deps, jobKey);
      await processWorkspaceImport(database.db, payload, deps, jobKey);

      expect(batchPublisher).toHaveBeenCalledTimes(1);
      expect(fetchImpl).toHaveBeenCalledTimes(1);
      expect(ensurePullRequest).toHaveBeenCalledTimes(1);
      expect(findOperationPullRequest).toHaveBeenCalledExactlyOnceWith({
        fullName: "concord/context",
        head: `werkli/imports/${imp!.id}`,
        base: "main",
        operationId: imp!.id,
      });
      const [done] = await database.db
        .select()
        .from(workspaceImports)
        .where(eq(workspaceImports.id, imp!.id));
      expect(done?.status).toBe("succeeded");
      expect(done?.credentialEncrypted).toBeNull();
      expect(done?.summary?.pullRequestNumber).toBe(7);
      expect(done?.summary?.importedStoryCount).toBe(1);
      expect(done?.summary?.contextArtifacts).toMatchObject([
        {
          externalId: "#10",
          workflow: {
            status: "open",
            unresolvedAssignees: [{ name: "alice" }],
          },
        },
      ]);
    },
  );

  test("sweeps expired Story import credentials", async () => {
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

  async function queueDirectStoryImport() {
    const [run] = await database.db
      .insert(workspaceImports)
      .values({
        workspaceId,
        kind: "stories",
        provider: "github",
        sourceConfig: { repository: "acme/app" },
        createdByUserId: adminId,
        credentialEncrypted: encryptRepositoryCredential(
          { token: "ghp_story_secret" },
          encryptionKey,
        ),
      })
      .returning();
    return { workspaceId, importId: run!.id };
  }

  function directStoryDeps(
    batchPublisher: WorkspaceImportWorkerDeps["batchPublisher"],
  ): WorkspaceImportWorkerDeps {
    const deps: WorkspaceImportWorkerDeps = {
      encryptionKey,
      gitForgeProviderFactory: () => {
        throw new Error("unused");
      },
      repositoryImporter: async () => {
        throw new Error("unused");
      },
      snapshotReader: async () => ({ revision: SEED_SHA, files: [] }),
      batchPublisher,
      providerFetchOptions: {
        lookup: async () => [{ address: "93.184.216.34", family: 4 }],
        fetchImpl: async () =>
          Response.json([
            {
              number: 10,
              title: "Add SSO login",
              state: "open",
              html_url: "https://github.com/acme/app/issues/10",
            },
          ]),
      },
    };
    return deps;
  }

  test("a cancellation recorded while mapping prevents the Story Git write", async () => {
    const batchPublisher = vi.fn();
    const payload = await queueDirectStoryImport();
    const deps = directStoryDeps(batchPublisher);
    await processWorkspaceImport(database.db, payload, {
      ...deps,
      snapshotReader: async (input) => {
        await database.db
          .update(workspaceImports)
          .set({ cancelRequestedAt: new Date(), credentialEncrypted: null })
          .where(eq(workspaceImports.id, payload.importId));
        return deps.snapshotReader(input);
      },
    });
    await processWorkspaceImport(database.db, payload, deps);

    expect(batchPublisher).not.toHaveBeenCalled();
    const [cancelled] = await database.db
      .select()
      .from(workspaceImports)
      .where(eq(workspaceImports.id, payload.importId));
    expect(cancelled).toMatchObject({
      status: "cancelled",
      stage: "cancelled",
      credentialEncrypted: null,
    });
  });

  test("reports a confirmed pre-write failure separately from an interrupted publication", async () => {
    const payload = await queueDirectStoryImport();
    await processWorkspaceImport(
      database.db,
      payload,
      directStoryDeps(async () => {
        throw new RepositoryPublicationError("publication_preparation_failed");
      }),
    );
    const [failed] = await database.db
      .select()
      .from(workspaceImports)
      .where(eq(workspaceImports.id, payload.importId));
    expect(failed).toMatchObject({
      status: "failed",
      errorCode: "publication_preparation_failed",
      credentialEncrypted: null,
    });
  });

  test("a timed-out worker cannot fail the retry during publication", async () => {
    const payload = await queueDirectStoryImport();
    let releaseStale!: () => void;
    let releasePublisher!: () => void;
    const staleReleased = new Promise<void>((resolve) => {
      releaseStale = resolve;
    });
    const publisherReleased = new Promise<void>((resolve) => {
      releasePublisher = resolve;
    });
    const staleReader = vi.fn(async () => {
      await staleReleased;
      throw new Error("Old attempt timed out");
    });
    const publisher = vi.fn(async () => {
      await publisherReleased;
      return { branch: "main", revision: BATCH_SHA, filesWritten: 1 };
    });
    const deps = directStoryDeps(publisher);
    const stale = processWorkspaceImport(database.db, payload, {
      ...deps,
      snapshotReader: staleReader,
    });
    await vi.waitFor(() => expect(staleReader).toHaveBeenCalledTimes(1));
    const retry = processWorkspaceImport(database.db, payload, deps);
    try {
      await vi.waitFor(() => expect(publisher).toHaveBeenCalledTimes(1));
      releaseStale();
      await stale;
      const [publishing] = await database.db
        .select()
        .from(workspaceImports)
        .where(eq(workspaceImports.id, payload.importId));
      expect(publishing).toMatchObject({
        status: "running",
        stage: "publishing",
        errorCode: null,
      });
    } finally {
      releaseStale();
      releasePublisher();
      await Promise.all([stale, retry]);
    }
    const [receipt] = await database.db
      .select()
      .from(workspaceImports)
      .where(eq(workspaceImports.id, payload.importId));
    expect(receipt).toMatchObject({ status: "succeeded", stage: "completed" });
  });

  test.each([
    "source replacement",
    "publication policy",
    "synchronization",
  ] as const)(
    "checks a concurrent %s before the Story Git write",
    async (change) => {
      const payload = await queueDirectStoryImport();
      const pendingUrl = "https://git.example/acme/replacement.git";
      const batchPublisher = vi.fn(async () => ({
        branch: "main",
        revision: BATCH_SHA,
        filesWritten: 1,
      }));
      await processWorkspaceImport(database.db, payload, {
        ...directStoryDeps(batchPublisher),
        snapshotReader: async () => {
          if (change === "publication policy") {
            await database.db
              .update(workspaces)
              .set({ contextPublicationMode: "forge_review" })
              .where(eq(workspaces.id, workspaceId));
          } else {
            await database.db
              .update(repositoryConnections)
              .set(
                change === "source replacement"
                  ? { pendingUrl, pendingSourceGeneration: 2, generation: 2 }
                  : { generation: 2 },
              )
              .where(eq(repositoryConnections.kind, "context"));
          }
          return { revision: SEED_SHA, files: [] };
        },
      });
      const [source] = await database.db
        .select()
        .from(repositoryConnections)
        .where(eq(repositoryConnections.kind, "context"));
      if (change === "source replacement") {
        expect(source).toMatchObject({
          pendingUrl,
          generation: 2,
          currentRevision: SEED_SHA,
        });
      }
      if (change !== "synchronization") {
        expect(batchPublisher).not.toHaveBeenCalled();
        const [run] = await database.db
          .select()
          .from(workspaceImports)
          .where(eq(workspaceImports.id, payload.importId));
        expect(run).toMatchObject({
          status: "failed",
          errorCode:
            change === "publication policy"
              ? "import_publication_changed"
              : "context_repository_changed",
        });
        return;
      }
      expect(batchPublisher).toHaveBeenCalledTimes(1);
      expect(source).toMatchObject({
        generation: 3,
        currentRevision: BATCH_SHA,
      });
      const [revision] = await database.db
        .select()
        .from(repositoryRevisions)
        .where(eq(repositoryRevisions.operationId, payload.importId));
      expect(revision).toMatchObject({
        revision: BATCH_SHA,
        sourceGeneration: 1,
      });
      expect(
        await database.db
          .select()
          .from(jobOutbox)
          .where(eq(jobOutbox.queue, "context-reindex")),
      ).toHaveLength(1);
    },
  );

  test("handles replaceExisting pruning, mid-push fail-closed recovery, and direct idempotent Story re-import", async () => {
    const deleteBranch = vi.fn(async () => {});
    const deleteTag = vi.fn(async () => {});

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
          listRepositoryBranches: async () => [
            { name: "main", revision: SEED_SHA },
          ],
          listRepositoryTags: async () => [],
        }),
        repositoryImporter: async () => {
          throw new RepositoryImportError("repository_import_failed");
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

    const batchPublisher = vi.fn<WorkspaceImportWorkerDeps["batchPublisher"]>(
      async () => ({
        branch: "main",
        revision: BATCH_SHA,
        filesWritten: 1,
      }),
    );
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

    const [dev] = await database.db
      .insert(users)
      .values({
        name: "Engineer",
        email: "dev@import.test",
        passwordHash: "unused",
      })
      .returning();
    await claimHandle(database.db, dev!.id, "https://werkli.test", "dev");
    const [former] = await database.db
      .insert(users)
      .values({
        name: "Former member",
        email: "former@import.test",
        passwordHash: "unused",
      })
      .returning();
    await claimHandle(database.db, former!.id, "https://werkli.test", "former");
    await database.db
      .insert(workspaceMemberships)
      .values({ workspaceId, userId: dev!.id, roles: ["viewer"] });
    await database.db.insert(personalGitAccounts).values([
      {
        workspaceId,
        userId: dev!.id,
        provider: "github",
        baseUrl: "https://github.com",
        accountId: 17,
        credentialEncrypted: "unused",
      },
      {
        workspaceId,
        userId: adminId,
        provider: "github",
        baseUrl: "https://elsewhere.test",
        accountId: 18,
        credentialEncrypted: "unused",
      },
      {
        workspaceId,
        userId: former!.id,
        provider: "github",
        baseUrl: "https://github.com",
        accountId: 19,
        credentialEncrypted: "unused",
      },
    ]);
    const ghIssue = {
      number: 55,
      title: "Direct mode story",
      body: "Body text",
      state: "open",
      html_url: "https://github.com/acme/app/issues/55",
      labels: [],
      assignees: [
        { id: 17, login: "alice" },
        { id: 18, login: "dev" },
        { id: 19, login: "former" },
      ],
      milestone: { title: "M1" },
      user: { login: "pm" },
    };

    await processWorkspaceImport(
      database.db,
      { workspaceId, importId: directStory!.id },
      {
        encryptionKey,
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
        }),
        repositoryImporter: async () => {
          throw new Error("unused");
        },
        snapshotReader: async () => ({ revision: SEED_SHA, files: [] }),
        batchPublisher,
        providerFetchOptions: {
          lookup: async () => [{ address: "93.184.216.34", family: 4 }],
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
    const publication = batchPublisher.mock.calls.at(-1)?.[0];
    const [story] = parseContextSnapshot(publication!.files, [
      "core",
      "product",
    ]).artifacts;
    expect(story?.owners).toEqual(["@importer@werkli.test"]);
    expect(story?.properties.delivery).toEqual({
      status: "not-started",
      assignees: ["@dev@werkli.test"],
    });
    const [receipt] = await database.db
      .select()
      .from(workspaceImports)
      .where(eq(workspaceImports.id, directStory!.id));
    expect(receipt?.summary?.contextArtifacts).toMatchObject([
      {
        externalId: "#55",
        workflow: {
          status: "open",
          milestone: "M1",
          unresolvedAssignees: [
            { id: 18, name: "dev" },
            { id: 19, name: "former" },
          ],
        },
      },
    ]);
    expect(receipt?.warnings).toMatchObject([
      { externalId: "#55", code: "unresolved_assignee" },
      { externalId: "#55", code: "unresolved_assignee" },
    ]);
    const outbox = await database.db.select().from(jobOutbox);
    expect(outbox.some((j) => j.queue === "context-reindex")).toBe(true);
    await processContextIndex(
      database.db,
      contextReindexJobSchema.parse(
        outbox.find((j) => j.queue === "context-reindex")?.payload,
      ),
      crypto.randomUUID(),
      async () => ({ revision: BATCH_SHA, files: publication!.files }),
      encryptionKey,
    );
    const [indexed] = await database.db.select().from(indexedContextArtifacts);
    expect(indexed).toMatchObject({
      owners: ["@importer@werkli.test"],
      properties: {
        external_id: "#55",
        delivery: { status: "not-started", assignees: ["@dev@werkli.test"] },
      },
    });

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
                '---\nwerkli_version: 1\nid: gh-55-direct-mode-story\ntype: story\ntitle: Edited\nstatus: approved\nowners:\n  - pm\ncapabilities:\n  - product\nrelationships: []\nexternal_source: github\nexternal_id: "#55"\n---\n## Description\n\nEdited\n\n## Acceptance criteria\n\n- Kept\n',
            },
          ],
        }),
        batchPublisher,
        providerFetchOptions: {
          lookup: async () => [{ address: "93.184.216.34", family: 4 }],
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
