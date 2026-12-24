import {
  afterAll,
  beforeAll,
  beforeEach,
  onTestFinished,
  describe,
  expect,
  test,
  vi,
} from "vitest";
import { and, eq, isNull, sql } from "drizzle-orm";
import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { PgBoss } from "pg-boss";
import { withRepositoryVerification } from "@werkli/auth";
import {
  createHash,
  createHmac,
  generateKeyPairSync,
  verify,
} from "node:crypto";
import { federationHandles, remoteWorkspaceFollows } from "@werkli/database";
import {
  analysisSessionAttempts,
  analysisSessionEvents,
  analysisSessionFindings,
  analysisSessionSources,
  analysisSessions,
  applicationIndexRuns,
  auditEvents,
  contextDrafts,
  contextIndexRuns,
  contextReviews,
  createDatabase,
  gitForgeConnections,
  gitForgeWebhookDeliveries,
  indexedApplicationFiles,
  indexedApplicationSymbols,
  indexedContextArtifacts,
  indexedContextLinks,
  indexedContextRelationships,
  interactiveThreads,
  jobOutbox,
  migrateDatabase,
  organizations,
  organizationMemberships,
  workspaceOwners,
  repositoryConnections,
  repositoryAccessSources,
  personalGitAccounts,
  repositoryRevisions,
  sessionEvents,
  users,
  workspaceAgentProfiles,
  workspaceMemberships,
  workspaceAgentSkills,
  workspaceProvisioning,
  workspaces,
} from "@werkli/database";
import {
  createForgejoProvider,
  createRunnerRepositoryDraftPublisher,
  decryptRepositoryCredential,
  encryptRepositoryCredential,
  ForgejoError,
  GitForgeError,
  RepositoryPublicationError,
  type ApplicationRepositorySnapshotReader,
  type ForgejoProvider,
  type RepositoryDraftPublisher,
  type RepositoryResolver,
  type RepositorySnapshotReader,
  ApplicationSnapshotError,
} from "@werkli/git";
import {
  createDeterministicFakeAnalysisAdapter,
  type AgentSessionEvent,
} from "@werkli/agents";
import { recordCommandRequest, reviewCommand } from "@werkli/commands";
import { createDeterministicCommandAnalysisAdapter } from "@werkli/agents";
import {
  commandLimits,
  commandRequestSchema,
  commandSourcePreparationResultSchema,
  commandResultSchema,
} from "@werkli/contracts";
import { commandPolicyDecisions, commandRequests } from "@werkli/database";
import { createWorkerQueues } from "./queue-bootstrap.js";
import { processCommandContinuation } from "./service.js";
import {
  processCommandExecution,
  processCommandCancellation,
  processCommandSourceReconciliation,
} from "./commands.js";
import {
  commandSourceTargets,
  commandSourceDeliveries,
  commandExecutions,
} from "@werkli/database";
import { verifyCommandPreparationAuthority } from "@werkli/commands/execution";
import type {
  CommandExecutionRequest,
  WorkbenchExecutionRequest,
  CommandSourcePreparation,
} from "@werkli/contracts";
import {
  failCommandSources,
  retryCommandSourceDelivery,
  sweepCommandSourceReconciliation,
  selectCommandSourceCredentials,
  recordCommandSourceDelivery,
  finishCommandSourceDelivery,
} from "@werkli/commands/source-preparation";
import { readCommandReceipts } from "@werkli/commands/receipts";
import {
  prepareCommandExecution,
  requestCommandCancellation,
  reconcileStaleCommands,
  verifyExecutionAuthority,
} from "@werkli/commands/execution";
import { commandJobSchema } from "@werkli/contracts";
import { commandBodyDigest } from "@werkli/commands/protocol";
import {
  dispatchOutbox,
  recoverWorkbenchCommandJobs,
  checkDueContextBranches,
  retryDraftBranchCheck,
  processAnalysisSession,
  processApplicationIndex,
  processContextDraftPublication,
  processContextIndex,
  recordUnstartedContextIndexFailure,
  processContextReviewOpening,
  processForgejoWebhookDelivery,
  processRepositorySynchronization,
  processWorkspaceCreated,
  startWorker,
  type AnalysisSessionAdapter,
} from "./service.js";

const databaseUrl = process.env.TEST_DATABASE_URL;
const integration = databaseUrl ? describe : describe.skip;
const defaultAnalysisProvenance = {
  agent: "werkli-analysis-agent",
  adapter: "deterministic-fake",
  model: "deterministic-v1",
  provider: "werkli",
};
const unexpectedPreparation = {
  prepare: async () => {
    throw new Error("unexpected preparation");
  },
  failPreparation: async () => {
    throw new Error("unexpected preparation failure");
  },
};

function completedCommandResult(
  body: CommandExecutionRequest | WorkbenchExecutionRequest,
) {
  const artifact = (name: string) => ({
    bucket: "concord-results",
    key: `${body.objectPrefix}/${name}`,
    bytes: 0,
    mediaType: "application/octet-stream",
    checksum:
      "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
  });
  return commandResultSchema.parse({
    version: "command-result-v1",
    executionOperationId: body.executionOperationId,
    commandDigest: body.commandDigest,
    verificationDigest: commandBodyDigest(
      `command-verification-v1\n${body.policyDecisionId}\n${body.executionOperationId}\n${commandBodyDigest(JSON.stringify(body))}`,
    ),
    state: "completed",
    reason: "process_exited",
    exitCode: 0,
    signal: null,
    limits: commandLimits,
    runtime: {
      kind:
        body.version === "workbench-execution-v1"
          ? "qemu-kvm"
          : "rootless-podman",
      imageDigest: `sha256:${"a".repeat(64)}`,
    },
    stdout: {
      head: "",
      tail: "",
      omittedBytes: 0,
      artifact: artifact("stdout"),
    },
    stderr: {
      head: "",
      tail: "",
      omittedBytes: 0,
      artifact: artifact("stderr"),
    },
    diff: artifact("diff"),
    changedFiles: { complete: true, files: [] },
    cleanup: "completed",
    sourceCleanup: "completed",
    startedAt: "2026-09-06T00:00:00.000Z",
    completedAt: "2026-09-06T00:00:01.000Z",
  });
}

async function collect<T>(events: AsyncIterable<T>): Promise<T[]> {
  const result: T[] = [];
  for await (const event of events) result.push(event);
  return result;
}

integration("workspace worker durability", () => {
  const database = createDatabase(
    databaseUrl ?? "postgres://unused:unused@127.0.0.1:1/unused",
  );
  let workspaceId: string;
  let userId: string;
  const encryptionKey = Buffer.alloc(32, 9).toString("base64");

  test.each([false, true])(
    "execution and disk holds preserve pending work with fair dispatch %s",
    async (fair) => {
      const boss = new PgBoss(databaseUrl!);
      await boss.start();
      try {
        await createWorkerQueues(boss);
        const queues = [
          "analysis-session",
          "analysis-command-resume",
          "command-execute",
          "repository-synchronize",
          "context-draft-publish",
        ];
        await database.db
          .insert(jobOutbox)
          .values(queues.map((queue) => ({ queue, payload: { workspaceId } })));
        vi.stubEnv("WERKLI_EXECUTION_MODE", "off");
        vi.stubEnv("WERKLI_ARTIFACT_DIR", join(tmpdir(), crypto.randomUUID()));
        vi.stubEnv("WERKLI_STORAGE_RESERVE_BYTES", "1");
        const dispatch = () => dispatchOutbox(database.db, boss, true, fair);
        await dispatch();
        expect(await boss.fetch("context-draft-publish")).toHaveLength(1);
        expect(await boss.fetch("repository-synchronize")).toHaveLength(0);
        vi.stubEnv("WERKLI_STORAGE_RESERVE_BYTES", undefined);
        await dispatch();
        expect(await boss.fetch("repository-synchronize")).toHaveLength(1);
        for (const queue of queues.slice(0, 3))
          expect(await boss.fetch(queue)).toHaveLength(0);
        const held = await database.db
          .select()
          .from(jobOutbox)
          .where(isNull(jobOutbox.dispatchedAt));
        expect(held.map((item) => item.queue).sort()).toEqual(
          queues.slice(0, 3).sort(),
        );
      } finally {
        vi.unstubAllEnvs();
        await boss.stop();
      }
    },
  );

  test("shares expensive work by owner across dispatchers and resumes queued work", async () => {
    const boss = new PgBoss(databaseUrl!);
    await boss.start();
    try {
      await boss.createQueue("analysis-session");
      const [other, last] = await database.db
        .insert(users)
        .values(
          ["other", "last"].map((name) => ({
            email: `${name}@example.com`,
            name,
            passwordHash: "unused",
          })),
        )
        .returning();
      const [second, third, fourth] = await database.db
        .insert(workspaces)
        .values(
          ["second", "third", "fourth"].map((slug) => ({
            name: slug,
            slug,
            capabilities: ["core" as const],
          })),
        )
        .returning();
      await database.db.insert(workspaceOwners).values([
        { workspaceId, userId },
        { workspaceId: second!.id, userId },
        { workspaceId: third!.id, userId: other!.id },
        { workspaceId: fourth!.id, userId: last!.id },
      ]);
      await database.db.insert(jobOutbox).values(
        [workspaceId, second!.id, third!.id, fourth!.id].map((id, i) => ({
          queue: "analysis-session",
          payload: { workspaceId: id },
          createdAt: new Date(1000 * i),
        })),
      );
      const dispatch = () => dispatchOutbox(database.db, boss, true, true);
      await Promise.all([dispatch(), dispatch()]);
      const queued = async () =>
        (await boss.findJobs<{ workspaceId: string }>("analysis-session"))
          .filter((job) => job.state === "created")
          .map((job) => job.data.workspaceId)
          .sort();
      expect(await queued()).toEqual([workspaceId, third!.id].sort());
      const jobs = await boss.fetch("analysis-session", { batchSize: 2 });
      await boss.complete("analysis-session", jobs[0]!.id);
      await dispatch();
      expect(await queued()).toEqual([fourth!.id]);
      await boss.complete("analysis-session", jobs[1]!.id);
      await dispatch();
      expect(await queued()).toEqual([second!.id, fourth!.id].sort());
    } finally {
      await boss.stop();
    }
  });

  test("an exhausted owner allowance leaves publication, recovery, synchronization and the configured Runner available", async () => {
    const boss = new PgBoss(databaseUrl!);
    await boss.start();
    const recoveryId = crypto.randomUUID();
    try {
      const queues = [
        "context-draft-publish",
        "repository-synchronize",
        "command-execute",
      ];
      await createWorkerQueues(boss);
      await database.db.insert(workspaceOwners).values({ workspaceId, userId });
      await boss.send("analysis-session", { workspaceId });
      const [active] = await boss.fetch("analysis-session");
      expect(active).toBeDefined();
      await database.db.insert(jobOutbox).values([
        ...Array.from({ length: 25 }, () => ({
          queue: "analysis-session",
          payload: { workspaceId },
          createdAt: new Date(0),
        })),
        ...queues.map((queue) => ({ queue, payload: { workspaceId } })),
        {
          id: recoveryId,
          queue: "workspace-import",
          payload: { workspaceId, importId: crypto.randomUUID() },
        },
      ]);
      await dispatchOutbox(database.db, boss, true, true);
      for (const queue of queues)
        expect(await boss.fetch(queue)).toHaveLength(1);
      expect(await boss.fetch("workspace-import")).toMatchObject([
        { id: recoveryId },
      ]);
      expect(
        await boss.fetch("analysis-session", { batchSize: 25 }),
      ).toHaveLength(0);
      await dispatchOutbox(database.db, boss, true);
      expect(
        await boss.fetch("analysis-session", { batchSize: 25 }),
      ).toHaveLength(20);
    } finally {
      await boss.deleteJob("workspace-import", recoveryId);
      await boss.stop();
    }
  });

  test("reuses the same queue job when Story import outbox dispatch is replayed", async () => {
    const boss = new PgBoss(databaseUrl!);
    await boss.start();
    const importId = crypto.randomUUID();
    try {
      await boss.createQueue("workspace-import");
      await database.db.insert(jobOutbox).values({
        id: importId,
        queue: "workspace-import",
        payload: { workspaceId, importId },
      });
      await dispatchOutbox(database.db, boss);
      await database.db
        .update(jobOutbox)
        .set({ dispatchedAt: null })
        .where(eq(jobOutbox.id, importId));
      await dispatchOutbox(database.db, boss);
      const jobs = await boss.findJobs("workspace-import", { key: importId });
      expect(jobs.map((job) => job.id)).toEqual([importId]);
    } finally {
      await boss.deleteJob("workspace-import", importId);
      await boss.stop();
    }
  });

  beforeAll(() => migrateDatabase(databaseUrl!));
  beforeEach(async () => {
    try {
      await database.db.execute(
        sql`delete from pgboss.job where name in ('workspace-created', 'repository-synchronize', 'context-draft-publish', 'context-review-open', 'context-reindex', 'application-reindex', 'git-forge-webhook', 'analysis-session', 'command-review-expire', 'analysis-command-resume', 'command-execute', 'command-cancel', 'command-source-reconcile')`,
      );
    } catch (error) {
      if (!(
        error instanceof Error &&
        "cause" in error &&
        (error.cause as { code?: string } | undefined)?.code === "42P01"
      ))
        throw error;
    }
    await database.db.execute(
      sql`truncate table analysis_session_findings, analysis_session_events, analysis_session_attempts, analysis_session_sources, analysis_sessions, indexed_application_symbols, indexed_application_files, application_index_runs, indexed_context_relationships, indexed_context_links, indexed_context_artifacts, context_index_runs, context_reviews, context_drafts, repository_revisions, git_forge_webhook_deliveries, repository_connections, workspace_provisioning, git_forge_connections, job_outbox, session_events, audit_events, workspace_memberships, workspaces, sessions, users restart identity cascade`,
    );
    const [user] = await database.db
      .insert(users)
      .values({
        email: "worker@example.com",
        name: "Worker",
        passwordHash: "unused",
      })
      .returning();
    const [workspace] = await database.db
      .insert(workspaces)
      .values({ name: "Worker", slug: "worker", capabilities: ["core"] })
      .returning();
    await database.db.insert(workspaceMemberships).values({
      workspaceId: workspace!.id,
      userId: user!.id,
      roles: ["admin"],
    });
    workspaceId = workspace!.id;
    userId = user!.id;
  });
  afterAll(() => database.pool.end());

  async function createQueuedAnalysis(
    options: { contextUnavailable?: boolean } = {},
    actor = { workspaceId, userId },
  ) {
    const { workspaceId, userId } = actor;
    const contextRevision = "d".repeat(40);
    const codeRevision = "e".repeat(40);
    const [contextConnection] = await database.db
      .insert(repositoryConnections)
      .values({
        workspaceId,
        kind: "context",
        url: "https://git.example/context.git",
        ref: "main",
        status: "current",
        currentRevision: contextRevision,
      })
      .returning();
    const [codeConnection] = await database.db
      .insert(repositoryConnections)
      .values({
        workspaceId,
        kind: "primary_application",
        url: "https://git.example/app.git",
        ref: "main",
        status: "current",
        currentRevision: codeRevision,
      })
      .returning();
    const [contextRun] = await database.db
      .insert(contextIndexRuns)
      .values({
        workspaceId,
        connectionId: contextConnection!.id,
        revision: contextRevision,
        jobId: "context-index",
        status: "completed",
        attempts: 1,
        completedAt: new Date(),
      })
      .returning();
    await database.db.insert(repositoryRevisions).values({
      connectionId: contextConnection!.id,
      operationId: crypto.randomUUID(),
      sourceGeneration: 1,
      revision: contextRevision,
      url: contextConnection!.url!,
      ref: "main",
      sourceTimestamp: new Date(),
    });
    const [codeRun] = await database.db
      .insert(applicationIndexRuns)
      .values({
        workspaceId,
        connectionId: codeConnection!.id,
        revision: codeRevision,
        sourceUrl: codeConnection!.url!,
        sourceRef: codeConnection!.ref!,
        jobId: "code-index",
        status: "completed",
        attempts: 1,
        coverage: {
          totalFileCount: 1,
          indexedFileCount: 1,
          excludedFileCount: 0,
          exclusionCounts: {
            binary: 0,
            oversized: 0,
            generated: 0,
            ignored: 0,
            policyDenied: 0,
            symlink: 0,
          },
        },
        completedAt: new Date(),
      })
      .returning();
    await database.db.insert(indexedApplicationFiles).values({
      runId: codeRun!.id,
      path: "src/worker.ts",
      language: "TypeScript",
      content: "export const worker = true;",
      byteCount: 27,
      checksum: "f".repeat(64),
      searchDocument: "worker",
    });
    const [session] = await database.db
      .insert(analysisSessions)
      .values({
        workspaceId,
        requestedByUserId: userId,
        operationId: crypto.randomUUID(),
        origin: { kind: "task", taskId: "issue-13" },
        instruction: "Process the analysis",
        capabilities: ["core"],
        attemptCount: 1,
        executionProvenance: defaultAnalysisProvenance,
      })
      .returning();
    await database.db.insert(analysisSessionSources).values([
      options.contextUnavailable
        ? {
            workspaceId,
            analysisSessionId: session!.id,
            kind: "context" as const,
            availability: "unavailable" as const,
            connectionId: contextConnection!.id,
            sourceGeneration: 1,
            revision: contextRevision,
            unavailableReason: "optional product context unavailable",
          }
        : {
            workspaceId,
            analysisSessionId: session!.id,
            kind: "context" as const,
            availability: "available" as const,
            connectionId: contextConnection!.id,
            sourceGeneration: 1,
            revision: contextRevision,
            contextIndexRunId: contextRun!.id,
          },
      {
        workspaceId,
        analysisSessionId: session!.id,
        kind: "code",
        availability: "available",
        connectionId: codeConnection!.id,
        sourceGeneration: 1,
        revision: codeRevision,
        applicationIndexRunId: codeRun!.id,
      },
    ]);
    const operationId = crypto.randomUUID();
    const [attempt] = await database.db
      .insert(analysisSessionAttempts)
      .values({
        workspaceId,
        analysisSessionId: session!.id,
        attemptNumber: 1,
        operationId,
      })
      .returning();
    const job = {
      workspaceId,
      analysisSessionId: session!.id,
      attemptId: attempt!.id,
      attemptNumber: 1,
      operationId,
      requestedByUserId: userId,
      action: "engineering.use" as const,
    };
    return {
      session: session!,
      attempt: attempt!,
      job,
      contextRevision,
      codeRevision,
      contextRun: contextRun!,
    };
  }

  async function createApprovedSourceCommand() {
    const fixture = await createQueuedAnalysis();
    await processAnalysisSession(
      database.db,
      fixture.job,
      "source-command",
      createDeterministicCommandAnalysisAdapter(),
    );
    const [command] = await database.db.select().from(commandRequests);
    const [reviewer] = await database.db
      .insert(users)
      .values({
        name: "Reviewer",
        email: "preparation-review@example.test",
        passwordHash: "unused",
      })
      .returning();
    await database.db
      .insert(workspaceMemberships)
      .values({ workspaceId, userId: reviewer!.id, roles: ["engineer"] });
    await reviewCommand(database.db, {
      workspaceId,
      analysisSessionId: fixture.session.id,
      commandId: command!.id,
      reviewerUserId: reviewer!.id,
      outcome: "approved",
      requestId: "approve",
    });
    const [outbox] = await database.db
      .select()
      .from(jobOutbox)
      .where(eq(jobOutbox.queue, "command-execute"));
    return { ...fixture, commandJob: commandJobSchema.parse(outbox!.payload) };
  }

  test("a remote workspace receives the same signed Follow after a lost response and a signed Undo", async () => {
    const secret = Buffer.alloc(32, 7);
    const origin = "https://social.example.test";
    const actor = "https://peer.example/groups/roads";
    const inbox = `${actor}/inbox`;
    const personalActorId = crypto.randomUUID();
    const identifier = `person-${personalActorId}`;
    const person = `${origin}/api/federation/actors/${identifier}`;
    const { privateKey, publicKey } = generateKeyPairSync("rsa", {
      modulusLength: 2048,
      privateKeyEncoding: {
        type: "pkcs8",
        format: "pem",
        cipher: "aes-256-cbc",
        passphrase: createHmac("sha256", secret)
          .update(`federation:${identifier}`)
          .digest(),
      },
      publicKeyEncoding: { type: "spki", format: "pem" },
    });
    const { db } = database;
    await db.insert(federationHandles).values({
      userId,
      origin,
      handle: "ada",
      enabled: true,
      personalActorId,
      signingKeyEncrypted: privateKey,
    });
    const [row] = await db
      .insert(remoteWorkspaceFollows)
      .values({
        userId,
        actor,
        inbox,
        handle: "@roads@peer.example",
        name: "Roads",
      })
      .returning();
    const blockLockAvailable: unknown[] = [];
    const fetchPeer = vi
      .spyOn(globalThis, "fetch")
      .mockRejectedValueOnce(new Error("lost response"))
      .mockImplementation(async () => {
        const { rows } = await db.execute(
          sql`select pg_try_advisory_xact_lock(hashtext('federation_blocks')) as acquired`,
        );
        blockLockAvailable.push(rows[0]?.acquired);
        return new Response(null, { status: 202 });
      });
    onTestFinished(() => {
      fetchPeer.mockRestore();
    });
    const start = () =>
      startWorker(databaseUrl!, 0, {
        resolver: vi.fn(),
        encryptionKey: secret.toString("base64"),
        federationOrigin: origin,
        federationLookup: async () => [{ address: "93.184.216.34", family: 4 }],
      });
    const delivery = async () =>
      (await db.select().from(remoteWorkspaceFollows))[0]!.delivery;
    const stop = await start();
    try {
      await expect.poll(delivery, { timeout: 5000 }).toBe("failed");
    } finally {
      await stop();
    }
    await db
      .update(remoteWorkspaceFollows)
      .set({ delivery: "queued", availableAt: new Date() });
    const restart = await start();
    try {
      await expect.poll(delivery, { timeout: 5000 }).toBe("sent");
      await db.update(remoteWorkspaceFollows).set({
        delivery: "queued",
        status: "unfollowed",
        availableAt: new Date(),
      });
      await expect.poll(delivery, { timeout: 5000 }).toBe("sent");
    } finally {
      await restart();
    }
    expect(blockLockAvailable).toEqual([false, false]);
    const activities = fetchPeer.mock.calls.map(([url, init]) => {
      expect(url).toBe(inbox);
      expect(init).toMatchObject({ redirect: "error", method: "POST" });
      const headers = new Headers(init!.headers);
      const signature = headers.get("signature")!;
      expect(signature).toContain(`keyId="${person}#main-key"`);
      expect(headers.get("digest")).toBe(
        `SHA-256=${createHash("sha256").update(String(init!.body)).digest("base64")}`,
      );
      const signed = /headers="([^"]+)"/.exec(signature)![1]!.split(" ");
      expect(signed).toEqual(
        expect.arrayContaining(["(request-target)", "digest", "date", "host"]),
      );
      const message = signed
        .map(
          (name) =>
            `${name}: ${name === "(request-target)" ? "post /groups/roads/inbox" : headers.get(name)}`,
        )
        .join("\n");
      expect(
        verify(
          "sha256",
          Buffer.from(message),
          publicKey,
          Buffer.from(/signature="([^"]+)"/.exec(signature)![1]!, "base64"),
        ),
      ).toBe(true);
      return JSON.parse(String(init!.body));
    });
    expect(activities).toHaveLength(3);
    expect(activities[0]).toMatchObject({
      id: `${person}/follows/${row!.id}`,
      type: "Follow",
      actor: person,
      object: actor,
    });
    expect(activities[1]).toEqual(activities[0]);
    expect(activities[2]).toMatchObject({
      type: "Undo",
      object: activities[0],
      actor: person,
    });
  }, 20000);

  test("analysis completes from exact pinned evidence with ordered provenance", async () => {
    const contextRevision = "a".repeat(40);
    const codeRevision = "b".repeat(40);
    const [contextConnection] = await database.db
      .insert(repositoryConnections)
      .values({
        workspaceId,
        kind: "context",
        url: "https://git.example/context.git",
        ref: "main",
        status: "current",
        currentRevision: contextRevision,
      })
      .returning();
    const [codeConnection] = await database.db
      .insert(repositoryConnections)
      .values({
        workspaceId,
        kind: "primary_application",
        url: "https://git.example/app.git",
        ref: "main",
        status: "current",
        currentRevision: codeRevision,
      })
      .returning();
    const [contextRun] = await database.db
      .insert(contextIndexRuns)
      .values({
        workspaceId,
        connectionId: contextConnection!.id,
        revision: contextRevision,
        jobId: "context-index",
        status: "completed",
        attempts: 1,
        artifactCount: 1,
        completedAt: new Date(),
      })
      .returning();
    const [codeRun] = await database.db
      .insert(applicationIndexRuns)
      .values({
        workspaceId,
        connectionId: codeConnection!.id,
        revision: codeRevision,
        sourceUrl: codeConnection!.url!,
        sourceRef: codeConnection!.ref!,
        jobId: "code-index",
        status: "completed",
        attempts: 1,
        fileCount: 1,
        symbolCount: 1,
        coverage: {
          totalFileCount: 1,
          indexedFileCount: 1,
          excludedFileCount: 0,
          exclusionCounts: {
            binary: 0,
            oversized: 0,
            generated: 0,
            ignored: 0,
            policyDenied: 0,
            symlink: 0,
          },
        },
        completedAt: new Date(),
      })
      .returning();
    const [requirement] = await database.db
      .insert(indexedContextArtifacts)
      .values({
        runId: contextRun!.id,
        path: "context/product/requirements/session.md",
        stableId: "session-requirement",
        type: "requirement",
        title: "Session processing",
        status: "approved",
        markdown: "Process pinned analysis sessions.",
        authoritative: true,
        searchDocument: "Session processing",
      })
      .returning();
    await database.db.insert(indexedContextRelationships).values({
      runId: contextRun!.id,
      sourceArtifactId: requirement!.id,
      key: "implements:worker",
      type: "implements",
      target: "worker-session",
      targetPath: "context/engineering/worker.md",
    });
    const [file] = await database.db
      .insert(indexedApplicationFiles)
      .values({
        runId: codeRun!.id,
        path: "src/session.ts",
        language: "TypeScript",
        content: "export function processSession() {}",
        byteCount: 35,
        checksum: "c".repeat(64),
        searchDocument: "processSession",
      })
      .returning();
    await database.db.insert(indexedApplicationSymbols).values({
      runId: codeRun!.id,
      fileId: file!.id,
      name: "processSession",
      kind: "function",
      startLine: 1,
      startColumn: 1,
      endLine: 1,
      endColumn: 35,
      searchDocument: "processSession function",
    });
    const [session] = await database.db
      .insert(analysisSessions)
      .values({
        workspaceId,
        requestedByUserId: userId,
        operationId: crypto.randomUUID(),
        origin: { kind: "task", taskId: "issue-13" },
        instruction: "Review worker processing",
        capabilities: ["core"],
        attemptCount: 1,
        executionProvenance: defaultAnalysisProvenance,
      })
      .returning();
    await database.db.insert(analysisSessionSources).values([
      {
        workspaceId,
        analysisSessionId: session!.id,
        kind: "context",
        availability: "available",
        connectionId: contextConnection!.id,
        sourceGeneration: 1,
        revision: contextRevision,
        contextIndexRunId: contextRun!.id,
      },
      {
        workspaceId,
        analysisSessionId: session!.id,
        kind: "code",
        availability: "available",
        connectionId: codeConnection!.id,
        sourceGeneration: 1,
        revision: codeRevision,
        applicationIndexRunId: codeRun!.id,
      },
    ]);
    const operationId = crypto.randomUUID();
    const [attempt] = await database.db
      .insert(analysisSessionAttempts)
      .values({
        workspaceId,
        analysisSessionId: session!.id,
        attemptNumber: 1,
        operationId,
      })
      .returning();

    const executionProvenance = {
      agent: "review-agent",
      adapter: "test-adapter",
      model: "review-v2",
      provider: "test-provider",
    };
    await processAnalysisSession(
      database.db,
      {
        workspaceId,
        analysisSessionId: session!.id,
        attemptId: attempt!.id,
        attemptNumber: 1,
        operationId,
        requestedByUserId: userId,
        action: "engineering.use",
      },
      "analysis-job",
      createDeterministicFakeAnalysisAdapter({ executionProvenance }),
    );

    expect(await database.db.select().from(analysisSessions)).toMatchObject([
      {
        status: "completed",
        startedAt: expect.any(Date),
        completedAt: expect.any(Date),
        errorCode: null,
        executionProvenance,
      },
    ]);
    expect(
      await database.db.select().from(analysisSessionAttempts),
    ).toMatchObject([
      {
        status: "completed",
        jobId: "analysis-job",
        startedAt: expect.any(Date),
        completedAt: expect.any(Date),
      },
    ]);
    const events = await database.db
      .select()
      .from(analysisSessionEvents)
      .orderBy(analysisSessionEvents.sequence);
    expect(events.map(({ sequence, type }) => [sequence, type])).toEqual([
      [1, "lifecycle"],
      [2, "progress"],
      [3, "progress"],
      [4, "conversation"],
      [5, "finding"],
      [6, "progress"],
      [7, "lifecycle"],
    ]);
    expect(events[4]?.payload).toMatchObject({
      type: "finding",
      finding: {
        id: expect.stringMatching(/^[0-9a-f-]{36}$/),
        evidenceReferences: [
          {
            source: "context",
            revision: contextRevision,
            reference: "context/product/requirements/session.md",
          },
          {
            source: "code",
            revision: codeRevision,
            reference: "src/session.ts:1:1-1:35",
          },
        ],
        relationships: [
          {
            type: "implements",
            source: "session-requirement",
            target: "worker-session",
            provenance: "human_confirmed",
          },
        ],
      },
    });
    expect(
      await database.db.select().from(analysisSessionFindings),
    ).toMatchObject([
      {
        ordinal: 1,
        evidenceCoverage: { level: "complete", evidenceCount: 2 },
        executionProvenance,
      },
    ]);
    expect(
      await database.db.select().from(analysisSessionSources),
    ).toHaveLength(2);
    expect(
      await database.db
        .select()
        .from(auditEvents)
        .where(eq(auditEvents.action, "analysis_session.completed")),
    ).toMatchObject([
      {
        actorId: userId,
        requestId: "analysis-job",
        outcome: "succeeded",
        metadata: { attemptNumber: 1, operationId },
      },
    ]);
  });

  test("analysis completes with partial evidence when optional context is unavailable", async () => {
    const fixture = await createQueuedAnalysis({ contextUnavailable: true });

    await processAnalysisSession(database.db, fixture.job, "partial-analysis");

    const [finding] = await database.db.select().from(analysisSessionFindings);
    expect(finding).toMatchObject({
      evidenceReferences: [
        {
          source: "code",
          revision: fixture.codeRevision,
          reference: "src/worker.ts",
        },
      ],
      evidenceCoverage: {
        level: "partial",
        availableSources: ["code"],
        unavailableSources: [
          { source: "context", reason: "optional product context unavailable" },
        ],
        evidenceCount: 1,
      },
      uncertainty: "medium",
    });
    expect(await database.db.select().from(analysisSessions)).toMatchObject([
      { status: "completed" },
    ]);
  });

  test("a core-only analysis cannot receive product-only context evidence or its relationships", async () => {
    const fixture = await createQueuedAnalysis();
    const [productArtifact] = await database.db
      .insert(indexedContextArtifacts)
      .values({
        runId: fixture.contextRun.id,
        path: "context/product/features/secret.md",
        stableId: "product-secret",
        type: "feature",
        title: "Product secret",
        status: "approved",
        capabilities: ["product"],
        markdown: "Product-only evidence",
        authoritative: true,
        searchDocument: "Product secret",
      })
      .returning();
    await database.db.insert(indexedContextRelationships).values({
      runId: fixture.contextRun.id,
      sourceArtifactId: productArtifact!.id,
      key: "depends-on:hidden",
      type: "depends-on",
      target: "hidden-target",
      targetPath: "context/product/requirements/hidden.md",
    });
    let receivedInput:
      | Parameters<
          ReturnType<typeof createDeterministicFakeAnalysisAdapter>["analyze"]
        >[0]
      | undefined;
    const adapter = {
      executionProvenance: defaultAnalysisProvenance,
      analyze: async function* (input: NonNullable<typeof receivedInput>) {
        receivedInput = input;
        yield {
          sequence: 1,
          type: "progress",
          state: "completed",
          message: "Complete",
        } as const;
      },
    };

    await processAnalysisSession(
      database.db,
      fixture.job,
      "capability-filtered-analysis",
      adapter,
    );

    expect(receivedInput?.capabilities).toEqual(["core"]);
    expect(receivedInput?.sources.context).toMatchObject({
      availability: "available",
      evidence: [],
    });
  });

  test("analysis bounds evidence from large pinned indexes before invoking the adapter", async () => {
    const fixture = await createQueuedAnalysis();
    await database.db.insert(indexedContextArtifacts).values(
      Array.from({ length: 600 }, (_, index) => ({
        runId: fixture.contextRun.id,
        path: `context/engineering/evidence-${String(index).padStart(3, "0")}.md`,
        stableId: `evidence-${index}`,
        type: "feature" as const,
        title: `Evidence ${index}`,
        status: "active" as const,
        markdown: `Evidence ${index}`,
        authoritative: true,
        searchDocument: `Evidence ${index}`,
      })),
    );
    const [codeRun] = await database.db
      .select()
      .from(applicationIndexRuns)
      .where(eq(applicationIndexRuns.workspaceId, workspaceId));
    await database.db.insert(indexedApplicationFiles).values(
      Array.from({ length: 600 }, (_, index) => ({
        runId: codeRun!.id,
        path: `src/evidence-${String(index).padStart(3, "0")}.ts`,
        language: "TypeScript",
        content: `export const evidence${index} = true;`,
        byteCount: 33,
        checksum: index.toString(16).padStart(64, "0"),
        searchDocument: `evidence${index}`,
      })),
    );
    let receivedInput:
      | Parameters<
          ReturnType<typeof createDeterministicFakeAnalysisAdapter>["analyze"]
        >[0]
      | undefined;
    const adapter = {
      executionProvenance: defaultAnalysisProvenance,
      analyze: async function* (input: NonNullable<typeof receivedInput>) {
        receivedInput = input;
        yield {
          sequence: 1,
          type: "progress",
          state: "completed",
          message: "Complete",
        } as const;
      },
    };

    await processAnalysisSession(
      database.db,
      fixture.job,
      "bounded-analysis",
      adapter,
    );

    expect(receivedInput?.sources.context).toMatchObject({
      availability: "available",
      evidence: expect.any(Array),
    });
    expect(receivedInput?.sources.code).toMatchObject({
      availability: "available",
      evidence: expect.any(Array),
    });
    expect(
      receivedInput?.sources.context.availability === "available"
        ? receivedInput.sources.context.evidence
        : [],
    ).toHaveLength(500);
    expect(
      receivedInput?.sources.code.availability === "available"
        ? receivedInput.sources.code.evidence
        : [],
    ).toHaveLength(500);
  });

  test("analysis rejects adapter evidence outside the pinned inputs", async () => {
    const fixture = await createQueuedAnalysis();
    const adapter: AnalysisSessionAdapter = {
      executionProvenance: defaultAnalysisProvenance,
      analyze: async function* () {
        const event: AgentSessionEvent = {
          sequence: 1,
          type: "finding",
          finding: {
            id: "fabricated-evidence",
            title: "Fabricated evidence",
            summary: "This reference was not supplied to the adapter.",
            evidenceReferences: [
              {
                source: "code",
                revision: fixture.codeRevision,
                reference: "src/missing.ts",
              },
            ],
            evidenceCoverage: {
              level: "complete",
              availableSources: ["context", "code"],
              unavailableSources: [],
              evidenceCount: 1,
            },
            uncertainty: "low",
            relationships: [],
            executionProvenance: defaultAnalysisProvenance,
          },
        };
        yield event;
      },
    };

    await processAnalysisSession(
      database.db,
      fixture.job,
      "fabricated-analysis",
      adapter,
    );

    expect(await database.db.select().from(analysisSessions)).toMatchObject([
      { status: "failed", errorCode: "analysis_invalid_output" },
    ]);
    expect(
      await database.db.select().from(analysisSessionFindings),
    ).toHaveLength(0);
  });

  test("analysis rejects human-confirmed relationships outside the pinned evidence", async () => {
    const fixture = await createQueuedAnalysis();
    const adapter: AnalysisSessionAdapter = {
      executionProvenance: defaultAnalysisProvenance,
      analyze: async function* () {
        const event: AgentSessionEvent = {
          sequence: 1,
          type: "finding",
          finding: {
            id: "fabricated-relationship",
            title: "Fabricated relationship",
            summary: "This relationship was not supplied to the adapter.",
            evidenceReferences: [
              {
                source: "code",
                revision: fixture.codeRevision,
                reference: "src/worker.ts",
              },
            ],
            evidenceCoverage: {
              level: "complete",
              availableSources: ["context", "code"],
              unavailableSources: [],
              evidenceCount: 1,
            },
            uncertainty: "low",
            relationships: [
              {
                type: "depends-on",
                source: "invented-source",
                target: "invented-target",
                provenance: "human_confirmed",
              },
            ],
            executionProvenance: defaultAnalysisProvenance,
          },
        };
        yield event;
      },
    };

    await processAnalysisSession(
      database.db,
      fixture.job,
      "fabricated-relationship-analysis",
      adapter,
    );

    expect(await database.db.select().from(analysisSessions)).toMatchObject([
      { status: "failed", errorCode: "analysis_invalid_output" },
    ]);
    expect(
      await database.db.select().from(analysisSessionFindings),
    ).toHaveLength(0);
  });

  test("analysis rejects coverage that contradicts pinned source availability", async () => {
    const fixture = await createQueuedAnalysis({ contextUnavailable: true });
    const adapter: AnalysisSessionAdapter = {
      executionProvenance: defaultAnalysisProvenance,
      analyze: async function* () {
        const event: AgentSessionEvent = {
          sequence: 1,
          type: "finding",
          finding: {
            id: "fabricated-coverage",
            title: "Fabricated coverage",
            summary: "Context was unavailable but reported as available.",
            evidenceReferences: [
              {
                source: "code",
                revision: fixture.codeRevision,
                reference: "src/worker.ts",
              },
            ],
            evidenceCoverage: {
              level: "complete",
              availableSources: ["context", "code"],
              unavailableSources: [],
              evidenceCount: 1,
            },
            uncertainty: "low",
            relationships: [],
            executionProvenance: defaultAnalysisProvenance,
          },
        };
        yield event;
      },
    };

    await processAnalysisSession(
      database.db,
      fixture.job,
      "fabricated-coverage-analysis",
      adapter,
    );

    expect(await database.db.select().from(analysisSessions)).toMatchObject([
      { status: "failed", errorCode: "analysis_invalid_output" },
    ]);
    expect(
      await database.db.select().from(analysisSessionFindings),
    ).toHaveLength(0);
  });

  test("analysis persists each event before requesting the next one", async () => {
    const fixture = await createQueuedAnalysis();
    let releaseLater!: () => void;
    const later = new Promise<void>((resolve) => {
      releaseLater = resolve;
    });
    const adapter = {
      executionProvenance: defaultAnalysisProvenance,
      analyze: vi.fn(async function* () {
        yield {
          sequence: 1,
          type: "conversation",
          role: "assistant",
          message: "Durable first",
        } as const;
        await later;
        yield {
          sequence: 2,
          type: "progress",
          state: "completed",
          message: "Released later",
        } as const;
      }),
    };

    const processing = processAnalysisSession(
      database.db,
      fixture.job,
      "streaming-analysis",
      adapter,
    );
    await expect
      .poll(
        async () =>
          (
            await database.db
              .select()
              .from(analysisSessionEvents)
              .where(
                eq(
                  analysisSessionEvents.idempotencyKey,
                  `${fixture.job.operationId}:adapter:1`,
                ),
              )
          ).length,
      )
      .toBe(1);
    expect(await database.db.select().from(analysisSessions)).toMatchObject([
      { status: "running" },
    ]);

    releaseLater();
    await processing;

    expect(
      (
        await database.db
          .select()
          .from(analysisSessionEvents)
          .orderBy(analysisSessionEvents.sequence)
      ).map(({ payload }) => payload),
    ).toEqual([
      { type: "lifecycle", status: "running", message: "Analysis started" },
      { type: "conversation", role: "assistant", message: "Durable first" },
      { type: "progress", message: "Released later" },
      { type: "lifecycle", status: "completed", message: "Analysis completed" },
    ]);
  });

  test.each(["membership", "suspension", "workspace suspension"])(
    "%s revocation stops in-flight analysis results without interrupting the same revision in another workspace",
    async (reason) => {
      const first = await createQueuedAnalysis();
      const [other] = await database.db
        .insert(users)
        .values({
          name: "Other",
          email: "other@example.test",
          passwordHash: "unused",
        })
        .returning();
      const [space] = await database.db
        .insert(workspaces)
        .values({
          name: "Other",
          slug: "other",
          capabilities: ["core"],
        })
        .returning();
      const actor = { workspaceId: space!.id, userId: other!.id };
      await database.db
        .insert(workspaceMemberships)
        .values({ ...actor, roles: ["engineer"] });
      const second = await createQueuedAnalysis({}, actor);
      const persistReport = vi.fn(async () => {});
      const processing = processAnalysisSession(
        database.db,
        first.job,
        "revoked",
        {
          executionProvenance: defaultAnalysisProvenance,
          persistReport,
          async *analyze() {
            yield {
              sequence: 1,
              type: "conversation",
              role: "assistant",
              message: "Before removal",
            };
            if (reason === "workspace suspension")
              await database.db
                .update(workspaces)
                .set({ suspended: true })
                .where(eq(workspaces.id, workspaceId));
            else if (reason === "suspension")
              await database.db
                .update(users)
                .set({ suspended: true, deactivatedAt: new Date() })
                .where(eq(users.id, userId));
            else
              await database.db
                .delete(workspaceMemberships)
                .where(eq(workspaceMemberships.workspaceId, workspaceId));
            yield {
              sequence: 2,
              type: "conversation",
              role: "assistant",
              message: "After removal",
            };
          },
        },
      );
      await Promise.all([
        processing,
        processAnalysisSession(database.db, second.job, "independent"),
      ]);
      const events = await database.db
        .select()
        .from(analysisSessionEvents)
        .where(eq(analysisSessionEvents.workspaceId, workspaceId))
        .orderBy(analysisSessionEvents.sequence);
      expect(events.map((event) => event.payload)).toMatchObject([
        { status: "running" },
        { message: "Before removal" },
        { code: "analysis_access_denied" },
        { status: "failed" },
      ]);
      expect(persistReport).not.toHaveBeenCalled();
      expect(await database.db.select().from(analysisSessions)).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            id: first.session.id,
            status: "failed",
            errorRetryable: false,
          }),
          expect.objectContaining({
            id: second.session.id,
            status: "completed",
          }),
        ]),
      );
      expect(
        await database.db.select().from(analysisSessionFindings),
      ).toMatchObject([
        { workspaceId: space!.id, analysisSessionId: second.session.id },
      ]);
    },
  );

  test("analysis cancellation preserves emitted output and stops consuming the stream", async () => {
    const fixture = await createQueuedAnalysis();
    let releaseLater!: () => void;
    const later = new Promise<void>((resolve) => {
      releaseLater = resolve;
    });
    let secondPullRequested!: () => void;
    const secondPull = new Promise<void>((resolve) => {
      secondPullRequested = resolve;
    });
    const consumed: number[] = [];
    const adapter = {
      executionProvenance: defaultAnalysisProvenance,
      analyze: vi.fn(async function* () {
        consumed.push(1);
        yield {
          sequence: 1,
          type: "conversation",
          role: "assistant",
          message: "Keep this",
        } as const;
        secondPullRequested();
        await later;
        consumed.push(2);
        yield {
          sequence: 2,
          type: "conversation",
          role: "assistant",
          message: "Do not persist",
        } as const;
        consumed.push(3);
        yield {
          sequence: 3,
          type: "progress",
          state: "completed",
          message: "Do not consume",
        } as const;
      }),
    };

    const processing = processAnalysisSession(
      database.db,
      fixture.job,
      "cancelled-analysis",
      adapter,
    );
    await expect
      .poll(
        async () =>
          (
            await database.db
              .select()
              .from(analysisSessionEvents)
              .where(
                eq(
                  analysisSessionEvents.idempotencyKey,
                  `${fixture.job.operationId}:adapter:1`,
                ),
              )
          ).length,
      )
      .toBe(1);
    await secondPull;
    await database.db
      .update(analysisSessions)
      .set({
        cancellationRequestedAt: new Date(),
        cancellationRequestedByUserId: userId,
        cancellationReason: "No longer needed",
      })
      .where(eq(analysisSessions.id, fixture.session.id));
    releaseLater();
    await processing;
    await processAnalysisSession(
      database.db,
      fixture.job,
      "duplicate-cancelled-analysis",
      adapter,
    );

    expect(await database.db.select().from(analysisSessions)).toMatchObject([
      { status: "cancelled", completedAt: expect.any(Date) },
    ]);
    expect(
      await database.db.select().from(analysisSessionAttempts),
    ).toMatchObject([{ status: "cancelled" }]);
    expect(
      await database.db.select().from(analysisSessionFindings),
    ).toHaveLength(0);
    const events = await database.db
      .select()
      .from(analysisSessionEvents)
      .orderBy(analysisSessionEvents.sequence);
    expect(events.at(-1)?.payload).toEqual({
      type: "lifecycle",
      status: "cancelled",
      message: "Analysis cancelled",
    });
    expect(events.map(({ sequence }) => sequence)).toEqual(
      Array.from({ length: events.length }, (_, index) => index + 1),
    );
    expect(events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          payload: {
            type: "conversation",
            role: "assistant",
            message: "Keep this",
          },
        }),
      ]),
    );
    expect(events).not.toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          payload: expect.objectContaining({ message: "Do not persist" }),
        }),
      ]),
    );
    expect(consumed).toEqual([1, 2]);
    expect(
      await database.db
        .select()
        .from(auditEvents)
        .where(eq(auditEvents.action, "analysis_session.cancelled")),
    ).toMatchObject([
      {
        actorId: userId,
        requestId: "cancelled-analysis",
        outcome: "succeeded",
        metadata: { attemptNumber: 1, operationId: fixture.job.operationId },
      },
    ]);
  });

  test("analysis cancellation aborts and finalizes while a non-cooperative iterator does not yield", async () => {
    const fixture = await createQueuedAnalysis();
    const [canceller] = await database.db
      .insert(users)
      .values({
        email: "canceller@example.com",
        name: "Canceller",
        passwordHash: "unused",
      })
      .returning();
    await database.db
      .insert(workspaceMemberships)
      .values({ workspaceId, userId: canceller!.id, roles: ["engineer"] });
    let receivedSignal: AbortSignal | undefined;
    const never = new Promise<IteratorResult<AgentSessionEvent>>(() => {});
    const returnNever = new Promise<IteratorResult<AgentSessionEvent>>(
      () => {},
    );
    const iterator = {
      next: vi.fn(() => never),
      return: vi.fn(() => returnNever),
    };
    const adapter = {
      executionProvenance: defaultAnalysisProvenance,
      analyze: vi.fn((_input: unknown, signal: AbortSignal) => {
        receivedSignal = signal;
        return { [Symbol.asyncIterator]: () => iterator };
      }),
    };

    const processing = processAnalysisSession(
      database.db,
      fixture.job,
      "non-yielding-analysis",
      adapter,
    );
    await expect
      .poll(() => receivedSignal, { timeout: 1_000 })
      .toBeInstanceOf(AbortSignal);
    await database.db
      .update(analysisSessions)
      .set({
        cancellationRequestedAt: new Date(),
        cancellationRequestedByUserId: canceller!.id,
        cancellationReason: "Stop stalled analysis",
      })
      .where(eq(analysisSessions.id, fixture.session.id));

    await expect
      .poll(
        async () =>
          (
            await database.db
              .select()
              .from(analysisSessions)
              .where(eq(analysisSessions.id, fixture.session.id))
          )[0]?.status,
        { timeout: 1_000, interval: 10 },
      )
      .toBe("cancelled");
    await processing;

    expect(receivedSignal?.aborted).toBe(true);
    expect(iterator.return).toHaveBeenCalledOnce();
    expect(
      await database.db.select().from(analysisSessionAttempts),
    ).toMatchObject([{ status: "cancelled" }]);
    expect(
      await database.db
        .select()
        .from(auditEvents)
        .where(eq(auditEvents.action, "analysis_session.cancelled")),
    ).toMatchObject([
      { actorId: canceller!.id, requestId: "non-yielding-analysis" },
    ]);
  });

  test("analysis preserves partial output and sanitizes deterministic failures", async () => {
    const fixture = await createQueuedAnalysis();
    const secret = "provider token secret-value";

    await processAnalysisSession(
      database.db,
      fixture.job,
      "failed-analysis",
      createDeterministicFakeAnalysisAdapter({
        failure: {
          code: "fake_provider_failure",
          message: secret,
          retryable: true,
        },
      }),
    );
    await processAnalysisSession(
      database.db,
      fixture.job,
      "duplicate-failed-analysis",
    );

    expect(await database.db.select().from(analysisSessions)).toMatchObject([
      {
        status: "failed",
        errorCode: "fake_provider_failure",
        errorMessage: "Analysis failed",
        errorRetryable: true,
      },
    ]);
    expect(
      await database.db.select().from(analysisSessionAttempts),
    ).toMatchObject([{ status: "failed", errorMessage: "Analysis failed" }]);
    const events = await database.db
      .select()
      .from(analysisSessionEvents)
      .orderBy(analysisSessionEvents.sequence);
    expect(events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          payload: {
            type: "conversation",
            role: "assistant",
            message: "Analyzing task: Process the analysis",
          },
        }),
        expect.objectContaining({
          payload: {
            type: "failure",
            code: "fake_provider_failure",
            message: "Analysis failed",
            retryable: true,
          },
        }),
      ]),
    );
    const audits = await database.db.select().from(auditEvents);
    expect(audits).toMatchObject([
      {
        action: "analysis_session.failed",
        actorId: userId,
        requestId: "failed-analysis",
        outcome: "failed",
        metadata: {
          attemptNumber: 1,
          operationId: fixture.job.operationId,
          errorCode: "fake_provider_failure",
          retryable: true,
        },
      },
    ]);
    expect(
      JSON.stringify({
        events,
        sessions: await database.db.select().from(analysisSessions),
        attempts: await database.db.select().from(analysisSessionAttempts),
        audits,
      }),
    ).not.toContain(secret);
  });

  test("analysis converts malformed adapter findings to a sanitized terminal failure", async () => {
    const fixture = await createQueuedAnalysis();
    const secret = "malformed-provider-secret";
    const adapter = {
      executionProvenance: defaultAnalysisProvenance,
      analyze: async function* () {
        yield {
          sequence: 1,
          type: "finding",
          finding: { id: "invalid", title: secret },
        } as never;
      },
    };

    await processAnalysisSession(
      database.db,
      fixture.job,
      "malformed-analysis",
      adapter,
    );

    expect(await database.db.select().from(analysisSessions)).toMatchObject([
      {
        status: "failed",
        errorCode: "analysis_invalid_output",
        errorMessage: "Analysis failed",
        errorRetryable: false,
      },
    ]);
    expect(
      await database.db.select().from(analysisSessionAttempts),
    ).toMatchObject([
      { status: "failed", errorCode: "analysis_invalid_output" },
    ]);
    expect(
      await database.db.select().from(analysisSessionFindings),
    ).toHaveLength(0);
    const visible = JSON.stringify({
      events: await database.db.select().from(analysisSessionEvents),
      audits: await database.db.select().from(auditEvents),
    });
    expect(visible).not.toContain(secret);
    expect(await database.db.select().from(auditEvents)).toMatchObject([
      {
        action: "analysis_session.failed",
        outcome: "failed",
        metadata: { errorCode: "analysis_invalid_output" },
      },
    ]);
  });

  test.each([null, undefined])(
    "analysis terminates and audits a malformed %s adapter yield",
    async (value) => {
      const fixture = await createQueuedAnalysis();
      const adapter = {
        executionProvenance: defaultAnalysisProvenance,
        analyze: async function* () {
          yield value as never;
        },
      };
      await processAnalysisSession(
        database.db,
        fixture.job,
        "malformed-yield",
        adapter,
      );
      expect(await database.db.select().from(analysisSessions)).toMatchObject([
        { status: "failed", errorCode: "analysis_invalid_output" },
      ]);
      expect(
        await database.db.select().from(analysisSessionAttempts),
      ).toMatchObject([{ status: "failed", completedAt: expect.any(Date) }]);
      expect(await database.db.select().from(auditEvents)).toMatchObject([
        {
          action: "analysis_session.failed",
          metadata: { errorCode: "analysis_invalid_output" },
        },
      ]);
    },
  );

  test("analysis resumes a persisted running attempt without duplicating adapter events", async () => {
    const fixture = await createQueuedAnalysis();
    const startedAt = new Date("2026-09-05T10:00:00.000Z");
    const persistedProvenance = {
      agent: "original-agent",
      adapter: "original-adapter",
      model: "original-model",
      provider: "original-provider",
    };
    await database.db
      .update(analysisSessionAttempts)
      .set({ status: "running", jobId: "crashed-job", startedAt })
      .where(eq(analysisSessionAttempts.id, fixture.attempt.id));
    await database.db
      .update(analysisSessions)
      .set({
        status: "running",
        startedAt,
        executionProvenance: persistedProvenance,
      })
      .where(eq(analysisSessions.id, fixture.session.id));
    await database.db.insert(analysisSessionEvents).values({
      workspaceId,
      analysisSessionId: fixture.session.id,
      attemptId: fixture.attempt.id,
      sequence: 1,
      type: "lifecycle",
      idempotencyKey: `${fixture.job.operationId}:running`,
      payload: {
        type: "lifecycle",
        status: "running",
        message: "Analysis started",
      },
    });
    await database.db.insert(analysisSessionEvents).values({
      workspaceId,
      analysisSessionId: fixture.session.id,
      attemptId: fixture.attempt.id,
      sequence: 2,
      type: "conversation",
      idempotencyKey: `${fixture.job.operationId}:adapter:1`,
      payload: {
        type: "conversation",
        role: "assistant",
        message: "Persisted before crash",
      },
    });
    const adapter = {
      executionProvenance: defaultAnalysisProvenance,
      analyze: vi.fn(async function* () {
        yield {
          sequence: 1,
          type: "conversation",
          role: "assistant",
          message: "Persisted before crash",
        } as const;
        yield {
          sequence: 2,
          type: "conversation",
          role: "assistant",
          message: "Resumed after crash",
        } as const;
      }),
    };

    await processAnalysisSession(
      database.db,
      fixture.job,
      "resumed-job",
      adapter,
    );
    await processAnalysisSession(
      database.db,
      fixture.job,
      "duplicate-resumed-job",
      adapter,
    );

    expect(await database.db.select().from(analysisSessions)).toMatchObject([
      {
        status: "completed",
        startedAt,
        executionProvenance: persistedProvenance,
      },
    ]);
    expect(
      await database.db.select().from(analysisSessionAttempts),
    ).toMatchObject([{ status: "completed", jobId: "resumed-job", startedAt }]);
    const events = await database.db
      .select()
      .from(analysisSessionEvents)
      .orderBy(analysisSessionEvents.sequence);
    expect(
      events.filter(
        ({ idempotencyKey }) =>
          idempotencyKey === `${fixture.job.operationId}:running`,
      ),
    ).toHaveLength(1);
    expect(
      events.filter(
        ({ idempotencyKey }) =>
          idempotencyKey === `${fixture.job.operationId}:adapter:1`,
      ),
    ).toHaveLength(1);
    expect(
      events.filter(
        ({ idempotencyKey }) =>
          idempotencyKey === `${fixture.job.operationId}:adapter:2`,
      ),
    ).toHaveLength(1);
    expect(events.map(({ sequence }) => sequence)).toEqual(
      Array.from({ length: events.length }, (_, index) => index + 1),
    );
    expect(
      await database.db
        .select()
        .from(auditEvents)
        .where(eq(auditEvents.action, "analysis_session.completed")),
    ).toHaveLength(1);
  });

  test("a persisted running attempt with requested cancellation finalizes without invoking the adapter", async () => {
    const fixture = await createQueuedAnalysis();
    const startedAt = new Date("2026-09-05T10:00:00.000Z");
    await database.db
      .update(analysisSessionAttempts)
      .set({ status: "running", jobId: "crashed-job", startedAt })
      .where(eq(analysisSessionAttempts.id, fixture.attempt.id));
    await database.db
      .update(analysisSessions)
      .set({
        status: "running",
        startedAt,
        cancellationRequestedAt: new Date(),
        cancellationRequestedByUserId: userId,
        cancellationReason: "Cancel crashed work",
      })
      .where(eq(analysisSessions.id, fixture.session.id));
    await database.db.insert(analysisSessionEvents).values({
      workspaceId,
      analysisSessionId: fixture.session.id,
      attemptId: fixture.attempt.id,
      sequence: 1,
      type: "lifecycle",
      idempotencyKey: `${fixture.job.operationId}:running`,
      payload: {
        type: "lifecycle",
        status: "running",
        message: "Analysis started",
      },
    });
    const adapter = {
      executionProvenance: defaultAnalysisProvenance,
      analyze: vi.fn(async function* () {
        yield {
          sequence: 1,
          type: "conversation",
          role: "assistant",
          message: "Must not run",
        } as const;
      }),
    };

    await processAnalysisSession(
      database.db,
      fixture.job,
      "cancelled-resume",
      adapter,
    );

    expect(adapter.analyze).not.toHaveBeenCalled();
    expect(await database.db.select().from(analysisSessions)).toMatchObject([
      { status: "cancelled", startedAt, completedAt: expect.any(Date) },
    ]);
    expect(
      (
        await database.db
          .select()
          .from(analysisSessionEvents)
          .orderBy(analysisSessionEvents.sequence)
      ).map(({ type }) => type),
    ).toEqual(["lifecycle", "lifecycle"]);
    expect(
      await database.db
        .select()
        .from(auditEvents)
        .where(eq(auditEvents.action, "analysis_session.cancelled")),
    ).toHaveLength(1);
  });

  test("duplicate delivery is inert and an API-created retry appends ordered output once", async () => {
    const fixture = await createQueuedAnalysis();
    const successfulAdapter: AnalysisSessionAdapter =
      createDeterministicFakeAnalysisAdapter();
    const successfulOutput = await collect(
      successfulAdapter.analyze(
        {
          sessionId: fixture.session.id,
          requestedByUserId: userId,
          task: { id: "issue-13", instruction: "Process the analysis" },
          origin: { kind: "task", reference: "issue-13" },
          capabilities: ["core"],
          sources: {
            context: {
              kind: "context",
              availability: "available",
              revision: fixture.contextRevision,
              evidence: [],
            },
            code: {
              kind: "code",
              availability: "available",
              revision: fixture.codeRevision,
              evidence: [
                {
                  reference: "src/worker.ts",
                  summary: "TypeScript source file",
                },
              ],
            },
          },
        },
        new AbortController().signal,
      ),
    );
    const failureEvents: AgentSessionEvent[] = [
      ...successfulOutput.filter(
        (event) => !(event.type === "progress" && event.state === "completed"),
      ),
      {
        sequence: 5,
        type: "failure",
        code: "temporary_failure",
        message: "temporary",
        retryable: true,
      },
    ];
    const failure = {
      executionProvenance: defaultAnalysisProvenance,
      analyze: async function* () {
        yield* failureEvents;
      },
    };
    await processAnalysisSession(
      database.db,
      fixture.job,
      "failed-analysis",
      failure,
    );
    const eventCountAfterFailure = (
      await database.db.select().from(analysisSessionEvents)
    ).length;

    await processAnalysisSession(
      database.db,
      fixture.job,
      "duplicate-failed-analysis",
    );
    expect(await database.db.select().from(analysisSessionEvents)).toHaveLength(
      eventCountAfterFailure,
    );

    const retryOperationId = crypto.randomUUID();
    const [retryingEngineer] = await database.db
      .insert(users)
      .values({
        email: "retry@example.com",
        name: "Retry Engineer",
        passwordHash: "unused",
      })
      .returning();
    await database.db.insert(workspaceMemberships).values({
      workspaceId,
      userId: retryingEngineer!.id,
      roles: ["engineer"],
    });
    const [retry] = await database.db
      .insert(analysisSessionAttempts)
      .values({
        workspaceId,
        analysisSessionId: fixture.session.id,
        attemptNumber: 2,
        operationId: retryOperationId,
      })
      .returning();
    await database.db
      .update(analysisSessions)
      .set({
        status: "queued",
        attemptCount: 2,
        errorCode: null,
        errorMessage: null,
        errorRetryable: null,
        completedAt: null,
      })
      .where(eq(analysisSessions.id, fixture.session.id));
    const retryJob = {
      ...fixture.job,
      attemptId: retry!.id,
      attemptNumber: 2,
      operationId: retryOperationId,
      requestedByUserId: retryingEngineer!.id,
    };
    await processAnalysisSession(database.db, retryJob, "retry-analysis");
    await processAnalysisSession(
      database.db,
      retryJob,
      "duplicate-retry-analysis",
    );

    const events = await database.db
      .select()
      .from(analysisSessionEvents)
      .orderBy(analysisSessionEvents.sequence);
    expect(events.map(({ sequence }) => sequence)).toEqual(
      Array.from({ length: events.length }, (_, index) => index + 1),
    );
    expect(
      events
        .filter(({ attemptId }) => attemptId === retry!.id)
        .map(({ type }) => type),
    ).toEqual([
      "lifecycle",
      "progress",
      "progress",
      "conversation",
      "finding",
      "progress",
      "lifecycle",
    ]);
    expect(
      await database.db.select().from(analysisSessionFindings),
    ).toHaveLength(1);
    expect(await database.db.select().from(analysisSessions)).toMatchObject([
      { status: "completed", attemptCount: 2, requestedByUserId: userId },
    ]);
  });

  test("analysis rejects cross-workspace identity and revoked engineering access", async () => {
    const fixture = await createQueuedAnalysis();
    const adapter = {
      executionProvenance: defaultAnalysisProvenance,
      analyze: vi.fn(async function* () {}),
    };

    await processAnalysisSession(
      database.db,
      { ...fixture.job, workspaceId: crypto.randomUUID() },
      "cross-workspace",
      adapter,
    );
    expect(adapter.analyze).not.toHaveBeenCalled();
    expect(await database.db.select().from(analysisSessions)).toMatchObject([
      { status: "queued" },
    ]);

    const [viewer] = await database.db
      .insert(users)
      .values({
        email: "viewer@example.com",
        name: "Viewer",
        passwordHash: "unused",
      })
      .returning();
    await database.db
      .insert(workspaceMemberships)
      .values({ workspaceId, userId: viewer!.id, roles: ["viewer"] });
    const unauthorizedJob = { ...fixture.job, requestedByUserId: viewer!.id };
    await processAnalysisSession(
      database.db,
      unauthorizedJob,
      "denied-analysis",
      adapter,
    );
    await processAnalysisSession(
      database.db,
      unauthorizedJob,
      "duplicate-denied-analysis",
      adapter,
    );

    expect(adapter.analyze).not.toHaveBeenCalled();
    expect(await database.db.select().from(analysisSessions)).toMatchObject([
      {
        status: "failed",
        errorCode: "analysis_access_denied",
        errorMessage: "Analysis access denied",
        errorRetryable: false,
      },
    ]);
    expect(
      (
        await database.db
          .select()
          .from(analysisSessionEvents)
          .orderBy(analysisSessionEvents.sequence)
      ).map(({ type }) => type),
    ).toEqual(["failure", "lifecycle"]);
    expect(await database.db.select().from(auditEvents)).toMatchObject([
      {
        action: "engineering.use",
        actorId: viewer!.id,
        requestId: "denied-analysis",
        outcome: "denied",
        metadata: {
          attemptNumber: 1,
          operationId: fixture.job.operationId,
          reason: "role_forbidden",
        },
      },
    ]);
  });

  test("execution off leaves queued Runs untouched and removes recurring dispatch", async () => {
    const boss = new PgBoss(databaseUrl!);
    await boss.start();
    const subscriptions = vi.spyOn(PgBoss.prototype, "work");
    try {
      await createWorkerQueues(boss);
      await boss.schedule("schedule-sweep", "* * * * *");
      await boss.schedule("workbench-watch-sweep", "* * * * *");
      const fixture = await createQueuedAnalysis();
      await boss.send("analysis-session", fixture.job);
      vi.stubEnv("WERKLI_EXECUTION_MODE", "off");
      const stop = await startWorker(databaseUrl!, 0);
      try {
        const queues = subscriptions.mock.calls.map(([name]) => name);
        expect(queues).toContain("context-draft-publish");
        for (const name of [
          "analysis-session",
          "command-execute",
          "analysis-command-resume",
          "schedule-sweep",
          "workbench-watch-sweep",
        ])
          expect(queues).not.toContain(name);
        expect(await boss.getSchedules("schedule-sweep")).toEqual([]);
        expect(await boss.getSchedules("workbench-watch-sweep")).toEqual([]);
        expect(await boss.findJobs("analysis-session")).toMatchObject([
          { state: "created" },
        ]);
      } finally {
        await stop();
      }
    } finally {
      subscriptions.mockRestore();
      vi.unstubAllEnvs();
      await boss.stop();
    }
  });

  test("pg-boss dispatches an analysis-session outbox job", async () => {
    const fixture = await createQueuedAnalysis();
    await database.db.insert(jobOutbox).values({
      id: fixture.job.operationId,
      queue: "analysis-session",
      payload: fixture.job,
    });

    const stop = await startWorker(databaseUrl!, 0);
    try {
      await expect
        .poll(
          async () =>
            (
              await database.db
                .select()
                .from(analysisSessions)
                .where(eq(analysisSessions.id, fixture.session.id))
            )[0]?.status,
          { timeout: 15_000 },
        )
        .toBe("completed");
      expect(
        await database.db
          .select()
          .from(jobOutbox)
          .where(eq(jobOutbox.id, fixture.job.operationId)),
      ).toMatchObject([{ dispatchedAt: expect.any(Date) }]);
    } finally {
      await stop();
    }
  });

  test.each([
    [undefined, "review_denied"],
    ["decline", "private request declined"],
    ["cancel", "cancelled"],
  ] as const)(
    "deterministic phase one waits durably and resumes exactly once after %s (%s)",
    async (action, message) => {
      const fixture = await createQueuedAnalysis();
      const adapter = createDeterministicCommandAnalysisAdapter();
      await processAnalysisSession(
        database.db,
        fixture.job,
        "command-phase-one",
        adapter,
      );
      expect(
        (await database.db.select().from(analysisSessions))[0]!.status,
      ).toBe("waiting_for_approval");
      const [command] = await database.db.select().from(commandRequests);
      const threadId = crypto.randomUUID();
      if (action) {
        await database.db
          .update(commandRequests)
          .set({
            privateRequest: {
              threadId,
              requester: "Engineer",
              purpose: "Read a package",
              expectedDigest: command!.digest,
            },
          })
          .where(eq(commandRequests.id, command!.id));
      }
      const [reviewer] = await database.db
        .insert(users)
        .values({
          name: "Reviewer",
          email: "reviewer@example.com",
          passwordHash: "unused",
        })
        .returning();
      await database.db
        .insert(workspaceMemberships)
        .values({ workspaceId, userId: reviewer!.id, roles: ["engineer"] });
      await reviewCommand(database.db, {
        workspaceId,
        analysisSessionId: fixture.session.id,
        commandId: command!.id,
        reviewerUserId: reviewer!.id,
        outcome: "denied",
        ...(action
          ? {
              privateDecision: { threadId, action },
              expectedDigest: command!.digest,
            }
          : {}),
        requestId: "deny",
      });
      const [outbox] = await database.db
        .select()
        .from(jobOutbox)
        .where(eq(jobOutbox.queue, "analysis-command-resume"));
      await processCommandContinuation(
        database.db,
        outbox!.payload,
        "phase-two",
        adapter,
      );
      await processCommandContinuation(
        database.db,
        outbox!.payload,
        "phase-two-retry",
        adapter,
      );
      expect(
        (await database.db.select().from(analysisSessions))[0]!.status,
      ).toBe("completed");
      expect(
        await database.db.select().from(analysisSessionFindings),
      ).toHaveLength(1);
      expect(
        (await database.db.select().from(analysisSessionEvents)).filter(
          (event) =>
            event.payload.type === "conversation" &&
            event.payload.message.includes(message),
        ),
      ).toHaveLength(1);
    },
  );

  test("a repository advance before continuation preserves the original receipt and refuses to publish a report on replay", async () => {
    const fixture = await createApprovedSourceCommand();
    await processCommandExecution(
      database.db,
      fixture.commandJob,
      {
        ...unexpectedPreparation,
        available: async () => true,
        execute: async (body) => completedCommandResult(body),
        cancel: async () => ({ started: false }),
      },
      encryptionKey,
    );
    const [resume] = await database.db
      .select()
      .from(jobOutbox)
      .where(eq(jobOutbox.queue, "analysis-command-resume"));
    const receipts = () =>
      readCommandReceipts(database.db, workspaceId, fixture.session.id);
    const pins = () =>
      database.db
        .select()
        .from(analysisSessionSources)
        .where(eq(analysisSessionSources.analysisSessionId, fixture.session.id))
        .orderBy(analysisSessionSources.kind);
    const events = () =>
      database.db
        .select()
        .from(analysisSessionEvents)
        .where(eq(analysisSessionEvents.analysisSessionId, fixture.session.id))
        .orderBy(analysisSessionEvents.sequence);
    const originalPins = await pins(),
      originalEvents = await events();
    const [original] = await receipts();
    expect(original?.execution?.result?.state).toBe("completed");

    const revision = "a".repeat(40);
    const [source] = await database.db
      .select()
      .from(repositoryConnections)
      .where(eq(repositoryConnections.id, fixture.contextRun.connectionId));
    expect(source!.currentRevision).toBe(fixture.contextRevision);
    await processRepositorySynchronization(
      database.db,
      {
        workspaceId,
        connectionId: source!.id,
        generation: source!.generation,
        operationId: crypto.randomUUID(),
        requestedByUserId: userId,
        action: "repositories.manage",
      },
      "sync-before-resume",
      async () => ({ revision, sourceTimestamp: new Date().toISOString() }),
      encryptionKey,
    );
    expect(
      (
        await database.db
          .select()
          .from(repositoryConnections)
          .where(eq(repositoryConnections.id, source!.id))
      )[0]?.currentRevision,
    ).toBe(revision);

    const adapter = createDeterministicCommandAnalysisAdapter();
    const analyze = vi.spyOn(adapter, "analyze");
    const persistReport = vi.fn();
    for (const delivery of ["continuation", "redelivery"]) {
      await processCommandContinuation(database.db, resume!.payload, delivery, {
        ...adapter,
        persistReport,
      });
    }
    expect(analyze).not.toHaveBeenCalled();
    expect(persistReport).not.toHaveBeenCalled();
    expect(
      (await database.db.select().from(analysisSessions))[0],
    ).toMatchObject({
      status: "failed",
      errorCode: "analysis_sources_stale",
      errorRetryable: false,
    });
    expect(await pins()).toEqual(originalPins);
    const [retained] = await receipts();
    expect(retained).toEqual({
      ...original,
      audit: [
        ...original!.audit,
        expect.objectContaining({
          action: "command.continuation_stale",
          outcome: "denied",
        }),
      ],
    });
    expect(await events()).toEqual([
      ...originalEvents,
      expect.objectContaining({
        payload: expect.objectContaining({
          type: "failure",
          code: "analysis_sources_stale",
        }),
      }),
    ]);
    expect(await database.db.select().from(analysisSessionFindings)).toEqual(
      [],
    );
  });

  test("prepares only after recovery asks for sources, then retries identical credential-free execution", async () => {
    const fixture = await createQueuedAnalysis();
    await processAnalysisSession(
      database.db,
      fixture.job,
      "source-command",
      createDeterministicCommandAnalysisAdapter(),
    );
    const [command] = await database.db.select().from(commandRequests);
    const [reviewer] = await database.db
      .insert(users)
      .values({
        name: "Reviewer",
        email: "preparation-review@example.test",
        passwordHash: "unused",
      })
      .returning();
    await database.db
      .insert(workspaceMemberships)
      .values({ workspaceId, userId: reviewer!.id, roles: ["engineer"] });
    await reviewCommand(database.db, {
      workspaceId,
      analysisSessionId: fixture.session.id,
      commandId: command!.id,
      reviewerUserId: reviewer!.id,
      outcome: "approved",
      requestId: "approve",
    });
    const [outbox] = await database.db
      .select()
      .from(jobOutbox)
      .where(eq(jobOutbox.queue, "command-execute"));
    let prepared = false;
    const bodies: string[] = [];
    const runner = {
      available: async () => true,
      cancel: async () => ({ started: false }),
      failPreparation: async () => {
        throw new Error("unexpected failure");
      },
      execute: async (body: CommandExecutionRequest) => {
        bodies.push(JSON.stringify(body));
        return prepared
          ? completedCommandResult(body)
          : {
              version: "command-preparation-required-v1" as const,
              executionOperationId: body.executionOperationId,
              commandDigest: body.commandDigest,
              signedBodyDigest: commandBodyDigest(JSON.stringify(body)),
            };
      },
      prepare: vi.fn(async (body: CommandSourcePreparation) => {
        expect(bodies).toHaveLength(1);
        const binding = {
          requestOperationId: body.requestOperationId,
          executionOperationId: body.executionOperationId,
          policyDecisionId: body.policyDecisionId,
          commandDigest: body.commandDigest,
          executionBodyDigest: body.executionBodyDigest,
          descriptorDigest: body.descriptorDigest,
          preparationBodyDigest: commandBodyDigest(JSON.stringify(body)),
        };
        const verification = await verifyCommandPreparationAuthority(
          database.db,
          body.policyDecisionId,
          binding,
        );
        expect(verification).not.toBeNull();
        prepared = true;
        return commandSourcePreparationResultSchema.parse({
          ...binding,
          version: "command-source-preparation-result-v1",
          state: "prepared",
          verificationDigest: verification!.verificationDigest,
          sources: body.descriptor.sources.map(({ url: _url, ...pin }) => pin),
        });
      }),
    };
    await processCommandExecution(
      database.db,
      outbox!.payload,
      runner,
      encryptionKey,
    );
    expect(bodies).toHaveLength(2);
    expect(bodies[0]).toBe(bodies[1]);
    expect(runner.prepare).toHaveBeenCalledTimes(1);
    expect(
      (await database.db.select().from(commandSourceTargets))[0],
    ).toMatchObject({ state: "prepared", attempts: 1 });
  });

  test.each([true, false])(
    "replaces a failed delivery without changing execution and ignores obsolete failures, rotated=%s",
    async (rotated) => {
      const fixture = await createApprovedSourceCommand();
      const oldCredential = { token: "OLD-SOURCE-CANARY" },
        newCredential = {
          token: rotated ? "NEW-SOURCE-CANARY" : "OLD-SOURCE-CANARY",
        };
      await database.db
        .update(repositoryConnections)
        .set({
          credentialEncrypted: encryptRepositoryCredential(
            oldCredential,
            encryptionKey,
          ),
        })
        .where(eq(repositoryConnections.kind, "primary_application"));
      const deliveries: CommandSourcePreparation[] = [],
        executions: string[] = [];
      let prepared = false;
      const runner = {
        ...unexpectedPreparation,
        available: async () => true,
        cancel: async () => ({ started: false }),
        execute: async (body: CommandExecutionRequest) => {
          executions.push(JSON.stringify(body));
          return prepared
            ? completedCommandResult(body)
            : {
                version: "command-preparation-required-v1" as const,
                executionOperationId: body.executionOperationId,
                commandDigest: body.commandDigest,
                signedBodyDigest: commandBodyDigest(JSON.stringify(body)),
              };
        },
        prepare: async (body: CommandSourcePreparation) => {
          deliveries.push(body);
          const binding = {
            requestOperationId: body.requestOperationId,
            executionOperationId: body.executionOperationId,
            policyDecisionId: body.policyDecisionId,
            commandDigest: body.commandDigest,
            executionBodyDigest: body.executionBodyDigest,
            descriptorDigest: body.descriptorDigest,
            preparationBodyDigest: commandBodyDigest(JSON.stringify(body)),
          };
          if (deliveries.length === 1)
            return {
              ...binding,
              version: "command-source-delivery-failure-v1" as const,
              reason: "source_credentials_rejected" as const,
              retryable: true,
            };
          const verification = await verifyCommandPreparationAuthority(
            database.db,
            body.policyDecisionId,
            binding,
          );
          prepared = true;
          return commandSourcePreparationResultSchema.parse({
            ...binding,
            version: "command-source-preparation-result-v1",
            state: "prepared",
            verificationDigest: verification!.verificationDigest,
            sources: body.descriptor.sources.map(
              ({ url: _url, ...pin }) => pin,
            ),
          });
        },
      };
      await processCommandExecution(
        database.db,
        fixture.commandJob,
        runner,
        encryptionKey,
      );
      await database.db
        .update(repositoryConnections)
        .set({
          credentialEncrypted: encryptRepositoryCredential(
            newCredential,
            encryptionKey,
          ),
          pendingCredentialEncrypted: encryptRepositoryCredential(
            { token: "PENDING-DO-NOT-USE" },
            encryptionKey,
          ),
        })
        .where(eq(repositoryConnections.kind, "primary_application"));
      await database.db
        .update(commandSourceTargets)
        .set({ nextAttemptAt: new Date(0) });
      await processCommandExecution(
        database.db,
        fixture.commandJob,
        runner,
        encryptionKey,
      );
      expect(
        deliveries.map((body) => body.credentials[0]!.credential.token),
      ).toEqual([oldCredential.token, newCredential.token]);
      expect(deliveries[0]!.requestOperationId).not.toBe(
        deliveries[1]!.requestOperationId,
      );
      expect(deliveries[0]!.descriptorDigest).toBe(
        deliveries[1]!.descriptorDigest,
      );
      expect(new Set(executions).size).toBe(1);
      await retryCommandSourceDelivery(
        database.db,
        fixture.commandJob,
        deliveries[0]!.requestOperationId,
      );
      expect(
        await failCommandSources(
          database.db,
          fixture.commandJob,
          "source_attempts_exhausted",
          deliveries[0]!.requestOperationId,
        ),
      ).toBeNull();
      expect(
        (await database.db.select().from(commandSourceTargets))[0],
      ).toMatchObject({ state: "prepared", attempts: 2 });
      const persisted = JSON.stringify([
        await database.db.select().from(commandSourceTargets),
        await database.db.select().from(commandSourceDeliveries),
        await database.db.select().from(jobOutbox),
        await database.db.select().from(auditEvents),
        await database.db.select().from(analysisSessionEvents),
      ]);
      expect(persisted).not.toMatch(
        /OLD-SOURCE-CANARY|NEW-SOURCE-CANARY|PENDING-DO-NOT-USE/,
      );
    },
  );

  test("credential-free failure survives unreachable runner and remains pending until authoritative no-start and cleanup", async () => {
    const fixture = await createApprovedSourceCommand();
    await database.db
      .update(repositoryConnections)
      .set({ credentialEncrypted: "not-an-encrypted-credential" })
      .where(eq(repositoryConnections.kind, "primary_application"));
    let outcome: "unreachable" | "pending" | "not_started" = "unreachable",
      cleanup: "failed" | "completed" = "failed";
    const execute = vi.fn(async (body: CommandExecutionRequest) => ({
      version: "command-preparation-required-v1" as const,
      executionOperationId: body.executionOperationId,
      commandDigest: body.commandDigest,
      signedBodyDigest: commandBodyDigest(JSON.stringify(body)),
    }));
    const runner = {
      ...unexpectedPreparation,
      available: async () => true,
      execute,
      cancel: async () => ({ started: false }),
      failPreparation: async (
        body: import("@werkli/contracts").CommandSourceFailure,
      ) => {
        if (outcome === "unreachable") throw new Error("runner unreachable");
        return {
          ...body,
          version: "command-source-failure-result-v1" as const,
          state: outcome,
          failureBodyDigest: commandBodyDigest(JSON.stringify(body)),
          sourceCleanup: outcome === "pending" ? ("pending" as const) : cleanup,
        };
      },
    };
    await expect(
      processCommandExecution(
        database.db,
        fixture.commandJob,
        runner,
        encryptionKey,
      ),
    ).rejects.toThrow("runner unreachable");
    expect(
      (await database.db.select().from(commandSourceTargets))[0],
    ).toMatchObject({
      state: "failed",
      reason: "source_credentials_unavailable",
      reconciliation: "pending",
    });
    expect((await database.db.select().from(commandExecutions))[0]!.state).toBe(
      "running",
    );
    expect(
      (
        await readCommandReceipts(database.db, workspaceId, fixture.session.id)
      )[0]!.execution?.preparation,
    ).toMatchObject({
      state: "failed",
      reconciliation: "pending",
      sourceCleanup: "pending",
    });
    outcome = "pending";
    await processCommandSourceReconciliation(
      database.db,
      fixture.commandJob,
      runner,
    );
    expect((await database.db.select().from(commandExecutions))[0]!.state).toBe(
      "running",
    );
    outcome = "not_started";
    await processCommandSourceReconciliation(
      database.db,
      fixture.commandJob,
      runner,
    );
    expect(
      (await database.db.select().from(commandExecutions))[0],
    ).toMatchObject({ state: "failed", result: null });
    expect((await database.db.select().from(analysisSessions))[0]!.status).toBe(
      "queued",
    );
    expect(
      (await database.db.select().from(commandSourceTargets))[0],
    ).toMatchObject({ sourceCleanup: "failed", reconciliation: "pending" });
    cleanup = "completed";
    await processCommandSourceReconciliation(
      database.db,
      fixture.commandJob,
      runner,
    );
    expect(
      (await database.db.select().from(commandSourceTargets))[0],
    ).toMatchObject({
      sourceCleanup: "completed",
      reconciliation: "completed",
    });
    expect(
      await database.db
        .select()
        .from(jobOutbox)
        .where(eq(jobOutbox.queue, "analysis-command-resume")),
    ).toHaveLength(1);
    expect(execute).toHaveBeenCalledTimes(1);
  });

  test("a lost publication response recovers the existing execution before attempting to decrypt credentials", async () => {
    const fixture = await createApprovedSourceCommand();
    let published = false;
    const prepare = vi.fn(async () => {
      published = true;
      throw new Error("publication response lost");
    });
    const runner = {
      ...unexpectedPreparation,
      available: async () => !published,
      prepare,
      cancel: async () => ({ started: false }),
      execute: vi.fn(async (body: CommandExecutionRequest) =>
        published
          ? completedCommandResult(body)
          : {
              version: "command-preparation-required-v1" as const,
              executionOperationId: body.executionOperationId,
              commandDigest: body.commandDigest,
              signedBodyDigest: commandBodyDigest(JSON.stringify(body)),
            },
      ),
    };
    await expect(
      processCommandExecution(
        database.db,
        fixture.commandJob,
        runner,
        encryptionKey,
      ),
    ).rejects.toThrow("command_source_delivery_unavailable");
    await database.db
      .update(repositoryConnections)
      .set({ credentialEncrypted: "credentials-cannot-be-decrypted" });
    await processCommandExecution(database.db, fixture.commandJob, runner);
    expect(prepare).toHaveBeenCalledTimes(1);
    expect(
      (await database.db.select().from(commandExecutions))[0],
    ).toMatchObject({ state: "completed", result: { exitCode: 0 } });
    expect(
      (await database.db.select().from(commandSourceTargets))[0],
    ).toMatchObject({
      reconciliation: "completed",
      sourceCleanup: "completed",
    });
    expect(
      await failCommandSources(
        database.db,
        fixture.commandJob,
        "source_credentials_unavailable",
      ),
    ).toBeNull();
  });

  test("a committed target failure wins over a prepared receipt whose publication response arrived late", async () => {
    const fixture = await createApprovedSourceCommand();
    await prepareCommandExecution(database.db, fixture.commandJob);
    const selected = await selectCommandSourceCredentials(
      database.db,
      fixture.commandJob,
    );
    const body = (await recordCommandSourceDelivery(
      database.db,
      fixture.commandJob,
      [],
      selected!,
    ))!;
    const binding = {
      requestOperationId: body.requestOperationId,
      executionOperationId: body.executionOperationId,
      policyDecisionId: body.policyDecisionId,
      commandDigest: body.commandDigest,
      executionBodyDigest: body.executionBodyDigest,
      descriptorDigest: body.descriptorDigest,
      preparationBodyDigest: commandBodyDigest(JSON.stringify(body)),
    };
    const verification = await verifyCommandPreparationAuthority(
      database.db,
      body.policyDecisionId,
      binding,
    );
    const receipt = commandSourcePreparationResultSchema.parse({
      ...binding,
      version: "command-source-preparation-result-v1",
      state: "prepared",
      verificationDigest: verification!.verificationDigest,
      sources: body.descriptor.sources.map(({ url: _url, ...pin }) => pin),
    });
    await failCommandSources(
      database.db,
      fixture.commandJob,
      "source_credentials_unavailable",
    );
    expect(
      await finishCommandSourceDelivery(
        database.db,
        fixture.commandJob,
        body,
        receipt,
      ),
    ).toBe(false);
    expect(
      await verifyExecutionAuthority(
        database.db,
        body.policyDecisionId,
        body.executionOperationId,
        body.executionBodyDigest,
      ),
    ).toBeNull();
    expect(
      (await database.db.select().from(commandSourceTargets))[0],
    ).toMatchObject({
      state: "failed",
      receipt: null,
      reconciliation: "pending",
    });
  });

  test("pg-boss reconciles source failure and continues analysis while fresh execution is unavailable", async () => {
    const fixture = await createApprovedSourceCommand();
    await prepareCommandExecution(database.db, fixture.commandJob);
    await failCommandSources(
      database.db,
      fixture.commandJob,
      "source_credentials_unavailable",
    );
    const execute = vi.fn(async () => {
      throw new Error("must not execute");
    });
    const runner = {
      ...unexpectedPreparation,
      available: async () => false,
      execute,
      cancel: async () => ({ started: false }),
      failPreparation: async (
        body: import("@werkli/contracts").CommandSourceFailure,
      ) => ({
        ...body,
        version: "command-source-failure-result-v1" as const,
        state: "not_started" as const,
        failureBodyDigest: commandBodyDigest(JSON.stringify(body)),
        sourceCleanup: "completed" as const,
      }),
    };
    const stop = await startWorker(databaseUrl!, 0, {
      resolver: vi.fn(),
      encryptionKey,
      commandRunner: runner,
      analysisAdapter: createDeterministicCommandAnalysisAdapter(),
    });
    try {
      await expect
        .poll(
          async () =>
            (
              await database.db
                .select()
                .from(analysisSessions)
                .where(eq(analysisSessions.id, fixture.session.id))
            )[0]?.status,
          { timeout: 15_000 },
        )
        .toBe("completed");
      expect(
        (await database.db.select().from(commandSourceTargets))[0],
      ).toMatchObject({
        state: "failed",
        reconciliation: "completed",
        sourceCleanup: "completed",
      });
      expect(execute).not.toHaveBeenCalled();
      expect(
        (await database.db.select().from(analysisSessionEvents)).some(
          (event) =>
            event.payload.type === "conversation" &&
            event.payload.message.includes("source_credentials_unavailable"),
        ),
      ).toBe(true);
    } finally {
      await stop();
    }
  }, 20_000);

  test("durable sweep replaces an expired reconciliation lease after the preparation job is gone", async () => {
    const fixture = await createApprovedSourceCommand();
    await prepareCommandExecution(database.db, fixture.commandJob);
    expect(await sweepCommandSourceReconciliation(database.db)).toBe(1);
    expect(await sweepCommandSourceReconciliation(database.db)).toBe(0);
    await database.db
      .update(commandSourceTargets)
      .set({ reconcileLeaseUntil: new Date(0), attempts: 3 });
    expect(await sweepCommandSourceReconciliation(database.db)).toBe(1);
    const runner = {
      ...unexpectedPreparation,
      available: async () => false,
      cancel: async () => ({ started: false }),
      execute: async () => {
        throw new Error("runner unreachable");
      },
    };
    await processCommandSourceReconciliation(
      database.db,
      fixture.commandJob,
      runner,
    );
    expect(
      (await database.db.select().from(commandSourceTargets))[0],
    ).toMatchObject({
      state: "failed",
      reason: "source_attempts_exhausted",
      reconciliation: "pending",
      reconcileGeneration: 2,
    });
    expect(
      await database.db
        .select()
        .from(jobOutbox)
        .where(eq(jobOutbox.queue, "command-source-reconcile")),
    ).toHaveLength(3);
  });

  test.each(["duplicate", "sweep-required", "sweep-unreachable", "expired"])(
    "the third preparation reservation is not exhaustion while active: %s",
    async (scenario) => {
      const fixture = await createApprovedSourceCommand();
      await prepareCommandExecution(database.db, fixture.commandJob);
      await database.db.update(commandSourceTargets).set({ attempts: 2 });
      const selected = await selectCommandSourceCredentials(
        database.db,
        fixture.commandJob,
      );
      const body = (await recordCommandSourceDelivery(
        database.db,
        fixture.commandJob,
        [],
        selected!,
      ))!;
      const failPreparation = vi.fn(
        async (failure: import("@werkli/contracts").CommandSourceFailure) => ({
          ...failure,
          version: "command-source-failure-result-v1" as const,
          state: "pending" as const,
          failureBodyDigest: commandBodyDigest(JSON.stringify(failure)),
          sourceCleanup: "pending" as const,
        }),
      );
      const prepare = vi.fn(async () => {
        throw new Error("must not deliver another active attempt");
      });
      const runner = {
        ...unexpectedPreparation,
        prepare,
        failPreparation,
        available: async () => false,
        cancel: async () => ({ started: false }),
        execute: async (execution: CommandExecutionRequest) => {
          if (scenario === "sweep-unreachable" || scenario === "expired")
            throw new Error("runner unreachable");
          return {
            version: "command-preparation-required-v1" as const,
            executionOperationId: execution.executionOperationId,
            commandDigest: execution.commandDigest,
            signedBodyDigest: commandBodyDigest(JSON.stringify(execution)),
          };
        },
      };
      if (scenario === "expired")
        await database.db
          .update(commandSourceTargets)
          .set({ nextAttemptAt: new Date(0) });
      if (scenario === "duplicate")
        await processCommandExecution(
          database.db,
          fixture.commandJob,
          runner,
          encryptionKey,
        );
      else
        await processCommandSourceReconciliation(
          database.db,
          fixture.commandJob,
          runner,
        );
      expect(prepare).not.toHaveBeenCalled();
      expect(failPreparation).not.toHaveBeenCalled();
      const [target] = await database.db.select().from(commandSourceTargets);
      expect(target).toMatchObject({
        state: scenario === "expired" ? "failed" : "preparing",
        attempts: 3,
      });
      if (scenario !== "expired") {
        expect(
          await failCommandSources(
            database.db,
            fixture.commandJob,
            "source_attempts_exhausted",
          ),
        ).toBeNull();
        const binding = {
          requestOperationId: body.requestOperationId,
          executionOperationId: body.executionOperationId,
          policyDecisionId: body.policyDecisionId,
          commandDigest: body.commandDigest,
          executionBodyDigest: body.executionBodyDigest,
          descriptorDigest: body.descriptorDigest,
          preparationBodyDigest: commandBodyDigest(JSON.stringify(body)),
        };
        const verification = await verifyCommandPreparationAuthority(
          database.db,
          body.policyDecisionId,
          binding,
        );
        expect(verification).not.toBeNull();
        expect(
          await finishCommandSourceDelivery(
            database.db,
            fixture.commandJob,
            body,
            commandSourcePreparationResultSchema.parse({
              ...binding,
              version: "command-source-preparation-result-v1",
              state: "prepared",
              verificationDigest: verification!.verificationDigest,
              sources: body.descriptor.sources.map(
                ({ url: _url, ...pin }) => pin,
              ),
            }),
          ),
        ).toBe(true);
      }
    },
  );

  test.each(["rotation", "database"])(
    "credential selection %s remains retryable without a target failure or spent attempt",
    async (scenario) => {
      const fixture = await createApprovedSourceCommand();
      await database.db
        .update(repositoryConnections)
        .set({
          credentialEncrypted: encryptRepositoryCredential(
            { token: "selected-old-token" },
            encryptionKey,
          ),
        })
        .where(eq(repositoryConnections.kind, "primary_application"));
      let interrupted = false,
        prepared = false;
      const racingDb = new Proxy(database.db, {
        get(target, property) {
          if (property === "transaction")
            return async (
              ...args: Parameters<typeof database.db.transaction>
            ) => {
              const result = await database.db.transaction(...args);
              if (
                !interrupted &&
                Array.isArray(result) &&
                result.some((row) => row && "credentialEncrypted" in row)
              ) {
                interrupted = true;
                if (scenario === "database")
                  throw new Error("transient database failure");
                await database.db
                  .update(repositoryConnections)
                  .set({
                    credentialEncrypted: encryptRepositoryCredential(
                      { token: "selected-new-token" },
                      encryptionKey,
                    ),
                  })
                  .where(eq(repositoryConnections.kind, "primary_application"));
              }
              return result;
            };
          const value = Reflect.get(target, property);
          return typeof value === "function" ? value.bind(target) : value;
        },
      });
      const failPreparation = vi.fn(async () => {
        throw new Error("must not fence selection races");
      });
      const prepare = vi.fn(async (body: CommandSourcePreparation) => {
        expect(body.credentials[0]!.credential.token).toBe(
          "selected-new-token",
        );
        const binding = {
          requestOperationId: body.requestOperationId,
          executionOperationId: body.executionOperationId,
          policyDecisionId: body.policyDecisionId,
          commandDigest: body.commandDigest,
          executionBodyDigest: body.executionBodyDigest,
          descriptorDigest: body.descriptorDigest,
          preparationBodyDigest: commandBodyDigest(JSON.stringify(body)),
        };
        const verification = await verifyCommandPreparationAuthority(
          database.db,
          body.policyDecisionId,
          binding,
        );
        prepared = true;
        return commandSourcePreparationResultSchema.parse({
          ...binding,
          version: "command-source-preparation-result-v1",
          state: "prepared",
          verificationDigest: verification!.verificationDigest,
          sources: body.descriptor.sources.map(({ url: _url, ...pin }) => pin),
        });
      });
      const runner = {
        ...unexpectedPreparation,
        prepare,
        failPreparation,
        available: async () => true,
        cancel: async () => ({ started: false }),
        execute: async (body: CommandExecutionRequest) =>
          prepared
            ? completedCommandResult(body)
            : {
                version: "command-preparation-required-v1" as const,
                executionOperationId: body.executionOperationId,
                commandDigest: body.commandDigest,
                signedBodyDigest: commandBodyDigest(JSON.stringify(body)),
              },
      };
      if (scenario === "database")
        await expect(
          processCommandExecution(
            racingDb,
            fixture.commandJob,
            runner,
            encryptionKey,
          ),
        ).rejects.toThrow("command_source_selection_unavailable");
      else
        await processCommandExecution(
          racingDb,
          fixture.commandJob,
          runner,
          encryptionKey,
        );
      expect(interrupted).toBe(true);
      expect(failPreparation).not.toHaveBeenCalled();
      expect(
        (await database.db.select().from(commandSourceTargets))[0],
      ).toMatchObject({
        state: scenario === "rotation" ? "prepared" : "pending",
        reason: null,
        failureOperationId: null,
        attempts: scenario === "rotation" ? 1 : 0,
      });
      expect(prepare).toHaveBeenCalledTimes(scenario === "rotation" ? 1 : 0);
    },
  );

  test("missing historical context provenance fails before start instead of retrying a queued command forever", async () => {
    const fixture = await createApprovedSourceCommand();
    await database.db.delete(repositoryRevisions);
    const runner = {
      ...unexpectedPreparation,
      available: async () => true,
      cancel: async () => ({ started: false }),
      execute: vi.fn(async () => {
        throw new Error("must not execute");
      }),
    };
    await processCommandExecution(
      database.db,
      fixture.commandJob,
      runner,
      encryptionKey,
    );
    expect(runner.execute).not.toHaveBeenCalled();
    expect(
      (await database.db.select().from(commandExecutions))[0],
    ).toMatchObject({
      state: "failed",
      signedBodyDigest: null,
      startedAt: null,
    });
    expect(await database.db.select().from(commandSourceTargets)).toEqual([]);
    expect(
      (await database.db.select().from(analysisSessions))[0],
    ).toMatchObject({
      status: "failed",
      errorCode: "source_provenance_invalid",
    });
  });

  test.each([
    "completed",
    "stale",
    "cancelled",
    "cancelled-before-sandbox",
    "stale-before-start",
    "verification-denied",
  ])(
    "approved execution preserves its receipt and respects the %s terminal winner",
    async (winner) => {
      const fixture = await createQueuedAnalysis();
      const adapter = createDeterministicCommandAnalysisAdapter();
      await processAnalysisSession(
        database.db,
        fixture.job,
        "phase-one",
        adapter,
      );
      const [command] = await database.db.select().from(commandRequests);
      const [reviewer] = await database.db
        .insert(users)
        .values({
          name: "Reviewer",
          email: "reviewer@example.com",
          passwordHash: "unused",
        })
        .returning();
      await database.db
        .insert(workspaceMemberships)
        .values({ workspaceId, userId: reviewer!.id, roles: ["engineer"] });
      await reviewCommand(database.db, {
        workspaceId,
        analysisSessionId: fixture.session.id,
        commandId: command!.id,
        reviewerUserId: reviewer!.id,
        outcome: "approved",
        requestId: "approve",
      });
      const [outbox] = await database.db
        .select()
        .from(jobOutbox)
        .where(eq(jobOutbox.queue, "command-execute"));
      if (winner === "cancelled-before-sandbox") {
        const job = commandJobSchema.parse(outbox!.payload);
        await prepareCommandExecution(database.db, job);
        await database.db.transaction(async (tx) => {
          await tx.execute(
            sql`select pg_advisory_xact_lock(hashtext(${`analysis-session:${fixture.session.id}`}))`,
          );
          await tx
            .update(analysisSessions)
            .set({
              cancellationRequestedAt: new Date(),
              cancellationRequestedByUserId: userId,
            })
            .where(eq(analysisSessions.id, fixture.session.id));
          await requestCommandCancellation(tx, workspaceId, fixture.session.id);
        });
        const cancel = vi.fn(async () => ({ started: false }));
        await processCommandCancellation(database.db, job, {
          ...unexpectedPreparation,
          available: async () => true,
          execute: async () => {
            throw new Error("must not execute");
          },
          cancel,
        });
        expect(cancel).toHaveBeenCalledTimes(1);
        expect(
          (await database.db.select().from(commandExecutions))[0],
        ).toMatchObject({
          state: "cancelled",
          result: null,
          cancellationOperationId: expect.any(String),
        });
        expect(
          (await database.db.select().from(analysisSessions))[0]!.status,
        ).toBe("cancelled");
        return;
      }
      if (winner === "stale-before-start") {
        await database.db
          .update(analysisSessions)
          .set({ staleAt: new Date() })
          .where(eq(analysisSessions.id, fixture.session.id));
        await reconcileStaleCommands(database.db);
        expect(
          (await database.db.select().from(commandRequests))[0]!.status,
        ).toBe("stale");
        expect(
          (await database.db.select().from(commandExecutions))[0],
        ).toMatchObject({ state: "failed", stale: true, result: null });
        return;
      }
      if (winner === "verification-denied") {
        let loseResponse = true;
        const execute = vi.fn(
          async (body: import("@werkli/contracts").CommandExecutionRequest) => {
            expect(
              (await database.db.select().from(commandExecutions))[0]!.state,
            ).toBe("running");
            await database.db
              .update(workspaceMemberships)
              .set({ roles: ["viewer"] })
              .where(eq(workspaceMemberships.userId, userId));
            const signedBodyDigest = commandBodyDigest(JSON.stringify(body));
            expect(
              await verifyExecutionAuthority(
                database.db,
                body.policyDecisionId,
                body.executionOperationId,
                signedBodyDigest,
              ),
            ).toBeNull();
            if (loseResponse) {
              loseResponse = false;
              throw new Error("response lost after permanent denial");
            }
            return {
              version: "command-not-started-v1" as const,
              executionOperationId: body.executionOperationId,
              commandDigest: body.commandDigest,
              signedBodyDigest,
              reason: "verification_denied" as const,
            };
          },
        );
        const runner = {
          ...unexpectedPreparation,
          available: async () => execute.mock.calls.length === 0,
          execute,
          cancel: async () => ({ started: false }),
        };
        await expect(
          processCommandExecution(database.db, outbox!.payload, runner),
        ).rejects.toThrow("response lost after permanent denial");
        expect(
          (await database.db.select().from(commandExecutions))[0]!.state,
        ).toBe("running");
        await processCommandExecution(database.db, outbox!.payload, runner);
        expect(
          (await database.db.select().from(commandExecutions))[0],
        ).toMatchObject({
          state: "failed",
          completedAt: expect.any(Date),
          result: null,
        });
        expect(
          (await database.db.select().from(analysisSessions))[0],
        ).toMatchObject({
          status: "failed",
          errorCode: "command_verification_denied",
          errorRetryable: false,
        });
        expect(
          (await database.db.select().from(analysisSessionAttempts))[0]!.status,
        ).toBe("failed");
        expect(
          (await database.db.select().from(commandRequests))[0]!.status,
        ).toBe("failed");
        await database.db
          .update(workspaceMemberships)
          .set({ roles: ["admin"] })
          .where(eq(workspaceMemberships.userId, userId));
        await processCommandExecution(database.db, outbox!.payload, runner);
        expect(execute).toHaveBeenCalledTimes(2);
        expect(
          await database.db
            .select()
            .from(auditEvents)
            .where(eq(auditEvents.action, "command.verification_denied")),
        ).toHaveLength(1);
        expect(
          await database.db
            .select()
            .from(jobOutbox)
            .where(eq(jobOutbox.queue, "analysis-command-resume")),
        ).toEqual([]);
        return;
      }
      const runner = {
        ...unexpectedPreparation,
        available: async () => true,
        cancel: async () => ({ started: false }),
        execute: vi.fn(
          async (
            body: import("@werkli/contracts").CommandExecutionRequest,
          ): Promise<import("@werkli/contracts").CommandResult> => {
            expect(
              (await database.db.select().from(commandExecutions))[0]!.state,
            ).toBe("running");
            if (winner === "stale")
              await database.db
                .update(analysisSessions)
                .set({ staleAt: new Date() })
                .where(eq(analysisSessions.id, fixture.session.id));
            if (winner === "cancelled")
              await database.db
                .update(analysisSessions)
                .set({
                  cancellationRequestedAt: new Date(),
                  cancellationRequestedByUserId: userId,
                })
                .where(eq(analysisSessions.id, fixture.session.id));
            const artifact = (name: string) => ({
              bucket: "concord-results",
              key: `${body.objectPrefix}/${name}`,
              bytes: 0,
              mediaType: "application/octet-stream" as const,
              checksum:
                "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
            });
            return {
              version: "command-result-v1",
              executionOperationId: body.executionOperationId,
              commandDigest: body.commandDigest,
              verificationDigest: commandBodyDigest(
                `command-verification-v1\n${body.policyDecisionId}\n${body.executionOperationId}\n${commandBodyDigest(JSON.stringify(body))}`,
              ),
              state: "completed",
              reason: "process_exited",
              exitCode: 17,
              signal: null,
              limits: commandLimits,
              runtime: {
                kind: "rootless-podman",
                imageDigest: `sha256:${"a".repeat(64)}`,
              },
              stdout: {
                head: "",
                tail: "",
                omittedBytes: 0,
                artifact: artifact("stdout"),
              },
              stderr: {
                head: "",
                tail: "",
                omittedBytes: 0,
                artifact: artifact("stderr"),
              },
              diff: artifact("diff"),
              changedFiles: { complete: true, files: [] },
              cleanup: "completed",
              startedAt: "2026-09-06T00:00:00.000Z",
              completedAt: "2026-09-06T00:00:01.000Z",
            };
          },
        ),
      };
      await processCommandExecution(database.db, outbox!.payload, runner);
      await processCommandExecution(database.db, outbox!.payload, runner);
      expect(runner.execute).toHaveBeenCalledTimes(1);
      expect(
        (await database.db.select().from(commandExecutions))[0],
      ).toMatchObject({
        stale: winner === "stale",
        result: { exitCode: 17, cleanup: "completed" },
      });
      const resume = await database.db
        .select()
        .from(jobOutbox)
        .where(eq(jobOutbox.queue, "analysis-command-resume"));
      if (winner === "completed") {
        expect(resume).toHaveLength(1);
        await processCommandContinuation(
          database.db,
          resume[0]!.payload,
          "phase-two",
          adapter,
        );
        expect(
          (await database.db.select().from(analysisSessions))[0]!.status,
        ).toBe("completed");
      } else {
        expect(resume).toEqual([]);
        expect(
          (await database.db.select().from(analysisSessions))[0]!.status,
        ).toBe(winner === "stale" ? "failed" : "cancelled");
      }
    },
  );

  async function queuedWorkbenchCommand() {
    const { session, attempt, codeRevision, contextRun } =
      await createQueuedAnalysis();
    await database.db
      .update(analysisSessions)
      .set({ status: "running" })
      .where(eq(analysisSessions.id, session.id));
    await database.db
      .update(analysisSessionAttempts)
      .set({ status: "running" })
      .where(eq(analysisSessionAttempts.id, attempt.id));
    const [code] = await database.db.select().from(applicationIndexRuns);
    const threadId = crypto.randomUUID();
    const [profile] = await database.db
      .insert(workspaceAgentProfiles)
      .values({
        workspaceId,
        name: "Command test",
        scope: "workspace_bot",
        provider: "fixture",
        model: "fixture",
        encryptedCredential: "unused",
        createdByUserId: userId,
      })
      .returning();
    await database.db.insert(interactiveThreads).values({
      id: threadId,
      workspaceId,
      createdByUserId: userId,
      agentProfileId: profile!.id,
      branch: "command-test",
      title: "Command test",
      baseRevision: codeRevision,
      worktreePath: "unused",
      storagePath: "unused",
    });
    const command = await recordCommandRequest(
      database.db,
      commandRequestSchema.parse({
        version: "command-request-v1",
        workspaceId,
        analysisSessionId: session.id,
        attemptId: attempt.id,
        commandRequestId: crypto.randomUUID(),
        generation: 1,
        command: {
          executable: "node",
          arguments: ["--version"],
          workingDirectory: ".",
        },
        sources: [
          {
            kind: "context",
            availability: "available",
            connectionId: contextRun.connectionId,
            sourceGeneration: 1,
            snapshotId: contextRun.id,
            revision: contextRun.revision,
          },
          {
            kind: "code",
            availability: "available",
            connectionId: code!.connectionId,
            sourceGeneration: 1,
            snapshotId: code!.id,
            revision: codeRevision,
          },
        ],
        network: "none",
        secrets: [],
        limits: commandLimits,
        resultContractVersion: "command-result-v1",
      }),
      `workbench:${threadId}:1`,
      {
        threadId,
        baseBytes: 1,
        worktreeBytes: 1,
        baseChecksum: commandBodyDigest("a"),
        worktreeChecksum: commandBodyDigest("a"),
        reviewDiff: "",
        reviewDiffChecksum: commandBodyDigest(""),
      },
    );
    expect(command.status).toBe("waiting_for_approval");
    await reviewCommand(database.db, {
      workspaceId,
      analysisSessionId: session.id,
      commandId: command.id,
      expectedDigest: command.digest,
      reviewerUserId: userId,
      outcome: "approved",
      alwaysAllow: true,
      requestId: crypto.randomUUID(),
    });
    const sender = { send: vi.fn().mockResolvedValue("job") };
    await dispatchOutbox(database.db, sender);
    expect(sender.send).toHaveBeenCalledWith(
      "command-execute",
      expect.objectContaining({ commandId: command.id }),
      expect.anything(),
    );
    const payload = sender.send.mock.calls.find(
      ([queue]) => queue === "command-execute",
    )![1];
    return { payload, command, sender };
  }

  test.each(["deleted", "suspended"])(
    "%s workspace jobs stay blocked while cancellation can still reach the runner",
    async (state) => {
      if (state === "suspended")
        await database.db
          .update(workspaces)
          .set({ suspended: true })
          .where(eq(workspaces.id, workspaceId));
      else
        await database.db.execute(
          sql`insert into workspace_deletions(workspace_id,deleted_at) values (${workspaceId},now())`,
        );
      await database.db.insert(jobOutbox).values(
        [
          "workspace-created",
          "command-execute",
          "command-cancel",
          "command-source-reconcile",
        ].map((queue) => ({
          queue,
          payload: { workspaceId },
        })),
      );
      const sender = { send: vi.fn().mockResolvedValue("job") };
      await dispatchOutbox(database.db, sender, true);
      expect(
        sender.send.mock.calls
          .filter(([, payload]) => payload.workspaceId === workspaceId)
          .map(([name]) => name)
          .sort(),
      ).toEqual(["command-cancel", "command-source-reconcile"]);
    },
  );

  test("workspace suspension blocks a Workbench command between dispatch and runner claim", async () => {
    const { payload } = await queuedWorkbenchCommand();
    const claims = vi.fn(async (body: WorkbenchExecutionRequest) => {
      await database.db
        .update(workspaces)
        .set({ suspended: true })
        .where(eq(workspaces.id, workspaceId));
      const authority = await verifyExecutionAuthority(
        database.db,
        body.policyDecisionId,
        body.executionOperationId,
        commandBodyDigest(JSON.stringify(body)),
        true,
      );
      expect(authority).toBeNull();
      throw new Error("claim denied");
    });
    await expect(
      processCommandExecution(database.db, payload, {
        available: vi.fn(),
        execute: vi.fn(),
        cancel: vi.fn(),
        prepare: vi.fn(),
        failPreparation: vi.fn(),
        workbenchAvailable: async () => true,
        executeWorkbench: claims,
        recoverWorkbench: vi.fn(),
      }),
    ).rejects.toThrow("claim denied");
    expect(claims).toHaveBeenCalledOnce();
  });

  test("a lost Workbench response recovers the original receipt without another execution request", async () => {
    const { payload } = await queuedWorkbenchCommand();
    const runner = {
      available: vi.fn(),
      execute: vi.fn(),
      cancel: vi.fn(),
      prepare: vi.fn(),
      failPreparation: vi.fn(),
      workbenchAvailable: async () => true,
      executeWorkbench: vi.fn(async (body: WorkbenchExecutionRequest) => {
        const claim = await verifyExecutionAuthority(
          database.db,
          body.policyDecisionId,
          body.executionOperationId,
          commandBodyDigest(JSON.stringify(body)),
          true,
        );
        expect(claim?.verified).toBe(true);
        throw new Error("lost response");
      }),
      recoverWorkbench: vi
        .fn()
        .mockRejectedValue(new Error("workbench_dispatch_unconfirmed")),
    };
    const processJob = () =>
      processCommandExecution(database.db, payload, runner);
    await expect(processJob()).rejects.toThrow("lost response");
    await expect(processJob()).rejects.toThrow(
      "workbench_dispatch_unconfirmed",
    );
    const [receipt] = await readCommandReceipts(
      database.db,
      workspaceId,
      payload.analysisSessionId,
    );
    expect(receipt?.execution).toMatchObject({
      operationId: payload.operationId,
      state: "running",
      result: null,
    });
    expect(
      receipt?.audit.filter(
        (event) => event.action === "command.dispatch_unconfirmed",
      ),
    ).toHaveLength(1);
    const body = runner.executeWorkbench.mock.calls[0]![0];
    expect(runner.recoverWorkbench).toHaveBeenCalledWith(body);
    runner.recoverWorkbench.mockResolvedValueOnce(completedCommandResult(body));
    await processJob();
    await processJob();
    expect(runner.executeWorkbench).toHaveBeenCalledTimes(1);
    expect(runner.recoverWorkbench).toHaveBeenCalledTimes(2);
    expect(
      await readCommandReceipts(
        database.db,
        workspaceId,
        payload.analysisSessionId,
      ),
    ).toMatchObject([
      {
        status: "completed",
        execution: {
          operationId: payload.operationId,
          result: { exitCode: 0 },
        },
      },
    ]);
  });

  test("a queued Workbench command reports an unavailable executor without launching", async () => {
    const { payload, command, sender } = await queuedWorkbenchCommand();
    await database.db
      .update(jobOutbox)
      .set({ dispatchedAt: new Date(Date.now() - 16 * 60_000) })
      .where(eq(jobOutbox.id, payload.operationId));
    sender.send.mockClear();
    const boss = new PgBoss(databaseUrl!);
    await boss.start();
    try {
      await boss.createQueue("command-execute");
      const liveJob = await boss.send("command-execute", payload, {
        singletonKey: payload.operationId,
      });
      await recoverWorkbenchCommandJobs(database.db);
      await dispatchOutbox(database.db, sender);
      expect(sender.send).not.toHaveBeenCalled();
      await boss.cancel("command-execute", liveJob!);
    } finally {
      await boss.stop();
    }
    await recoverWorkbenchCommandJobs(database.db);
    await dispatchOutbox(database.db, sender);
    expect(sender.send).toHaveBeenCalledWith(
      "command-execute",
      payload,
      expect.anything(),
    );
    const runner = {
      available: vi.fn(),
      execute: vi.fn(),
      cancel: vi.fn(),
      prepare: vi.fn(),
      failPreparation: vi.fn(),
      workbenchAvailable: vi.fn(async () => false),
      executeWorkbench: vi.fn(),
    };
    const notify = vi
      .fn(async () => {})
      .mockRejectedValueOnce(new Error("API restarting"));
    runner.workbenchAvailable.mockRejectedValueOnce(
      new Error("probe timed out"),
    );
    await database.db
      .update(commandExecutions)
      .set({ createdAt: new Date(Date.now() - 24 * 60 * 60_000) })
      .where(eq(commandExecutions.operationId, payload.operationId));
    await expect(
      processCommandExecution(database.db, payload, runner, undefined, notify),
    ).rejects.toThrow("probe timed out");
    expect((await database.db.select().from(commandExecutions))[0]?.state).toBe(
      "queued",
    );
    await expect(
      processCommandExecution(database.db, payload, runner, undefined, notify),
    ).rejects.toThrow("API restarting");
    await processCommandExecution(
      database.db,
      payload,
      runner,
      undefined,
      notify,
    );
    expect(
      (await database.db.select().from(commandExecutions))[0],
    ).toMatchObject({ state: "failed", startedAt: null, result: null });
    expect((await database.db.select().from(commandRequests))[0]?.status).toBe(
      "failed",
    );
    expect(
      (await database.db.select().from(analysisSessionAttempts))[0]?.errorCode,
    ).toBe("command_runtime_unavailable");
    expect(notify).toHaveBeenCalledWith(command.id);
    expect(runner.executeWorkbench).not.toHaveBeenCalled();
  });

  test("outbox leaves delayed review expiry pending until its database deadline", async () => {
    const [outbox] = await database.db
      .insert(jobOutbox)
      .values({
        queue: "command-review-expire",
        payload: {},
        availableAt: new Date(Date.now() + 900_000),
      })
      .returning();
    const sender = { send: vi.fn().mockResolvedValue("job") };
    await dispatchOutbox(database.db, sender);
    expect(sender.send).not.toHaveBeenCalled();
    expect(
      (
        await database.db
          .select()
          .from(jobOutbox)
          .where(eq(jobOutbox.id, outbox!.id))
      )[0]!.dispatchedAt,
    ).toBeNull();
    await database.db
      .update(jobOutbox)
      .set({ availableAt: new Date("2026-01-01T00:00:00Z") })
      .where(eq(jobOutbox.id, outbox!.id));
    await dispatchOutbox(database.db, sender);
    expect(sender.send).toHaveBeenCalledTimes(1);
  });

  test(
    "pg-boss expires and resumes a durable review while unavailable execution remains undispatched",
    { timeout: 40_000 },
    async () => {
      const fixture = await createQueuedAnalysis();
      await database.db
        .update(analysisSessions)
        .set({ status: "running" })
        .where(eq(analysisSessions.id, fixture.session.id));
      await database.db
        .update(analysisSessionAttempts)
        .set({ status: "running" })
        .where(eq(analysisSessionAttempts.id, fixture.attempt.id));
      const sources = await database.db
        .select()
        .from(analysisSessionSources)
        .where(
          eq(analysisSessionSources.analysisSessionId, fixture.session.id),
        );
      const command = await recordCommandRequest(
        database.db,
        commandRequestSchema.parse({
          version: "command-request-v1",
          workspaceId,
          analysisSessionId: fixture.session.id,
          attemptId: fixture.attempt.id,
          commandRequestId: crypto.randomUUID(),
          generation: 1,
          command: {
            executable: "node",
            arguments: ["-e", "console.log('reviewed')"],
            workingDirectory: ".",
          },
          sources: sources.map((source) => ({
            kind: source.kind,
            availability: source.availability,
            connectionId: source.connectionId,
            sourceGeneration: source.sourceGeneration,
            revision: source.revision,
            snapshotId:
              source.contextIndexRunId ?? source.applicationIndexRunId,
          })),
          network: "none",
          secrets: [],
          limits: commandLimits,
          resultContractVersion: "command-result-v1",
        }),
        "agent-event-1",
      );
      await database.db
        .update(commandPolicyDecisions)
        .set({
          createdAt: new Date("2026-01-01T00:00:00Z"),
          expiresAt: new Date("2026-01-01T00:15:00Z"),
        })
        .where(eq(commandPolicyDecisions.commandId, command.id));
      await database.db
        .update(jobOutbox)
        .set({ availableAt: new Date("2026-01-01T00:15:00Z") })
        .where(eq(jobOutbox.queue, "command-review-expire"));
      await database.db
        .insert(jobOutbox)
        .values({ queue: "command-execute", payload: {} });
      const stop = await startWorker(databaseUrl!, 0);
      try {
        await expect
          .poll(
            async () =>
              (
                await database.db
                  .select()
                  .from(commandRequests)
                  .where(eq(commandRequests.id, command.id))
              )[0]?.status,
            { timeout: 15_000 },
          )
          .toBe("review_expired");
        await expect
          .poll(
            async () =>
              (
                await database.db
                  .select()
                  .from(analysisSessions)
                  .where(eq(analysisSessions.id, fixture.session.id))
              )[0]?.status,
            { timeout: 15_000 },
          )
          .toBe("completed");
        const sender = { send: vi.fn().mockResolvedValue("job") };
        await dispatchOutbox(database.db, sender);
        expect(sender.send).not.toHaveBeenCalled();
        expect(
          await database.db
            .select()
            .from(jobOutbox)
            .where(eq(jobOutbox.queue, "analysis-command-resume")),
        ).toMatchObject([{ dispatchedAt: expect.any(Date) }]);
        await processAnalysisSession(
          database.db,
          fixture.job,
          "phase-one-redelivery",
        );
        expect(
          (
            await database.db
              .select()
              .from(analysisSessions)
              .where(eq(analysisSessions.id, fixture.session.id))
          )[0]!.status,
        ).toBe("completed");
        expect(
          await database.db.select().from(analysisSessionFindings),
        ).toHaveLength(1);
      } finally {
        await stop();
      }
    },
  );

  test("redelivery of a workspace queued before provisioning emits one ready event and audit", async () => {
    const operationId = crypto.randomUUID();
    const payload = {
      workspaceId,
      operationId,
      requestedByUserId: userId,
      action: "workspace.setup" as const,
    };
    await database.db
      .insert(jobOutbox)
      .values({ id: operationId, queue: "workspace-created", payload });
    const sender = { send: vi.fn(async () => "job-id") };

    await dispatchOutbox(database.db, sender);
    await dispatchOutbox(database.db, sender);

    expect(sender.send).toHaveBeenCalledOnce();
    expect(sender.send).toHaveBeenCalledWith("workspace-created", payload, {
      singletonKey: operationId,
    });
    const [outbox] = await database.db
      .select()
      .from(jobOutbox)
      .where(eq(jobOutbox.id, operationId));
    expect(outbox?.dispatchedAt).toBeInstanceOf(Date);
    const providerFactory = vi.fn(() => {
      throw new Error("old workspaces must not contact Forgejo");
    });
    const enabled = {
      baseUrl: "https://forge.example.test",
      token: "secret",
      publicApiUrl: "https://api.example.test",
      encryptionKey,
      providerFactory,
    };
    await processWorkspaceCreated(database.db, payload, "job-id", enabled);
    await processWorkspaceCreated(
      database.db,
      payload,
      "retry-job-id",
      enabled,
    );
    expect(providerFactory).not.toHaveBeenCalled();
    expect(await database.db.select().from(workspaceProvisioning)).toEqual([]);
    expect(await database.db.select().from(repositoryConnections)).toEqual([]);
    expect(await database.db.select().from(sessionEvents)).toMatchObject([
      {
        type: "workspace.ready",
        operationKey: `workspace-created:${operationId}`,
        payload: { jobId: "job-id", operationId },
      },
    ]);
    expect(await database.db.select().from(auditEvents)).toMatchObject([
      { action: "workspace.ready", outcome: "succeeded" },
    ]);
  });

  test("workspace setup uses current organization authority at dispatch", async () => {
    const [organization] = await database.db
      .insert(organizations)
      .values({ name: "Studio" })
      .returning();
    const organizationId = organization!.id;
    await database.db
      .insert(workspaceOwners)
      .values({ workspaceId, organizationId });
    await database.db
      .delete(workspaceMemberships)
      .where(eq(workspaceMemberships.workspaceId, workspaceId));
    await database.db
      .insert(organizationMemberships)
      .values({ organizationId, userId, role: "admin" });
    const run = (job: string) =>
      processWorkspaceCreated(
        database.db,
        {
          workspaceId,
          operationId: crypto.randomUUID(),
          requestedByUserId: userId,
          action: "workspace.setup",
        },
        job,
      );
    await run("before");
    await database.db
      .delete(organizationMemberships)
      .where(eq(organizationMemberships.organizationId, organizationId));
    await run("after");
    expect(
      await database.db.select().from(sessionEvents).orderBy(sessionEvents.id),
    ).toMatchObject([
      { type: "workspace.ready", payload: { jobId: "before" } },
      { type: "workspace.setup_denied", payload: { jobId: "after" } },
    ]);
  });

  test.each(["context-reindex", "application-reindex"])(
    "outbox dispatch does not acknowledge a %s payload changed while sending",
    async (queue) => {
      const operationId = crypto.randomUUID();
      const payload = {
        workspaceId,
        connectionId: crypto.randomUUID(),
        generation: 1,
        revision: "a".repeat(40),
        operationId,
      };
      await database.db
        .insert(jobOutbox)
        .values({ id: operationId, queue, payload });
      const sender = {
        send: vi.fn(async () => {
          await database.db
            .update(jobOutbox)
            .set({ payload: { ...payload, generation: 2 }, dispatchedAt: null })
            .where(eq(jobOutbox.id, operationId));
          return "job-id";
        }),
      };

      await dispatchOutbox(database.db, sender);

      expect(sender.send).toHaveBeenCalledWith(queue, payload, {
        singletonKey: `${operationId}:1`,
      });
      expect(
        await database.db
          .select()
          .from(jobOutbox)
          .where(eq(jobOutbox.id, operationId)),
      ).toMatchObject([{ payload: { generation: 2 }, dispatchedAt: null }]);
    },
  );

  test("eligible setup without worker configuration fails durably instead of reporting ready", async () => {
    const operationId = crypto.randomUUID();
    await database.db
      .insert(workspaceProvisioning)
      .values({ workspaceId, operationId, requestedByUserId: userId });
    const data = {
      workspaceId,
      operationId,
      requestedByUserId: userId,
      action: "workspace.setup" as const,
    };
    await expect(
      processWorkspaceCreated(database.db, data, "missing-config"),
    ).rejects.toMatchObject({ code: "git_forge_unavailable" });
    expect(
      await database.db.select().from(workspaceProvisioning),
    ).toMatchObject([
      { status: "failed", attempts: 1, errorCode: "git_forge_unavailable" },
    ]);
    expect(
      await database.db
        .select()
        .from(sessionEvents)
        .where(eq(sessionEvents.type, "workspace.ready")),
    ).toHaveLength(0);
  });

  test("provisioning excludes provider secrets from job failures as well as durable activity", async () => {
    const operationId = crypto.randomUUID();
    await database.db
      .insert(workspaceProvisioning)
      .values({ workspaceId, operationId, requestedByUserId: userId });
    const token = "sensitive-service-token";
    const result = processWorkspaceCreated(
      database.db,
      {
        workspaceId,
        operationId,
        requestedByUserId: userId,
        action: "workspace.setup",
      },
      "unsafe-provider-error",
      {
        baseUrl: "https://forge.example.test",
        token,
        publicApiUrl: "https://api.example.test",
        encryptionKey,
        providerFactory: () => {
          throw new Error(`provider rejected ${token}`);
        },
      },
    );
    await expect(result).rejects.toMatchObject({
      message: "git_forge_unavailable",
      code: "git_forge_unavailable",
    });
    expect(
      JSON.stringify({
        events: await database.db.select().from(sessionEvents),
        audits: await database.db.select().from(auditEvents),
        provisioning: await database.db.select().from(workspaceProvisioning),
      }),
    ).not.toContain(token);
  });

  test("authorization-denied setup stays retryable for an authorized administrator", async () => {
    const operationId = crypto.randomUUID();
    await database.db
      .insert(workspaceProvisioning)
      .values({ workspaceId, operationId, requestedByUserId: userId });
    await database.db
      .update(workspaceMemberships)
      .set({ roles: ["viewer"] })
      .where(eq(workspaceMemberships.workspaceId, workspaceId));
    const data = {
      workspaceId,
      operationId,
      requestedByUserId: userId,
      action: "workspace.setup" as const,
    };
    await processWorkspaceCreated(database.db, data, "denied");
    expect(
      await database.db.select().from(workspaceProvisioning),
    ).toMatchObject([
      {
        status: "failed",
        step: "authorization_denied",
        errorCode: "workspace_setup_denied",
      },
    ]);
    expect(
      await database.db
        .select()
        .from(sessionEvents)
        .where(eq(sessionEvents.type, "workspace.setup_denied")),
    ).toMatchObject([{ payload: { retryable: true } }]);
    expect(
      await database.db
        .select()
        .from(sessionEvents)
        .where(
          eq(sessionEvents.operationKey, `workspace-created:${operationId}`),
        ),
    ).toHaveLength(0);
    await processWorkspaceCreated(
      database.db,
      { ...data, systemOperation: true },
      "unauthorized-admin-retry",
    );
    expect(
      await database.db.select().from(workspaceProvisioning),
    ).toMatchObject([{ status: "failed" }]);
    expect(await database.db.select().from(repositoryConnections)).toHaveLength(
      0,
    );
    const [administrator] = await database.db
      .insert(users)
      .values({
        email: "admin@example.test",
        name: "Administrator",
        passwordHash: "unused",
        isAdministrator: true,
      })
      .returning();
    const provider: ForgejoProvider = {
      testConnection: async () => ({ id: 42, username: "platform" }),
      listRepositories: async () => [],
      ensureWorkspaceRepository: async ({ name }) => ({
        id: name.endsWith("-context") ? 101 : 102,
        fullName: `platform/${name}`,
        cloneUrl: `https://forge.example.test/platform/${name}.git`,
        defaultBranch: "main",
        permissions: { push: true, admin: true },
        revision: "a".repeat(40),
        sourceTimestamp: "2026-09-04T10:15:00.000Z",
      }),
      ensureRepositoryWebhook: async () => ({ id: 201 }),
      ensurePullRequest: async () => {
        throw new Error("not used");
      },
    };
    await processWorkspaceCreated(
      database.db,
      { ...data, requestedByUserId: administrator!.id, systemOperation: true },
      "admin-retry",
      {
        baseUrl: "https://forge.example.test",
        token: "service-token",
        publicApiUrl: "https://api.example.test",
        encryptionKey,
        providerFactory: () => provider,
      },
    );
    expect(
      await database.db.select().from(workspaceProvisioning),
    ).toMatchObject([{ status: "ready" }]);
    expect(await database.db.select().from(repositoryConnections)).toHaveLength(
      2,
    );
  });

  test("workspace setup provisions two managed sources with exact revisions and no exposed service credential", async () => {
    const token = "platform-service-secret";
    const operationId = crypto.randomUUID();
    await database.db
      .insert(workspaceProvisioning)
      .values({ workspaceId, operationId, requestedByUserId: userId });
    const ensureWorkspaceRepository = vi.fn<
      ForgejoProvider["ensureWorkspaceRepository"]
    >(async ({ name }) => ({
      id: name.endsWith("-context") ? 101 : 102,
      fullName: `concord/${name}`,
      cloneUrl: `https://forge.example.test/concord/${name}.git`,
      defaultBranch: "main",
      permissions: { push: true, admin: true },
      revision: name.endsWith("-context") ? "a".repeat(40) : "b".repeat(40),
      sourceTimestamp: "2026-09-04T10:15:00.000Z",
    }));
    const ensureRepositoryWebhook = vi.fn<
      ForgejoProvider["ensureRepositoryWebhook"]
    >(async ({ fullName }) => ({
      id: fullName.endsWith("-context") ? 201 : 202,
    }));
    const provider: ForgejoProvider = {
      testConnection: async () => ({ id: 42, username: "concord" }),
      listRepositories: async () => [],
      ensureWorkspaceRepository,
      ensureRepositoryWebhook,
      ensurePullRequest: async () => {
        throw new Error("not used");
      },
    };
    const data = {
      workspaceId,
      operationId,
      requestedByUserId: userId,
      action: "workspace.setup" as const,
    };

    await processWorkspaceCreated(database.db, data, "provision-job", {
      baseUrl: "https://forge.example.test",
      token,
      publicApiUrl: "https://api.example.test",
      encryptionKey,
      providerFactory: () => provider,
    });
    await processWorkspaceCreated(database.db, data, "duplicate-job", {
      baseUrl: "https://forge.example.test",
      token,
      publicApiUrl: "https://api.example.test",
      encryptionKey,
      providerFactory: () => provider,
    });

    expect(ensureWorkspaceRepository).toHaveBeenCalledTimes(2);
    expect(ensureRepositoryWebhook).toHaveBeenCalledTimes(2);
    expect(
      await database.db.select().from(workspaceProvisioning),
    ).toMatchObject([
      { status: "ready", step: "ready", attempts: 1, errorCode: null },
    ]);
    expect(await database.db.select().from(gitForgeConnections)).toMatchObject([
      { managed: true, accountUsername: "concord", status: "current" },
    ]);
    expect(
      await database.db.select().from(repositoryConnections),
    ).toMatchObject([
      {
        kind: "context",
        managed: true,
        status: "current",
        currentRevision: "a".repeat(40),
      },
      {
        kind: "primary_application",
        managed: true,
        status: "current",
        currentRevision: "b".repeat(40),
      },
    ]);
    expect(await database.db.select().from(repositoryRevisions)).toHaveLength(
      2,
    );
    expect(await database.db.select().from(jobOutbox)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          queue: "context-reindex",
          payload: {
            workspaceId,
            connectionId: expect.any(String),
            generation: 1,
            revision: "a".repeat(40),
            operationId: expect.any(String),
          },
        }),
        expect.objectContaining({
          queue: "application-reindex",
          payload: {
            workspaceId,
            connectionId: expect.any(String),
            generation: 1,
            revision: "b".repeat(40),
            operationId: expect.any(String),
          },
        }),
      ]),
    );
    const visible = JSON.stringify({
      events: await database.db.select().from(sessionEvents),
      audits: await database.db.select().from(auditEvents),
    });
    expect(visible).not.toContain(token);
    expect(
      await database.db
        .select()
        .from(sessionEvents)
        .where(
          eq(sessionEvents.operationKey, `workspace-created:${operationId}`),
        ),
    ).toMatchObject([{ type: "workspace.ready" }]);
  });

  test.each([
    "current",
    "unavailable",
    "stale",
    "branch_deleted",
    "pending",
    "pending_during_webhook",
    "replaced_during_webhook",
  ])(
    "provisioning retry rotates the completed managed source credential in state %s",
    async (state) => {
      const operationId = crypto.randomUUID();
      await database.db
        .insert(workspaceProvisioning)
        .values({ workspaceId, operationId, requestedByUserId: userId });
      let applicationAttempts = 0;
      let onContextWebhook: (() => Promise<void>) | undefined;
      const ensureWorkspaceRepository = vi.fn<
        ForgejoProvider["ensureWorkspaceRepository"]
      >(async ({ name }) => {
        if (name.endsWith("-application") && applicationAttempts++ === 0)
          throw new ForgejoError("git_forge_unavailable");
        return {
          id: name.endsWith("-context") ? 101 : 102,
          fullName: `concord/${name}`,
          cloneUrl: `https://forge.example.test/concord/${name}.git`,
          defaultBranch: "main",
          permissions: { push: true, admin: true },
          revision: name.endsWith("-context") ? "a".repeat(40) : "b".repeat(40),
          sourceTimestamp: "2026-09-04T10:15:00.000Z",
        };
      });
      const provider: ForgejoProvider = {
        testConnection: async () => ({ id: 42, username: "concord" }),
        listRepositories: async () => [],
        ensureWorkspaceRepository,
        ensureRepositoryWebhook: async ({ fullName }) => {
          if (fullName.endsWith("-context")) await onContextWebhook?.();
          return { id: 201 };
        },
        ensurePullRequest: async () => {
          throw new Error("not used");
        },
      };
      const data = {
        workspaceId,
        operationId,
        requestedByUserId: userId,
        action: "workspace.setup" as const,
      };
      const options = {
        baseUrl: "https://forge.example.test",
        token: "revoked-service-token",
        publicApiUrl: "https://api.example.test",
        encryptionKey,
        providerFactory: () => provider,
      };

      await expect(
        processWorkspaceCreated(database.db, data, "failed-job", options),
      ).rejects.toMatchObject({ code: "git_forge_unavailable" });
      expect(
        await database.db.select().from(workspaceProvisioning),
      ).toMatchObject([
        {
          status: "failed",
          step: "context_repository_ready",
          attempts: 1,
          errorCode: "git_forge_unavailable",
        },
      ]);
      expect(
        await database.db.select().from(repositoryConnections),
      ).toMatchObject([{ kind: "context", status: "current" }]);

      const [context] = await database.db.select().from(repositoryConnections);
      const pendingCredential = encryptRepositoryCredential(
        { token: "owner-replacement-token" },
        encryptionKey,
      );
      if (state !== "current") {
        await processRepositorySynchronization(
          database.db,
          {
            workspaceId,
            connectionId: context!.id,
            generation: context!.generation,
            operationId: crypto.randomUUID(),
            requestedByUserId: userId,
            action: "repositories.manage",
          },
          "revoked-context-sync",
          async () => {
            throw new Error("revoked credential");
          },
          encryptionKey,
        );
        expect(
          await database.db.select().from(repositoryConnections),
        ).toMatchObject([
          { status: "unavailable", errorCode: "repository_unavailable" },
        ]);
        if (state === "stale")
          await database.db
            .update(repositoryConnections)
            .set({ status: "stale" })
            .where(eq(repositoryConnections.id, context!.id));
        if (state === "branch_deleted") {
          const deliveryId = crypto.randomUUID();
          await database.db.insert(gitForgeWebhookDeliveries).values({
            connectionId: context!.gitForgeConnectionId!,
            deliveryId,
            event: "push",
            checksum: "f".repeat(64),
            rawBody: JSON.stringify({
              ref: "refs/heads/main",
              before: context!.currentRevision,
              after: "0".repeat(40),
              deleted: true,
              repository: {
                id: context!.externalRepositoryId,
                updated_at: "2026-09-05T10:00:00.000Z",
              },
              head_commit: null,
            }),
          });
          const resolver = vi.fn<RepositoryResolver>(async () => {
            throw new Error("repository_unavailable");
          });
          await expect(
            processForgejoWebhookDelivery(
              database.db,
              { connectionId: context!.gitForgeConnectionId!, deliveryId },
              "context-branch-deleted",
              resolver,
              encryptionKey,
            ),
          ).rejects.toThrow();
          expect(resolver).toHaveBeenCalledOnce();
          expect(
            await database.db.select().from(repositoryConnections),
          ).toMatchObject([
            { status: "stale", errorCode: "git_forge_unavailable" },
          ]);
        }
        if (state === "pending")
          await database.db
            .update(repositoryConnections)
            .set({
              status: "stale",
              pendingUrl: "https://owner.example/context.git",
              pendingRef: "main",
              pendingCredentialEncrypted: pendingCredential,
              pendingSourceGeneration: 2,
              generation: 2,
            })
            .where(eq(repositoryConnections.id, context!.id));
      }
      if (state === "pending_during_webhook")
        onContextWebhook = async () => {
          await database.db
            .update(repositoryConnections)
            .set({
              status: "stale",
              pendingUrl: "https://owner.example/context.git",
              pendingRef: "main",
              pendingCredentialEncrypted: pendingCredential,
              pendingSourceGeneration: 2,
              generation: 2,
            })
            .where(eq(repositoryConnections.id, context!.id));
        };
      if (state === "replaced_during_webhook")
        onContextWebhook = async () => {
          await database.db
            .update(repositoryConnections)
            .set({
              managed: false,
              url: "https://owner.example/context.git",
              gitForgeConnectionId: null,
              externalRepositoryId: null,
              fullName: null,
              defaultBranch: null,
              credentialEncrypted: pendingCredential,
              sourceGeneration: 2,
              generation: 2,
            })
            .where(eq(repositoryConnections.id, context!.id));
        };
      const [administrator] = await database.db
        .insert(users)
        .values({
          email: "retry-admin@example.test",
          name: "Administrator",
          passwordHash: "unused",
          isAdministrator: true,
        })
        .returning();
      const retry = processWorkspaceCreated(
        database.db,
        {
          ...data,
          requestedByUserId: administrator!.id,
          systemOperation: true,
        },
        "retry-job",
        { ...options, token: "replacement-service-token" },
      );
      if (state === "replaced_during_webhook") {
        await expect(retry).rejects.toMatchObject({
          code: "git_forge_unavailable",
        });
        expect(
          await database.db.select().from(repositoryConnections),
        ).toMatchObject([
          {
            managed: false,
            credentialEncrypted: pendingCredential,
            sourceGeneration: 2,
          },
        ]);
        expect(
          await database.db.select().from(workspaceProvisioning),
        ).toMatchObject([{ status: "failed" }]);
        return;
      }
      await retry;

      expect(
        await database.db.select().from(repositoryConnections),
      ).toHaveLength(2);
      expect(await database.db.select().from(repositoryRevisions)).toHaveLength(
        2,
      );
      expect(
        await database.db.select().from(workspaceProvisioning),
      ).toMatchObject([{ status: "ready", attempts: 2 }]);
      const sources = await database.db.select().from(repositoryConnections);
      expect(
        sources.map(
          (source) =>
            decryptRepositoryCredential(
              source.credentialEncrypted!,
              encryptionKey,
            ).token,
        ),
      ).toEqual(["replacement-service-token", "replacement-service-token"]);
      expect(sources.find((source) => source.id === context!.id)).toMatchObject(
        {
          currentRevision: context!.currentRevision,
          sourceTimestamp: context!.sourceTimestamp,
          synchronizedAt: context!.synchronizedAt,
          status:
            state === "current"
              ? "current"
              : state === "unavailable"
                ? "unavailable"
                : "stale",
          errorCode:
            state === "current"
              ? null
              : state === "branch_deleted"
                ? "git_forge_unavailable"
                : "repository_unavailable",
          ...(state.startsWith("pending")
            ? {
                pendingUrl: "https://owner.example/context.git",
                pendingCredentialEncrypted: pendingCredential,
                pendingSourceGeneration: 2,
                generation: 2,
              }
            : { pendingUrl: null }),
        },
      );
      expect(
        ensureWorkspaceRepository.mock.calls.filter(([input]) =>
          input.name.endsWith("-context"),
        ),
      ).toHaveLength(1);
      expect(
        ensureWorkspaceRepository.mock.calls.filter(([input]) =>
          input.name.endsWith("-application"),
        ),
      ).toHaveLength(2);
      if (state === "unavailable") {
        const resolver = vi.fn<RepositoryResolver>(async () => ({
          revision: context!.currentRevision!,
          sourceTimestamp: "2026-09-04T10:15:00.000Z",
        }));
        await processRepositorySynchronization(
          database.db,
          {
            workspaceId,
            connectionId: context!.id,
            generation: context!.generation,
            operationId: crypto.randomUUID(),
            requestedByUserId: userId,
            action: "repositories.manage",
          },
          "manual-sync-after-rotation",
          resolver,
          encryptionKey,
        );
        expect(resolver).toHaveBeenCalledWith({
          url: context!.url,
          ref: context!.ref,
          credential: {
            username: "concord",
            token: "replacement-service-token",
          },
        });
        expect(
          await database.db
            .select()
            .from(repositoryConnections)
            .where(eq(repositoryConnections.id, context!.id)),
        ).toMatchObject([
          {
            status: "current",
            errorCode: null,
            currentRevision: context!.currentRevision,
          },
        ]);
      }
    },
  );

  test.each([
    { stage: "authentication", failures: ["credential"] },
    { stage: "context", failures: ["context_repository", "context_webhook"] },
    {
      stage: "application",
      failures: ["application_repository", "application_webhook"],
    },
  ])(
    "provisioning recovers from $stage failures without duplicating either source",
    async ({ failures }) => {
      const operationId = crypto.randomUUID();
      await database.db
        .insert(workspaceProvisioning)
        .values({ workspaceId, operationId, requestedByUserId: userId });
      const pending = [...failures];
      const failOnce = (effect: string) => {
        if (pending[0] === effect) {
          pending.shift();
          throw new ForgejoError(
            effect === "credential"
              ? "git_forge_credential_revoked"
              : "git_forge_unavailable",
          );
        }
      };
      const provider: ForgejoProvider = {
        testConnection: async () => {
          failOnce("credential");
          return { id: 42, username: "concord" };
        },
        listRepositories: async () => [],
        ensureWorkspaceRepository: async ({ name }) => {
          const repositoryKind = name.endsWith("-context")
            ? "context"
            : "application";
          failOnce(`${repositoryKind}_repository`);
          return {
            id: repositoryKind === "context" ? 101 : 102,
            fullName: `concord/${name}`,
            cloneUrl: `https://forge.example.test/concord/${name}.git`,
            defaultBranch: "main",
            permissions: { push: true, admin: true },
            revision:
              repositoryKind === "context" ? "a".repeat(40) : "b".repeat(40),
            sourceTimestamp: "2026-09-04T10:15:00.000Z",
          };
        },
        ensureRepositoryWebhook: async ({ fullName }) => {
          failOnce(
            `${fullName.endsWith("-context") ? "context" : "application"}_webhook`,
          );
          return { id: 201 };
        },
        ensurePullRequest: async () => {
          throw new Error("not used");
        },
      };
      const data = {
        workspaceId,
        operationId,
        requestedByUserId: userId,
        action: "workspace.setup" as const,
      };
      const options = {
        baseUrl: "https://forge.example.test",
        token: "service-token",
        publicApiUrl: "https://api.example.test",
        encryptionKey,
        providerFactory: () => provider,
      };

      for (const effect of failures) {
        expect(pending[0]).toBe(effect);
        await expect(
          processWorkspaceCreated(database.db, data, effect, options),
          effect,
        ).rejects.toBeInstanceOf(GitForgeError);
      }
      expect(pending).toEqual([]);
      await processWorkspaceCreated(database.db, data, "retry-job", options);

      expect(
        await database.db.select().from(workspaceProvisioning),
      ).toMatchObject([
        { status: "ready", attempts: failures.length + 1, errorCode: null },
      ]);
      expect(
        await database.db.select().from(repositoryConnections),
      ).toHaveLength(2);
      expect(await database.db.select().from(repositoryRevisions)).toHaveLength(
        2,
      );
    },
  );

  test("concurrent workspace provisioning keeps deterministic sources isolated", async () => {
    const [otherWorkspace] = await database.db
      .insert(workspaces)
      .values({ name: "Other", slug: "other", capabilities: ["core"] })
      .returning();
    await database.db
      .insert(workspaceMemberships)
      .values({ workspaceId: otherWorkspace!.id, userId, roles: ["admin"] });
    let repositoryId = 100;
    const names: string[] = [];
    const provider: ForgejoProvider = {
      testConnection: async () => ({ id: 42, username: "concord" }),
      listRepositories: async () => [],
      ensureWorkspaceRepository: async ({ name }) => {
        names.push(name);
        return {
          id: ++repositoryId,
          fullName: `concord/${name}`,
          cloneUrl: `https://forge.example.test/concord/${name}.git`,
          defaultBranch: "main",
          permissions: { push: true, admin: true },
          revision: "a".repeat(40),
          sourceTimestamp: "2026-09-04T10:15:00.000Z",
        };
      },
      ensureRepositoryWebhook: async () => ({ id: 201 }),
      ensurePullRequest: async () => {
        throw new Error("not used");
      },
    };
    const options = {
      baseUrl: "https://forge.example.test",
      token: "service-token",
      publicApiUrl: "https://api.example.test",
      encryptionKey,
      providerFactory: () => provider,
    };

    await Promise.all(
      [workspaceId, otherWorkspace!.id].map(async (id) => {
        const operationId = crypto.randomUUID();
        await database.db
          .insert(workspaceProvisioning)
          .values({ workspaceId: id, operationId, requestedByUserId: userId });
        await processWorkspaceCreated(
          database.db,
          {
            workspaceId: id,
            operationId,
            requestedByUserId: userId,
            action: "workspace.setup",
          },
          `job-${id}`,
          options,
        );
      }),
    );

    expect(new Set(names)).toHaveProperty("size", 4);
    expect(
      await database.db
        .select()
        .from(repositoryConnections)
        .where(eq(repositoryConnections.workspaceId, workspaceId)),
    ).toHaveLength(2);
    expect(
      await database.db
        .select()
        .from(repositoryConnections)
        .where(eq(repositoryConnections.workspaceId, otherWorkspace!.id)),
    ).toHaveLength(2);
  });

  test("overlapping setup defers before external effects and creates only one webhook per source", async () => {
    const operationId = crypto.randomUUID();
    await database.db
      .insert(workspaceProvisioning)
      .values({ workspaceId, operationId, requestedByUserId: userId });
    let release!: () => void;
    const postGate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let started!: () => void;
    const postStarted = new Promise<void>((resolve) => {
      started = resolve;
    });
    const hooks = new Map<
      string,
      { id: number; type: string; active: boolean; config: { url: string } }[]
    >();
    let posts = 0;
    const remote = createForgejoProvider(
      "https://forge.example.test",
      "service-token",
      async (input, init) => {
        const path = new URL(String(input)).pathname;
        if (init?.method === "GET") return Response.json(hooks.get(path) ?? []);
        if (init?.method === "POST") {
          const id = ++posts;
          if (id === 1) {
            started();
            await postGate;
          }
          const hook = { ...JSON.parse(String(init.body)), id };
          hooks.set(path, [...(hooks.get(path) ?? []), hook]);
          return Response.json(hook);
        }
        if (init?.method === "PATCH")
          return Response.json({ id: Number(path.split("/").at(-1)) });
        throw new Error("unexpected webhook request");
      },
    );
    const provider: ForgejoProvider = {
      testConnection: async () => ({ id: 42, username: "concord" }),
      listRepositories: async () => [],
      ensureWorkspaceRepository: async ({ name }) => {
        return {
          id: name.endsWith("-context") ? 101 : 102,
          fullName: `concord/${name}`,
          cloneUrl: `https://forge.example.test/concord/${name}.git`,
          defaultBranch: "main",
          permissions: { push: true, admin: true },
          revision: "a".repeat(40),
          sourceTimestamp: "2026-09-04T10:15:00.000Z",
        };
      },
      ensureRepositoryWebhook: remote.ensureRepositoryWebhook,
      ensurePullRequest: async () => {
        throw new Error("not used");
      },
    };
    const data = {
      workspaceId,
      operationId,
      requestedByUserId: userId,
      action: "workspace.setup" as const,
    };
    const options = {
      baseUrl: "https://forge.example.test",
      token: "service-token",
      publicApiUrl: "https://api.example.test",
      encryptionKey,
      providerFactory: () => provider,
    };

    const first = processWorkspaceCreated(database.db, data, "first", options);
    try {
      await postStarted;
      await expect(
        processWorkspaceCreated(database.db, data, "duplicate", options),
      ).rejects.toThrow("workspace_provisioning_busy");
      expect(posts).toBe(1);
    } finally {
      release();
      await first;
    }
    await processWorkspaceCreated(database.db, data, "deferred-retry", options);
    expect(posts).toBe(2);
    expect([...hooks.values()].map((items) => items.length)).toEqual([1, 1]);

    expect(await database.db.select().from(repositoryConnections)).toHaveLength(
      2,
    );
    expect(await database.db.select().from(repositoryRevisions)).toHaveLength(
      2,
    );
    expect(
      await database.db
        .select()
        .from(auditEvents)
        .where(eq(auditEvents.action, "repository.provisioned")),
    ).toHaveLength(2);
    expect(
      await database.db
        .select()
        .from(sessionEvents)
        .where(eq(sessionEvents.type, "workspace.ready")),
    ).toHaveLength(1);
    expect(
      await database.db.select().from(workspaceProvisioning),
    ).toMatchObject([{ status: "ready", step: "ready" }]);
  });

  test("a crash after send can redispatch without duplicating the visible result", async () => {
    const operationId = crypto.randomUUID();
    const payload = {
      workspaceId,
      operationId,
      requestedByUserId: userId,
      action: "workspace.setup",
    };
    await database.db
      .insert(jobOutbox)
      .values({ id: operationId, queue: "workspace-created", payload });
    const sentJobIds = ["first-job-id", "redispatched-job-id"];
    const sender = { send: vi.fn(async () => sentJobIds.shift() ?? null) };

    await dispatchOutbox(database.db, sender);
    await database.db
      .update(jobOutbox)
      .set({ dispatchedAt: null })
      .where(eq(jobOutbox.id, operationId));
    await dispatchOutbox(database.db, sender);
    const data = {
      workspaceId,
      operationId,
      requestedByUserId: userId,
      action: "workspace.setup" as const,
    };
    await processWorkspaceCreated(database.db, data, "first-job-id");
    await processWorkspaceCreated(database.db, data, "redispatched-job-id");

    expect(sender.send).toHaveBeenCalledTimes(2);
    expect(
      await database.db
        .select()
        .from(sessionEvents)
        .where(
          eq(sessionEvents.operationKey, `workspace-created:${operationId}`),
        ),
    ).toHaveLength(1);
    expect(
      await database.db
        .select()
        .from(auditEvents)
        .where(eq(auditEvents.workspaceId, workspaceId)),
    ).toHaveLength(1);
  });

  test("pg-boss dispatches an outbox operation to one visible result", async () => {
    const operationId = crypto.randomUUID();
    await database.db.insert(jobOutbox).values({
      id: operationId,
      queue: "workspace-created",
      payload: {
        workspaceId,
        operationId,
        requestedByUserId: userId,
        action: "workspace.setup",
      },
    });
    const stop = await startWorker(databaseUrl!, 0);
    try {
      await expect
        .poll(
          async () => {
            const events = await database.db
              .select()
              .from(sessionEvents)
              .where(
                eq(
                  sessionEvents.operationKey,
                  `workspace-created:${operationId}`,
                ),
              );
            return events.length;
          },
          { timeout: 15_000 },
        )
        .toBe(1);
      const [outbox] = await database.db
        .select()
        .from(jobOutbox)
        .where(eq(jobOutbox.id, operationId));
      expect(outbox?.dispatchedAt).toBeInstanceOf(Date);
    } finally {
      await stop();
    }
  });

  test("queued work denies a user whose role changed after enqueue", async () => {
    const operationId = crypto.randomUUID();
    await database.db.insert(jobOutbox).values({
      id: operationId,
      queue: "workspace-created",
      payload: {
        workspaceId,
        operationId,
        requestedByUserId: userId,
        action: "workspace.setup",
      },
    });
    await database.db
      .update(workspaceMemberships)
      .set({ roles: ["viewer"] })
      .where(eq(workspaceMemberships.userId, userId));

    const stop = await startWorker(databaseUrl!, 0);
    try {
      await expect
        .poll(
          async () => {
            const [event] = await database.db
              .select()
              .from(sessionEvents)
              .where(
                eq(
                  sessionEvents.operationKey,
                  `workspace-created:${operationId}`,
                ),
              );
            return event;
          },
          { timeout: 15_000 },
        )
        .toMatchObject({
          type: "workspace.setup_denied",
          payload: { reason: "role_forbidden" },
        });
      expect(
        await database.db
          .select()
          .from(auditEvents)
          .where(eq(auditEvents.workspaceId, workspaceId)),
      ).toMatchObject([
        { action: "workspace.setup", actorId: userId, outcome: "denied" },
      ]);
    } finally {
      await stop();
    }
  });

  test("pg-boss processes an application reindex outbox job", async () => {
    const revision = "5".repeat(40);
    const [connection] = await database.db
      .insert(repositoryConnections)
      .values({
        workspaceId,
        kind: "primary_application",
        url: "https://git.example/app.git",
        ref: "main",
        status: "current",
        currentRevision: revision,
      })
      .returning();
    await database.db.insert(repositoryRevisions).values({
      connectionId: connection!.id,
      operationId: crypto.randomUUID(),
      revision,
      url: connection!.url!,
      ref: connection!.ref!,
      sourceTimestamp: new Date(),
    });
    const operationId = crypto.randomUUID();
    await database.db.insert(jobOutbox).values({
      id: operationId,
      queue: "application-reindex",
      payload: {
        workspaceId,
        connectionId: connection!.id,
        generation: 1,
        revision,
        operationId,
      },
    });
    const coverage = {
      totalFileCount: 0,
      indexedFileCount: 0,
      excludedFileCount: 0,
      exclusionCounts: {
        binary: 0,
        oversized: 0,
        generated: 0,
        ignored: 0,
        policyDenied: 0,
        symlink: 0,
      },
    };
    const stop = await startWorker(databaseUrl!, 0, {
      resolver: vi.fn(),
      applicationSnapshotReader: async () => ({
        revision,
        files: [],
        coverage,
      }),
      encryptionKey,
    });
    try {
      await expect
        .poll(
          async () =>
            (
              await database.db
                .select()
                .from(applicationIndexRuns)
                .where(eq(applicationIndexRuns.current, true))
            ).length,
          { timeout: 15_000 },
        )
        .toBe(1);
      expect(
        await database.db.select().from(applicationIndexRuns),
      ).toMatchObject([{ status: "completed", revision }]);
    } finally {
      await stop();
    }
  });

  test.each(["before resolution", "during resolution"])(
    "repository synchronization clears its refresh when access is revoked %s",
    async (timing) => {
      const [repository] = await database.db
        .insert(repositoryConnections)
        .values({
          workspaceId,
          kind: "primary_application",
          url: "https://git.example/app.git",
          ref: "main",
          status: "stale",
          currentRevision: "a".repeat(40),
          refreshGeneration: 1,
        })
        .returning();
      const revoke = () =>
        database.db
          .update(workspaceMemberships)
          .set({ roles: ["viewer"] })
          .where(eq(workspaceMemberships.userId, userId));
      const resolver = vi.fn<RepositoryResolver>(async () => {
        await revoke();
        return {
          revision: "b".repeat(40),
          sourceTimestamp: "2026-09-03T10:30:00.000Z",
        };
      });
      if (timing === "before resolution") await revoke();

      await processRepositorySynchronization(
        database.db,
        {
          workspaceId,
          connectionId: repository!.id,
          generation: 1,
          operationId: crypto.randomUUID(),
          requestedByUserId: userId,
          action: "repositories.manage",
        },
        "denied-sync",
        resolver,
        encryptionKey,
      );

      expect(resolver).toHaveBeenCalledTimes(
        timing === "before resolution" ? 0 : 1,
      );
      expect(
        await database.db.select().from(repositoryConnections),
      ).toMatchObject([
        {
          id: repository!.id,
          status: "current",
          currentRevision: "a".repeat(40),
          refreshGeneration: null,
        },
      ]);
    },
  );

  test.each([
    [1, false],
    [null, false],
    [1, true],
  ] as const)(
    "a failed synchronization job retires its generation (refresh: %s, missing requester: %s)",
    async (refreshGeneration, missingRequester) => {
      const [repository] = await database.db
        .insert(repositoryConnections)
        .values({
          workspaceId,
          kind: "primary_application",
          url: "https://git.example/app.git",
          ref: "main",
          status: "stale",
          currentRevision: "a".repeat(40),
          refreshGeneration,
        })
        .returning();
      const data = {
        workspaceId,
        connectionId: repository!.id,
        generation: 1,
        operationId: crypto.randomUUID(),
        requestedByUserId: missingRequester ? crypto.randomUUID() : userId,
        action: "repositories.manage" as const,
      };
      const stop = await startWorker(databaseUrl!, 0);
      const boss = new PgBoss(databaseUrl!);
      try {
        await boss.start();
        await boss.send("repository-synchronize", data, { retryLimit: 0 });
        await expect
          .poll(
            async () =>
              (
                await database.db
                  .select()
                  .from(repositoryConnections)
                  .where(eq(repositoryConnections.id, repository!.id))
              )[0],
            { timeout: 15_000 },
          )
          .toMatchObject({
            status: "unavailable",
            refreshGeneration: null,
            errorCode: "repository_unavailable",
            generation: 2,
          });
        const lateResolver = vi.fn<RepositoryResolver>();
        await processRepositorySynchronization(
          database.db,
          data,
          "expired-sync",
          lateResolver,
          encryptionKey,
        );
        expect(lateResolver).not.toHaveBeenCalled();
        expect(
          await database.db
            .select({ type: sessionEvents.type })
            .from(sessionEvents)
            .where(
              eq(
                sessionEvents.operationKey,
                `repository-synchronize:${data.operationId}`,
              ),
            ),
        ).toEqual([{ type: "repository.unavailable" }]);
        expect(await database.db.select().from(auditEvents)).toMatchObject([
          {
            actorId: missingRequester ? null : userId,
            action: "repository.synchronization_failed",
            outcome: "failed",
            targetId: repository!.id,
          },
        ]);
      } finally {
        await boss.stop();
        await stop();
      }
    },
  );

  test("repository synchronization records one exact revision without exposing its credential", async () => {
    const secret = "worker-repository-secret";
    const [legacy] = await database.db
      .insert(workspaceAgentSkills)
      .values({
        workspaceId,
        createdByUserId: userId,
        name: "Preexisting",
        instructions: "Original instructions.",
        useCases: ["analysis"],
      })
      .returning();
    const [connection] = await database.db
      .insert(repositoryConnections)
      .values({
        workspaceId,
        kind: "context",
        url: "https://git.example/context.git",
        ref: "main",
        credentialEncrypted: encryptRepositoryCredential(
          { token: secret },
          encryptionKey,
        ),
      })
      .returning();
    const operationId = crypto.randomUUID();
    const data = {
      workspaceId,
      connectionId: connection!.id,
      generation: 1,
      operationId,
      requestedByUserId: userId,
      action: "repositories.manage" as const,
    };
    const resolver = vi.fn<RepositoryResolver>(async () => ({
      revision: "a".repeat(40),
      sourceTimestamp: "2026-09-03T10:30:00.000Z",
    }));

    await processRepositorySynchronization(
      database.db,
      data,
      "first-job",
      resolver,
      encryptionKey,
      async ({ revision, guidanceRepositoryId }) => {
        expect(guidanceRepositoryId).toBe(connection!.id);
        return {
          revision,
          files: [
            {
              path: ".concord/skill-adoptions.json",
              content: JSON.stringify({ [legacy!.id]: null }),
            },
          ],
        };
      },
    );
    await processRepositorySynchronization(
      database.db,
      data,
      "retry-job",
      resolver,
      encryptionKey,
    );

    expect(resolver).toHaveBeenCalledOnce();
    expect(
      await database.db
        .select()
        .from(workspaceAgentSkills)
        .where(eq(workspaceAgentSkills.id, legacy!.id)),
    ).toMatchObject([{ retiredAt: expect.any(Date) }]);
    expect(resolver.mock.calls[0]?.[0]).toMatchObject({
      credential: { token: secret },
    });
    expect(await database.db.select().from(repositoryRevisions)).toMatchObject([
      {
        operationId,
        revision: "a".repeat(40),
        sourceTimestamp: new Date("2026-09-03T10:30:00.000Z"),
      },
    ]);
    expect(
      await database.db.select().from(repositoryConnections),
    ).toMatchObject([
      { status: "current", currentRevision: "a".repeat(40), errorCode: null },
    ]);
    const [reindex] = await database.db
      .select()
      .from(jobOutbox)
      .where(eq(jobOutbox.queue, "context-reindex"));
    expect(reindex).toMatchObject({
      id: expect.any(String),
      payload: {
        workspaceId,
        connectionId: connection!.id,
        generation: 1,
        revision: "a".repeat(40),
        operationId: expect.any(String),
      },
    });
    expect(reindex!.payload.operationId).toBe(reindex!.id);
    expect(reindex!.id).not.toBe(operationId);
    const events = await database.db
      .select()
      .from(sessionEvents)
      .where(
        eq(sessionEvents.operationKey, `repository-synchronize:${operationId}`),
      );
    expect(events).toHaveLength(1);
    expect(JSON.stringify(events)).not.toContain(secret);
    expect(
      JSON.stringify(await database.db.select().from(auditEvents)),
    ).not.toContain(secret);
  });

  test("replacing context reconciles merged legacy deletions on the outgoing branch", async () => {
    const oldUrl = "https://git.example/outgoing.git";
    const newUrl = "https://git.example/replacement.git";
    const [connection] = await database.db
      .insert(repositoryConnections)
      .values({
        workspaceId,
        kind: "context",
        url: oldUrl,
        ref: "main",
        currentRevision: "a".repeat(40),
        pendingUrl: newUrl,
        pendingRef: "replacement",
        pendingSourceGeneration: 2,
      })
      .returning();
    const [deleted, retained] = await database.db
      .insert(workspaceAgentSkills)
      .values(
        ["Deleted", "Retained"].map((name) => ({
          workspaceId,
          createdByUserId: userId,
          name,
          instructions: name,
          useCases: ["analysis" as const],
        })),
      )
      .returning();
    await processRepositorySynchronization(
      database.db,
      {
        workspaceId,
        connectionId: connection!.id,
        generation: 1,
        operationId: crypto.randomUUID(),
        requestedByUserId: userId,
        action: "repositories.manage",
      },
      "replace",
      async ({ url, ref }) => {
        expect(ref).toBe(url === oldUrl ? "main" : "replacement");
        return {
          revision: (url === oldUrl ? "b" : "c").repeat(40),
          sourceTimestamp: new Date().toISOString(),
        };
      },
      encryptionKey,
      async ({ revision, url }) => {
        if (url === oldUrl) expect(revision).toBe("b".repeat(40));
        return {
          revision,
          files:
            url === oldUrl
              ? [
                  {
                    path: ".concord/skill-adoptions.json",
                    content: JSON.stringify({ [deleted!.id]: null }),
                  },
                ]
              : [],
        };
      },
    );
    expect(
      await database.db.select().from(repositoryConnections),
    ).toMatchObject([{ url: newUrl, sourceGeneration: 2 }]);
    expect(
      await database.db
        .select()
        .from(workspaceAgentSkills)
        .where(isNull(workspaceAgentSkills.retiredAt)),
    ).toMatchObject([{ id: retained!.id }]);
  });

  test("repository synchronization preserves its last revision when access becomes unavailable", async () => {
    const [connection] = await database.db
      .insert(repositoryConnections)
      .values({
        workspaceId,
        kind: "primary_application",
        url: "https://git.example/app.git",
        ref: "main",
        status: "current",
        currentRevision: "b".repeat(40),
        sourceTimestamp: new Date("2026-09-02T10:00:00.000Z"),
        synchronizedAt: new Date("2026-09-02T10:01:00.000Z"),
      })
      .returning();
    const data = {
      workspaceId,
      connectionId: connection!.id,
      generation: 1,
      operationId: crypto.randomUUID(),
      requestedByUserId: userId,
      action: "repositories.manage" as const,
    };

    await processRepositorySynchronization(
      database.db,
      data,
      "failed-job",
      async () => {
        throw new Error("remote included a secret");
      },
      encryptionKey,
    );

    expect(
      await database.db.select().from(repositoryConnections),
    ).toMatchObject([
      {
        status: "unavailable",
        currentRevision: "b".repeat(40),
        errorCode: "repository_unavailable",
      },
    ]);
    expect(
      JSON.stringify(await database.db.select().from(sessionEvents)),
    ).not.toContain("remote included a secret");

    await database.db
      .update(repositoryConnections)
      .set({
        pendingUrl: "https://git.example/replacement.git",
        pendingRef: "main",
        pendingSourceGeneration: 2,
        generation: 2,
      })
      .where(eq(repositoryConnections.id, connection!.id));
    await processRepositorySynchronization(
      database.db,
      { ...data, generation: 2, operationId: crypto.randomUUID() },
      "rejected-replacement",
      async () => {
        throw new Error("replacement unavailable");
      },
      encryptionKey,
    );
    expect(
      await database.db.select().from(repositoryConnections),
    ).toMatchObject([
      {
        status: "unavailable",
        pendingUrl: null,
        sourceGeneration: 1,
        currentRevision: "b".repeat(40),
      },
    ]);
  });

  test("primary application synchronization schedules its exact revision for indexing", async () => {
    const [connection] = await database.db
      .insert(repositoryConnections)
      .values({
        workspaceId,
        kind: "primary_application",
        url: "https://git.example/app.git",
        ref: "main",
      })
      .returning();
    const revision = "e".repeat(40);
    const data = {
      workspaceId,
      connectionId: connection!.id,
      generation: 1,
      operationId: crypto.randomUUID(),
      requestedByUserId: userId,
      action: "repositories.manage" as const,
    };

    await processRepositorySynchronization(
      database.db,
      data,
      "application-sync",
      async () => ({ revision, sourceTimestamp: "2026-09-04T12:00:00.000Z" }),
      encryptionKey,
    );

    const [reindex] = await database.db
      .select()
      .from(jobOutbox)
      .where(eq(jobOutbox.queue, "application-reindex"));
    expect(reindex).toMatchObject({
      payload: {
        workspaceId,
        connectionId: connection!.id,
        generation: 1,
        revision,
        operationId: reindex!.id,
      },
    });
  });

  test("context indexing reads and atomically persists one exact recorded revision", async () => {
    await database.db
      .update(workspaces)
      .set({ capabilities: ["core", "product"] })
      .where(eq(workspaces.id, workspaceId));
    const token = "context-index-secret";
    const revision = "d".repeat(40);
    const [connection] = await database.db
      .insert(repositoryConnections)
      .values({
        workspaceId,
        kind: "context",
        url: "https://git.example/current-context.git",
        ref: "main",
        credentialEncrypted: encryptRepositoryCredential(
          { username: "worker", token },
          encryptionKey,
        ),
        status: "current",
        currentRevision: revision,
      })
      .returning();
    await database.db.insert(repositoryRevisions).values({
      connectionId: connection!.id,
      operationId: crypto.randomUUID(),
      revision,
      url: "https://git.example/recorded-context.git",
      ref: "refs/heads/main",
      sourceTimestamp: new Date("2026-09-04T10:00:00.000Z"),
    });
    const requirementPath = "context/product/requirements/checkout.md";
    const featurePath = "context/product/features/payments.md";
    const requirement =
      "---\nid: requirement-checkout\ntype: requirement\ntitle: Checkout\nstatus: approved\nowners:\n  - product@example.com\ncapabilities:\n  - product\nrelationships: []\n---\nCheckout requirement.\n";
    const feature =
      "---\nid: feature-payments\ntype: feature\ntitle: Payments\nstatus: proposed\nowners:\n  - product@example.com\ncapabilities:\n  - product\nrelationships:\n  - type: implements\n    target: requirement-checkout\n---\n[Checkout](../requirements/checkout.md)\n";
    const reader = vi.fn<RepositorySnapshotReader>(async () => ({
      revision,
      files: [
        { path: featurePath, content: feature },
        { path: requirementPath, content: requirement },
        {
          path: "context/product/stories/receipt.md",
          content:
            "---\nid: story-receipt\ntype: story\ntitle: Receipt\nstatus: proposed\nowners: [product@example.com]\ncapabilities: [product]\nrelationships: []\n---\nEmail the receipt.\n",
          storyDates: {
            createdAt: "2026-09-01T10:00:00.000Z",
            updatedAt: "2026-09-03T10:00:00.000Z",
          },
        },
      ],
    }));
    const input = {
      workspaceId,
      connectionId: connection!.id,
      generation: connection!.generation,
      revision,
      operationId: crypto.randomUUID(),
    };

    await processContextIndex(
      database.db,
      input,
      "index-job",
      reader,
      encryptionKey,
    );
    await processContextIndex(
      database.db,
      input,
      "duplicate-job",
      reader,
      encryptionKey,
    );

    expect(reader).toHaveBeenCalledOnce();
    expect(reader).toHaveBeenCalledWith({
      includeStoryDates: true,
      url: "https://git.example/recorded-context.git",
      revision,
      credential: { username: "worker", token },
    });
    expect(await database.db.select().from(contextIndexRuns)).toMatchObject([
      {
        revision,
        status: "completed",
        current: true,
        attempts: 1,
        artifactCount: 3,
        errorCode: null,
      },
    ]);
    const artifacts = await database.db.select().from(indexedContextArtifacts);
    expect(artifacts).toHaveLength(3);
    expect(artifacts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          path: "context/product/stories/receipt.md",
          storyCreatedAt: new Date("2026-09-01T10:00:00.000Z"),
          storyUpdatedAt: new Date("2026-09-03T10:00:00.000Z"),
        }),
        expect.objectContaining({
          path: featurePath,
          stableId: "feature-payments",
          searchDocument: expect.stringContaining("Payments"),
        }),
      ]),
    );
    const featureRow = artifacts.find(({ path }) => path === featurePath)!;
    const requirementRow = artifacts.find(
      ({ path }) => path === requirementPath,
    )!;
    expect(await database.db.select().from(indexedContextLinks)).toMatchObject([
      {
        sourceArtifactId: featureRow.id,
        resolvedTargetArtifactId: requirementRow.id,
        kind: "markdown",
        targetPath: requirementPath,
      },
    ]);
    expect(
      await database.db.select().from(indexedContextRelationships),
    ).toMatchObject([
      {
        sourceArtifactId: featureRow.id,
        resolvedTargetArtifactId: requirementRow.id,
        type: "implements",
        targetPath: requirementPath,
      },
    ]);
    expect(
      await database.db
        .select()
        .from(sessionEvents)
        .where(eq(sessionEvents.type, "context.indexed")),
    ).toMatchObject([
      { payload: { connectionId: connection!.id, revision, artifactCount: 3 } },
    ]);
    expect(
      await database.db
        .select()
        .from(auditEvents)
        .where(eq(auditEvents.action, "context.indexed")),
    ).toMatchObject([
      {
        requestId: "index-job",
        outcome: "succeeded",
        metadata: { revision, artifactCount: 3 },
      },
    ]);
  });

  test("application indexing reads and persists one exact recorded revision once", async () => {
    const token = "application-index-secret";
    const revision = "6".repeat(40);
    const recordedUrl = "https://git.example/recorded-app.git";
    const [connection] = await database.db
      .insert(repositoryConnections)
      .values({
        workspaceId,
        kind: "primary_application",
        url: "https://git.example/current-app.git",
        ref: "main",
        credentialEncrypted: encryptRepositoryCredential(
          { username: "worker", token },
          encryptionKey,
        ),
        status: "current",
        currentRevision: revision,
      })
      .returning();
    await database.db.insert(repositoryRevisions).values({
      connectionId: connection!.id,
      operationId: crypto.randomUUID(),
      revision,
      url: recordedUrl,
      ref: "refs/heads/main",
      sourceTimestamp: new Date(),
    });
    const coverage = {
      totalFileCount: 2,
      indexedFileCount: 1,
      excludedFileCount: 1,
      exclusionCounts: {
        binary: 1,
        oversized: 0,
        generated: 0,
        ignored: 0,
        policyDenied: 0,
        symlink: 0,
      },
    };
    const content =
      "export function checkout(total: number) { return total; }\n";
    const reader = vi.fn<ApplicationRepositorySnapshotReader>(async () => ({
      revision,
      files: [
        {
          path: "src/checkout.ts",
          content,
          byteCount: Buffer.byteLength(content),
          language: "TypeScript",
        },
      ],
      coverage,
    }));
    const input = {
      workspaceId,
      connectionId: connection!.id,
      generation: 1,
      revision,
      operationId: crypto.randomUUID(),
    };

    await processApplicationIndex(
      database.db,
      input,
      "application-index",
      reader,
      encryptionKey,
    );
    await processApplicationIndex(
      database.db,
      input,
      "duplicate-index",
      reader,
      encryptionKey,
    );

    expect(reader).toHaveBeenCalledOnce();
    expect(reader).toHaveBeenCalledWith({
      url: recordedUrl,
      revision,
      isolationKey: connection!.id,
      credential: { username: "worker", token },
    });
    expect(await database.db.select().from(applicationIndexRuns)).toMatchObject(
      [
        {
          revision,
          status: "completed",
          current: true,
          attempts: 1,
          fileCount: 1,
          symbolCount: 1,
          coverage,
          errorCode: null,
        },
      ],
    );
    const [file] = await database.db.select().from(indexedApplicationFiles);
    expect(file).toMatchObject({
      path: "src/checkout.ts",
      language: "TypeScript",
      content,
      byteCount: Buffer.byteLength(content),
      checksum: expect.stringMatching(/^[0-9a-f]{64}$/),
      searchDocument: expect.stringContaining("checkout"),
    });
    expect(
      await database.db.select().from(indexedApplicationSymbols),
    ).toMatchObject([
      {
        runId: file!.runId,
        fileId: file!.id,
        name: "checkout",
        kind: "function",
        startLine: 1,
        startColumn: 1,
        searchDocument: expect.stringContaining("checkout"),
      },
    ]);
    expect(
      await database.db
        .select()
        .from(sessionEvents)
        .where(eq(sessionEvents.type, "application.indexed")),
    ).toMatchObject([
      {
        payload: {
          connectionId: connection!.id,
          revision,
          fileCount: 1,
          symbolCount: 1,
          coverage,
        },
      },
    ]);
  });

  test("indexing an additional application keeps the primary index current", async () => {
    const revision = "a".repeat(40);
    const ids = [];
    for (const kind of ["primary_application", "application"] as const) {
      const url = `https://git.example/${kind}.git`;
      const [repo] = await database.db
        .insert(repositoryConnections)
        .values({
          workspaceId,
          kind,
          url,
          ref: "main",
          currentRevision: revision,
          status: "current",
        })
        .returning();
      ids.push(repo!.id);
      await database.db.insert(repositoryRevisions).values({
        connectionId: repo!.id,
        revision,
        url,
        ref: "main",
        operationId: crypto.randomUUID(),
        sourceTimestamp: new Date(),
      });
      await processApplicationIndex(
        database.db,
        {
          workspaceId,
          connectionId: repo!.id,
          generation: 1,
          revision,
          operationId: crypto.randomUUID(),
        },
        "index-" + kind,
        async () => ({
          revision,
          files: [],
          coverage: {
            totalFileCount: 0,
            indexedFileCount: 0,
            excludedFileCount: 0,
            exclusionCounts: {
              binary: 0,
              oversized: 0,
              generated: 0,
              ignored: 0,
              policyDenied: 0,
              symlink: 0,
            },
          },
        }),
        encryptionKey,
      );
    }
    const current = await database.db
      .select()
      .from(applicationIndexRuns)
      .where(eq(applicationIndexRuns.current, true));
    expect(current.map((run) => run.connectionId).sort()).toEqual(ids.sort());
  });

  test("application indexing retains the current run across sanitized failure and fences stale jobs", async () => {
    const firstRevision = "7".repeat(40);
    const nextRevision = "8".repeat(40);
    const [connection] = await database.db
      .insert(repositoryConnections)
      .values({
        workspaceId,
        kind: "primary_application",
        url: "https://git.example/app.git",
        ref: "main",
        status: "current",
        currentRevision: firstRevision,
      })
      .returning();
    const coverage = {
      totalFileCount: 0,
      indexedFileCount: 0,
      excludedFileCount: 0,
      exclusionCounts: {
        binary: 0,
        oversized: 0,
        generated: 0,
        ignored: 0,
        policyDenied: 0,
        symlink: 0,
      },
    };
    await database.db.insert(repositoryRevisions).values({
      connectionId: connection!.id,
      operationId: crypto.randomUUID(),
      revision: firstRevision,
      url: connection!.url!,
      ref: connection!.ref!,
      sourceTimestamp: new Date(),
    });
    await processApplicationIndex(
      database.db,
      {
        workspaceId,
        connectionId: connection!.id,
        generation: 1,
        revision: firstRevision,
        operationId: crypto.randomUUID(),
      },
      "first",
      async () => ({ revision: firstRevision, files: [], coverage }),
      encryptionKey,
    );
    await database.db
      .update(repositoryConnections)
      .set({ currentRevision: nextRevision })
      .where(eq(repositoryConnections.id, connection!.id));
    await database.db.insert(repositoryRevisions).values({
      connectionId: connection!.id,
      operationId: crypto.randomUUID(),
      revision: nextRevision,
      url: connection!.url!,
      ref: connection!.ref!,
      sourceTimestamp: new Date(),
    });
    const secret = "remote-secret-must-not-persist";
    const nextInput = {
      workspaceId,
      connectionId: connection!.id,
      generation: 1,
      revision: nextRevision,
      operationId: crypto.randomUUID(),
    };

    await expect(
      processApplicationIndex(
        database.db,
        nextInput,
        "failed",
        async () => {
          throw new Error(secret);
        },
        encryptionKey,
      ),
    ).rejects.toThrow(secret);
    expect(await database.db.select().from(applicationIndexRuns)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          revision: firstRevision,
          status: "completed",
          current: true,
        }),
        expect.objectContaining({
          revision: nextRevision,
          status: "failed",
          current: false,
          attempts: 1,
          errorCode: "application_index_failed",
          retryAt: expect.any(Date),
        }),
      ]),
    );
    expect(
      JSON.stringify({
        runs: await database.db.select().from(applicationIndexRuns),
        events: await database.db.select().from(sessionEvents),
        audits: await database.db.select().from(auditEvents),
      }),
    ).not.toContain(secret);

    await expect(
      processApplicationIndex(
        database.db,
        nextInput,
        "oversized",
        async () => {
          throw new ApplicationSnapshotError("snapshot_too_large");
        },
        encryptionKey,
      ),
    ).rejects.toThrow("snapshot_too_large");
    const [oversized] = await database.db
      .select()
      .from(applicationIndexRuns)
      .where(eq(applicationIndexRuns.jobId, "oversized"));
    expect(oversized).toMatchObject({
      status: "failed",
      errorCode: "snapshot_too_large",
    });

    await processApplicationIndex(
      database.db,
      nextInput,
      "retry",
      async () => ({ revision: nextRevision, files: [], coverage }),
      encryptionKey,
    );
    expect(await database.db.select().from(applicationIndexRuns)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ revision: firstRevision, current: false }),
        expect.objectContaining({
          revision: nextRevision,
          status: "completed",
          current: true,
          attempts: 3,
        }),
      ]),
    );
    const staleReader = vi.fn<ApplicationRepositorySnapshotReader>();
    await processApplicationIndex(
      database.db,
      { ...nextInput, generation: 2, revision: "9".repeat(40) },
      "stale",
      staleReader,
      encryptionKey,
    );
    await processApplicationIndex(
      database.db,
      {
        ...nextInput,
        workspaceId: crypto.randomUUID(),
        revision: "9".repeat(40),
      },
      "cross-workspace",
      staleReader,
      encryptionKey,
    );
    expect(staleReader).not.toHaveBeenCalled();
  });

  test("application indexing reactivates a completed revision without rereading its snapshot", async () => {
    const firstRevision = "1".repeat(40);
    const secondRevision = "2".repeat(40);
    const sourceUrl = "https://git.example/app.git";
    const [connection] = await database.db
      .insert(repositoryConnections)
      .values({
        workspaceId,
        kind: "primary_application",
        url: sourceUrl,
        ref: "main",
        fullName: "team/app",
        status: "current",
        currentRevision: firstRevision,
      })
      .returning();
    await database.db.insert(repositoryRevisions).values([
      {
        connectionId: connection!.id,
        operationId: crypto.randomUUID(),
        revision: firstRevision,
        url: sourceUrl,
        ref: "refs/heads/main",
        sourceTimestamp: new Date(),
      },
      {
        connectionId: connection!.id,
        operationId: crypto.randomUUID(),
        revision: secondRevision,
        url: sourceUrl,
        ref: "refs/heads/main",
        sourceTimestamp: new Date(),
      },
    ]);
    const coverage = {
      totalFileCount: 0,
      indexedFileCount: 0,
      excludedFileCount: 0,
      exclusionCounts: {
        binary: 0,
        oversized: 0,
        generated: 0,
        ignored: 0,
        policyDenied: 0,
        symlink: 0,
      },
    };
    const reader = vi.fn<ApplicationRepositorySnapshotReader>(
      async ({ revision }) => ({ revision, files: [], coverage }),
    );

    await processApplicationIndex(
      database.db,
      {
        workspaceId,
        connectionId: connection!.id,
        generation: 1,
        revision: firstRevision,
        operationId: crypto.randomUUID(),
      },
      "first",
      reader,
      encryptionKey,
    );
    await database.db
      .update(repositoryConnections)
      .set({ currentRevision: secondRevision })
      .where(eq(repositoryConnections.id, connection!.id));
    await processApplicationIndex(
      database.db,
      {
        workspaceId,
        connectionId: connection!.id,
        generation: 1,
        revision: secondRevision,
        operationId: crypto.randomUUID(),
      },
      "second",
      reader,
      encryptionKey,
    );
    await database.db
      .update(repositoryConnections)
      .set({ currentRevision: firstRevision })
      .where(eq(repositoryConnections.id, connection!.id));

    await processApplicationIndex(
      database.db,
      {
        workspaceId,
        connectionId: connection!.id,
        generation: 1,
        revision: firstRevision,
        operationId: crypto.randomUUID(),
      },
      "reactivate",
      reader,
      encryptionKey,
    );

    expect(reader).toHaveBeenCalledTimes(2);
    expect(await database.db.select().from(applicationIndexRuns)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          revision: firstRevision,
          status: "completed",
          current: true,
          coverage,
          sourceUrl,
          sourceRef: "refs/heads/main",
          sourceFullName: "team/app",
        }),
        expect.objectContaining({
          revision: secondRevision,
          status: "completed",
          current: false,
        }),
      ]),
    );
  });

  test("application indexing rebuilds the same revision when its source provenance changes", async () => {
    const revision = "3".repeat(40);
    const firstUrl = "https://git.example/first.git";
    const replacementUrl = "https://git.example/replacement.git";
    const [connection] = await database.db
      .insert(repositoryConnections)
      .values({
        workspaceId,
        kind: "primary_application",
        url: firstUrl,
        ref: "main",
        status: "current",
        currentRevision: revision,
      })
      .returning();
    await database.db.insert(repositoryRevisions).values({
      connectionId: connection!.id,
      operationId: crypto.randomUUID(),
      revision,
      url: firstUrl,
      ref: "refs/heads/main",
      sourceTimestamp: new Date(1),
      synchronizedAt: new Date(1),
    });
    const coverage = {
      totalFileCount: 0,
      indexedFileCount: 0,
      excludedFileCount: 0,
      exclusionCounts: {
        binary: 0,
        oversized: 0,
        generated: 0,
        ignored: 0,
        policyDenied: 0,
        symlink: 0,
      },
    };
    const reader = vi.fn<ApplicationRepositorySnapshotReader>(
      async ({ revision: requestedRevision }) => ({
        revision: requestedRevision,
        files: [],
        coverage,
      }),
    );

    await processApplicationIndex(
      database.db,
      {
        workspaceId,
        connectionId: connection!.id,
        generation: 1,
        revision,
        operationId: crypto.randomUUID(),
      },
      "first",
      reader,
      encryptionKey,
    );
    await database.db.insert(repositoryRevisions).values({
      connectionId: connection!.id,
      operationId: crypto.randomUUID(),
      revision,
      url: firstUrl,
      ref: "refs/heads/release",
      sourceGeneration: 2,
      sourceTimestamp: new Date(2),
      synchronizedAt: new Date(2),
    });
    await database.db
      .update(repositoryConnections)
      .set({ ref: "release", generation: 2, sourceGeneration: 2 })
      .where(eq(repositoryConnections.id, connection!.id));
    await processApplicationIndex(
      database.db,
      {
        workspaceId,
        connectionId: connection!.id,
        generation: 2,
        revision,
        operationId: crypto.randomUUID(),
      },
      "changed-ref",
      reader,
      encryptionKey,
    );

    await database.db.insert(repositoryRevisions).values({
      connectionId: connection!.id,
      operationId: crypto.randomUUID(),
      revision,
      url: replacementUrl,
      ref: "refs/heads/main",
      sourceGeneration: 3,
      sourceTimestamp: new Date(3),
      synchronizedAt: new Date(3),
    });
    await database.db
      .update(repositoryConnections)
      .set({
        url: replacementUrl,
        ref: "main",
        generation: 3,
        sourceGeneration: 3,
      })
      .where(eq(repositoryConnections.id, connection!.id));
    await processApplicationIndex(
      database.db,
      {
        workspaceId,
        connectionId: connection!.id,
        generation: 3,
        revision,
        operationId: crypto.randomUUID(),
      },
      "replacement",
      reader,
      encryptionKey,
    );

    expect(reader).toHaveBeenCalledTimes(3);
    expect(await database.db.select().from(applicationIndexRuns)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          revision,
          sourceUrl: firstUrl,
          sourceRef: "refs/heads/main",
          current: false,
        }),
        expect.objectContaining({
          revision,
          sourceUrl: firstUrl,
          sourceRef: "refs/heads/release",
          current: false,
        }),
        expect.objectContaining({
          revision,
          sourceUrl: replacementUrl,
          sourceRef: "refs/heads/main",
          current: true,
        }),
      ]),
    );
  });

  test("application indexing records an interrupted attempt before recovering", async () => {
    const revision = "a".repeat(40);
    const [connection] = await database.db
      .insert(repositoryConnections)
      .values({
        workspaceId,
        kind: "primary_application",
        url: "https://git.example/app.git",
        ref: "main",
        status: "current",
        currentRevision: revision,
      })
      .returning();
    await database.db.insert(repositoryRevisions).values({
      connectionId: connection!.id,
      operationId: crypto.randomUUID(),
      revision,
      url: connection!.url!,
      ref: connection!.ref!,
      sourceTimestamp: new Date(),
    });
    const coverage = {
      totalFileCount: 0,
      indexedFileCount: 0,
      excludedFileCount: 0,
      exclusionCounts: {
        binary: 0,
        oversized: 0,
        generated: 0,
        ignored: 0,
        policyDenied: 0,
        symlink: 0,
      },
    };
    const input = {
      workspaceId,
      connectionId: connection!.id,
      generation: 1,
      revision,
      operationId: crypto.randomUUID(),
    };
    let release!: () => void;
    let started!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const readerStarted = new Promise<void>((resolve) => {
      started = resolve;
    });
    const interrupted = processApplicationIndex(
      database.db,
      input,
      "same-job",
      async () => {
        started();
        await gate;
        throw new Error("stale failure");
      },
      encryptionKey,
    );
    await readerStarted;

    await processApplicationIndex(
      database.db,
      input,
      "same-job",
      async () => ({ revision, files: [], coverage }),
      encryptionKey,
    );
    release();
    await interrupted;

    expect(await database.db.select().from(applicationIndexRuns)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          status: "failed",
          attempts: 1,
          current: false,
          errorCode: "application_index_interrupted",
        }),
        expect.objectContaining({
          status: "completed",
          attempts: 2,
          current: true,
          errorCode: null,
        }),
      ]),
    );
  });

  test("failed and interrupted context indexes retain attempt history and converge on retry", async () => {
    const firstRevision = "a".repeat(40);
    const nextRevision = "b".repeat(40);
    const secret = "do-not-persist-this-error";
    const [connection] = await database.db
      .insert(repositoryConnections)
      .values({
        workspaceId,
        kind: "context",
        url: "https://git.example/context.git",
        ref: "main",
        status: "current",
        currentRevision: firstRevision,
      })
      .returning();
    await database.db.insert(repositoryRevisions).values({
      connectionId: connection!.id,
      operationId: crypto.randomUUID(),
      revision: firstRevision,
      url: connection!.url!,
      ref: connection!.ref!,
      sourceTimestamp: new Date(),
    });
    const oldPath = "context/product/features/old.md";
    const oldContent =
      "---\nid: old\ntype: feature\ntitle: Old\nstatus: active\nowners: [owner@example.com]\ncapabilities: [product]\n---\nOld content.\n";
    await database.db
      .update(workspaces)
      .set({ capabilities: ["core", "product"] })
      .where(eq(workspaces.id, workspaceId));
    await processContextIndex(
      database.db,
      {
        workspaceId,
        connectionId: connection!.id,
        generation: 1,
        revision: firstRevision,
        operationId: crypto.randomUUID(),
      },
      "first-index",
      async () => ({
        revision: firstRevision,
        files: [{ path: oldPath, content: oldContent }],
      }),
      encryptionKey,
    );
    await database.db
      .update(repositoryConnections)
      .set({ currentRevision: nextRevision })
      .where(eq(repositoryConnections.id, connection!.id));
    await database.db.insert(repositoryRevisions).values({
      connectionId: connection!.id,
      operationId: crypto.randomUUID(),
      revision: nextRevision,
      url: connection!.url!,
      ref: connection!.ref!,
      sourceTimestamp: new Date(),
    });

    await expect(
      processContextIndex(
        database.db,
        {
          workspaceId,
          connectionId: connection!.id,
          generation: 1,
          revision: nextRevision,
          operationId: crypto.randomUUID(),
        },
        "failed-index",
        async () => {
          throw new Error(secret);
        },
        encryptionKey,
      ),
    ).rejects.toThrow(secret);

    expect(await database.db.select().from(contextIndexRuns)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          revision: firstRevision,
          status: "completed",
          current: true,
        }),
        expect.objectContaining({
          revision: nextRevision,
          status: "failed",
          current: false,
          attempts: 1,
          errorCode: "context_index_failed",
          retryAt: expect.any(Date),
        }),
      ]),
    );
    const persisted = JSON.stringify({
      events: await database.db.select().from(sessionEvents),
      audits: await database.db.select().from(auditEvents),
      runs: await database.db.select().from(contextIndexRuns),
    });
    expect(persisted).not.toContain(secret);

    await processContextIndex(
      database.db,
      {
        workspaceId,
        connectionId: connection!.id,
        generation: 1,
        revision: nextRevision,
        operationId: crypto.randomUUID(),
      },
      "retry-index",
      async () => ({ revision: nextRevision, files: [] }),
      encryptionKey,
    );

    expect(await database.db.select().from(contextIndexRuns)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          revision: firstRevision,
          status: "completed",
          current: false,
        }),
        expect.objectContaining({
          revision: nextRevision,
          status: "failed",
          current: false,
          attempts: 1,
          errorCode: "context_index_failed",
          retryAt: expect.any(Date),
        }),
        expect.objectContaining({
          revision: nextRevision,
          status: "completed",
          current: true,
          attempts: 2,
          artifactCount: 0,
          errorCode: null,
          retryAt: null,
        }),
      ]),
    );
    const [completedRun] = await database.db
      .select()
      .from(contextIndexRuns)
      .where(
        and(
          eq(contextIndexRuns.revision, nextRevision),
          eq(contextIndexRuns.status, "completed"),
        ),
      );
    expect(
      await database.db
        .select()
        .from(indexedContextArtifacts)
        .where(eq(indexedContextArtifacts.runId, completedRun!.id)),
    ).toHaveLength(0);

    const interruptedRevision = "c".repeat(40);
    await database.db
      .update(repositoryConnections)
      .set({ currentRevision: interruptedRevision })
      .where(eq(repositoryConnections.id, connection!.id));
    await database.db.insert(repositoryRevisions).values({
      connectionId: connection!.id,
      operationId: crypto.randomUUID(),
      revision: interruptedRevision,
      url: connection!.url!,
      ref: connection!.ref!,
      sourceTimestamp: new Date(),
    });
    let releaseInterruptedReader!: () => void;
    let markInterruptedReaderStarted!: () => void;
    const interruptedReaderStarted = new Promise<void>((resolve) => {
      markInterruptedReaderStarted = resolve;
    });
    const interruptedReaderReleased = new Promise<void>((resolve) => {
      releaseInterruptedReader = resolve;
    });
    const interruptedInput = {
      workspaceId,
      connectionId: connection!.id,
      generation: 1,
      revision: interruptedRevision,
      operationId: crypto.randomUUID(),
    };
    const interruptedAttempt = processContextIndex(
      database.db,
      interruptedInput,
      "interrupted-index",
      async () => {
        markInterruptedReaderStarted();
        await interruptedReaderReleased;
        throw new Error("stale reader failure");
      },
      encryptionKey,
    );
    await interruptedReaderStarted;

    const newReader = vi.fn(async () => ({
      revision: interruptedRevision,
      files: [],
    }));
    await processContextIndex(
      database.db,
      interruptedInput,
      "manual-retry",
      newReader,
      encryptionKey,
      async () => false,
    );
    expect(newReader).not.toHaveBeenCalled();
    await processContextIndex(
      database.db,
      interruptedInput,
      "manual-retry",
      newReader,
      encryptionKey,
      async (jobId) => jobId === "interrupted-index",
    );
    releaseInterruptedReader();
    await interruptedAttempt;

    expect(
      await database.db
        .select()
        .from(contextIndexRuns)
        .where(eq(contextIndexRuns.revision, interruptedRevision)),
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          status: "failed",
          current: false,
          attempts: 1,
          errorCode: "context_index_interrupted",
        }),
        expect.objectContaining({
          status: "completed",
          current: true,
          attempts: 2,
          errorCode: null,
        }),
      ]),
    );
    const unstartedRevision = "d".repeat(40);
    await database.db
      .update(repositoryConnections)
      .set({ currentRevision: unstartedRevision })
      .where(eq(repositoryConnections.id, connection!.id));
    await database.db.insert(repositoryRevisions).values({
      connectionId: connection!.id,
      operationId: crypto.randomUUID(),
      revision: unstartedRevision,
      url: connection!.url!,
      ref: connection!.ref!,
      sourceTimestamp: new Date(),
    });
    const unstartedInput = { ...interruptedInput, revision: unstartedRevision };
    await recordUnstartedContextIndexFailure(
      database.db,
      unstartedInput,
      "never-started",
    );
    await recordUnstartedContextIndexFailure(
      database.db,
      unstartedInput,
      "never-started",
    );
    expect(
      await database.db
        .select()
        .from(contextIndexRuns)
        .where(eq(contextIndexRuns.revision, unstartedRevision)),
    ).toEqual([
      expect.objectContaining({
        status: "failed",
        errorCode: "context_index_interrupted",
      }),
    ]);
    await processContextIndex(
      database.db,
      unstartedInput,
      "retry",
      async () => ({ revision: unstartedRevision, files: [] }),
      encryptionKey,
    );
    expect(
      await database.db
        .select()
        .from(contextIndexRuns)
        .where(eq(contextIndexRuns.revision, unstartedRevision)),
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ status: "completed", current: true }),
      ]),
    );
  });

  test("an inaccessible update does not replace the verified repository", async () => {
    const [connection] = await database.db
      .insert(repositoryConnections)
      .values({
        workspaceId,
        kind: "context",
        url: "https://git.example/verified.git",
        ref: "main",
        status: "stale",
        currentRevision: "c".repeat(40),
        sourceTimestamp: new Date("2026-09-01T10:00:00.000Z"),
        synchronizedAt: new Date("2026-09-01T10:01:00.000Z"),
        pendingUrl: "https://git.example/unavailable.git",
        pendingRef: "main",
        pendingSourceGeneration: 2,
        generation: 2,
      })
      .returning();
    const data = {
      workspaceId,
      connectionId: connection!.id,
      generation: 2,
      operationId: crypto.randomUUID(),
      requestedByUserId: userId,
      action: "repositories.manage" as const,
    };

    await processRepositorySynchronization(
      database.db,
      data,
      "failed-update",
      async () => {
        throw new Error("unavailable");
      },
      encryptionKey,
    );

    expect(
      await database.db.select().from(repositoryConnections),
    ).toMatchObject([
      {
        url: "https://git.example/verified.git",
        ref: "main",
        currentRevision: "c".repeat(40),
        pendingUrl: null,
        pendingRef: null,
        sourceGeneration: 1,
        pendingSourceGeneration: null,
        status: "current",
        errorCode: "repository_unavailable",
      },
    ]);
  });

  test.each([
    [true, false],
    [false, false],
    [true, true],
    [false, true],
  ])(
    "managed replacement preserves its sibling, success=%s owner-provider=%s",
    async (succeeds, ownerReplacement) => {
      const [provider] = await database.db
        .insert(gitForgeConnections)
        .values({
          workspaceId,
          baseUrl: "https://forge.example.test",
          apiTokenEncrypted: "encrypted",
          webhookSecretEncrypted: "encrypted",
          accountId: 42,
          accountUsername: "platform",
          managed: true,
        })
        .returning();
      const [owner] = await database.db
        .insert(gitForgeConnections)
        .values({
          workspaceId,
          baseUrl: "https://owner.example.test",
          apiTokenEncrypted: "owner-encrypted",
          webhookSecretEncrypted: "owner-webhook-encrypted",
          accountId: 43,
          accountUsername: "owner",
          managed: false,
        })
        .returning();
      const credentialEncrypted = encryptRepositoryCredential(
        { token: "platform-secret" },
        encryptionKey,
      );
      const ownerCredential = encryptRepositoryCredential(
        { token: "owner-secret" },
        encryptionKey,
      );
      const url = "https://forge.example.test/platform/context.git";
      const [sibling] = await database.db
        .insert(repositoryConnections)
        .values({
          workspaceId,
          kind: "primary_application",
          managed: true,
          gitForgeConnectionId: provider!.id,
          externalRepositoryId: 102,
          fullName: "platform/application",
          defaultBranch: "main",
          url: "https://forge.example.test/platform/application.git",
          ref: "main",
          credentialEncrypted,
          currentRevision: "c".repeat(40),
          status: "current",
        })
        .returning();
      const [connection] = await database.db
        .insert(repositoryConnections)
        .values({
          workspaceId,
          kind: "context",
          managed: true,
          gitForgeConnectionId: provider!.id,
          externalRepositoryId: 101,
          fullName: "platform/context",
          defaultBranch: "main",
          url,
          ref: "main",
          credentialEncrypted,
          currentRevision: "a".repeat(40),
          status: "stale",
          pendingUrl: url,
          pendingRef: "main",
          pendingSourceGeneration: 2,
          generation: 2,
          ...(ownerReplacement
            ? {
                pendingGitForgeConnectionId: owner!.id,
                pendingExternalRepositoryId: 201,
                pendingFullName: "owner/context",
                pendingDefaultBranch: "main",
                pendingCredentialEncrypted: ownerCredential,
              }
            : {}),
        })
        .returning();
      const resolver = vi.fn(async () => {
        if (!succeeds) throw new Error("unavailable");
        return {
          revision: "b".repeat(40),
          sourceTimestamp: "2026-09-04T12:00:00.000Z",
        };
      });

      await processRepositorySynchronization(
        database.db,
        {
          workspaceId,
          connectionId: connection!.id,
          generation: 2,
          operationId: crypto.randomUUID(),
          requestedByUserId: userId,
          action: "repositories.manage",
        },
        "replacement",
        resolver,
        encryptionKey,
      );

      expect(resolver).toHaveBeenCalledWith({
        url,
        ref: "main",
        credential: ownerReplacement ? { token: "owner-secret" } : undefined,
      });
      expect(
        await database.db
          .select()
          .from(repositoryConnections)
          .where(eq(repositoryConnections.id, connection!.id)),
      ).toMatchObject([
        {
          managed: !succeeds,
          gitForgeConnectionId: succeeds
            ? ownerReplacement
              ? owner!.id
              : null
            : provider!.id,
          fullName: succeeds
            ? ownerReplacement
              ? "owner/context"
              : null
            : "platform/context",
          credentialEncrypted: succeeds
            ? ownerReplacement
              ? ownerCredential
              : null
            : credentialEncrypted,
          pendingUrl: null,
          status: "current",
          currentRevision: (succeeds ? "b" : "a").repeat(40),
        },
      ]);
      expect(
        await database.db
          .select()
          .from(repositoryConnections)
          .where(eq(repositoryConnections.id, sibling!.id)),
      ).toEqual([sibling]);
      expect(
        await database.db
          .select()
          .from(gitForgeConnections)
          .where(eq(gitForgeConnections.id, provider!.id)),
      ).toEqual([provider]);
    },
  );

  test.each([true, false])(
    "synchronization cannot discard a newer candidate committing during completion: %s",
    async (succeeds) => {
      const [source] = await database.db
        .insert(repositoryConnections)
        .values({
          workspaceId,
          kind: "context",
          url: "https://git.example/active.git",
          ref: "main",
          currentRevision: "a".repeat(40),
          status: "stale",
          pendingUrl: "https://git.example/first.git",
          pendingRef: "main",
          generation: 2,
        })
        .returning();
      const replacing = await database.pool.connect();
      let synchronization: Promise<void> | undefined;
      try {
        await replacing.query("begin");
        synchronization = processRepositorySynchronization(
          database.db,
          {
            workspaceId,
            connectionId: source!.id,
            generation: 2,
            operationId: crypto.randomUUID(),
            requestedByUserId: userId,
            action: "repositories.manage",
          },
          "racing-sync",
          async () => {
            await replacing.query(
              "update repository_connections set pending_url = 'https://git.example/newest.git', generation = 3 where id = $1",
              [source!.id],
            );
            if (!succeeds) throw new Error("unavailable");
            return {
              revision: "b".repeat(40),
              sourceTimestamp: "2026-09-04T12:00:00.000Z",
            };
          },
          encryptionKey,
        );
        await vi.waitFor(async () => {
          const waiting = await database.pool.query(
            "select 1 from pg_stat_activity where wait_event_type = 'Lock' and query like '%repository_connections%'",
          );
          expect(waiting.rowCount).toBeGreaterThan(0);
        });
        await replacing.query("commit");
        await synchronization;
        expect(
          await database.db.select().from(repositoryConnections),
        ).toMatchObject([
          {
            url: "https://git.example/active.git",
            currentRevision: "a".repeat(40),
            pendingUrl: "https://git.example/newest.git",
            generation: 3,
          },
        ]);
        expect(
          await database.db.select().from(repositoryRevisions),
        ).toHaveLength(0);
      } finally {
        await replacing.query("rollback");
        replacing.release();
        await synchronization;
      }
    },
  );

  test("a credential refresh during synchronization preserves the pending replacement for retry", async () => {
    const oldCredential = encryptRepositoryCredential(
      { token: "old" },
      encryptionKey,
    );
    const newCredential = encryptRepositoryCredential(
      { token: "new" },
      encryptionKey,
    );
    const [connection] = await database.db
      .insert(repositoryConnections)
      .values({
        workspaceId,
        kind: "primary_application",
        url: "https://git.example/verified.git",
        ref: "main",
        status: "stale",
        currentRevision: "c".repeat(40),
        pendingUrl: "https://git.example/replacement.git",
        pendingRef: "main",
        pendingCredentialEncrypted: oldCredential,
        pendingSourceGeneration: 2,
        generation: 2,
      })
      .returning();
    const data = {
      workspaceId,
      connectionId: connection!.id,
      generation: 2,
      operationId: crypto.randomUUID(),
      requestedByUserId: userId,
      action: "repositories.manage" as const,
    };

    await expect(
      processRepositorySynchronization(
        database.db,
        data,
        "credential-race",
        async () => {
          await database.db
            .update(repositoryConnections)
            .set({ pendingCredentialEncrypted: newCredential })
            .where(eq(repositoryConnections.id, connection!.id));
          throw new Error("old credential rejected");
        },
        encryptionKey,
      ),
    ).rejects.toThrow("repository_credentials_changed");

    expect(
      await database.db.select().from(repositoryConnections),
    ).toMatchObject([
      {
        pendingUrl: "https://git.example/replacement.git",
        pendingCredentialEncrypted: newCredential,
        pendingSourceGeneration: 2,
      },
    ]);
    await processRepositorySynchronization(
      database.db,
      data,
      "credential-race-retry",
      async () => ({
        revision: "d".repeat(40),
        sourceTimestamp: "2026-09-04T12:00:00.000Z",
      }),
      encryptionKey,
    );
    expect(
      await database.db.select().from(repositoryConnections),
    ).toMatchObject([
      {
        url: "https://git.example/replacement.git",
        sourceGeneration: 2,
        pendingUrl: null,
        pendingCredentialEncrypted: null,
      },
    ]);
  });

  async function createForgejoDelivery(
    options: {
      deliveryId?: string;
      event?: string;
      repositoryId?: number;
      ref?: string;
      before?: string;
      after?: string;
      deleted?: boolean;
      sourceTimestamp?: string;
      kind?: "context" | "primary_application";
    } = {},
  ) {
    const token = "forgejo-api-secret";
    const [forgejoConnection] = await database.db
      .insert(gitForgeConnections)
      .values({
        workspaceId,
        baseUrl: "https://forge.example.test",
        apiTokenEncrypted: encryptRepositoryCredential(
          { token },
          encryptionKey,
        ),
        webhookSecretEncrypted: encryptRepositoryCredential(
          { token: "webhook-secret" },
          encryptionKey,
        ),
        accountId: 42,
        accountUsername: "worker",
      })
      .returning();
    const [repository] = await database.db
      .insert(repositoryConnections)
      .values({
        workspaceId,
        gitForgeConnectionId: forgejoConnection!.id,
        externalRepositoryId: 84,
        fullName:
          options.kind === "primary_application"
            ? "worker/application"
            : "worker/context",
        defaultBranch: "main",
        kind: options.kind ?? "context",
        url:
          options.kind === "primary_application"
            ? "https://forge.example.test/worker/application.git"
            : "https://forge.example.test/worker/context.git",
        ref: "main",
        credentialEncrypted: encryptRepositoryCredential(
          { username: "worker", token },
          encryptionKey,
        ),
      })
      .returning();
    const after = options.after ?? "a".repeat(40);
    const sourceTimestamp =
      options.sourceTimestamp ?? "2026-09-03T10:30:00.000Z";
    const rawBody = JSON.stringify({
      ref: options.ref ?? "refs/heads/main",
      before: options.before ?? "0".repeat(40),
      after,
      deleted: options.deleted ?? false,
      repository: {
        id: options.repositoryId ?? 84,
        updated_at: sourceTimestamp,
      },
      head_commit: options.deleted ? null : { timestamp: sourceTimestamp },
      secret: "payload-secret",
    });
    const [delivery] = await database.db
      .insert(gitForgeWebhookDeliveries)
      .values({
        connectionId: forgejoConnection!.id,
        deliveryId: options.deliveryId ?? crypto.randomUUID(),
        event: options.event ?? "push",
        rawBody,
        checksum: "f".repeat(64),
      })
      .returning();
    return {
      after,
      delivery: delivery!,
      forgejoConnection: forgejoConnection!,
      repository: repository!,
      token,
    };
  }

  test("a webhook keeps its receipt without redispatching an index already queued by a branch check", async () => {
    const fixture = await createForgejoDelivery();
    await database.db
      .update(repositoryConnections)
      .set({
        status: "current",
        currentRevision: "b".repeat(40),
        nextBranchCheckAt: new Date(0),
      })
      .where(eq(repositoryConnections.id, fixture.repository.id));
    const resolve = async () => ({
      revision: fixture.after,
      sourceTimestamp: new Date().toISOString(),
    });
    await checkDueContextBranches(database.db, resolve, encryptionKey);
    const dispatchedAt = new Date();
    await database.db
      .update(jobOutbox)
      .set({ dispatchedAt })
      .where(eq(jobOutbox.queue, "context-reindex"));
    await processForgejoWebhookDelivery(
      database.db,
      {
        connectionId: fixture.forgejoConnection.id,
        deliveryId: fixture.delivery.deliveryId,
      },
      "delayed-push",
      resolve,
      encryptionKey,
    );
    expect(await database.db.select().from(jobOutbox)).toMatchObject([
      { dispatchedAt },
    ]);
    expect(
      await database.db.select().from(gitForgeWebhookDeliveries),
    ).toMatchObject([{ status: "processed" }]);
  });

  test("Forgejo push reconciles and records the selected branch head once", async () => {
    const fixture = await createForgejoDelivery();
    const resolver = vi.fn<RepositoryResolver>(async () => ({
      revision: fixture.after,
      sourceTimestamp: "2026-09-03T10:30:00.000Z",
    }));
    const job = {
      connectionId: fixture.forgejoConnection.id,
      deliveryId: fixture.delivery.deliveryId,
    };

    await processForgejoWebhookDelivery(
      database.db,
      job,
      "forgejo-job",
      resolver,
      encryptionKey,
    );
    await processForgejoWebhookDelivery(
      database.db,
      job,
      "duplicate-job",
      resolver,
      encryptionKey,
    );

    expect(resolver).toHaveBeenCalledOnce();
    expect(resolver).toHaveBeenCalledWith({
      url: fixture.repository.url,
      ref: "main",
      credential: { token: fixture.token },
    });
    expect(await database.db.select().from(repositoryRevisions)).toMatchObject([
      {
        operationId: fixture.delivery.id,
        connectionId: fixture.repository.id,
        revision: fixture.after,
        ref: "main",
      },
    ]);
    expect(
      await database.db.select().from(repositoryConnections),
    ).toMatchObject([
      { status: "current", currentRevision: fixture.after, errorCode: null },
    ]);
    expect(await database.db.select().from(gitForgeConnections)).toMatchObject([
      { status: "current", errorCode: null },
    ]);
    expect(
      await database.db.select().from(gitForgeWebhookDeliveries),
    ).toMatchObject([
      {
        status: "processed",
        attempts: 1,
        errorCode: null,
        processedAt: expect.any(Date),
      },
    ]);
    expect(
      await database.db
        .select()
        .from(sessionEvents)
        .where(
          eq(
            sessionEvents.operationKey,
            `git-forge-webhook:${fixture.delivery.id}:result`,
          ),
        ),
    ).toHaveLength(1);
    expect(
      await database.db
        .select()
        .from(auditEvents)
        .where(eq(auditEvents.action, "git_forge.webhook_processed")),
    ).toHaveLength(1);
  });

  test("Forgejo push schedules application indexing for a primary application repository", async () => {
    const fixture = await createForgejoDelivery({
      kind: "primary_application",
    });
    await processForgejoWebhookDelivery(
      database.db,
      {
        connectionId: fixture.forgejoConnection.id,
        deliveryId: fixture.delivery.deliveryId,
      },
      "application-push",
      async () => ({
        revision: fixture.after,
        sourceTimestamp: "2026-09-03T10:30:00.000Z",
      }),
      encryptionKey,
    );

    expect(
      await database.db
        .select()
        .from(jobOutbox)
        .where(eq(jobOutbox.queue, "application-reindex")),
    ).toMatchObject([
      {
        payload: {
          workspaceId,
          connectionId: fixture.repository.id,
          generation: 1,
          revision: fixture.after,
          operationId: expect.any(String),
        },
      },
    ]);
  });

  test("a delayed Forgejo push cannot regress a newer repository revision", async () => {
    const baseRevision = "1".repeat(40);
    const newestRevision = "3".repeat(40);
    const fixture = await createForgejoDelivery({
      before: baseRevision,
      after: newestRevision,
      sourceTimestamp: "2026-09-03T12:00:00.000Z",
    });
    await database.db
      .update(repositoryConnections)
      .set({
        status: "current",
        currentRevision: baseRevision,
        sourceTimestamp: new Date("2026-09-03T10:00:00.000Z"),
      })
      .where(eq(repositoryConnections.id, fixture.repository.id));
    const resolver = vi.fn<RepositoryResolver>(async () => ({
      revision: newestRevision,
      sourceTimestamp: "2026-09-03T12:00:00.000Z",
    }));
    await processForgejoWebhookDelivery(
      database.db,
      {
        connectionId: fixture.forgejoConnection.id,
        deliveryId: fixture.delivery.deliveryId,
      },
      "newest-push",
      resolver,
      encryptionKey,
    );

    const delayedRevision = "2".repeat(40);
    const [delayed] = await database.db
      .insert(gitForgeWebhookDeliveries)
      .values({
        connectionId: fixture.forgejoConnection.id,
        deliveryId: "delayed-push",
        event: "push",
        rawBody: JSON.stringify({
          ref: "refs/heads/main",
          before: baseRevision,
          after: delayedRevision,
          repository: { id: 84, updated_at: "2026-09-03T11:00:00.000Z" },
          head_commit: { timestamp: "2026-09-03T11:00:00.000Z" },
        }),
        checksum: "e".repeat(64),
      })
      .returning();
    await processForgejoWebhookDelivery(
      database.db,
      {
        connectionId: fixture.forgejoConnection.id,
        deliveryId: delayed!.deliveryId,
      },
      "delayed-push",
      resolver,
      encryptionKey,
    );

    expect(resolver).toHaveBeenCalledTimes(2);
    expect(
      await database.db.select().from(repositoryConnections),
    ).toMatchObject([
      {
        currentRevision: newestRevision,
        sourceTimestamp: new Date("2026-09-03T12:00:00.000Z"),
      },
    ]);
    expect(
      await database.db
        .select()
        .from(gitForgeWebhookDeliveries)
        .where(eq(gitForgeWebhookDeliveries.id, delayed!.id)),
    ).toMatchObject([{ status: "processed" }]);
  });

  test("a reordered descendant with an older commit date still reconciles the live head", async () => {
    const fixture = await createForgejoDelivery({
      before: "b".repeat(40),
      after: "d".repeat(40),
      sourceTimestamp: "2026-09-03T09:00:00.000Z",
    });
    await database.db
      .update(repositoryConnections)
      .set({
        status: "current",
        currentRevision: "c".repeat(40),
        sourceTimestamp: new Date("2026-09-03T12:00:00.000Z"),
      })
      .where(eq(repositoryConnections.id, fixture.repository.id));
    await processForgejoWebhookDelivery(
      database.db,
      {
        connectionId: fixture.forgejoConnection.id,
        deliveryId: fixture.delivery.deliveryId,
      },
      "reordered-descendant",
      async () => ({
        revision: "e".repeat(40),
        sourceTimestamp: "2026-09-03T08:00:00.000Z",
      }),
      encryptionKey,
    );
    expect(
      await database.db.select().from(repositoryConnections),
    ).toMatchObject([{ currentRevision: "e".repeat(40), status: "current" }]);
    expect(
      await database.db.select().from(gitForgeWebhookDeliveries),
    ).toMatchObject([{ status: "processed" }]);
    expect(
      await database.db
        .select()
        .from(jobOutbox)
        .where(eq(jobOutbox.queue, "context-reindex")),
    ).toMatchObject([
      { payload: expect.objectContaining({ revision: "e".repeat(40) }) },
    ]);
  });

  test("branch reconciliation follows the selected ref rather than the provider default", async () => {
    const fixture = await createForgejoDelivery({ ref: "refs/heads/release" });
    await database.db
      .update(repositoryConnections)
      .set({ ref: "refs/heads/release" })
      .where(eq(repositoryConnections.id, fixture.repository.id));
    const resolver = vi.fn<RepositoryResolver>(async () => ({
      revision: "d".repeat(40),
      sourceTimestamp: "2026-09-03T09:00:00.000Z",
    }));
    await processForgejoWebhookDelivery(
      database.db,
      {
        connectionId: fixture.forgejoConnection.id,
        deliveryId: fixture.delivery.deliveryId,
      },
      "selected-ref",
      resolver,
      encryptionKey,
    );
    expect(resolver).toHaveBeenCalledWith(
      expect.objectContaining({ ref: "refs/heads/release" }),
    );
    expect(
      await database.db.select().from(repositoryConnections),
    ).toMatchObject([
      {
        ref: "refs/heads/release",
        currentRevision: "d".repeat(40),
        status: "current",
      },
    ]);
  });

  test("repeated source races exhaust durably without overwriting the winning source", async () => {
    const fixture = await createForgejoDelivery();
    const job = {
      connectionId: fixture.forgejoConnection.id,
      deliveryId: fixture.delivery.deliveryId,
    };
    let attempt = 0;
    const resolver = vi.fn<RepositoryResolver>(async () => {
      attempt++;
      await database.db
        .update(repositoryConnections)
        .set({ currentRevision: String(attempt).repeat(40), status: "current" })
        .where(eq(repositoryConnections.id, fixture.repository.id));
      return {
        revision: fixture.after,
        sourceTimestamp: "2026-09-03T10:30:00.000Z",
      };
    });
    await expect(
      processForgejoWebhookDelivery(
        database.db,
        job,
        "race-1",
        resolver,
        encryptionKey,
      ),
    ).rejects.toThrow("repository_source_changed");
    await expect(
      processForgejoWebhookDelivery(
        database.db,
        job,
        "race-2",
        resolver,
        encryptionKey,
      ),
    ).rejects.toThrow("repository_source_changed");
    await processForgejoWebhookDelivery(
      database.db,
      job,
      "race-3",
      resolver,
      encryptionKey,
    );
    await processForgejoWebhookDelivery(
      database.db,
      job,
      "duplicate",
      resolver,
      encryptionKey,
    );
    expect(resolver).toHaveBeenCalledTimes(3);
    expect(
      await database.db.select().from(repositoryConnections),
    ).toMatchObject([
      { currentRevision: "3".repeat(40), status: "current", errorCode: null },
    ]);
    expect(
      await database.db.select().from(gitForgeWebhookDeliveries),
    ).toMatchObject([
      { status: "failed", attempts: 3, errorCode: "git_forge_unavailable" },
    ]);
    expect(
      await database.db
        .select()
        .from(sessionEvents)
        .where(
          eq(
            sessionEvents.operationKey,
            `git-forge-webhook:${fixture.delivery.id}:result`,
          ),
        ),
    ).toMatchObject([
      {
        type: "git_forge.webhook_failed",
        payload: expect.objectContaining({
          reason: "repository_source_changed",
        }),
      },
    ]);
    expect(await database.db.select().from(repositoryRevisions)).toHaveLength(
      0,
    );
  });

  test("ignores a branch head resolved after its Forgejo source is reconfigured", async () => {
    const fixture = await createForgejoDelivery();
    let releaseResolver!: () => void;
    let resolverStarted!: () => void;
    const resolverGate = new Promise<void>((resolve) => {
      releaseResolver = resolve;
    });
    const started = new Promise<void>((resolve) => {
      resolverStarted = resolve;
    });
    const resolver = vi.fn<RepositoryResolver>(async () => {
      resolverStarted();
      await resolverGate;
      return {
        revision: fixture.after,
        sourceTimestamp: "2026-09-03T10:30:00.000Z",
      };
    });
    const processing = processForgejoWebhookDelivery(
      database.db,
      {
        connectionId: fixture.forgejoConnection.id,
        deliveryId: fixture.delivery.deliveryId,
      },
      "superseded-job",
      resolver,
      encryptionKey,
    );
    await started;
    await database.db
      .update(gitForgeConnections)
      .set({ generation: 2, baseUrl: "https://replacement.example.test" })
      .where(eq(gitForgeConnections.id, fixture.forgejoConnection.id));
    await database.db
      .update(repositoryConnections)
      .set({
        generation: 2,
        externalRepositoryId: 85,
        fullName: "worker/replacement",
        defaultBranch: "trunk",
        url: "https://replacement.example.test/worker/replacement.git",
        ref: "trunk",
        status: "current",
        currentRevision: "c".repeat(40),
        errorCode: null,
      })
      .where(eq(repositoryConnections.id, fixture.repository.id));
    releaseResolver();

    await expect(processing).resolves.toBeUndefined();

    expect(resolver).toHaveBeenCalledOnce();
    expect(await database.db.select().from(repositoryRevisions)).toHaveLength(
      0,
    );
    expect(
      await database.db.select().from(repositoryConnections),
    ).toMatchObject([
      {
        generation: 2,
        externalRepositoryId: 85,
        defaultBranch: "trunk",
        status: "current",
        currentRevision: "c".repeat(40),
        errorCode: null,
      },
    ]);
    expect(await database.db.select().from(gitForgeConnections)).toMatchObject([
      { generation: 2, status: "current", errorCode: null },
    ]);
    expect(
      await database.db.select().from(gitForgeWebhookDeliveries),
    ).toMatchObject([
      {
        status: "ignored",
        attempts: 1,
        errorCode: null,
        processedAt: expect.any(Date),
      },
    ]);
    expect(await database.db.select().from(sessionEvents)).toMatchObject([
      {
        type: "git_forge.webhook_ignored",
        payload: expect.objectContaining({ reason: "superseded" }),
      },
    ]);
    expect(await database.db.select().from(auditEvents)).toMatchObject([
      {
        action: "git_forge.webhook_ignored",
        metadata: expect.objectContaining({ reason: "superseded" }),
      },
    ]);
  });

  test.each([
    ["unselected repository", { repositoryId: 999 }],
    ["unselected branch", { ref: "refs/heads/feature" }],
  ])("ignores a push for an %s", async (_name, options) => {
    const fixture = await createForgejoDelivery(options);
    const resolver = vi.fn<RepositoryResolver>();

    await processForgejoWebhookDelivery(
      database.db,
      {
        connectionId: fixture.forgejoConnection.id,
        deliveryId: fixture.delivery.deliveryId,
      },
      "ignored-job",
      resolver,
      encryptionKey,
    );
    await processForgejoWebhookDelivery(
      database.db,
      {
        connectionId: fixture.forgejoConnection.id,
        deliveryId: fixture.delivery.deliveryId,
      },
      "ignored-duplicate",
      resolver,
      encryptionKey,
    );

    expect(resolver).not.toHaveBeenCalled();
    expect(
      await database.db.select().from(gitForgeWebhookDeliveries),
    ).toMatchObject([
      { status: "ignored", attempts: 1, processedAt: expect.any(Date) },
    ]);
    expect(await database.db.select().from(sessionEvents)).toMatchObject([
      {
        type: "git_forge.webhook_ignored",
        payload: expect.not.objectContaining({ rawBody: expect.anything() }),
      },
    ]);
    expect(await database.db.select().from(auditEvents)).toHaveLength(1);
  });

  test("a delayed branch deletion reconciles a recreated selected branch", async () => {
    const fixture = await createForgejoDelivery({
      deleted: true,
      after: "0".repeat(40),
    });
    await database.db
      .update(repositoryConnections)
      .set({ status: "current", currentRevision: "b".repeat(40) })
      .where(eq(repositoryConnections.id, fixture.repository.id));
    await database.db
      .update(gitForgeConnections)
      .set({ status: "unavailable", errorCode: "git_forge_credential_revoked" })
      .where(eq(gitForgeConnections.id, fixture.forgejoConnection.id));
    const resolver = vi.fn<RepositoryResolver>(async () => ({
      revision: "c".repeat(40),
      sourceTimestamp: "2026-09-03T09:00:00.000Z",
    }));

    await processForgejoWebhookDelivery(
      database.db,
      {
        connectionId: fixture.forgejoConnection.id,
        deliveryId: fixture.delivery.deliveryId,
      },
      "deleted-job",
      resolver,
      encryptionKey,
    );

    expect(resolver).toHaveBeenCalledWith(
      expect.objectContaining({ ref: "main" }),
    );
    expect(
      await database.db.select().from(repositoryConnections),
    ).toMatchObject([
      { status: "current", currentRevision: "c".repeat(40), errorCode: null },
    ]);
    expect(await database.db.select().from(gitForgeConnections)).toMatchObject([
      { status: "current", errorCode: null },
    ]);
    expect(
      await database.db.select().from(gitForgeWebhookDeliveries),
    ).toMatchObject([{ status: "processed", attempts: 1 }]);
  });

  test.each([
    ["create", false],
    ["delete", true],
  ] as const)(
    "processes a selected Forgejo branch %s event",
    async (event, deleted) => {
      const fixture = await createForgejoDelivery({ event });
      const revision = "d".repeat(40);
      await database.db
        .update(gitForgeWebhookDeliveries)
        .set({
          rawBody: JSON.stringify({
            ref: "main",
            ref_type: "branch",
            ...(deleted ? {} : { sha: revision }),
            repository: { id: 84, updated_at: "2026-09-03T10:30:00.000Z" },
          }),
        })
        .where(eq(gitForgeWebhookDeliveries.id, fixture.delivery.id));
      await database.db
        .update(repositoryConnections)
        .set({ status: "current", currentRevision: "b".repeat(40) })
        .where(eq(repositoryConnections.id, fixture.repository.id));
      const resolver = vi.fn<RepositoryResolver>(async () => {
        if (deleted) throw new Error("repository_unavailable");
        return { revision, sourceTimestamp: "2026-09-03T10:30:00.000Z" };
      });

      const processing = processForgejoWebhookDelivery(
        database.db,
        {
          connectionId: fixture.forgejoConnection.id,
          deliveryId: fixture.delivery.deliveryId,
        },
        `branch-${event}`,
        resolver,
        encryptionKey,
      );

      if (deleted) {
        await expect(processing).rejects.toThrow();
        expect(resolver).toHaveBeenCalledWith(
          expect.objectContaining({ ref: "main" }),
        );
        expect(
          await database.db.select().from(repositoryConnections),
        ).toMatchObject([
          {
            status: "stale",
            currentRevision: "b".repeat(40),
            errorCode: "git_forge_unavailable",
          },
        ]);
      } else {
        await processing;
        expect(resolver).toHaveBeenCalledWith(
          expect.objectContaining({ ref: "main" }),
        );
        expect(
          await database.db.select().from(repositoryConnections),
        ).toMatchObject([
          { status: "current", currentRevision: revision, errorCode: null },
        ]);
      }
      expect(
        await database.db.select().from(gitForgeWebhookDeliveries),
      ).toMatchObject([
        { status: deleted ? "pending" : "processed", attempts: 1 },
      ]);
    },
  );

  test.each([false, true])(
    "a transient Forgejo resolution failure remains pending and succeeds on retry without leaking secrets (pending replacement: %s)",
    async (pendingReplacement) => {
      const fixture = await createForgejoDelivery({
        kind: "primary_application",
      });
      await database.db
        .update(repositoryConnections)
        .set({
          status: "stale",
          currentRevision: "b".repeat(40),
          refreshGeneration: 1,
          ...(pendingReplacement
            ? {
                pendingUrl: "https://git.example/replacement.git",
                pendingRef: "main",
                pendingSourceGeneration: 2,
              }
            : {}),
        })
        .where(eq(repositoryConnections.id, fixture.repository.id));
      const resolver = vi
        .fn<RepositoryResolver>()
        .mockRejectedValueOnce(
          new Error(`remote rejected ${fixture.token} and payload-secret`),
        )
        .mockResolvedValueOnce({
          revision: fixture.after,
          sourceTimestamp: "2026-09-03T10:30:00.000Z",
        });
      const job = {
        connectionId: fixture.forgejoConnection.id,
        deliveryId: fixture.delivery.deliveryId,
      };

      await expect(
        processForgejoWebhookDelivery(
          database.db,
          job,
          "failed-job",
          resolver,
          encryptionKey,
        ),
      ).rejects.toThrow();
      expect(
        await database.db.select().from(repositoryConnections),
      ).toMatchObject([
        {
          status: pendingReplacement ? "unavailable" : "stale",
          currentRevision: "b".repeat(40),
          refreshGeneration: null,
          errorCode: "git_forge_unavailable",
        },
      ]);
      expect(
        await database.db.select().from(gitForgeConnections),
      ).toMatchObject([
        { status: "unavailable", errorCode: "git_forge_unavailable" },
      ]);
      expect(
        await database.db.select().from(gitForgeWebhookDeliveries),
      ).toMatchObject([
        {
          status: "pending",
          attempts: 1,
          errorCode: "git_forge_unavailable",
          processedAt: null,
        },
      ]);

      await processForgejoWebhookDelivery(
        database.db,
        job,
        "retry-job",
        resolver,
        encryptionKey,
      );

      expect(resolver).toHaveBeenCalledTimes(2);
      expect(
        await database.db.select().from(repositoryRevisions),
      ).toMatchObject([
        { operationId: fixture.delivery.id, revision: fixture.after },
      ]);
      expect(
        await database.db.select().from(gitForgeWebhookDeliveries),
      ).toMatchObject([{ status: "processed", attempts: 2, errorCode: null }]);
      const visibleRecords = JSON.stringify({
        events: await database.db.select().from(sessionEvents),
        audits: await database.db.select().from(auditEvents),
      });
      expect(visibleRecords).not.toContain(fixture.token);
      expect(visibleRecords).not.toContain("payload-secret");
    },
  );

  test("an exhausted Forgejo delivery retains its final attempt and error", async () => {
    const fixture = await createForgejoDelivery();
    const resolver = vi.fn<RepositoryResolver>(async () => {
      throw new ForgejoError("git_forge_unavailable");
    });
    const job = {
      connectionId: fixture.forgejoConnection.id,
      deliveryId: fixture.delivery.deliveryId,
    };

    await expect(
      processForgejoWebhookDelivery(
        database.db,
        job,
        "attempt-1",
        resolver,
        encryptionKey,
      ),
    ).rejects.toThrow();
    await expect(
      processForgejoWebhookDelivery(
        database.db,
        job,
        "attempt-2",
        resolver,
        encryptionKey,
      ),
    ).rejects.toThrow();
    await expect(
      processForgejoWebhookDelivery(
        database.db,
        job,
        "attempt-3",
        resolver,
        encryptionKey,
      ),
    ).resolves.toBeUndefined();

    expect(resolver).toHaveBeenCalledTimes(3);
    expect(
      await database.db.select().from(gitForgeWebhookDeliveries),
    ).toMatchObject([
      {
        status: "failed",
        attempts: 3,
        errorCode: "git_forge_unavailable",
        processedAt: expect.any(Date),
      },
    ]);
    expect(
      await database.db
        .select()
        .from(sessionEvents)
        .where(
          eq(
            sessionEvents.operationKey,
            `git-forge-webhook:${fixture.delivery.id}:result`,
          ),
        ),
    ).toMatchObject([
      {
        type: "git_forge.webhook_failed",
        payload: expect.objectContaining({
          reason: "retries_exhausted",
          attempt: 3,
        }),
      },
    ]);
  });

  test.each([
    ["story", "product", "stories"],
    ["feature", "product", "features"],
    ["requirement", "product", "requirements"],
    ["flow", "design", "flows"],
    ["plan", "delivery", "plans"],
  ] as const)(
    "draft publication records one runner commit, read-back, revision, event, and audit after retry for %s",
    async (type, capability, directory) => {
      await database.db
        .update(workspaces)
        .set({ capabilities: ["core", capability] })
        .where(eq(workspaces.id, workspaceId));
      const baseRevision = "d".repeat(40);
      const publishedRevision = "e".repeat(40);
      const path = `context/${capability}/${directory}/payments.md`;
      const markdown =
        type === "story"
          ? "## Description\nPublished.\n\n## Acceptance criteria\n- Retained.\n"
          : "Published.\n";
      const owners = ["Product", "@sam@team.example", "@sam@remote.example"];
      const content = `---\nid: ${type}-payments\ntype: ${type}\ntitle: Payments\nstatus: active\nowners: [Product, "@sam@team.example", "@sam@remote.example"]\ncapabilities: [${capability}]\nrelationships: []\n---\n${markdown}`;
      const [connection] = await database.db
        .insert(repositoryConnections)
        .values({
          workspaceId,
          kind: "context",
          url: "https://git.example/context.git",
          ref: "main",
          status: "current",
          currentRevision: baseRevision,
        })
        .returning();
      const operationId = crypto.randomUUID();
      const [draft] = await database.db
        .insert(contextDrafts)
        .values({
          workspaceId,
          connectionId: connection!.id,
          createdByUserId: userId,
          path,
          baseRevision,
          baseContent: content.replace("Published.", "Base."),
          artifact: {
            id: `${type}-payments`,
            type,
            title: "Payments",
            status: "active",
            owners,
            capabilities: [capability],
            relationships: [],
            markdown,
          },
          renderedMarkdown: content,
          status: "publishing",
          publicationOperationId: operationId,
          publishRequestedAt: new Date("2026-09-03T09:00:00.000Z"),
        })
        .returning();
      const data = {
        workspaceId,
        draftId: draft!.id,
        operationId,
        requestedByUserId: userId,
        action: `${capability}.use` as const,
      };
      const publisher = vi.fn<RepositoryDraftPublisher>(async (input) => {
        if (type === "story") {
          for (const change of ["mode", "membership", "source"]) {
            await expect(
              database.db.transaction(async (tx) => {
                await tx.execute(sql`set local lock_timeout = '100ms'`);
                if (change === "mode")
                  await tx
                    .update(workspaces)
                    .set({ contextPublicationMode: "forge_review" })
                    .where(eq(workspaces.id, workspaceId));
                if (change === "membership")
                  await tx
                    .update(workspaceMemberships)
                    .set({ roles: ["viewer"] })
                    .where(eq(workspaceMemberships.userId, userId));
                if (change === "source")
                  await tx
                    .update(repositoryConnections)
                    .set({ generation: 2 })
                    .where(eq(repositoryConnections.id, connection!.id));
              }),
            ).rejects.toMatchObject({ cause: { code: "55P03" } });
          }
        }
        return {
          branch: `concord/drafts/${input.draftId}`,
          revision: publishedRevision,
          path,
          content,
        };
      });
      const reader = vi.fn(async () => ({
        revision: baseRevision,
        files: [
          { path, content: draft!.baseContent! },
          {
            path: "context/product/features/legacy.md",
            content: "This unrelated legacy artifact is not canonical yet.\n",
          },
        ],
      }));

      await database.db
        .update(repositoryConnections)
        .set({ nextBranchCheckAt: new Date(0) })
        .where(eq(repositoryConnections.id, connection!.id));
      await checkDueContextBranches(
        database.db,
        async () => ({
          revision: baseRevision,
          sourceTimestamp: new Date().toISOString(),
        }),
        encryptionKey,
      );
      await processContextDraftPublication(
        database.db,
        data,
        "first-job",
        reader,
        publisher,
        encryptionKey,
      );
      await processContextDraftPublication(
        database.db,
        data,
        "retry-job",
        reader,
        publisher,
        encryptionKey,
      );

      expect(publisher).toHaveBeenCalledOnce();
      expect(publisher.mock.calls[0]?.[0]).toMatchObject({
        revision: baseRevision,
        authoredAt: "2026-09-03T09:00:00.000Z",
        content,
      });
      expect(publisher.mock.calls[0]?.[0].advanceSource).toBe(true);
      expect(
        await database.db.select().from(repositoryConnections),
      ).toMatchObject([{ currentRevision: publishedRevision, ref: "main" }]);
      expect(
        await database.db
          .select()
          .from(jobOutbox)
          .where(eq(jobOutbox.queue, "context-reindex")),
      ).toMatchObject([
        { payload: expect.objectContaining({ revision: publishedRevision }) },
      ]);
      expect(await database.db.select().from(contextDrafts)).toMatchObject([
        {
          status: "published",
          branch: `concord/drafts/${draft!.id}`,
          publishedRevision,
          publishedMarkdown: content,
        },
      ]);
      expect(
        await database.db.select().from(repositoryRevisions),
      ).toMatchObject([
        {
          operationId,
          revision: publishedRevision,
          ref: `concord/drafts/${draft!.id}`,
        },
      ]);
      expect(
        await database.db
          .select()
          .from(sessionEvents)
          .where(
            eq(
              sessionEvents.operationKey,
              `context-draft-publish:${operationId}`,
            ),
          ),
      ).toHaveLength(1);
      expect(
        await database.db
          .select()
          .from(auditEvents)
          .where(eq(auditEvents.action, "context_draft.published")),
      ).toMatchObject([
        { metadata: expect.objectContaining({ revision: publishedRevision }) },
      ]);

      const nextRevision = "f".repeat(40);
      await database.db
        .update(repositoryConnections)
        .set({ currentRevision: nextRevision })
        .where(eq(repositoryConnections.id, connection!.id));
      await database.db.insert(contextIndexRuns).values({
        workspaceId,
        connectionId: connection!.id,
        revision: nextRevision,
        jobId: crypto.randomUUID(),
        status: "completed",
        current: true,
      });
      await processContextIndex(
        database.db,
        {
          workspaceId,
          connectionId: connection!.id,
          generation: connection!.generation,
          revision: publishedRevision,
          operationId,
        },
        "publication-index",
        async () => ({
          revision: publishedRevision,
          files: [{ path, content }],
        }),
        encryptionKey,
      );
      expect(
        await database.db
          .select({ owners: indexedContextArtifacts.owners })
          .from(indexedContextArtifacts)
          .where(eq(indexedContextArtifacts.path, path)),
      ).toEqual([{ owners }]);
      expect(await database.db.select().from(contextIndexRuns)).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ revision: nextRevision, current: true }),
          expect.objectContaining({
            revision: publishedRevision,
            status: "completed",
            current: false,
          }),
        ]),
      );
    },
  );

  test.each([
    "delayed push",
    "in-flight push",
    "failed push",
    "in-flight deletion",
    "in-flight synchronization",
    "failed synchronization",
  ])(
    "a clock-skewed %s cannot roll back a directly published story",
    async (race) => {
      await database.db
        .update(workspaces)
        .set({ capabilities: ["core", "product"] })
        .where(eq(workspaces.id, workspaceId));
      const baseRevision = "b".repeat(40);
      const publishedRevision = "c".repeat(40);
      const fixture = await createForgejoDelivery({
        before: "a".repeat(40),
        after: race === "in-flight deletion" ? "0".repeat(40) : baseRevision,
        deleted: race === "in-flight deletion",
        sourceTimestamp: "2026-09-03T12:00:00.000Z",
      });
      await database.db
        .update(repositoryConnections)
        .set({
          status: "current",
          currentRevision: baseRevision,
          sourceTimestamp: new Date("2026-09-03T09:00:00.000Z"),
        })
        .where(eq(repositoryConnections.id, fixture.repository.id));
      const path = "context/product/stories/retained.md";
      const markdown =
        "## Description\nRetain the outcome.\n\n## Acceptance criteria\n- Survives reload.\n";
      const content =
        "---\nid: story-retained\ntype: story\ntitle: Retained\nstatus: active\nowners: [product@example.com]\ncapabilities: [product]\nrelationships: []\n---\n" +
        markdown;
      const operationId = crypto.randomUUID();
      const [draft] = await database.db
        .insert(contextDrafts)
        .values({
          workspaceId,
          connectionId: fixture.repository.id,
          createdByUserId: userId,
          path,
          baseRevision,
          baseContent: null,
          artifact: {
            id: "story-retained",
            type: "story",
            title: "Retained",
            status: "active",
            owners: ["product@example.com"],
            capabilities: ["product"],
            relationships: [],
            markdown,
          },
          renderedMarkdown: content,
          status: "publishing",
          publicationOperationId: operationId,
          publishRequestedAt: new Date("2026-09-03T11:00:00.000Z"),
        })
        .returning();
      const job = {
        connectionId: fixture.forgejoConnection.id,
        deliveryId: fixture.delivery.deliveryId,
      };
      const syncJob = {
        workspaceId,
        connectionId: fixture.repository.id,
        generation: 1,
        operationId: crypto.randomUUID(),
        requestedByUserId: userId,
        action: "repositories.manage" as const,
      };
      const process = (resolver: RepositoryResolver) =>
        race.includes("synchronization")
          ? processRepositorySynchronization(
              database.db,
              syncJob,
              "racing-sync",
              resolver,
              encryptionKey,
            )
          : processForgejoWebhookDelivery(
              database.db,
              job,
              "racing-push",
              resolver,
              encryptionKey,
            );
      let release!: () => void;
      let started!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const resolving = new Promise<void>((resolve) => {
        started = resolve;
      });
      const pending =
        race === "delayed push"
          ? null
          : process(async () => {
              started();
              await gate;
              if (race.startsWith("failed"))
                throw new Error("old source read failed");
              return {
                revision: baseRevision,
                sourceTimestamp: "2026-09-03T12:00:00.000Z",
              };
            });
      if (pending) await resolving;
      await processContextDraftPublication(
        database.db,
        {
          workspaceId,
          draftId: draft!.id,
          operationId,
          requestedByUserId: userId,
          action: "product.use",
        },
        "direct-story",
        async () => ({ revision: baseRevision, files: [] }),
        async () => ({
          branch: `concord/drafts/${draft!.id}`,
          revision: publishedRevision,
          path,
          content,
        }),
        encryptionKey,
      );
      if (pending) {
        release();
        await expect(pending).rejects.toThrow("repository_source_changed");
        expect(
          await database.db.select().from(repositoryConnections),
        ).toMatchObject([
          {
            currentRevision: publishedRevision,
            status: "current",
            errorCode: null,
          },
        ]);
      }
      const resolver = vi.fn<RepositoryResolver>(async ({ ref }) => ({
        revision: ref === "main" ? publishedRevision : baseRevision,
        sourceTimestamp: "2026-09-03T11:00:00.000Z",
      }));
      await process(resolver);
      expect(
        await database.db.select().from(repositoryConnections),
      ).toMatchObject([{ currentRevision: publishedRevision }]);
      expect(resolver).toHaveBeenCalledWith(
        expect.objectContaining({ ref: "main" }),
      );
      if (!race.includes("synchronization"))
        expect(
          await database.db.select().from(gitForgeWebhookDeliveries),
        ).toMatchObject([{ status: "processed" }]);
      expect(
        await database.db
          .select()
          .from(jobOutbox)
          .where(eq(jobOutbox.queue, "context-reindex")),
      ).toMatchObject([
        { payload: expect.objectContaining({ revision: publishedRevision }) },
      ]);
      expect(await database.db.select().from(contextDrafts)).toMatchObject([
        { status: "published", publishedRevision, publishedMarkdown: content },
      ]);
    },
  );

  const unchanged = "d".repeat(40);
  const moved = "e".repeat(40);
  test.each([
    ["stale_base", moved, "stale", null, null, null, null],
    ["stale_base", unchanged, "draft", "stale_base", null, null, null],
    [
      "internal_error",
      unchanged,
      "draft",
      "publication_rejected",
      null,
      null,
      null,
    ],
    [
      "invalid_snapshot",
      unchanged,
      "draft",
      "invalid_snapshot",
      null,
      null,
      null,
    ],
    [
      "publication_conflict",
      unchanged,
      "draft",
      "publication_conflict",
      null,
      null,
      null,
    ],
    [
      "repository_unavailable",
      unchanged,
      "draft",
      "repository_unavailable",
      null,
      null,
      null,
    ],
    ["stale_base", null, "draft", "branch_unavailable", moved, "stale", null],
    [
      "stale_base",
      null,
      "draft",
      "branch_unavailable",
      unchanged,
      "draft",
      "stale_base",
    ],
    [
      "repository_unavailable",
      null,
      "draft",
      "branch_unavailable",
      unchanged,
      "draft",
      "repository_unavailable",
    ],
    [
      "publication_conflict",
      null,
      "draft",
      "branch_unavailable",
      null,
      "draft",
      "branch_unavailable",
    ],
  ] as const)(
    "publication %s, branch %s: %s (%s); retry %s: %s (%s)",
    async (
      failure,
      head,
      status,
      issue,
      retryHead,
      retryStatus,
      retryIssue,
    ) => {
      await database.db
        .update(workspaces)
        .set({ capabilities: ["core", "product"] })
        .where(eq(workspaces.id, workspaceId));
      const baseRevision = unchanged;
      const [connection] = await database.db
        .insert(repositoryConnections)
        .values({
          workspaceId,
          kind: "context",
          url: "https://git.example/context.git",
          ref: "main",
          status: "current",
          currentRevision: baseRevision,
        })
        .returning();
      const operationId = crypto.randomUUID();
      const path = "context/product/features/payments.md";
      const content =
        "---\nid: feature-payments\ntype: feature\ntitle: Payments\nstatus: active\nowners: [product@example.com]\ncapabilities: [product]\nrelationships: []\n---\nPublished.\n";
      const baseContent = content.replace("Published.", "Base.");
      const [draft] = await database.db
        .insert(contextDrafts)
        .values({
          workspaceId,
          connectionId: connection!.id,
          createdByUserId: userId,
          path,
          baseRevision,
          baseContent,
          artifact: {
            id: "feature-payments",
            type: "feature",
            title: "Payments",
            status: "active",
            owners: ["product@example.com"],
            capabilities: ["product"],
            relationships: [],
            markdown: "Published.\n",
          },
          renderedMarkdown: content,
          status: "publishing",
          publicationOperationId: operationId,
          publishRequestedAt: new Date(),
        })
        .returning();
      const publisher = vi.fn<RepositoryDraftPublisher>(async () => {
        throw new RepositoryPublicationError(failure);
      });
      const data = {
        workspaceId,
        draftId: draft!.id,
        operationId,
        requestedByUserId: userId,
        action: "product.use" as const,
      };

      const resolver = vi.fn<RepositoryResolver>(async () => {
        if (!head) throw new Error("offline");
        return { revision: head, sourceTimestamp: new Date().toISOString() };
      });
      await processContextDraftPublication(
        database.db,
        data,
        "stale-job",
        async () => ({
          revision: baseRevision,
          files: [{ path, content: baseContent }],
        }),
        publisher,
        encryptionKey,
        resolver,
      );
      await processContextDraftPublication(
        database.db,
        data,
        "retry-job",
        async () => ({
          revision: baseRevision,
          files: [{ path, content: baseContent }],
        }),
        publisher,
        encryptionKey,
        resolver,
      );

      expect(publisher).toHaveBeenCalledOnce();
      expect(resolver).toHaveBeenCalledOnce();
      expect(
        await database.db.select().from(repositoryConnections),
      ).toMatchObject([
        {
          currentRevision: head ?? unchanged,
          generation: connection!.generation,
        },
      ]);
      expect(await database.db.select().from(contextDrafts)).toMatchObject([
        {
          status,
          publishedRevision: null,
          conflictRevision: status === "stale" ? head : null,
          renderedMarkdown: content,
          publicationError: issue,
          publicationFailureCode: failure,
        },
      ]);
      expect(
        await database.db
          .select()
          .from(sessionEvents)
          .where(
            eq(
              sessionEvents.operationKey,
              `context-draft-publish:${operationId}`,
            ),
          ),
      ).toMatchObject([
        {
          type:
            status === "stale"
              ? "context_draft.stale"
              : "context_draft.publication_failed",
        },
      ]);
      if (retryStatus) {
        const job = {
          draftId: draft!.id,
          publicationOperationId: operationId,
          requestId: crypto.randomUUID(),
        };
        await database.db
          .update(contextDrafts)
          .set({
            publicationError: "checking_branch",
            branchCheckRequestId: job.requestId,
            branchCheckExpiresAt: new Date(Date.now() + 60_000),
          })
          .where(eq(contextDrafts.id, job.draftId));
        if (retryHead)
          resolver.mockResolvedValue({
            revision: retryHead,
            sourceTimestamp: new Date().toISOString(),
          });
        for (const obsolete of [
          { ...job, publicationOperationId: crypto.randomUUID() },
          { ...job, requestId: crypto.randomUUID() },
        ]) {
          await retryDraftBranchCheck(
            database.db,
            obsolete,
            resolver,
            encryptionKey,
          );
        }
        expect(resolver).toHaveBeenCalledOnce();
        await retryDraftBranchCheck(database.db, job, resolver, encryptionKey);
        await retryDraftBranchCheck(database.db, job, resolver, encryptionKey);
        expect(resolver).toHaveBeenCalledTimes(2);
        expect(await database.db.select().from(contextDrafts)).toMatchObject([
          {
            status: retryStatus,
            conflictRevision: retryStatus === "stale" ? retryHead : null,
            publicationError: retryIssue,
            branchCheckRequestId: null,
            renderedMarkdown: content,
          },
        ]);
        expect(publisher).toHaveBeenCalledOnce();
      }
    },
  );

  test("a superseded branch check cannot finish the replacement request", async () => {
    const revision = "d".repeat(40);
    const [connection] = await database.db
      .insert(repositoryConnections)
      .values({
        workspaceId,
        kind: "context",
        url: "https://git.example/context.git",
        ref: "main",
        status: "current",
        currentRevision: revision,
      })
      .returning();
    const job = {
      draftId: crypto.randomUUID(),
      publicationOperationId: crypto.randomUUID(),
      requestId: crypto.randomUUID(),
    };
    const replacement = crypto.randomUUID();
    await database.db.insert(contextDrafts).values({
      id: job.draftId,
      workspaceId,
      connectionId: connection!.id,
      createdByUserId: userId,
      path: "context/product/features/payments.md",
      baseRevision: revision,
      baseContent: null,
      artifact: {
        id: "feature-payments",
        type: "feature",
        title: "Payments",
        status: "active",
        owners: [],
        capabilities: ["product"],
        relationships: [],
        markdown: "Saved.",
      },
      renderedMarkdown: "Saved.",
      publicationOperationId: job.publicationOperationId,
      publicationError: "checking_branch",
      publicationFailureCode: "stale_base",
      branchCheckRequestId: job.requestId,
      branchCheckExpiresAt: new Date(Date.now() + 60_000),
    });
    const resolver = vi.fn<RepositoryResolver>(async () => {
      await database.db
        .update(contextDrafts)
        .set({ branchCheckRequestId: replacement })
        .where(eq(contextDrafts.id, job.draftId));
      return { revision, sourceTimestamp: new Date().toISOString() };
    });
    await retryDraftBranchCheck(database.db, job, resolver, encryptionKey);
    expect(resolver).toHaveBeenCalledOnce();
    expect(await database.db.select().from(contextDrafts)).toMatchObject([
      {
        branchCheckRequestId: replacement,
        publicationError: "checking_branch",
      },
    ]);
  });

  test("background checks leave an unchanged draft base valid and index a changed branch once", async () => {
    const base = "d".repeat(40);
    const next = "e".repeat(40);
    const [connection] = await database.db
      .insert(repositoryConnections)
      .values({
        workspaceId,
        kind: "context",
        status: "current",
        url: "https://git.example/context.git",
        ref: "main",
        currentRevision: base,
        nextBranchCheckAt: new Date(0),
      })
      .returning();
    let revision = base;
    const resolver = vi.fn<RepositoryResolver>(async () => ({
      revision,
      sourceTimestamp: new Date().toISOString(),
    }));
    const check = () =>
      checkDueContextBranches(database.db, resolver, encryptionKey);
    const makeDue = () =>
      database.db
        .update(repositoryConnections)
        .set({ nextBranchCheckAt: new Date(0) })
        .where(eq(repositoryConnections.id, connection!.id));
    await check();
    await check();
    expect(resolver).toHaveBeenCalledTimes(1);
    await makeDue();
    await check();
    expect(
      await database.db.select().from(repositoryConnections),
    ).toMatchObject([
      {
        generation: connection!.generation,
        updatedAt: connection!.updatedAt,
        synchronizedAt: expect.any(Date),
        currentRevision: base,
      },
    ]);
    expect(await database.db.select().from(jobOutbox)).toHaveLength(0);
    revision = next;
    await makeDue();
    resolver.mockClear();
    await Promise.all([check(), check()]);
    expect(resolver).toHaveBeenCalledOnce();
    expect(await database.db.select().from(repositoryRevisions)).toMatchObject([
      { revision: next },
    ]);
    expect(await database.db.select().from(jobOutbox)).toMatchObject([
      { queue: "context-reindex", payload: { revision: next } },
    ]);
    await makeDue();
    await database.db
      .update(workspaces)
      .set({ archivedAt: new Date() })
      .where(eq(workspaces.id, workspaceId));
    resolver.mockClear();
    await check();
    expect(resolver).not.toHaveBeenCalled();
  });

  test.each(["same branch", "replacement", "failed replacement"] as const)(
    "an on-demand check overtaken by synchronization only accepts the head of the same source: %s",
    async (source) => {
      const { draft, repository, operationId, baseRevision } =
        await createReviewPublication();
      const requestId = crypto.randomUUID();
      if (source === "failed replacement")
        await database.db
          .update(repositoryConnections)
          .set({
            generation: repository.generation + 1,
            pendingUrl: "https://git.example/replacement.git",
            pendingRef: "next",
            pendingSourceGeneration: repository.sourceGeneration + 1,
            status: "stale",
          })
          .where(eq(repositoryConnections.id, repository.id));
      await database.db
        .update(contextDrafts)
        .set({
          status: "draft",
          publicationError: "checking_branch",
          publicationFailureCode: "publication_conflict",
          branchCheckRequestId: requestId,
          branchCheckExpiresAt: new Date(Date.now() + 60_000),
        })
        .where(eq(contextDrafts.id, draft.id));
      await retryDraftBranchCheck(
        database.db,
        { draftId: draft.id, publicationOperationId: operationId, requestId },
        async () => {
          const now = new Date();
          if (source === "failed replacement") {
            await database.db
              .update(repositoryConnections)
              .set({
                pendingUrl: null,
                pendingRef: null,
                pendingSourceGeneration: null,
                status: "current",
                errorCode: "repository_unavailable",
                updatedAt: now,
              })
              .where(eq(repositoryConnections.id, repository.id));
            throw new Error("Committed branch unreachable");
          }
          await database.db
            .update(repositoryConnections)
            .set({
              ...(source === "replacement"
                ? {
                    url: "https://git.example/replacement.git",
                    sourceGeneration: repository.sourceGeneration + 1,
                    currentRevision: "9".repeat(40),
                  }
                : {}),
              synchronizedAt: now,
              updatedAt: now,
            })
            .where(eq(repositoryConnections.id, repository.id));
          if (source === "same branch")
            throw new Error("Branch check failed after synchronization");
          return { revision: baseRevision, sourceTimestamp: now.toISOString() };
        },
        encryptionKey,
      );
      expect(await database.db.select().from(contextDrafts)).toMatchObject([
        {
          status: "draft",
          conflictRevision: null,
          publicationError:
            source !== "same branch"
              ? "branch_unavailable"
              : "publication_conflict",
        },
      ]);
    },
  );

  test("one sweep drains overdue sources beyond the old batch limit while a slow source is resolving", async () => {
    const sources = await database.db
      .insert(workspaces)
      .values(
        Array.from({ length: 60 }, (_, i) => ({
          name: `Source ${i}`,
          slug: `due-${i}`,
        })),
      )
      .returning();
    const revision = "a".repeat(40);
    await database.db.insert(repositoryConnections).values(
      sources.map((source, i) => ({
        workspaceId: source.id,
        kind: "context" as const,
        status: "current" as const,
        url: `https://git.example/${i}.git`,
        ref: "main",
        currentRevision: revision,
        nextBranchCheckAt: new Date(i),
      })),
    );
    let release!: () => void;
    const slow = new Promise<void>((resolve) => {
      release = resolve;
    });
    const resolver = vi.fn<RepositoryResolver>(async ({ url }) => {
      if (url.endsWith("/0.git")) {
        await slow;
        throw new Error("unreachable");
      }
      if (url.endsWith("/59.git")) release();
      return { revision, sourceTimestamp: new Date().toISOString() };
    });
    await checkDueContextBranches(database.db, resolver, encryptionKey);
    expect(resolver).toHaveBeenCalledTimes(sources.length);
    const rows = await database.db.select().from(repositoryConnections);
    const failed = rows.find((row) => row.status === "unavailable")!;
    expect(failed.url).toBe("https://git.example/0.git");
    expect(
      rows
        .filter((row) => row.status === "current")
        .every((row) => row.nextBranchCheckAt < failed.nextBranchCheckAt),
    ).toBe(true);
  });

  test("a check of the committed branch retires adopted skills and stales its review without adopting a pending source", async () => {
    const { repository, token } = await createReviewPublication();
    const [legacy] = await database.db
      .insert(workspaceAgentSkills)
      .values({
        workspaceId,
        createdByUserId: userId,
        name: "Original skill",
        instructions: "Preexisting instructions.",
        useCases: ["analysis"],
      })
      .returning();
    const pending = {
      pendingUrl: "https://git.example/replacement.git",
      pendingRef: "replacement",
      pendingCredentialEncrypted: encryptRepositoryCredential(
        { token: "replacement-token" },
        encryptionKey,
      ),
      pendingSourceGeneration: repository.sourceGeneration + 1,
      status: "stale" as const,
      errorCode: null,
    };
    await database.db
      .update(repositoryConnections)
      .set({
        ...pending,
        nextBranchCheckAt: new Date(0),
      })
      .where(eq(repositoryConnections.id, repository.id));
    const revision = "9".repeat(40);
    const resolver = vi.fn<RepositoryResolver>(async () => ({
      revision,
      sourceTimestamp: new Date().toISOString(),
    }));
    await checkDueContextBranches(
      database.db,
      resolver,
      encryptionKey,
      async () => ({
        revision,
        files: [
          {
            path: ".concord/skill-adoptions.json",
            content: JSON.stringify({ [legacy!.id]: null }),
          },
        ],
      }),
    );
    expect(resolver.mock.calls[0]?.[0]).toMatchObject({
      url: repository.url,
      ref: repository.ref,
      credential: { token },
    });
    expect(
      await database.db.select().from(repositoryConnections),
    ).toMatchObject([
      {
        ...pending,
        url: repository.url,
        ref: repository.ref,
        sourceGeneration: repository.sourceGeneration,
        currentRevision: revision,
      },
    ]);
    expect(await database.db.select().from(contextReviews)).toMatchObject([
      { state: "stale" },
    ]);
    expect(await database.db.select().from(workspaceAgentSkills)).toMatchObject(
      [{ retiredAt: expect.any(Date) }],
    );
  });

  test("story publication derives Product permission rather than trusting a caller action", async () => {
    await database.db
      .update(workspaces)
      .set({ capabilities: ["core", "product", "design"] })
      .where(eq(workspaces.id, workspaceId));
    await database.db
      .update(workspaceMemberships)
      .set({ roles: ["designer"] })
      .where(eq(workspaceMemberships.userId, userId));
    const baseRevision = "f".repeat(40);
    const path = "context/product/stories/protected.md";
    const markdown =
      "## Description\nProtected outcome.\n\n## Acceptance criteria\n- Protected condition.\n";
    const content =
      "---\nid: story-protected\ntype: story\ntitle: Protected\nstatus: proposed\nowners: [designer@example.com]\ncapabilities: [product]\nrelationships: []\n---\n" +
      markdown;
    const [connection] = await database.db
      .insert(repositoryConnections)
      .values({
        workspaceId,
        kind: "context",
        url: "https://git.example/context.git",
        ref: "main",
        status: "current",
        currentRevision: baseRevision,
      })
      .returning();
    const operationId = crypto.randomUUID();
    const [draft] = await database.db
      .insert(contextDrafts)
      .values({
        workspaceId,
        connectionId: connection!.id,
        createdByUserId: userId,
        path,
        baseRevision,
        baseContent: null,
        artifact: {
          id: "story-protected",
          type: "story",
          title: "Protected",
          status: "proposed",
          owners: ["designer@example.com"],
          capabilities: ["product"],
          relationships: [],
          markdown,
        },
        renderedMarkdown: content,
        status: "publishing",
        publicationOperationId: operationId,
        publishRequestedAt: new Date(),
      })
      .returning();
    const publisher = vi.fn<RepositoryDraftPublisher>(async () => {
      throw new Error("Unauthorized Git write");
    });
    await processContextDraftPublication(
      database.db,
      {
        workspaceId,
        draftId: draft!.id,
        operationId,
        requestedByUserId: userId,
        action: "design.use",
      },
      "caller-bypass",
      async () => ({ revision: baseRevision, files: [] }),
      publisher,
      encryptionKey,
    );
    expect(publisher).not.toHaveBeenCalled();
  });

  test("queued publication rechecks the recorded revision before calling Git", async () => {
    await database.db
      .update(workspaces)
      .set({ capabilities: ["core", "product"] })
      .where(eq(workspaces.id, workspaceId));
    const baseRevision = "f".repeat(40);
    const [connection] = await database.db
      .insert(repositoryConnections)
      .values({
        workspaceId,
        kind: "context",
        url: "https://git.example/reconfigured-context.git",
        ref: "main",
        generation: 2,
        status: "current",
        currentRevision: baseRevision,
      })
      .returning();
    const operationId = crypto.randomUUID();
    const path = "context/product/features/payments.md";
    const content =
      "---\nid: feature-payments\ntype: feature\ntitle: Payments\nstatus: active\nowners: [product@example.com]\ncapabilities: [product]\nrelationships: []\n---\nPublished.\n";
    const [draft] = await database.db
      .insert(contextDrafts)
      .values({
        workspaceId,
        connectionId: connection!.id,
        createdByUserId: userId,
        path,
        baseRevision,
        baseContent: content.replace("Published.", "Base."),
        artifact: {
          id: "feature-payments",
          type: "feature",
          title: "Payments",
          status: "active",
          owners: ["product@example.com"],
          capabilities: ["product"],
          relationships: [],
          markdown: "Published.\n",
        },
        renderedMarkdown: content,
        status: "publishing",
        publicationOperationId: operationId,
        publishRequestedAt: new Date(),
      })
      .returning();
    const publisher = vi.fn<RepositoryDraftPublisher>();

    await processContextDraftPublication(
      database.db,
      {
        workspaceId,
        draftId: draft!.id,
        operationId,
        requestedByUserId: userId,
        action: "product.use",
      },
      "stale-recorded-job",
      vi.fn(),
      publisher,
      encryptionKey,
    );

    expect(publisher).not.toHaveBeenCalled();
    expect(await database.db.select().from(contextDrafts)).toMatchObject([
      { status: "stale", publicationOperationId: operationId },
    ]);
    expect(
      await database.db
        .select()
        .from(sessionEvents)
        .where(
          eq(
            sessionEvents.operationKey,
            `context-draft-publish:${operationId}`,
          ),
        ),
    ).toMatchObject([{ type: "context_draft.stale" }]);
  });

  test.each([
    "role",
    "mode",
    "source",
    "capabilities",
    "mode before preparation",
    "mode after a lost write response",
  ])(
    "draft publication reloads authorization immediately before writing to Git: %s",
    async (change) => {
      await database.db
        .update(workspaces)
        .set({ capabilities: ["core", "product"] })
        .where(eq(workspaces.id, workspaceId));
      const baseRevision = "f".repeat(40);
      const path = "context/product/features/authorization.md";
      const content =
        "---\nid: feature-authorization\ntype: feature\ntitle: Authorization\nstatus: active\nowners: [product@example.com]\ncapabilities: [product]\nrelationships: []\n---\nProtected.\n";
      const [connection] = await database.db
        .insert(repositoryConnections)
        .values({
          workspaceId,
          kind: "context",
          url: "https://git.example/context.git",
          ref: "main",
          status: "current",
          currentRevision: baseRevision,
        })
        .returning();
      const operationId = crypto.randomUUID();
      const [draft] = await database.db
        .insert(contextDrafts)
        .values({
          workspaceId,
          connectionId: connection!.id,
          createdByUserId: userId,
          path,
          baseRevision,
          baseContent: content.replace("Protected.", "Base."),
          artifact: {
            id: "feature-authorization",
            type: "feature",
            title: "Authorization",
            status: "active",
            owners: ["product@example.com"],
            capabilities: ["product"],
            relationships: [],
            markdown: "Protected.\n",
          },
          renderedMarkdown: content,
          status: "publishing",
          publicationOperationId: operationId,
          publishRequestedAt: new Date(),
        })
        .returning();
      const reader = vi.fn<RepositorySnapshotReader>(async () => {
        if (change === "role")
          await database.db
            .update(workspaceMemberships)
            .set({ roles: ["viewer"] })
            .where(eq(workspaceMemberships.userId, userId));
        if (change === "mode")
          await database.db
            .update(workspaces)
            .set({ contextPublicationMode: "forge_review" })
            .where(eq(workspaces.id, workspaceId));
        if (change === "source")
          await database.db
            .update(repositoryConnections)
            .set({ generation: 2 })
            .where(eq(repositoryConnections.id, connection!.id));
        if (change === "capabilities")
          await database.db
            .update(workspaces)
            .set({ capabilities: ["core"] })
            .where(eq(workspaces.id, workspaceId));
        return {
          revision: baseRevision,
          files: [{ path, content: draft!.baseContent! }],
        };
      });
      const publisher = vi.fn<RepositoryDraftPublisher>();
      const job = {
        workspaceId,
        draftId: draft!.id,
        suggestionId: crypto.randomUUID(),
        operationId,
        requestedByUserId: userId,
        publicationMode: "direct" as const,
        action: "product.use" as const,
      };
      const process = () =>
        processContextDraftPublication(
          database.db,
          job,
          "authorization-changed",
          reader,
          publisher,
          encryptionKey,
        );
      const lostResponse = change === "mode after a lost write response";
      if (lostResponse) {
        publisher.mockRejectedValueOnce(new Error("Lost write response"));
        await expect(process()).rejects.toThrow("Lost write response");
      }
      if (change.startsWith("mode "))
        await database.db
          .update(workspaces)
          .set({ contextPublicationMode: "forge_review" })
          .where(eq(workspaces.id, workspaceId));
      await process();

      expect(publisher).toHaveBeenCalledTimes(lostResponse ? 1 : 0);
      expect(await database.db.select().from(contextDrafts)).toMatchObject([
        { status: "draft" },
      ]);
      const [denial] = await database.db
        .select()
        .from(sessionEvents)
        .where(
          eq(
            sessionEvents.operationKey,
            `context-draft-publish:${operationId}`,
          ),
        );
      expect(denial?.type).toBe("context_draft.publication_denied");
      if (!lostResponse) {
        expect(denial?.payload).toMatchObject({
          retryRequestId: expect.any(String),
        });
        const [reservation] = await database.db
          .select()
          .from(sessionEvents)
          .where(
            eq(
              sessionEvents.operationKey,
              `suggestion-publication-retry:${denial?.payload.retryRequestId}`,
            ),
          );
        expect(reservation?.payload).toMatchObject({
          suggestionId: job.suggestionId,
          draftId: job.draftId,
        });
      } else expect(denial?.payload).not.toHaveProperty("retryRequestId");
    },
  );

  async function createReviewPublication(
    beforeSnapshot?: (
      repositoryId: string,
      providerId: string,
    ) => Promise<void>,
    type: "feature" | "story" = "feature",
    gitHost?: {
      url: string;
      base: string;
      publisher: RepositoryDraftPublisher;
    },
    delivery?: "done" | "in-progress",
  ) {
    await database.db
      .update(workspaces)
      .set({
        capabilities: ["core", "product"],
        contextPublicationMode: "forge_review",
      })
      .where(eq(workspaces.id, workspaceId));
    const token = "review-api-secret";
    const [forgejoConnection] = await database.db
      .insert(gitForgeConnections)
      .values({
        workspaceId,
        baseUrl: "https://forge.example.test",
        apiTokenEncrypted: encryptRepositoryCredential(
          { token },
          encryptionKey,
        ),
        webhookSecretEncrypted: encryptRepositoryCredential(
          { token: "webhook-secret" },
          encryptionKey,
        ),
        accountId: 42,
        accountUsername: "worker",
        generation: 3,
      })
      .returning();
    const baseRevision = gitHost?.base ?? "1".repeat(40);
    let headRevision = "2".repeat(40);
    const path = `context/product/${type === "story" ? "stories" : "features"}/reviewed-payments.md`;
    const markdown =
      type === "story"
        ? "## Description\nReviewed.\n\n## Acceptance criteria\n- Accepted.\n"
        : "Reviewed.\n";
    const content = `---\nid: ${type}-reviewed-payments\ntype: ${type}\ntitle: Reviewed payments\nstatus: active\nowners: [product@example.com]\ncapabilities: [product]\nrelationships: []\n${delivery ? `delivery: {status: ${delivery}}\n` : ""}---\n${markdown}`;
    const [repository] = await database.db
      .insert(repositoryConnections)
      .values({
        workspaceId,
        gitForgeConnectionId: forgejoConnection!.id,
        externalRepositoryId: 84,
        fullName: "worker/context",
        defaultBranch: "main",
        kind: "context",
        url: gitHost?.url ?? "https://forge.example.test/worker/context.git",
        ref: "main",
        credentialEncrypted: encryptRepositoryCredential(
          { username: "worker", token },
          encryptionKey,
        ),
        generation: 4,
        status: "current",
        currentRevision: baseRevision,
      })
      .returning();
    const operationId = crypto.randomUUID();
    const [draft] = await database.db
      .insert(contextDrafts)
      .values({
        workspaceId,
        connectionId: repository!.id,
        createdByUserId: userId,
        path,
        baseRevision,
        baseGeneration: repository!.generation,
        baseSourceGeneration: repository!.sourceGeneration,
        baseContent: content
          .replace("Reviewed.", "Base.")
          .replace("status: in-progress", "status: done"),
        artifact: {
          id: `${type}-reviewed-payments`,
          type,
          title: "Reviewed payments",
          status: "active",
          owners: ["product@example.com"],
          capabilities: ["product"],
          relationships: [],
          markdown,
        },
        renderedMarkdown: content,
        status: "publishing",
        publicationOperationId: operationId,
        publishRequestedAt: new Date("2026-09-03T09:00:00.000Z"),
      })
      .returning();
    const publisher = vi.fn<RepositoryDraftPublisher>(async (input) => {
      if (gitHost) {
        const result = await gitHost.publisher(input);
        headRevision = result.revision;
        return result;
      }
      return {
        branch: `concord/drafts/${input.draftId}`,
        revision: headRevision,
        path,
        content,
      };
    });
    const reader = vi.fn<RepositorySnapshotReader>(async () => {
      await beforeSnapshot?.(repository!.id, forgejoConnection!.id);
      return {
        revision: baseRevision,
        files: [{ path, content: draft!.baseContent! }],
      };
    });
    const data = {
      workspaceId,
      draftId: draft!.id,
      operationId,
      requestedByUserId: userId,
      action: "product.use" as const,
    };
    await processContextDraftPublication(
      database.db,
      data,
      "review-publication",
      reader,
      publisher,
      encryptionKey,
    );
    return {
      baseRevision,
      content,
      data,
      draft: draft!,
      forgejoConnection: forgejoConnection!,
      headRevision,
      operationId,
      path,
      publisher,
      repository: repository!,
      token,
    };
  }

  async function protectSource() {
    const baseUrl = "https://forge.example.test";
    await database.db.insert(repositoryAccessSources).values({
      workspaceId,
      provider: "forgejo",
      baseUrl,
      url: `${baseUrl}/worker/context.git`,
      externalRepositoryId: 84,
    });
    await database.db.insert(personalGitAccounts).values({
      workspaceId,
      userId,
      provider: "forgejo",
      baseUrl,
      accountId: 73,
      credentialEncrypted: encryptRepositoryCredential(
        { token: "personal" },
        encryptionKey,
      ),
    });
  }
  function personalProvider(
    _type: string,
    baseUrl: string,
    token: string,
    canWrite = token !== "personal",
  ): ForgejoProvider {
    return {
      ...createForgejoProvider(baseUrl, token),
      testConnection: async () => ({ id: 73, username: "reader" }),
      listRepositories: async () => [
        {
          id: 84,
          fullName: "worker/context",
          cloneUrl: `${baseUrl}/worker/context.git`,
          defaultBranch: "main",
          permissions: { pull: true, push: canWrite, admin: false },
        },
      ],
    };
  }
  test("publication stops if the personal account only has read access after validation", async () => {
    const { publisher } = await withRepositoryVerification(
      { encryptionKey, provider: personalProvider },
      () => createReviewPublication(protectSource),
    );
    expect(publisher).not.toHaveBeenCalled();
    expect(await database.db.select().from(contextReviews)).toEqual([]);
    expect(await database.db.select().from(contextDrafts)).toMatchObject([
      { status: "draft" },
    ]);
  });

  test("synchronization checks the selected repository despite an unavailable historical host", async () => {
    const { repository } = await createReviewPublication();
    await protectSource();
    await database.db.insert(repositoryAccessSources).values({
      workspaceId,
      provider: "forgejo",
      baseUrl: "https://previous.example.test",
      url: "https://previous.example.test/team/old.git",
      externalRepositoryId: 99,
    });
    const resolve = vi.fn<RepositoryResolver>(async () => ({
      revision: "c".repeat(40),
      sourceTimestamp: "2026-09-03T10:30:00.000Z",
    }));
    const synchronize = () =>
      withRepositoryVerification(
        { encryptionKey, provider: personalProvider },
        () =>
          processRepositorySynchronization(
            database.db,
            {
              workspaceId,
              connectionId: repository.id,
              generation: repository.generation,
              operationId: crypto.randomUUID(),
              requestedByUserId: userId,
              action: "repositories.manage",
            },
            "mixed-sync",
            resolve,
            encryptionKey,
          ),
      );
    await synchronize();
    expect(resolve).toHaveBeenCalledOnce();
    await database.db
      .delete(personalGitAccounts)
      .where(eq(personalGitAccounts.userId, userId));
    await synchronize();
    expect(resolve).toHaveBeenCalledOnce();
  });

  test("revoking a personal account during indexing discards the snapshot", async () => {
    const { repository, baseRevision, path, content } =
      await createReviewPublication();
    await protectSource();
    await database.db.insert(repositoryAccessSources).values({
      workspaceId,
      provider: "forgejo",
      baseUrl: "https://previous.example.test",
      url: "https://previous.example.test/team/old.git",
      externalRepositoryId: 99,
    });
    await database.db.insert(repositoryRevisions).values({
      connectionId: repository.id,
      operationId: crypto.randomUUID(),
      revision: baseRevision,
      url: repository.url!,
      ref: "main",
      sourceTimestamp: new Date(),
    });
    const read = vi.fn<RepositorySnapshotReader>(async () => {
      await database.db
        .delete(personalGitAccounts)
        .where(eq(personalGitAccounts.userId, userId));
      return { revision: baseRevision, files: [{ path, content }] };
    });
    const job = {
      workspaceId,
      connectionId: repository.id,
      revision: baseRevision,
      operationId: crypto.randomUUID(),
      generation: repository.generation,
      requestedByUserId: userId,
    };
    await expect(
      withRepositoryVerification(
        { encryptionKey, provider: personalProvider },
        () =>
          processContextIndex(
            database.db,
            { ...job, requestedByUserId: undefined },
            "actorless",
            read,
            encryptionKey,
          ),
      ),
    ).rejects.toThrow("Repository access unavailable");
    expect(read).not.toHaveBeenCalled();
    await expect(
      withRepositoryVerification(
        { encryptionKey, provider: personalProvider },
        () =>
          processContextIndex(database.db, job, "revoked", read, encryptionKey),
      ),
    ).rejects.toThrow("Repository access unavailable");
    expect(read).toHaveBeenCalledOnce();
    expect(await database.db.select().from(indexedContextArtifacts)).toEqual(
      [],
    );
    await database.db.insert(personalGitAccounts).values({
      workspaceId,
      userId,
      provider: "forgejo",
      baseUrl: "https://forge.example.test",
      accountId: 73,
      credentialEncrypted: encryptRepositoryCredential(
        { token: "personal" },
        encryptionKey,
      ),
    });
    await withRepositoryVerification(
      { encryptionKey, provider: personalProvider },
      () =>
        processContextIndex(
          database.db,
          job,
          "revoked",
          async () => ({ revision: baseRevision, files: [{ path, content }] }),
          encryptionKey,
        ),
    );
    expect(
      await database.db.select().from(indexedContextArtifacts),
    ).toMatchObject([{ path }]);
  });

  test("publication waiting for a provider does not hold the repository needed by a concurrent webhook transaction", async () => {
    let competing: Promise<void> | undefined;
    let competingError: unknown;
    let repositoryLocked = false;
    const fixture = await createReviewPublication(
      async (repositoryId, providerId) => {
        let providerReady!: () => void;
        const ready = new Promise<void>((resolve) => {
          providerReady = resolve;
        });
        competing = database.db
          .transaction(async (tx) => {
            await tx
              .select()
              .from(gitForgeConnections)
              .where(eq(gitForgeConnections.id, providerId))
              .for("update");
            const pid = Number(
              (await tx.execute(sql`select pg_backend_pid() as pid`)).rows[0]!
                .pid,
            );
            providerReady();
            let waiting = false;
            for (let attempt = 0; attempt < 150; attempt++) {
              const blocked = await database.db.execute(
                sql`select pid from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock' and ${pid} = any(pg_blocking_pids(pid)) and query like '%git_forge_connections%'`,
              );
              if (blocked.rows.length) {
                waiting = true;
                break;
              }
              await new Promise((resolve) => setTimeout(resolve, 20));
            }
            if (!waiting)
              throw new Error(
                "Publication did not reach the contended provider lock",
              );
            // Same provider -> repository order as the real Forgejo webhook finalization.
            await tx.execute(
              sql`select id from repository_connections where id = ${repositoryId} for update nowait`,
            );
            repositoryLocked = true;
          })
          .catch((error) => {
            competingError = error;
            providerReady();
          });
        await ready;
      },
    );
    await competing;
    expect(competingError).toBeUndefined();
    expect(repositoryLocked).toBe(true);
    expect(fixture.publisher).toHaveBeenCalledOnce();
    expect(await database.db.select().from(contextDrafts)).toMatchObject([
      { status: "reviewing" },
    ]);
  });

  test.each([
    ["open", true, false],
    ["open", false, false],
    ["open", true, true],
    ["closed", false, false],
  ] as const)(
    "updating an open context review rechecks the host state (%s, approval retained: %s, external push: %s) before recording the head",
    { timeout: 30_000 },
    async (hostState, retainedApproval, externalPush) => {
      const root = await mkdtemp(join(tmpdir(), "werkli-worker-review-"));
      onTestFinished(() => rm(root, { recursive: true, force: true }));
      const remote = join(root, "host.git");
      const seed = join(root, "seed");
      const git = (...args: string[]) =>
        execFileSync("git", args, { encoding: "utf8" }).trim();
      git("init", "-q", "--initial-branch=main", seed);
      const file = join(seed, "context/product/features/reviewed-payments.md");
      await mkdir(dirname(file), { recursive: true });
      await writeFile(
        file,
        "---\nid: feature-reviewed-payments\ntype: feature\ntitle: Reviewed payments\nstatus: active\nowners: [product@example.com]\ncapabilities: [product]\nrelationships: []\n---\nBase.\n",
      );
      git("-C", seed, "add", ".");
      git(
        "-C",
        seed,
        "-c",
        "user.name=Fixture",
        "-c",
        "user.email=fixture@example.test",
        "commit",
        "-qm",
        "Base proposal",
      );
      git("clone", "-q", "--bare", seed, remote);
      const { createRunnerApp } = await import(
        new URL("../../runner/src/app.ts", import.meta.url).href
      );
      const token = crypto.randomUUID();
      const runner = await createRunnerApp({
        token,
        checkoutRoot: root,
        allowLocalRepositories: true,
        logger: false,
      });
      onTestFinished(() => runner.close());
      const publisher = createRunnerRepositoryDraftPublisher(
        await runner.listen({ host: "127.0.0.1", port: 0 }),
        token,
      );
      const fixture = await createReviewPublication(undefined, "feature", {
        url: remote,
        base: git("-C", seed, "rev-parse", "HEAD"),
        publisher,
      });
      const newBaseContent = fixture.content.replace(
        "Reviewed.",
        "Target branch edit.",
      );
      await writeFile(file, newBaseContent);
      await writeFile(join(seed, "README.md"), "Independent target change.\n");
      git("-C", seed, "add", ".");
      git(
        "-C",
        seed,
        "-c",
        "user.name=Fixture",
        "-c",
        "user.email=fixture@example.test",
        "commit",
        "-qm",
        "Advance review target",
      );
      git("-C", seed, "push", "-q", remote, "main");
      const targetHead = git("-C", seed, "rev-parse", "HEAD");
      await database.db
        .update(repositoryConnections)
        .set({ currentRevision: targetHead })
        .where(eq(repositoryConnections.id, fixture.repository.id));
      const [review] = await database.db
        .update(contextReviews)
        .set({
          externalPullRequestId: 91,
          pullRequestNumber: 12,
          pullRequestUrl: "https://forge.example.test/worker/context/pulls/12",
          state: "approved",
          approvedBy: "reviewer",
          approvedAt: new Date(),
        })
        .returning();
      const operationId = crypto.randomUUID();
      const [candidate] = await database.db
        .insert(contextDrafts)
        .values({
          workspaceId,
          connectionId: fixture.repository.id,
          createdByUserId: userId,
          path: fixture.path,
          baseRevision: targetHead,
          baseGeneration: fixture.repository.generation,
          baseSourceGeneration: fixture.repository.sourceGeneration,
          baseContent: newBaseContent,
          artifact: {
            ...fixture.draft.artifact,
            markdown: "Updated proposal.\n",
          },
          renderedMarkdown: fixture.content.replace(
            "Reviewed.",
            "Updated proposal.",
          ),
          status: "publishing",
          publicationOperationId: operationId,
          publishRequestedAt: new Date(),
        })
        .returning();
      const approval = vi.fn(async () => retainedApproval);
      const updateReview = (publish: RepositoryDraftPublisher) =>
        processContextDraftPublication(
          database.db,
          {
            ...fixture.data,
            draftId: candidate!.id,
            operationId,
            reviewUpdate: {
              draftId: fixture.draft.id,
              head: fixture.headRevision,
            },
          },
          "review-update",
          async () => ({
            revision: targetHead,
            files: [{ path: fixture.path, content: newBaseContent }],
          }),
          publish,
          encryptionKey,
          undefined,
          () => ({
            ...createForgejoProvider("https://forge.example.test", token),
            hasPullRequestApproval: approval,
            getPullRequest: async () => ({
              number: 12,
              title: "Payments",
              body: "",
              state: hostState,
              merged: false,
              mergeRevision: null,
              headRef: review!.headBranch,
              headSha: git(
                "--git-dir",
                remote,
                "rev-parse",
                review!.headBranch,
              ),
              baseRef: "main",
              baseSha: targetHead,
              url: review!.pullRequestUrl!,
              createdAt: review!.createdAt.toISOString(),
              updatedAt: review!.updatedAt.toISOString(),
            }),
          }),
        );
      if (hostState === "closed") {
        const publish = vi.fn(publisher);
        await updateReview(publish);
        expect(publish).not.toHaveBeenCalled();
        expect(git("--git-dir", remote, "rev-parse", review!.headBranch)).toBe(
          fixture.headRevision,
        );
        expect(
          await database.db
            .select()
            .from(contextDrafts)
            .where(eq(contextDrafts.id, candidate!.id)),
        ).toMatchObject([
          { status: "draft", publicationFailureCode: "publication_conflict" },
        ]);
        return;
      }
      if (retainedApproval) {
        approval.mockRejectedValueOnce(
          new Error("Approval lookup unavailable"),
        );
        await expect(updateReview(publisher)).rejects.toThrow(
          "Approval lookup unavailable",
        );
      } else {
        await expect(
          updateReview(async (input) => {
            await publisher(input);
            throw new Error("Runner response lost after push");
          }),
        ).rejects.toThrow("Runner response lost after push");
      }
      if (externalPush) {
        git("-C", seed, "fetch", "-q", remote, review!.headBranch);
        git("-C", seed, "checkout", "-q", "--detach", "FETCH_HEAD");
        git(
          "-C",
          seed,
          "-c",
          "user.name=Reviewer",
          "-c",
          "user.email=reviewer@example.test",
          "commit",
          "--allow-empty",
          "-qm",
          "External change",
        );
        git(
          "-C",
          seed,
          "push",
          "-q",
          remote,
          `HEAD:refs/heads/${review!.headBranch}`,
        );
      }
      const acceptedHead = git(
        "--git-dir",
        remote,
        "rev-parse",
        review!.headBranch,
      );
      const synchronize = async (deliveryId: string) => {
        await database.db.insert(gitForgeWebhookDeliveries).values({
          connectionId: fixture.forgejoConnection.id,
          deliveryId,
          event: "pull_request",
          checksum: "a".repeat(64),
          rawBody: pullRequestPayload({
            action: "synchronized",
            id: 91,
            number: 12,
            headBranch: review!.headBranch,
            headRevision: acceptedHead,
            baseRevision: targetHead,
          }),
        });
        await processForgejoWebhookDelivery(
          database.db,
          { connectionId: fixture.forgejoConnection.id, deliveryId },
          deliveryId,
          vi.fn<RepositoryResolver>(),
          encryptionKey,
        );
      };
      await synchronize("before-retry");
      await updateReview(publisher);
      await updateReview(publisher);
      const receipts = await database.db
        .select()
        .from(sessionEvents)
        .where(
          eq(
            sessionEvents.operationKey,
            `context-draft-publish:${operationId}`,
          ),
        );
      const nextHead = git(
        "--git-dir",
        remote,
        "rev-parse",
        review!.headBranch,
      );
      expect(nextHead).toBe(acceptedHead);
      if (externalPush) {
        expect(await database.db.select().from(contextReviews)).toMatchObject([
          {
            state: "stale",
            headRevision: fixture.headRevision,
            approvedBy: null,
          },
        ]);
        expect(receipts).toMatchObject([
          { type: "context_draft.publication_failed" },
        ]);
        return;
      }
      expect(receipts).toMatchObject([
        { type: "context_review.updated", payload: { head: acceptedHead } },
      ]);
      expect(git("--git-dir", remote, "rev-parse", `${nextHead}^`)).toBe(
        fixture.headRevision,
      );
      expect(git("--git-dir", remote, "rev-parse", "main")).toBe(targetHead);
      expect(git("--git-dir", remote, "merge-base", nextHead, targetHead)).toBe(
        targetHead,
      );
      expect(git("--git-dir", remote, "show", `${nextHead}:README.md`)).toBe(
        "Independent target change.",
      );
      expect(
        git("--git-dir", remote, "show", "-s", "--format=%ae", nextHead),
      ).toBe("werkli@werkli.invalid");
      expect(
        git("--git-dir", remote, "show", `${nextHead}:${fixture.path}`),
      ).toBe(candidate!.renderedMarkdown.trimEnd());
      expect(await database.db.select().from(contextReviews)).toMatchObject([
        {
          id: review!.id,
          headRevision: nextHead,
          externalPullRequestId: 91,
          pullRequestUrl: review!.pullRequestUrl,
          approvedBy: retainedApproval ? "reviewer" : null,
          approvedAt: retainedApproval ? review!.approvedAt : null,
          state: retainedApproval ? "approved" : "open",
        },
      ]);
      await synchronize("confirmed-update");
      expect(await database.db.select().from(contextReviews)).toMatchObject([
        {
          id: review!.id,
          state: retainedApproval ? "approved" : "open",
          headRevision: nextHead,
        },
      ]);
    },
  );

  test("a rejected replacement during publication leaves the verified review target usable", async () => {
    const fixture = await createReviewPublication(async (repositoryId) => {
      await database.db
        .update(repositoryConnections)
        .set({
          generation: sql`${repositoryConnections.generation} + 1`,
          status: "current",
          errorCode: "repository_unavailable",
        })
        .where(eq(repositoryConnections.id, repositoryId));
    });
    expect(fixture.publisher).toHaveBeenCalledOnce();
    const [review] = await database.db.select().from(contextReviews);
    await processContextReviewOpening(
      database.db,
      {
        ...fixture.data,
        reviewId: review!.id,
        generation: review!.generation,
      },
      "review-after-rejected-replacement",
      () => ({
        testConnection: vi.fn(),
        listRepositories: vi.fn(),
        ensureWorkspaceRepository: vi.fn(),
        ensureRepositoryWebhook: vi.fn(),
        ensurePullRequest: async () => ({
          id: 91,
          number: 12,
          url: "https://forge.example.test/worker/context/pulls/12",
          state: "open",
          head: { ref: review!.headBranch, revision: fixture.headRevision },
          base: { ref: "main", revision: fixture.baseRevision },
          merged: false,
          mergeRevision: null,
        }),
      }),
      encryptionKey,
    );
    expect(await database.db.select().from(contextReviews)).toMatchObject([
      { state: "open", externalPullRequestId: 91 },
    ]);
  });

  test.each(["feature", "story"] as const)(
    "Forgejo review publication persists one deterministic branch and stable opening job for %s",
    async (type) => {
      const fixture = await createReviewPublication(undefined, type);

      await processContextDraftPublication(
        database.db,
        fixture.data,
        "review-publication-retry",
        vi.fn(),
        fixture.publisher,
        encryptionKey,
      );

      expect(fixture.publisher).toHaveBeenCalledOnce();
      expect(fixture.publisher.mock.calls[0]?.[0].advanceSource).toBe(false);
      const [review] = await database.db.select().from(contextReviews);
      expect(review).toMatchObject({
        draftId: fixture.draft.id,
        connectionId: fixture.repository.id,
        gitForgeConnectionId: fixture.forgejoConnection.id,
        operationId: fixture.operationId,
        generation: 1,
        targetBranch: "main",
        targetRevision: fixture.baseRevision,
        headBranch: `concord/drafts/${fixture.draft.id}`,
        headRevision: fixture.headRevision,
        state: "open",
      });
      expect(await database.db.select().from(contextDrafts)).toMatchObject([
        {
          status: "reviewing",
          branch: review!.headBranch,
          publishedRevision: null,
        },
      ]);
      expect(await database.db.select().from(jobOutbox)).toMatchObject([
        {
          id: review!.id,
          queue: "context-review-open",
          payload: {
            workspaceId,
            draftId: fixture.draft.id,
            reviewId: review!.id,
            generation: 1,
            operationId: fixture.operationId,
            requestedByUserId: userId,
            action: "product.use",
          },
        },
      ]);
      expect(await database.db.select().from(contextReviews)).toHaveLength(1);
      expect(await database.db.select().from(jobOutbox)).toHaveLength(1);
      expect(
        await database.db
          .select()
          .from(sessionEvents)
          .where(
            eq(
              sessionEvents.operationKey,
              `context-draft-publish:${fixture.operationId}`,
            ),
          ),
      ).toHaveLength(1);
      expect(
        await database.db
          .select()
          .from(auditEvents)
          .where(eq(auditEvents.action, "context_draft.review_requested")),
      ).toHaveLength(1);
    },
  );

  test("review opening recovers from a sanitized remote failure without losing branch history or duplicating the pull request", async () => {
    const fixture = await createReviewPublication();
    const [review] = await database.db.select().from(contextReviews);
    await database.db
      .update(gitForgeConnections)
      .set({ managed: true })
      .where(eq(gitForgeConnections.id, review!.gitForgeConnectionId));
    const pullRequest = {
      id: 91,
      number: 12,
      url: "https://forge.example.test/worker/context/pulls/12",
      state: "open" as const,
      head: { ref: review!.headBranch, revision: fixture.headRevision },
      base: { ref: "main", revision: fixture.baseRevision },
      merged: false,
      mergeRevision: null,
    };
    const ensurePullRequest = vi
      .fn<ForgejoProvider["ensurePullRequest"]>()
      .mockRejectedValueOnce(new Error(`remote leaked ${fixture.token}`))
      .mockResolvedValueOnce(pullRequest);
    const providerFactory = vi.fn(
      (_baseUrl: string, _token: string): ForgejoProvider => ({
        testConnection: vi.fn(),
        listRepositories: vi.fn(),
        ensureWorkspaceRepository: vi.fn(),
        ensureRepositoryWebhook: vi.fn(),
        ensurePullRequest,
      }),
    );
    const job = {
      workspaceId,
      draftId: fixture.draft.id,
      reviewId: review!.id,
      generation: 1,
      operationId: fixture.operationId,
      requestedByUserId: userId,
      action: "product.use" as const,
    };

    await expect(
      processContextReviewOpening(
        database.db,
        job,
        "open-failed",
        providerFactory,
        encryptionKey,
      ),
    ).rejects.toThrow();
    expect(await database.db.select().from(contextReviews)).toMatchObject([
      {
        state: "unavailable",
        headBranch: review!.headBranch,
        headRevision: fixture.headRevision,
        externalPullRequestId: null,
        errorCode: "git_forge_unavailable",
        errorMessage: "Git forge review is temporarily unavailable",
      },
    ]);
    expect(
      JSON.stringify(await database.db.select().from(contextReviews)),
    ).not.toContain(fixture.token);

    await processContextReviewOpening(
      database.db,
      job,
      "open-retry",
      providerFactory,
      encryptionKey,
    );
    await processContextReviewOpening(
      database.db,
      job,
      "open-duplicate",
      providerFactory,
      encryptionKey,
    );

    expect(ensurePullRequest).toHaveBeenCalledTimes(2);
    expect(ensurePullRequest.mock.calls[0]?.[0]).toEqual({
      ...ensurePullRequest.mock.calls[1]?.[0],
      beforeCreate: expect.any(Function),
    });
    expect(ensurePullRequest).toHaveBeenLastCalledWith({
      beforeCreate: expect.any(Function),
      fullName: "worker/context",
      title: "Werkli context review: Reviewed payments",
      body: `Review the Werkli context draft at \`${fixture.path}\`.\n\nCreated by Werkli on behalf of \`Worker\`.`,
      head: review!.headBranch,
      base: "main",
      operationId: fixture.operationId,
    });
    expect(await database.db.select().from(contextReviews)).toMatchObject([
      {
        state: "open",
        externalPullRequestId: 91,
        pullRequestNumber: 12,
        pullRequestUrl: pullRequest.url,
        errorCode: null,
        errorMessage: null,
      },
    ]);
    expect(
      await database.db
        .select()
        .from(sessionEvents)
        .where(
          eq(
            sessionEvents.operationKey,
            `context-review-open:${fixture.operationId}`,
          ),
        ),
    ).toHaveLength(1);
    expect(
      await database.db
        .select()
        .from(auditEvents)
        .where(eq(auditEvents.action, "context_review.opened")),
    ).toHaveLength(1);
  });

  test("review opening persists remote identifiers and marks a pull request with an advanced target stale", async () => {
    const fixture = await createReviewPublication();
    const [review] = await database.db.select().from(contextReviews);
    const pullRequest = {
      id: 91,
      number: 12,
      url: "https://forge.example.test/worker/context/pulls/12",
      state: "open" as const,
      head: { ref: review!.headBranch, revision: fixture.headRevision },
      base: { ref: "main", revision: "3".repeat(40) },
      merged: false,
      mergeRevision: null,
    };
    const ensurePullRequest = vi.fn<ForgejoProvider["ensurePullRequest"]>(
      async () => pullRequest,
    );
    const providerFactory = vi.fn(
      (_baseUrl: string, _token: string): ForgejoProvider => ({
        testConnection: vi.fn(),
        listRepositories: vi.fn(),
        ensureWorkspaceRepository: vi.fn(),
        ensureRepositoryWebhook: vi.fn(),
        ensurePullRequest,
      }),
    );
    const job = {
      workspaceId,
      draftId: fixture.draft.id,
      reviewId: review!.id,
      generation: 1,
      operationId: fixture.operationId,
      requestedByUserId: userId,
      action: "product.use" as const,
    };

    await processContextReviewOpening(
      database.db,
      job,
      "open-stale",
      providerFactory,
      encryptionKey,
    );

    expect(await database.db.select().from(contextReviews)).toMatchObject([
      {
        state: "stale",
        externalPullRequestId: 91,
        pullRequestNumber: 12,
        pullRequestUrl: pullRequest.url,
        errorCode: null,
      },
    ]);
    expect(
      await database.db
        .select()
        .from(sessionEvents)
        .where(
          eq(
            sessionEvents.operationKey,
            `context-review-open:${fixture.operationId}`,
          ),
        ),
    ).toMatchObject([{ type: "context_review.stale" }]);
  });

  function pullRequestPayload(input: {
    action: "opened" | "reopened" | "synchronized" | "closed";
    id: number;
    number: number;
    headBranch: string;
    headRevision: string;
    baseRevision: string;
    merged?: boolean;
    mergeRevision?: string | null;
    sourceTimestamp?: string;
  }) {
    const merged = input.merged ?? false;
    return JSON.stringify({
      action: input.action,
      number: input.number,
      repository: { id: 84 },
      pull_request: {
        id: input.id,
        number: input.number,
        html_url: `https://forge.example.test/worker/context/pulls/${input.number}`,
        state: input.action === "closed" ? "closed" : "open",
        body: "review",
        head: { ref: input.headBranch, sha: input.headRevision },
        base: { ref: "main", sha: input.baseRevision },
        merged,
        merge_commit_sha: input.mergeRevision ?? null,
        updated_at: input.sourceTimestamp ?? "2026-09-03T11:00:00.000Z",
      },
    });
  }

  function privateWebhook(
    ...args: Parameters<typeof processForgejoWebhookDelivery>
  ) {
    return withRepositoryVerification(
      {
        encryptionKey,
        provider: (type, baseUrl, token) =>
          personalProvider(type, baseUrl, token, true),
      },
      () => processForgejoWebhookDelivery(...args),
    );
  }

  test.each([
    "account",
    "membership",
    "source",
    "request",
    "capability",
    "write permission",
  ])(
    "private review webhooks require the original requester's current %s",
    async (change) => {
      const fixture = await createReviewPublication();
      await protectSource();
      const [review] = await database.db.select().from(contextReviews);
      const job = {
        connectionId: fixture.forgejoConnection.id,
        deliveryId: "private-approval",
      };
      await database.db.insert(gitForgeWebhookDeliveries).values({
        ...job,
        event: "pull_request_approved",
        checksum: "a".repeat(64),
        rawBody: JSON.stringify({
          ...JSON.parse(
            pullRequestPayload({
              action: "opened",
              id: 91,
              number: 12,
              headBranch: review!.headBranch,
              headRevision: fixture.headRevision,
              baseRevision: fixture.baseRevision,
            }),
          ),
          action: "reviewed",
          review: { type: "approve", content: "Looks good" },
        }),
      });
      if (change === "account") await database.db.delete(personalGitAccounts);
      if (change === "membership")
        await database.db.delete(workspaceMemberships);
      if (change === "source")
        await database.db
          .update(repositoryConnections)
          .set({ sourceGeneration: 99 });
      if (change === "request") await database.db.delete(jobOutbox);
      if (change === "capability")
        await database.db.update(workspaces).set({ capabilities: ["core"] });
      const approval =
        change === "write permission"
          ? withRepositoryVerification(
              { encryptionKey, provider: personalProvider },
              () =>
                processForgejoWebhookDelivery(
                  database.db,
                  job,
                  "approve",
                  vi.fn(),
                  encryptionKey,
                ),
            )
          : privateWebhook(database.db, job, "approve", vi.fn(), encryptionKey);
      await expect(approval).rejects.toThrow("Repository access unavailable");
      expect(await database.db.select().from(contextReviews)).toMatchObject([
        { state: "open" },
      ]);
    },
  );

  test("a private push from another base cannot use an open review's requester", async () => {
    const fixture = await createReviewPublication();
    await protectSource();
    const job = {
      connectionId: fixture.forgejoConnection.id,
      deliveryId: "unrelated-push",
    };
    await database.db.insert(gitForgeWebhookDeliveries).values({
      ...job,
      event: "push",
      checksum: "b".repeat(64),
      rawBody: JSON.stringify({
        ref: "refs/heads/main",
        before: "9".repeat(40),
        after: "4".repeat(40),
        repository: { id: 84, updated_at: "2026-09-03T11:00:00.000Z" },
        head_commit: { timestamp: "2026-09-03T11:00:00.000Z" },
      }),
    });
    const resolver = vi.fn<RepositoryResolver>();
    await expect(
      privateWebhook(database.db, job, "unrelated", resolver, encryptionKey),
    ).rejects.toThrow("Repository access unavailable");
    expect(resolver).not.toHaveBeenCalled();
    expect(await database.db.select().from(repositoryRevisions)).toHaveLength(
      0,
    );
  });

  test.each(["feature", "story"] as const)(
    "Forgejo review webhooks approve, reject, stale, and close a correlated review without publishing its draft for %s",
    async (type) => {
      const fixture = await createReviewPublication(
        undefined,
        type,
        undefined,
        type === "story" ? "in-progress" : undefined,
      );
      const [review] = await database.db.select().from(contextReviews);
      await database.db
        .update(contextReviews)
        .set({
          externalPullRequestId: 91,
          pullRequestNumber: 12,
          pullRequestUrl: "https://forge.example.test/worker/context/pulls/12",
        })
        .where(eq(contextReviews.id, review!.id));
      const resolver = vi.fn<RepositoryResolver>();
      if (type === "story") await protectSource();
      const events = [
        {
          deliveryId: "approved",
          event: "pull_request_approved",
          rawBody: JSON.stringify({
            ...JSON.parse(
              pullRequestPayload({
                action: "opened",
                id: 91,
                number: 12,
                headBranch: review!.headBranch,
                headRevision: fixture.headRevision,
                baseRevision: fixture.baseRevision,
                sourceTimestamp: "2026-09-03T11:00:00.000Z",
              }),
            ),
            action: "reviewed",
            review: { type: "approve", content: "Looks good" },
          }),
          expected: "approved",
        },
        {
          deliveryId: "rejected",
          event: "pull_request_rejected",
          rawBody: JSON.stringify({
            ...JSON.parse(
              pullRequestPayload({
                action: "opened",
                id: 91,
                number: 12,
                headBranch: review!.headBranch,
                headRevision: fixture.headRevision,
                baseRevision: fixture.baseRevision,
                sourceTimestamp: "2026-09-03T11:01:00.000Z",
              }),
            ),
            action: "reviewed",
            review: { type: "reject", content: "Needs work" },
          }),
          expected: "open",
        },
        {
          deliveryId: "stale",
          event: "pull_request",
          rawBody: pullRequestPayload({
            action: "synchronized",
            id: 91,
            number: 12,
            headBranch: review!.headBranch,
            headRevision: "3".repeat(40),
            baseRevision: fixture.baseRevision,
            sourceTimestamp: "2026-09-03T11:02:00.000Z",
          }),
          expected: "stale",
        },
        {
          deliveryId: "closed",
          event: "pull_request",
          rawBody: pullRequestPayload({
            action: "closed",
            id: 91,
            number: 12,
            headBranch: review!.headBranch,
            headRevision: "3".repeat(40),
            baseRevision: fixture.baseRevision,
            sourceTimestamp: "2026-09-03T11:03:00.000Z",
          }),
          expected: "closed",
        },
        {
          deliveryId: "reopened",
          event: "pull_request",
          rawBody: pullRequestPayload({
            action: "reopened",
            id: 91,
            number: 12,
            headBranch: review!.headBranch,
            headRevision: fixture.headRevision,
            baseRevision: fixture.baseRevision,
            sourceTimestamp: "2026-09-03T11:04:00.000Z",
          }),
          expected: "open",
        },
      ] as const;

      for (const event of events) {
        await database.db.insert(gitForgeWebhookDeliveries).values({
          connectionId: fixture.forgejoConnection.id,
          deliveryId: event.deliveryId,
          event: event.event,
          rawBody: event.rawBody,
          checksum: "a".repeat(64),
        });
        await privateWebhook(
          database.db,
          {
            connectionId: fixture.forgejoConnection.id,
            deliveryId: event.deliveryId,
          },
          `job-${event.deliveryId}`,
          resolver,
          encryptionKey,
        );
        expect(await database.db.select().from(contextReviews)).toMatchObject([
          { state: event.expected },
        ]);
        if (type === "story") {
          expect(
            await database.db.select().from(repositoryConnections),
          ).toMatchObject([{ currentRevision: fixture.baseRevision }]);
          expect(fixture.draft.baseContent).toContain("status: done");
        }
      }

      expect(resolver).not.toHaveBeenCalled();
      expect(await database.db.select().from(contextDrafts)).toMatchObject([
        {
          status: "reviewing",
          publishedRevision: null,
          publishedMarkdown: null,
        },
      ]);
    },
  );

  test("late approval and rejection on the original target update a stale review", async () => {
    const fixture = await createReviewPublication();
    const [review] = await database.db
      .update(contextReviews)
      .set({
        state: "stale",
        errorCode: "target_changed",
        errorMessage: "The review target moved.",
      })
      .returning();
    for (const [decision, minute] of [
      ["approve", "01"],
      ["reject", "02"],
    ] as const) {
      const deliveryId = `late-${decision}`;
      const rawBody = JSON.stringify({
        ...JSON.parse(
          pullRequestPayload({
            action: "opened",
            id: 91,
            number: 12,
            headBranch: review!.headBranch,
            headRevision: fixture.headRevision,
            baseRevision: fixture.baseRevision,
            sourceTimestamp: `2026-09-03T11:${minute}:00.000Z`,
          }),
        ),
        action: "reviewed",
        review: { type: decision, content: "Review decision" },
      });
      const connectionId = fixture.forgejoConnection.id;
      await database.db.insert(gitForgeWebhookDeliveries).values({
        connectionId,
        deliveryId,
        event:
          decision === "approve"
            ? "pull_request_approved"
            : "pull_request_rejected",
        rawBody,
        checksum: "a".repeat(64),
      });
      await processForgejoWebhookDelivery(
        database.db,
        { connectionId, deliveryId },
        deliveryId,
        vi.fn(),
        encryptionKey,
      );
      expect(await database.db.select().from(contextReviews)).toMatchObject([
        {
          state: "stale",
          errorCode: "target_changed",
          approvedBy: decision === "approve" ? expect.any(String) : null,
        },
      ]);
    }
  });

  test("a Forgejo review webhook records pull request identifiers when it arrives before review opening persistence", async () => {
    const fixture = await createReviewPublication();
    const [review] = await database.db.select().from(contextReviews);
    const deliveryId = "opened-before-persisted";
    await database.db.insert(gitForgeWebhookDeliveries).values({
      connectionId: fixture.forgejoConnection.id,
      deliveryId,
      event: "pull_request",
      rawBody: pullRequestPayload({
        action: "opened",
        id: 91,
        number: 12,
        headBranch: review!.headBranch,
        headRevision: fixture.headRevision,
        baseRevision: fixture.baseRevision,
      }),
      checksum: "b".repeat(64),
    });

    await processForgejoWebhookDelivery(
      database.db,
      { connectionId: fixture.forgejoConnection.id, deliveryId },
      "early-webhook",
      vi.fn(),
      encryptionKey,
    );

    expect(await database.db.select().from(contextReviews)).toMatchObject([
      {
        state: "open",
        externalPullRequestId: 91,
        pullRequestNumber: 12,
        pullRequestUrl: "https://forge.example.test/worker/context/pulls/12",
      },
    ]);
    expect(
      await database.db.select().from(gitForgeWebhookDeliveries),
    ).toMatchObject([{ status: "processed" }]);
  });

  test("a delayed Forgejo webhook cannot regress a newer review state", async () => {
    const fixture = await createReviewPublication();
    const [review] = await database.db.select().from(contextReviews);
    await database.db
      .update(contextReviews)
      .set({
        externalPullRequestId: 91,
        pullRequestNumber: 12,
        pullRequestUrl: "https://forge.example.test/worker/context/pulls/12",
      })
      .where(eq(contextReviews.id, review!.id));
    const approvedPayload = JSON.parse(
      pullRequestPayload({
        action: "opened",
        id: 91,
        number: 12,
        headBranch: review!.headBranch,
        headRevision: fixture.headRevision,
        baseRevision: fixture.baseRevision,
        sourceTimestamp: "2026-09-03T12:00:00.000Z",
      }),
    );
    approvedPayload.action = "reviewed";
    approvedPayload.review = { type: "approve", content: "Looks good" };
    await database.db.insert(gitForgeWebhookDeliveries).values([
      {
        connectionId: fixture.forgejoConnection.id,
        deliveryId: "newer-approval",
        event: "pull_request_approved",
        rawBody: JSON.stringify(approvedPayload),
        checksum: "c".repeat(64),
      },
      {
        connectionId: fixture.forgejoConnection.id,
        deliveryId: "older-open",
        event: "pull_request",
        rawBody: pullRequestPayload({
          action: "opened",
          id: 91,
          number: 12,
          headBranch: review!.headBranch,
          headRevision: fixture.headRevision,
          baseRevision: fixture.baseRevision,
          sourceTimestamp: "2026-09-03T11:00:00.000Z",
        }),
        checksum: "d".repeat(64),
      },
    ]);

    await processForgejoWebhookDelivery(
      database.db,
      {
        connectionId: fixture.forgejoConnection.id,
        deliveryId: "newer-approval",
      },
      "newer-approval",
      vi.fn(),
      encryptionKey,
    );
    await processForgejoWebhookDelivery(
      database.db,
      { connectionId: fixture.forgejoConnection.id, deliveryId: "older-open" },
      "older-open",
      vi.fn(),
      encryptionKey,
    );

    expect(await database.db.select().from(contextReviews)).toMatchObject([
      { state: "approved", approvedAt: new Date("2026-09-03T12:00:00.000Z") },
    ]);
    expect(
      await database.db
        .select()
        .from(gitForgeWebhookDeliveries)
        .where(eq(gitForgeWebhookDeliveries.deliveryId, "older-open")),
    ).toMatchObject([{ status: "ignored" }]);
  });

  test.each([
    ["before pull request identifiers are persisted", false],
    ["after pull request identifiers are persisted", true],
  ] as const)(
    "a target push marks an active review stale %s",
    async (_description, identifiersPersisted) => {
      const fixture = await createReviewPublication();
      const [review] = await database.db.select().from(contextReviews);
      if (identifiersPersisted)
        await database.db
          .update(contextReviews)
          .set({
            externalPullRequestId: 91,
            pullRequestNumber: 12,
            pullRequestUrl:
              "https://forge.example.test/worker/context/pulls/12",
          })
          .where(eq(contextReviews.id, review!.id));
      const nextRevision = "3".repeat(40);
      const pushDeliveryId = identifiersPersisted
        ? "push-after-pr"
        : "push-before-pr";
      await database.db.insert(gitForgeWebhookDeliveries).values({
        connectionId: fixture.forgejoConnection.id,
        deliveryId: pushDeliveryId,
        event: "push",
        rawBody: JSON.stringify({
          ref: "refs/heads/main",
          before: fixture.baseRevision,
          after: nextRevision,
          repository: { id: 84, updated_at: "2026-09-03T11:00:00.000Z" },
          head_commit: { timestamp: "2026-09-03T11:00:00.000Z" },
        }),
        checksum: "6".repeat(64),
      });
      const resolver = vi.fn<RepositoryResolver>(async () => ({
        revision: nextRevision,
        sourceTimestamp: "2026-09-03T11:00:00.000Z",
      }));

      await processForgejoWebhookDelivery(
        database.db,
        {
          connectionId: fixture.forgejoConnection.id,
          deliveryId: pushDeliveryId,
        },
        pushDeliveryId,
        resolver,
        encryptionKey,
      );
      expect(await database.db.select().from(contextReviews)).toMatchObject([
        { state: "stale" },
      ]);

      if (!identifiersPersisted) {
        const deliveryId = "opened-after-target-push";
        await database.db.insert(gitForgeWebhookDeliveries).values({
          connectionId: fixture.forgejoConnection.id,
          deliveryId,
          event: "pull_request",
          rawBody: pullRequestPayload({
            action: "opened",
            id: 91,
            number: 12,
            headBranch: review!.headBranch,
            headRevision: fixture.headRevision,
            baseRevision: nextRevision,
          }),
          checksum: "7".repeat(64),
        });
        await processForgejoWebhookDelivery(
          database.db,
          { connectionId: fixture.forgejoConnection.id, deliveryId },
          deliveryId,
          vi.fn(),
          encryptionKey,
        );
        expect(await database.db.select().from(contextReviews)).toMatchObject([
          { state: "stale", externalPullRequestId: 91 },
        ]);
      }
    },
  );

  test.each([
    { type: "feature", order: "merge-first" },
    { type: "story", order: "push-first" },
    { type: "story", order: "merge-first", protectedSource: true },
    { type: "feature", order: "push-first", protectedSource: true },
    {
      type: "feature",
      order: "push-first",
      protectedSource: true,
      revokeDuringRead: true,
    },
  ] as const)(
    "a merged Forgejo review reads the exact merge revision and publishes once when authorized: %o",
    async (scenario) => {
      const { type, order } = scenario;
      const fixture = await createReviewPublication(
        undefined,
        type,
        undefined,
        type === "story"
          ? order === "push-first"
            ? "in-progress"
            : "done"
          : undefined,
      );
      const tracked = "protectedSource" in scenario;
      if (tracked) await protectSource();
      const [review] = await database.db.select().from(contextReviews);
      await database.db
        .update(contextReviews)
        .set({
          externalPullRequestId: 91,
          pullRequestNumber: 12,
          pullRequestUrl: "https://forge.example.test/worker/context/pulls/12",
        })
        .where(eq(contextReviews.id, review!.id));
      const mergeRevision = "4".repeat(40);
      const deliveryId = "merged-review";
      const insertMerge = () =>
        database.db.insert(gitForgeWebhookDeliveries).values({
          connectionId: fixture.forgejoConnection.id,
          deliveryId,
          event: "pull_request",
          rawBody: pullRequestPayload({
            action: "closed",
            id: 91,
            number: 12,
            headBranch: review!.headBranch,
            headRevision: fixture.headRevision,
            baseRevision: mergeRevision,
            merged: true,
            mergeRevision,
          }),
          checksum: "b".repeat(64),
        });
      const reader = vi.fn<RepositorySnapshotReader>(async () => {
        if ("revokeDuringRead" in scenario)
          await database.db.delete(personalGitAccounts);
        return {
          revision: mergeRevision,
          files: [{ path: fixture.path, content: fixture.content }],
        };
      });
      const job = { connectionId: fixture.forgejoConnection.id, deliveryId };

      if (order === "merge-first") {
        await insertMerge();
        await privateWebhook(
          database.db,
          job,
          "merge-job",
          vi.fn(),
          encryptionKey,
          reader,
        );
        expect(reader).not.toHaveBeenCalled();
        expect(
          await database.db
            .select()
            .from(gitForgeWebhookDeliveries)
            .where(eq(gitForgeWebhookDeliveries.deliveryId, deliveryId)),
        ).toMatchObject([{ status: "pending" }]);
      }

      const pushDeliveryId = "merge-push";
      await database.db.insert(gitForgeWebhookDeliveries).values({
        connectionId: fixture.forgejoConnection.id,
        deliveryId: pushDeliveryId,
        event: "push",
        rawBody: JSON.stringify({
          ref: "refs/heads/main",
          before: fixture.baseRevision,
          after: mergeRevision,
          repository: { id: 84, updated_at: "2026-09-03T11:00:00.000Z" },
          head_commit: { timestamp: "2026-09-03T11:00:00.000Z" },
        }),
        checksum: "c".repeat(64),
      });
      const resolver = vi.fn<RepositoryResolver>(async () => ({
        revision: mergeRevision,
        sourceTimestamp: "2026-09-03T11:00:00.000Z",
      }));
      await privateWebhook(
        database.db,
        {
          connectionId: fixture.forgejoConnection.id,
          deliveryId: pushDeliveryId,
        },
        "merge-push-job",
        resolver,
        encryptionKey,
        reader,
      );
      if (order === "push-first") {
        if (tracked) expect(resolver).not.toHaveBeenCalled();
        await insertMerge();
      }
      const publication = privateWebhook(
        database.db,
        job,
        "merge-duplicate",
        resolver,
        encryptionKey,
        reader,
      );
      if ("revokeDuringRead" in scenario) {
        await expect(publication).rejects.toThrow(
          "Repository access unavailable",
        );
        expect(reader).toHaveBeenCalledOnce();
        expect(await database.db.select().from(contextDrafts)).toMatchObject([
          { status: "reviewing", publishedRevision: null },
        ]);
        return;
      }
      await publication;

      expect(reader).toHaveBeenCalledOnce();
      expect(reader).toHaveBeenCalledWith({
        url: fixture.repository.url,
        revision: mergeRevision,
        credential: { username: "worker", token: fixture.token },
      });
      expect(await database.db.select().from(contextReviews)).toMatchObject([
        {
          state: "merged",
          mergedRevision: mergeRevision,
          mergedAt: new Date("2026-09-03T11:00:00.000Z"),
        },
      ]);
      expect(await database.db.select().from(contextDrafts)).toMatchObject([
        {
          status: "published",
          publishedRevision: mergeRevision,
          publishedMarkdown: fixture.content,
        },
      ]);
      expect(
        await database.db.select().from(repositoryConnections),
      ).toMatchObject([{ currentRevision: mergeRevision, status: "current" }]);
      expect(
        await database.db.select().from(repositoryRevisions),
      ).toMatchObject([
        { operationId: expect.any(String), revision: mergeRevision },
      ]);
      expect(await database.db.select().from(jobOutbox)).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            queue: "context-reindex",
            payload: {
              ...(tracked && {
                requestedByUserId: userId,
                action: "product.use",
              }),
              workspaceId,
              connectionId: fixture.repository.id,
              generation: fixture.repository.generation,
              revision: mergeRevision,
              operationId: expect.any(String),
            },
          }),
        ]),
      );
      const [reindex] = await database.db
        .select()
        .from(jobOutbox)
        .where(eq(jobOutbox.queue, "context-reindex"));
      expect(reindex!.payload.operationId).toBe(reindex!.id);
      expect(await database.db.select().from(repositoryRevisions)).toHaveLength(
        1,
      );
      expect(await database.db.select().from(jobOutbox)).toHaveLength(2);
    },
  );

  test.each(["target", "other"])(
    "a historical merge push cannot promote a branch reset to its %s revision",
    async (reset) => {
      const fixture = await createReviewPublication(undefined, "story");
      const [review] = await database.db.select().from(contextReviews);
      const mergeRevision = "4".repeat(40);
      const resetRevision =
        reset === "target" ? fixture.baseRevision : "5".repeat(40);
      await database.db.insert(gitForgeWebhookDeliveries).values({
        connectionId: fixture.forgejoConnection.id,
        deliveryId: "historical-merge-push",
        event: "push",
        checksum: "a".repeat(64),
        rawBody: JSON.stringify({
          ref: "refs/heads/main",
          before: fixture.baseRevision,
          after: mergeRevision,
          repository: { id: 84, updated_at: "2026-09-03T11:00:00.000Z" },
          head_commit: { timestamp: "2026-09-03T11:00:00.000Z" },
        }),
      });
      await processForgejoWebhookDelivery(
        database.db,
        {
          connectionId: fixture.forgejoConnection.id,
          deliveryId: "historical-merge-push",
        },
        "historical-push",
        async () => ({
          revision: resetRevision,
          sourceTimestamp: "2026-09-03T10:00:00.000Z",
        }),
        encryptionKey,
      );
      const job = {
        connectionId: fixture.forgejoConnection.id,
        deliveryId: "historical-merge",
      };
      await database.db.insert(gitForgeWebhookDeliveries).values({
        ...job,
        event: "pull_request",
        checksum: "b".repeat(64),
        rawBody: pullRequestPayload({
          action: "closed",
          id: 91,
          number: 12,
          headBranch: review!.headBranch,
          headRevision: fixture.headRevision,
          baseRevision: mergeRevision,
          merged: true,
          mergeRevision,
        }),
      });
      const reader = vi.fn<RepositorySnapshotReader>(async () => ({
        revision: mergeRevision,
        files: [{ path: fixture.path, content: fixture.content }],
      }));
      const result = await processForgejoWebhookDelivery(
        database.db,
        job,
        "historical-merge",
        vi.fn(),
        encryptionKey,
        reader,
      ).catch((error: unknown) => error);
      expect(
        await database.db.select().from(repositoryConnections),
      ).toMatchObject([{ currentRevision: resetRevision, status: "current" }]);
      expect(result).toMatchObject({ message: "repository_source_changed" });
      expect(reader).not.toHaveBeenCalled();
      expect(await database.db.select().from(contextReviews)).toMatchObject([
        { state: "stale", mergedRevision: null },
      ]);
      expect(await database.db.select().from(contextDrafts)).toMatchObject([
        { status: "reviewing", publishedRevision: null },
      ]);
      expect(
        await database.db
          .select()
          .from(jobOutbox)
          .where(eq(jobOutbox.queue, "context-reindex")),
      ).toMatchObject([
        { payload: expect.objectContaining({ revision: resetRevision }) },
      ]);
      await database.db.insert(gitForgeWebhookDeliveries).values({
        connectionId: fixture.forgejoConnection.id,
        deliveryId: "current-merge-push",
        event: "push",
        checksum: "c".repeat(64),
        rawBody: JSON.stringify({
          ref: "refs/heads/main",
          before: resetRevision,
          after: mergeRevision,
          repository: { id: 84, updated_at: "2026-09-03T12:00:00.000Z" },
          head_commit: { timestamp: "2026-09-03T12:00:00.000Z" },
        }),
      });
      await processForgejoWebhookDelivery(
        database.db,
        {
          connectionId: fixture.forgejoConnection.id,
          deliveryId: "current-merge-push",
        },
        "current-merge-push",
        async () => ({
          revision: mergeRevision,
          sourceTimestamp: "2026-09-03T12:00:00.000Z",
        }),
        encryptionKey,
        reader,
      );
      expect(reader).toHaveBeenCalledOnce();
      expect(await database.db.select().from(contextReviews)).toMatchObject([
        { state: "merged", mergedRevision: mergeRevision },
      ]);
      expect(await database.db.select().from(contextDrafts)).toMatchObject([
        { status: "published", publishedRevision: mergeRevision },
      ]);
      expect(
        await database.db.select().from(repositoryConnections),
      ).toMatchObject([
        {
          currentRevision: mergeRevision,
          sourceTimestamp: new Date("2026-09-03T12:00:00.000Z"),
        },
      ]);
    },
  );

  test.each([
    { failure: false, reset: "other" },
    { failure: true, reset: "other" },
    { failure: false, reset: "target" },
    { failure: true, reset: "target" },
  ])(
    "a merge snapshot cannot overwrite a source changed during read-back, failure=$failure reset=$reset",
    async ({ failure, reset }) => {
      const fixture = await createReviewPublication(undefined, "story");
      const [review] = await database.db.select().from(contextReviews);
      const mergeRevision = "4".repeat(40);
      const nextRevision =
        reset === "target" ? fixture.baseRevision : "5".repeat(40);
      await database.db
        .update(contextReviews)
        .set({
          externalPullRequestId: 91,
          pullRequestNumber: 12,
          pullRequestUrl: "https://forge.example.test/worker/context/pulls/12",
        })
        .where(eq(contextReviews.id, review!.id));
      await database.db.insert(gitForgeWebhookDeliveries).values({
        connectionId: fixture.forgejoConnection.id,
        deliveryId: "merge-proof",
        event: "push",
        checksum: "a".repeat(64),
        rawBody: JSON.stringify({
          ref: "refs/heads/main",
          before: fixture.baseRevision,
          after: mergeRevision,
          repository: { id: 84, updated_at: "2026-09-03T11:00:00.000Z" },
          head_commit: { timestamp: "2026-09-03T11:00:00.000Z" },
        }),
      });
      await processForgejoWebhookDelivery(
        database.db,
        {
          connectionId: fixture.forgejoConnection.id,
          deliveryId: "merge-proof",
        },
        "merge-proof",
        async () => ({
          revision: mergeRevision,
          sourceTimestamp: "2026-09-03T11:00:00.000Z",
        }),
        encryptionKey,
      );
      const job = {
        connectionId: fixture.forgejoConnection.id,
        deliveryId: "merge-readback",
      };
      await database.db.insert(gitForgeWebhookDeliveries).values({
        ...job,
        event: "pull_request",
        checksum: "b".repeat(64),
        rawBody: pullRequestPayload({
          action: "closed",
          id: 91,
          number: 12,
          headBranch: review!.headBranch,
          headRevision: fixture.headRevision,
          baseRevision: mergeRevision,
          merged: true,
          mergeRevision,
        }),
      });
      const processing = processForgejoWebhookDelivery(
        database.db,
        job,
        "merge-readback",
        vi.fn(),
        encryptionKey,
        async () => {
          await database.db.insert(gitForgeWebhookDeliveries).values({
            connectionId: fixture.forgejoConnection.id,
            deliveryId: "newer-push",
            event: "push",
            checksum: "c".repeat(64),
            rawBody: JSON.stringify({
              ref: "refs/heads/main",
              before: mergeRevision,
              after: nextRevision,
              repository: { id: 84, updated_at: "2026-09-03T10:00:00.000Z" },
              head_commit: { timestamp: "2026-09-03T10:00:00.000Z" },
            }),
          });
          await processForgejoWebhookDelivery(
            database.db,
            {
              connectionId: fixture.forgejoConnection.id,
              deliveryId: "newer-push",
            },
            "newer-push",
            async () => ({
              revision: nextRevision,
              sourceTimestamp: "2026-09-03T10:00:00.000Z",
            }),
            encryptionKey,
          );
          if (failure) throw new Error("old snapshot failed");
          return {
            revision: mergeRevision,
            files: [{ path: fixture.path, content: fixture.content }],
          };
        },
      );
      if (failure)
        await expect(processing).rejects.toThrow("old snapshot failed");
      else await processing;
      expect(
        await database.db.select().from(repositoryConnections),
      ).toMatchObject([
        { currentRevision: nextRevision, status: "current", errorCode: null },
      ]);
      expect(await database.db.select().from(contextReviews)).toMatchObject([
        { state: "stale", errorCode: "target_changed" },
      ]);
      expect(await database.db.select().from(contextDrafts)).toMatchObject([
        { status: "reviewing", publishedRevision: null },
      ]);
      if (failure) {
        const failedReader = vi.fn<RepositorySnapshotReader>(async () => {
          throw new Error("retry snapshot failed");
        });
        await expect(
          processForgejoWebhookDelivery(
            database.db,
            job,
            "readback-retry-2",
            vi.fn(),
            encryptionKey,
            failedReader,
          ),
        ).rejects.toThrow();
        expect(await database.db.select().from(contextReviews)).toMatchObject([
          { state: "stale", errorCode: null },
        ]);
        await processForgejoWebhookDelivery(
          database.db,
          job,
          "readback-retry-3",
          vi.fn(),
          encryptionKey,
          failedReader,
        );
        expect(await database.db.select().from(contextReviews)).toMatchObject([
          { state: "stale", errorCode: null },
        ]);
        expect(
          await database.db.select().from(repositoryConnections),
        ).toMatchObject([
          { currentRevision: nextRevision, status: "current", errorCode: null },
        ]);
        expect(
          await database.db
            .select()
            .from(gitForgeWebhookDeliveries)
            .where(eq(gitForgeWebhookDeliveries.deliveryId, job.deliveryId)),
        ).toMatchObject([{ status: "failed", attempts: 3 }]);
        expect(failedReader).not.toHaveBeenCalled();
        await database.db.insert(gitForgeWebhookDeliveries).values({
          connectionId: fixture.forgejoConnection.id,
          deliveryId: "restored-merge-push",
          event: "push",
          checksum: "d".repeat(64),
          rawBody: JSON.stringify({
            ref: "refs/heads/main",
            before: nextRevision,
            after: mergeRevision,
            repository: { id: 84, updated_at: "2026-09-03T12:00:00.000Z" },
            head_commit: { timestamp: "2026-09-03T12:00:00.000Z" },
          }),
        });
        await processForgejoWebhookDelivery(
          database.db,
          {
            connectionId: fixture.forgejoConnection.id,
            deliveryId: "restored-merge-push",
          },
          "restored-merge-push",
          async () => ({
            revision: mergeRevision,
            sourceTimestamp: "2026-09-03T12:00:00.000Z",
          }),
          encryptionKey,
        );
        const futureJob = {
          connectionId: fixture.forgejoConnection.id,
          deliveryId: "current-merge-review",
        };
        await database.db.insert(gitForgeWebhookDeliveries).values({
          ...futureJob,
          event: "pull_request",
          checksum: "e".repeat(64),
          rawBody: pullRequestPayload({
            action: "closed",
            id: 91,
            number: 12,
            headBranch: review!.headBranch,
            headRevision: fixture.headRevision,
            baseRevision: mergeRevision,
            merged: true,
            mergeRevision,
          }),
        });
        await processForgejoWebhookDelivery(
          database.db,
          futureJob,
          "current-merge-review",
          vi.fn(),
          encryptionKey,
          async () => ({
            revision: mergeRevision,
            files: [{ path: fixture.path, content: fixture.content }],
          }),
        );
        expect(await database.db.select().from(contextReviews)).toMatchObject([
          { state: "merged", errorCode: null },
        ]);
        expect(await database.db.select().from(contextDrafts)).toMatchObject([
          { status: "published", publishedRevision: mergeRevision },
        ]);
      }
    },
  );

  test("a target push durably redispatches an earlier pending merge webhook", async () => {
    const fixture = await createReviewPublication();
    const [review] = await database.db.select().from(contextReviews);
    await database.db
      .update(contextReviews)
      .set({
        externalPullRequestId: 91,
        pullRequestNumber: 12,
        pullRequestUrl: "https://forge.example.test/worker/context/pulls/12",
      })
      .where(eq(contextReviews.id, review!.id));
    const mergeRevision = "4".repeat(40);
    const deliveryId = "merge-before-push";
    await database.db.insert(gitForgeWebhookDeliveries).values({
      connectionId: fixture.forgejoConnection.id,
      deliveryId,
      event: "pull_request",
      rawBody: pullRequestPayload({
        action: "closed",
        id: 91,
        number: 12,
        headBranch: review!.headBranch,
        headRevision: fixture.headRevision,
        baseRevision: mergeRevision,
        merged: true,
        mergeRevision,
      }),
      checksum: "2".repeat(64),
    });
    const [webhookOutbox] = await database.db
      .insert(jobOutbox)
      .values({
        queue: "git-forge-webhook",
        payload: { connectionId: fixture.forgejoConnection.id, deliveryId },
        dispatchedAt: new Date(),
      })
      .returning();
    await processForgejoWebhookDelivery(
      database.db,
      { connectionId: fixture.forgejoConnection.id, deliveryId },
      "merge-before-push",
      vi.fn(),
      encryptionKey,
      vi.fn(),
    );

    const pushDeliveryId = "durable-merge-push";
    await database.db.insert(gitForgeWebhookDeliveries).values({
      connectionId: fixture.forgejoConnection.id,
      deliveryId: pushDeliveryId,
      event: "push",
      rawBody: JSON.stringify({
        ref: "refs/heads/main",
        before: fixture.baseRevision,
        after: mergeRevision,
        repository: { id: 84, updated_at: "2026-09-03T11:00:00.000Z" },
        head_commit: { timestamp: "2026-09-03T11:00:00.000Z" },
      }),
      checksum: "3".repeat(64),
    });
    const resolver = vi.fn<RepositoryResolver>(async () => ({
      revision: mergeRevision,
      sourceTimestamp: "2026-09-03T11:00:00.000Z",
    }));
    await processForgejoWebhookDelivery(
      database.db,
      {
        connectionId: fixture.forgejoConnection.id,
        deliveryId: pushDeliveryId,
      },
      "durable-merge-push",
      resolver,
      encryptionKey,
    );

    expect(
      await database.db
        .select()
        .from(jobOutbox)
        .where(eq(jobOutbox.id, webhookOutbox!.id)),
    ).toMatchObject([{ dispatchedAt: null }]);
    const reader = vi.fn<RepositorySnapshotReader>(async () => ({
      revision: mergeRevision,
      files: [{ path: fixture.path, content: fixture.content }],
    }));
    await processForgejoWebhookDelivery(
      database.db,
      { connectionId: fixture.forgejoConnection.id, deliveryId },
      "redispatched-merge",
      vi.fn(),
      encryptionKey,
      reader,
    );
    expect(await database.db.select().from(contextReviews)).toMatchObject([
      { state: "merged", mergedRevision: mergeRevision },
    ]);
  });

  test("a merge whose target push did not start at the reviewed revision stays stale", async () => {
    const fixture = await createReviewPublication();
    const [review] = await database.db.select().from(contextReviews);
    await database.db
      .update(contextReviews)
      .set({
        externalPullRequestId: 91,
        pullRequestNumber: 12,
        pullRequestUrl: "https://forge.example.test/worker/context/pulls/12",
      })
      .where(eq(contextReviews.id, review!.id));
    const mergeRevision = "4".repeat(40);
    const deliveryId = "stale-merge-review";
    await database.db.insert(gitForgeWebhookDeliveries).values({
      connectionId: fixture.forgejoConnection.id,
      deliveryId,
      event: "pull_request",
      rawBody: pullRequestPayload({
        action: "closed",
        id: 91,
        number: 12,
        headBranch: review!.headBranch,
        headRevision: fixture.headRevision,
        baseRevision: mergeRevision,
        merged: true,
        mergeRevision,
      }),
      checksum: "d".repeat(64),
    });
    const reader = vi.fn<RepositorySnapshotReader>();
    await processForgejoWebhookDelivery(
      database.db,
      { connectionId: fixture.forgejoConnection.id, deliveryId },
      "stale-merge",
      vi.fn(),
      encryptionKey,
      reader,
    );

    const pushDeliveryId = "stale-merge-push";
    await database.db.insert(gitForgeWebhookDeliveries).values({
      connectionId: fixture.forgejoConnection.id,
      deliveryId: pushDeliveryId,
      event: "push",
      rawBody: JSON.stringify({
        ref: "refs/heads/main",
        before: "3".repeat(40),
        after: mergeRevision,
        repository: { id: 84, updated_at: "2026-09-03T11:00:00.000Z" },
        head_commit: { timestamp: "2026-09-03T11:00:00.000Z" },
      }),
      checksum: "e".repeat(64),
    });
    const resolver = vi.fn<RepositoryResolver>(async () => ({
      revision: mergeRevision,
      sourceTimestamp: "2026-09-03T11:00:00.000Z",
    }));
    await processForgejoWebhookDelivery(
      database.db,
      {
        connectionId: fixture.forgejoConnection.id,
        deliveryId: pushDeliveryId,
      },
      "stale-merge-push",
      resolver,
      encryptionKey,
      reader,
    );

    expect(reader).not.toHaveBeenCalled();
    expect(await database.db.select().from(contextReviews)).toMatchObject([
      { state: "stale", mergedRevision: null },
    ]);
    expect(await database.db.select().from(contextDrafts)).toMatchObject([
      { status: "reviewing", publishedRevision: null },
    ]);
    expect(
      await database.db
        .select()
        .from(gitForgeWebhookDeliveries)
        .where(eq(gitForgeWebhookDeliveries.deliveryId, deliveryId)),
    ).toMatchObject([{ status: "processed" }]);
    expect(
      await database.db
        .select()
        .from(jobOutbox)
        .where(eq(jobOutbox.queue, "context-reindex")),
    ).toMatchObject([
      {
        payload: {
          connectionId: fixture.repository.id,
          revision: mergeRevision,
        },
      },
    ]);
  });

  test("an exhausted merge read-back records an unavailable review and terminal delivery without leaking the remote error", async () => {
    const fixture = await createReviewPublication();
    const [review] = await database.db.select().from(contextReviews);
    await database.db
      .update(contextReviews)
      .set({
        externalPullRequestId: 91,
        pullRequestNumber: 12,
        pullRequestUrl: "https://forge.example.test/worker/context/pulls/12",
      })
      .where(eq(contextReviews.id, review!.id));
    const mergeRevision = "4".repeat(40);
    await database.db.insert(gitForgeWebhookDeliveries).values({
      connectionId: fixture.forgejoConnection.id,
      deliveryId: "readback-proof",
      event: "push",
      rawBody: JSON.stringify({
        ref: "refs/heads/main",
        before: fixture.baseRevision,
        after: mergeRevision,
        repository: { id: 84, updated_at: "2026-09-03T11:00:00.000Z" },
        head_commit: { timestamp: "2026-09-03T11:00:00.000Z" },
      }),
      checksum: "f".repeat(64),
    });
    await processForgejoWebhookDelivery(
      database.db,
      {
        connectionId: fixture.forgejoConnection.id,
        deliveryId: "readback-proof",
      },
      "readback-proof",
      async () => ({
        revision: mergeRevision,
        sourceTimestamp: "2026-09-03T11:00:00.000Z",
      }),
      encryptionKey,
    );
    const deliveryId = "readback-failure";
    await database.db.insert(gitForgeWebhookDeliveries).values({
      connectionId: fixture.forgejoConnection.id,
      deliveryId,
      event: "pull_request",
      rawBody: pullRequestPayload({
        action: "closed",
        id: 91,
        number: 12,
        headBranch: review!.headBranch,
        headRevision: fixture.headRevision,
        baseRevision: mergeRevision,
        merged: true,
        mergeRevision,
      }),
      checksum: "1".repeat(64),
    });
    const reader = vi.fn<RepositorySnapshotReader>(async () => {
      throw new Error(`remote leaked ${fixture.token}`);
    });
    const job = { connectionId: fixture.forgejoConnection.id, deliveryId };

    await expect(
      processForgejoWebhookDelivery(
        database.db,
        job,
        "readback-1",
        vi.fn(),
        encryptionKey,
        reader,
      ),
    ).rejects.toThrow();
    await expect(
      processForgejoWebhookDelivery(
        database.db,
        job,
        "readback-2",
        vi.fn(),
        encryptionKey,
        reader,
      ),
    ).rejects.toThrow();
    await expect(
      processForgejoWebhookDelivery(
        database.db,
        job,
        "readback-3",
        vi.fn(),
        encryptionKey,
        reader,
      ),
    ).resolves.toBeUndefined();

    expect(reader).toHaveBeenCalledTimes(3);
    expect(await database.db.select().from(contextReviews)).toMatchObject([
      {
        state: "unavailable",
        sourceUpdatedAt: new Date("2026-09-03T11:00:00.000Z"),
        errorCode: "git_forge_unavailable",
        errorMessage: "Git forge review is temporarily unavailable",
      },
    ]);
    expect(
      await database.db
        .select()
        .from(gitForgeWebhookDeliveries)
        .where(eq(gitForgeWebhookDeliveries.deliveryId, deliveryId)),
    ).toMatchObject([
      {
        status: "failed",
        attempts: 3,
        errorCode: "git_forge_unavailable",
        processedAt: expect.any(Date),
      },
    ]);
    expect(
      JSON.stringify({
        events: await database.db.select().from(sessionEvents),
        reviews: await database.db.select().from(contextReviews),
      }),
    ).not.toContain(fixture.token);
  });
});
