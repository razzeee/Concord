import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "vitest";
import { and, eq, sql } from "drizzle-orm";
import {
  commandLimits,
  commandRequestSchema,
  commandResultSchema,
} from "@concord/contracts";
import { execFile, execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { createServer } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { createCommandArtifactStore } from "./artifact-store.js";
import {
  analysisSessionAttempts,
  analysisSessionEvents,
  analysisSessionSources,
  analysisSessions,
  auditEvents,
  commandAccessPolicies,
  commandExecutions,
  commandPolicyDecisions,
  commandRequests,
  commandReviews,
  createDatabase,
  jobOutbox,
  migrateDatabase,
  privateCommandResponses,
  users,
  workspaceMemberships,
  workspaces,
} from "@concord/database";
import {
  approvePendingWorkbenchCommands,
  cancelPendingCommands,
  expireCommandReview,
  listThreadCommandGrants,
  recordCommandRequest,
  reviewCommand,
  revokeThreadCommandGrant,
} from "./index.js";
import {
  applicationIndexRuns,
  interactiveThreads,
  repositoryConnections,
  workspaceAgentProfiles,
} from "@concord/database";
import { commandBodyDigest } from "./protocol.js";
import {
  consumePrivateResponse,
  finishCommandExecution,
  prepareCommandExecution,
  verifyExecutionAuthority,
} from "./execution.js";
import { readCommandReceipts } from "./receipts.js";

const databaseUrl = process.env.TEST_DATABASE_URL;
const integration = databaseUrl ? describe : describe.skip;
type Interruption = "before" | "after" | "receipt";

async function checkGuestFiles(root: string, markers: string[]) {
  for (const file of await readdir(root, {
    recursive: true,
    withFileTypes: true,
  })) {
    expect(markers.some((marker) => file.name.includes(marker))).toBe(false);
    if (!file.isFile()) continue;
    const bytes = await readFile(join(file.parentPath, file.name));
    expect(markers.some((marker) => bytes.includes(marker))).toBe(false);
  }
}

integration("durable command approval", () => {
  const database = createDatabase(
    databaseUrl ?? "postgres://unused:unused@127.0.0.1:1/unused",
  );
  let workspaceId: string;
  let requesterId: string;
  let reviewerId: string;
  let sessionId: string;
  let attemptId: string;
  beforeAll(() => migrateDatabase(databaseUrl!));
  afterAll(() => database.pool.end());
  beforeEach(async () => {
    await database.db.execute(
      sql`truncate users, workspaces, job_outbox, audit_events restart identity cascade`,
    );
    const [requester, reviewer] = await database.db
      .insert(users)
      .values([
        {
          email: "requester@example.com",
          name: "Requester",
          passwordHash: "unused",
        },
        {
          email: "reviewer@example.com",
          name: "Reviewer",
          passwordHash: "unused",
        },
      ])
      .returning();
    requesterId = requester!.id;
    reviewerId = reviewer!.id;
    const [workspace] = await database.db
      .insert(workspaces)
      .values({ name: "Commands", slug: "commands" })
      .returning();
    workspaceId = workspace!.id;
    await database.db.insert(workspaceMemberships).values([
      { workspaceId, userId: requesterId, roles: ["admin"] },
      { workspaceId, userId: reviewerId, roles: ["designer", "engineer"] },
    ]);
    await startSession();
  });

  async function startSession() {
    const [session] = await database.db
      .insert(analysisSessions)
      .values({
        workspaceId,
        requestedByUserId: requesterId,
        operationId: crypto.randomUUID(),
        origin: { kind: "task", taskId: "issue-14" },
        instruction: "Analyze",
        capabilities: ["core"],
        status: "running",
        attemptCount: 1,
        executionProvenance: {
          agent: "concord-analysis-agent",
          adapter: "deterministic-fake",
          model: "deterministic-v1",
          provider: "concord",
        },
      })
      .returning();
    sessionId = session!.id;
    const [attempt] = await database.db
      .insert(analysisSessionAttempts)
      .values({
        workspaceId,
        analysisSessionId: sessionId,
        attemptNumber: 1,
        operationId: crypto.randomUUID(),
        status: "running",
      })
      .returning();
    attemptId = attempt!.id;
    await database.db.insert(analysisSessionSources).values(
      ["context", "code"].map((kind) => ({
        workspaceId,
        analysisSessionId: sessionId,
        kind: kind as "context" | "code",
        availability: "unavailable" as const,
        unavailableReason: "not configured",
      })),
    );
  }

  function request(
    executable = "node",
    args = ["-e", "console.log('reviewed')"],
  ) {
    return commandRequestSchema.parse({
      version: "command-request-v1",
      workspaceId,
      analysisSessionId: sessionId,
      attemptId,
      commandRequestId: crypto.randomUUID(),
      generation: 1,
      command: { executable, arguments: args, workingDirectory: "." },
      sources: ["context", "code"].map((kind) => ({
        kind,
        availability: "unavailable",
        connectionId: null,
        sourceGeneration: null,
        snapshotId: null,
        revision: null,
      })),
      network: "none",
      secrets: [],
      limits: commandLimits,
      resultContractVersion: "command-result-v1",
    });
  }

  async function pinGuestSource(root: string) {
    const cwd = join(root, "preview");
    await mkdir(cwd);
    const git = (...args: string[]) =>
      execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
    git("init", "-q", "--template=");
    await writeFile(join(cwd, "pin"), "approved");
    git("add", "pin");
    git(
      "-c",
      "user.name=Concord",
      "-c",
      "user.email=test@example.test",
      "commit",
      "-qm",
      "Pin",
      "--no-gpg-sign",
    );
    return pinApplication(git("rev-parse", "HEAD"));
  }

  test.runIf(process.env.TEST_GUEST_ACCEPTANCE)(
    "a signed guest command times out and replays its terminal receipt",
    async () => {
      const root = await mkdtemp(join(tmpdir(), "timeout-guest-"));
      try {
        const pin = await pinGuestSource(root);
        const input = request("node", ["-e", "setInterval(()=>{},1000)"]);
        input.sources[1] = pin;
        const command = await recordCommandRequest(
          database.db,
          input,
          "timeout",
        );
        const review = await reviewCommand(database.db, {
          workspaceId,
          analysisSessionId: sessionId,
          commandId: command.id,
          reviewerUserId: reviewerId,
          requestId: randomUUID(),
          outcome: "approved",
          expectedDigest: command.digest,
        });
        const result = await dispatchSignedGuest(
          root,
          command.id,
          review,
          380000,
        );
        expect(result).toMatchObject({
          state: "timed_out",
          reason: "wall_time_limit",
          cleanup: "completed",
          sourceCleanup: "completed",
        });
        expect(
          Date.parse(result.completedAt) - Date.parse(result.startedAt),
        ).toBeGreaterThanOrEqual(commandLimits.wallTimeMs - 100);
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    },
    390000,
  );

  async function runGuestGrant(
    root: string,
    access:
      | { destination: string }
      | {
          secretName: string;
          hash: string;
          exitCode: number;
          privateValue?: string;
          race?: { competingValue: string; interrupt: Interruption };
        },
    cancel?: Promise<void>,
  ) {
    const secret = "secretName" in access;
    await database.db.insert(commandAccessPolicies).values({
      workspaceId,
      destinations: secret ? [] : [access.destination],
      secretNames: secret && !access.privateValue ? [access.secretName] : [],
    });
    const code = readFileSync(
      new URL("../../../tests/guest/grant.mjs", import.meta.url),
      "utf8",
    );
    const pin = await pinGuestSource(root);
    const input = request("node", [
      "--input-type=module",
      "-e",
      code,
      ...(secret ? [access.hash, String(access.exitCode)] : []),
      ...(secret && access.race
        ? [
            createHash("sha256")
              .update(access.race.competingValue)
              .digest("hex"),
          ]
        : []),
    ]);
    input.sources[1] = pin;
    const command = await recordCommandRequest(database.db, input, "grant");
    if (secret && access.privateValue) {
      const threadId = await createGuestThread(pin);
      await database.db
        .update(commandRequests)
        .set({
          privateRequest: {
            threadId,
            requester: "Requester",
            purpose: "Verify package",
            expectedDigest: command.digest,
          },
        })
        .where(eq(commandRequests.id, command.id));
      const answer = (reviewerUserId: string, value: string) =>
        reviewCommand(database.db, {
          workspaceId,
          analysisSessionId: sessionId,
          commandId: command.id,
          reviewerUserId,
          requestId: randomUUID(),
          outcome: "approved",
          expectedDigest: command.digest,
          privateDecision: {
            threadId,
            action: "answer",
            value,
            encryptionKey: Buffer.alloc(32, 9).toString("base64"),
          },
        });
      if (!access.race)
        return dispatchSignedGuest(
          root,
          command.id,
          await answer(reviewerId, access.privateValue),
          75000,
        );
      const [other] = await database.db
        .insert(users)
        .values({
          email: "second@example.com",
          name: "Second reviewer",
          passwordHash: "unused",
        })
        .returning();
      await database.db
        .insert(workspaceMemberships)
        .values({ workspaceId, userId: other!.id, roles: ["engineer"] });
      const answers = await Promise.allSettled([
        answer(reviewerId, access.privateValue),
        answer(other!.id, access.race.competingValue),
      ]);
      expect(answers.filter((a) => a.status === "rejected")).toMatchObject([
        { reason: { code: "command_already_reviewed" } },
      ]);
      const winner = answers.find((a) => a.status === "fulfilled")!.value;
      const result = await dispatchSignedGuest(
        root,
        command.id,
        winner,
        75000,
        undefined,
        access.race.interrupt,
      );
      if (access.race.interrupt === "receipt")
        expect(result.exitCode).toBe(
          winner.reviewerUserId === reviewerId ? 0 : 17,
        );
      return result;
    }
    await database.db
      .update(commandRequests)
      .set(
        secret
          ? { requestedSecretName: access.secretName }
          : { requestedDestination: access.destination },
      )
      .where(eq(commandRequests.id, command.id));
    const review = {
      workspaceId,
      analysisSessionId: sessionId,
      commandId: command.id,
      reviewerUserId: reviewerId,
      requestId: randomUUID(),
      outcome: "approved" as const,
      expectedDigest: command.digest,
      ...(secret
        ? { expectedSecretName: access.secretName }
        : { expectedDestination: access.destination }),
    };
    await expect(
      reviewCommand(database.db, { ...review, reviewerUserId: requesterId }),
    ).rejects.toMatchObject({ code: "command_self_review" });
    const approved = await reviewCommand(database.db, review);
    return dispatchSignedGuest(root, command.id, approved, 75000, cancel);
  }

  async function dispatchSignedGuest(
    root: string,
    commandId: string,
    approved: Awaited<ReturnType<typeof reviewCommand>>,
    timeout: number,
    cancel?: Promise<void>,
    interrupt?: Interruption,
  ) {
    const job = {
      workspaceId,
      analysisSessionId: sessionId,
      attemptId,
      commandId,
      policyDecisionId: approved.policyDecisionId,
      operationId: approved.consumingOperationId!,
    };
    const body = await prepareCommandExecution(database.db, job);
    if (body?.version !== "command-execution-v1")
      throw Error("command was not dispatched");
    expect(body.reviewId).toBe(approved.id);
    const changed = structuredClone(body);
    changed.command.command.arguments = ["-e", "process.exit(0)"];
    expect(
      await verifyExecutionAuthority(
        database.db,
        job.policyDecisionId,
        job.operationId,
        commandBodyDigest(JSON.stringify(changed)),
      ),
    ).toBeNull();
    const env = {
      ...process.env,
      CONCORD_ARTIFACT_DIR: root,
      ...(body.destinationGrant
        ? { NODE_EXTRA_CA_CERTS: join(root, "cert") }
        : {}),
    };
    const signed = join(import.meta.dirname, "../../../tests/guest/signed.mjs");
    if (interrupt) {
      const first = promisify(execFile)(process.execPath, [signed, interrupt], {
        env,
        timeout,
      });
      first.child.stdin!.end(JSON.stringify(body) + "\n");
      await first.then(
        () => {
          throw Error("Runner did not stop");
        },
        async (error) => {
          expect(error.code, error.stderr).toBe(75);
          await writeFile(join(root, "first.log"), error.stdout + error.stderr);
        },
      );
    }
    const pending = promisify(execFile)(
      process.execPath,
      [signed, ...(cancel ? ["cancel"] : interrupt ? ["retry"] : [])],
      { env, timeout },
    );
    const stdin = pending.child.stdin!;
    stdin.write(JSON.stringify(body) + "\n");
    if (cancel) void cancel.then(() => stdin.end("cancel\n"));
    else stdin.end();
    const { stdout, stderr } = await pending;
    if (interrupt) await writeFile(join(root, "retry.log"), stdout + stderr);
    const result = commandResultSchema.parse(JSON.parse(stdout));
    expect(result).toMatchObject({
      cleanup: "completed",
      runtime: { kind: "qemu-kvm" },
    });
    expect(
      await finishCommandExecution(
        database.db,
        job,
        result,
        createCommandArtifactStore(env),
      ),
    ).toBe(true);
    if (interrupt) {
      const claim = await consumePrivateResponse(
        database.db,
        job.policyDecisionId,
        job.operationId,
        commandBodyDigest(JSON.stringify(body)),
        Buffer.alloc(32, 9).toString("base64"),
      );
      expect(claim === null).toBe(true);
      expect(
        await database.db.select().from(privateCommandResponses),
      ).toHaveLength(0);
    }
    return result;
  }

  test
    .runIf(process.env.TEST_GUEST_INTEGRATIONS)
    .each(["before", "after", "receipt"] as const)(
    "a signed guest command receives one sealed file at most across a private delivery interruption: %s",
    async (interrupt) => {
      const root = await mkdtemp(join(tmpdir(), "private-guest-"));
      try {
        const privateValue = randomUUID(),
          competingValue = randomUUID();
        const result = await runGuestGrant(root, {
          secretName: "PRIVATE",
          privateValue,
          race: { competingValue, interrupt },
          hash: createHash("sha256").update(privateValue).digest("hex"),
          exitCode: 0,
        });
        expect(result).toMatchObject({
          outputWithheld: "secret",
          diff: null,
          stdout: { artifact: null },
          stderr: { artifact: null },
          ...(interrupt === "receipt"
            ? { state: "completed" }
            : { state: "failed", exitCode: null }),
        });
        const audit = await database.db.select().from(auditEvents);
        expect(
          audit.filter(
            (event) => event.action === "command.private_response_consumed",
          ),
        ).toHaveLength(interrupt === "before" ? 0 : 1);
        const retained = JSON.stringify({
          result,
          audit,
          receipts: await readCommandReceipts(
            database.db,
            workspaceId,
            sessionId,
          ),
          events: await database.db.select().from(analysisSessionEvents),
          jobs: await database.db.select().from(jobOutbox),
          executions: await database.db.select().from(commandExecutions),
          requests: await database.db.select().from(commandRequests),
          reviews: await database.db.select().from(commandReviews),
        });
        const markers = [privateValue, competingValue].flatMap((value) => [
          value,
          Buffer.from(value).toString("base64"),
        ]);
        expect(markers.some((marker) => retained.includes(marker))).toBe(false);
        await checkGuestFiles(root, markers);
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    },
    90000,
  );

  test.runIf(process.env.TEST_GUEST_INTEGRATIONS).each([
    [0, "configured"],
    [17, "configured"],
    [0, "private"],
  ] as const)(
    "a signed guest command receives one sealed file and withholds output on exit %i for %s input",
    async (exitCode, kind) => {
      const root = await mkdtemp(join(tmpdir(), "secret-guest-"));
      try {
        const secret = randomUUID();
        const secretName = "PACKAGE_READ_TOKEN";
        if (kind === "configured") {
          await mkdir(join(root, workspaceId));
          await writeFile(join(root, workspaceId, secretName), secret);
        }
        const result = await runGuestGrant(root, {
          secretName,
          ...(kind === "private" ? { privateValue: secret } : {}),
          exitCode,
          hash: createHash("sha256").update(secret).digest("hex"),
        });
        expect(result).toMatchObject({
          exitCode,
          outputWithheld: "secret",
          stdout: { artifact: null },
          stderr: { artifact: null },
          diff: null,
          changedFiles: { complete: false, files: [] },
        });
        const audit = await database.db
          .select()
          .from(auditEvents)
          .where(eq(auditEvents.workspaceId, workspaceId));
        const receipts = await readCommandReceipts(
          database.db,
          workspaceId,
          sessionId,
        );
        expect(JSON.stringify({ result, audit, receipts })).not.toContain(
          secret,
        );
        if (kind === "private") {
          await checkGuestFiles(root, [
            secret,
            Buffer.from(secret).toString("base64"),
          ]);
          const events = await database.db.select().from(analysisSessionEvents);
          const jobs = await database.db.select().from(jobOutbox);
          expect(JSON.stringify({ events, jobs })).not.toContain(secret);
          expect(receipts[0]!.requestedByUserId).toBe(requesterId);
          expect(receipts[0]!.review?.reviewerUserId).toBe(reviewerId);
          expect(
            audit.filter(
              (event) => event.action === "command.private_response_consumed",
            ),
          ).toMatchObject([
            {
              actorId: requesterId,
              metadata: {
                reviewId: receipts[0]!.review!.id,
                operationId: result.executionOperationId,
              },
            },
          ]);
        }
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    },
    90000,
  );

  test.runIf(process.env.TEST_GUEST_INTEGRATIONS).each(["complete", "cancel"])(
    "a signed guest command consumes one HTTPS grant on %s",
    async (mode) => {
      const root = await mkdtemp(join(tmpdir(), "destination-guest-"));
      const requests: string[] = [];
      const server = createServer();
      try {
        execFileSync(
          "openssl",
          [
            "req",
            "-x509",
            "-newkey",
            "rsa:2048",
            "-nodes",
            "-days",
            "1",
            "-subj",
            "/CN=localhost",
            "-addext",
            "subjectAltName=IP:127.0.0.1",
            "-keyout",
            "key",
            "-out",
            "cert",
          ],
          { cwd: root, stdio: "ignore" },
        );
        server.setSecureContext({
          key: readFileSync(join(root, "key")),
          cert: readFileSync(join(root, "cert")),
        });
        let closedPromptly: Promise<boolean> | undefined;
        server.on("request", (req, res) => {
          requests.push(req.url!);
          if (mode === "complete") res.end("approved");
          else
            closedPromptly = once(res, "close", {
              signal: AbortSignal.timeout(3000),
            }).then(
              () => true,
              () => false,
            );
        });
        server.listen(0, "127.0.0.1");
        await once(server, "listening");
        const address = server.address();
        if (!address || typeof address === "string")
          throw Error("missing listener");
        const cancel =
          mode === "cancel"
            ? once(server, "request").then(() => undefined)
            : undefined;
        const result = await runGuestGrant(
          root,
          { destination: `https://127.0.0.1:${address.port}` },
          cancel,
        );
        expect(requests).toEqual(["/allowed"]);
        if (cancel) {
          expect(await closedPromptly).toBe(true);
          expect(result.state).toBe("cancelled");
        } else expect(result.exitCode, result.stderr.head).toBe(0);
      } finally {
        server.closeAllConnections();
        server.close();
        await rm(root, { recursive: true, force: true });
      }
    },
    90000,
  );

  test("policy and waiting state persist atomically before any execution authority exists", async () => {
    const input = request();
    await recordCommandRequest(database.db, input, "agent-event-1");
    expect(await database.db.select().from(commandRequests)).toMatchObject([
      {
        id: input.commandRequestId,
        status: "waiting_for_approval",
        requestedByUserId: requesterId,
      },
    ]);
    const [decision] = await database.db.select().from(commandPolicyDecisions);
    expect(decision).toMatchObject({
      outcome: "approval_required",
      ruleId: "command.local-tool-review",
    });
    expect(decision!.expiresAt!.getTime() - decision!.createdAt.getTime()).toBe(
      900_000,
    );
    expect(await database.db.select().from(commandExecutions)).toEqual([]);
    expect(await database.db.select().from(commandReviews)).toEqual([]);
    expect(await database.db.select().from(jobOutbox)).toMatchObject([
      { queue: "command-review-expire", availableAt: decision!.expiresAt },
    ]);
    expect(await database.db.select().from(analysisSessions)).toMatchObject([
      { status: "waiting_for_approval" },
    ]);
    expect(
      await database.db.select().from(analysisSessionAttempts),
    ).toMatchObject([{ status: "waiting_for_approval" }]);
    expect(
      (await database.db.select().from(auditEvents)).map(
        (event) => event.action,
      ),
    ).toEqual(["command.requested", "command.policy_decided"]);
    await recordCommandRequest(database.db, input, "agent-event-1");
    expect(await database.db.select().from(commandRequests)).toHaveLength(1);
    expect(await database.db.select().from(jobOutbox)).toHaveLength(1);
  });

  test("a review of a different digest leaves the command waiting without execution authority", async () => {
    const command = await recordCommandRequest(
      database.db,
      request(),
      "agent-event-1",
    );
    const input = {
      workspaceId,
      analysisSessionId: sessionId,
      commandId: command.id,
      reviewerUserId: reviewerId,
      requestId: "review",
      outcome: "approved" as const,
    };
    await expect(
      reviewCommand(database.db, { ...input, expectedDigest: "0".repeat(64) }),
    ).rejects.toMatchObject({ code: "command_digest_mismatch" });
    expect(await database.db.select().from(commandReviews)).toEqual([]);
    expect(await database.db.select().from(commandExecutions)).toEqual([]);
    expect(await database.db.select().from(jobOutbox)).toMatchObject([
      { queue: "command-review-expire" },
    ]);
    expect(
      await reviewCommand(database.db, {
        ...input,
        expectedDigest: command.digest,
      }),
    ).toMatchObject({ commandDigest: command.digest });
  });

  async function pinApplication(revision: string) {
    const [repo] = await database.db
      .insert(repositoryConnections)
      .values({
        workspaceId,
        kind: "primary_application",
        url: "https://example.test/app",
        currentRevision: revision,
        status: "current",
      })
      .returning();
    const [run] = await database.db
      .insert(applicationIndexRuns)
      .values({
        workspaceId,
        connectionId: repo!.id,
        revision,
        sourceUrl: "https://example.test/app",
        sourceRef: "main",
        jobId: "frozen",
        status: "completed",
        current: true,
        coverage: {
          totalFileCount: 1,
          indexedFileCount: 1,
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
      })
      .returning();
    const pin = {
      kind: "code" as const,
      availability: "available" as const,
      connectionId: repo!.id,
      snapshotId: run!.id,
      sourceGeneration: 1,
      revision,
    };
    await startSession();
    await database.db
      .update(analysisSessionSources)
      .set({
        availability: "available",
        connectionId: repo!.id,
        applicationIndexRunId: run!.id,
        revision,
        sourceGeneration: 1,
        unavailableReason: null,
      })
      .where(
        and(
          eq(analysisSessionSources.analysisSessionId, sessionId),
          eq(analysisSessionSources.kind, "code"),
        ),
      );
    return pin;
  }

  async function createGuestThread(
    pin: Awaited<ReturnType<typeof pinApplication>>,
  ) {
    const [profile] = await database.db
      .insert(workspaceAgentProfiles)
      .values({
        workspaceId,
        createdByUserId: requesterId,
        scope: "workspace_bot",
        name: "Test",
        provider: "fixture",
        model: "fixture",
      })
      .returning();
    const [thread] = await database.db
      .insert(interactiveThreads)
      .values({
        workspaceId,
        createdByUserId: requesterId,
        agentProfileId: profile!.id,
        title: "Test",
        branch: "test",
        baseRevision: pin.revision,
        applicationConnectionId: pin.connectionId,
        applicationSourceGeneration: 1,
        worktreePath: "unused",
        storagePath: "unused",
      })
      .returning();
    return thread!.id;
  }

  test("a frozen diff requires its displayed digest and grants one launch across database clients", async () => {
    const revision = "b".repeat(40);
    const pin = await pinApplication(revision);
    const thread = { id: await createGuestThread(pin) };
    const reviewDiff = "-base\n+reviewed\n";
    const capture = {
      threadId: thread!.id,
      baseBytes: 1,
      worktreeBytes: 1,
      baseChecksum: commandBodyDigest("a"),
      worktreeChecksum: commandBodyDigest("b"),
      reviewDiffChecksum: commandBodyDigest(reviewDiff),
      reviewDiff,
    };
    const input = request();
    input.sources = [input.sources[0]!, pin];
    await expect(
      recordCommandRequest(
        database.db,
        {
          ...input,
          sources: [input.sources[0]!, { ...pin, sourceGeneration: 2 }],
        },
        "replacement",
        capture,
      ),
    ).rejects.toMatchObject({ code: "command_pins_mismatch" });
    await expect(
      recordCommandRequest(database.db, input, "capture", {
        ...capture,
        reviewDiff: "not shown",
      }),
    ).rejects.toMatchObject({ code: "command_digest_mismatch" });
    const command = await recordCommandRequest(
      database.db,
      input,
      "capture",
      capture,
    );
    const [receipt] = await readCommandReceipts(
      database.db,
      workspaceId,
      sessionId,
    );
    expect(receipt?.capture?.reviewDiff).toBe(reviewDiff);
    const review = {
      workspaceId,
      analysisSessionId: sessionId,
      commandId: command.id,
      reviewerUserId: reviewerId,
      requestId: "review",
      outcome: "approved" as const,
    };
    await expect(reviewCommand(database.db, review)).rejects.toMatchObject({
      code: "command_digest_mismatch",
    });
    const approved = await reviewCommand(database.db, {
      ...review,
      expectedDigest: receipt!.digest,
    });
    const job = {
      workspaceId,
      analysisSessionId: sessionId,
      attemptId,
      commandId: command.id,
      policyDecisionId: approved.policyDecisionId,
      operationId: approved.consumingOperationId!,
    };
    const body = await prepareCommandExecution(database.db, job);
    expect(body).toMatchObject({
      version: "workbench-execution-v1",
      capture: { worktreeChecksum: capture.worktreeChecksum },
      reviewId: approved.id,
    });
    const digest = commandBodyDigest(JSON.stringify(body));
    expect(
      await verifyExecutionAuthority(
        database.db,
        job.policyDecisionId,
        job.operationId,
        digest,
      ),
    ).toBeNull();
    const other = createDatabase(databaseUrl!);
    try {
      const claims = await Promise.all(
        [database.db, other.db].map((db) =>
          verifyExecutionAuthority(
            db,
            job.policyDecisionId,
            job.operationId,
            digest,
            true,
          ),
        ),
      );
      expect(claims.filter(Boolean)).toHaveLength(1);
      expect(await prepareCommandExecution(other.db, job)).toEqual(body);
      expect(
        await verifyExecutionAuthority(
          other.db,
          job.policyDecisionId,
          job.operationId,
          digest,
          true,
        ),
      ).toBeNull();
      const stream = { head: "", tail: "", omittedBytes: 0, artifact: null };
      const at = new Date().toISOString();
      await finishCommandExecution(other.db, job, {
        version: "command-result-v1",
        executionOperationId: job.operationId,
        commandDigest: command.digest,
        verificationDigest: claims.find(Boolean)!.verificationDigest,
        state: "failed",
        reason: "collection_failed",
        exitCode: null,
        signal: null,
        limits: commandLimits,
        runtime: {
          kind: "rootless-podman",
          imageDigest: `sha256:${"a".repeat(64)}`,
        },
        stdout: stream,
        stderr: stream,
        diff: null,
        changedFiles: { complete: false, files: [] },
        cleanup: "completed",
        startedAt: at,
        completedAt: at,
      });
      expect(
        await other.db
          .select()
          .from(analysisSessions)
          .where(eq(analysisSessions.id, sessionId)),
      ).toMatchObject([{ status: "failed", errorCode: "collection_failed" }]);
      expect(
        await other.db
          .select()
          .from(jobOutbox)
          .where(eq(jobOutbox.queue, "analysis-command-resume")),
      ).toEqual([]);
    } finally {
      await other.pool.end();
    }
  });

  async function setupWorkbenchThreadFixture(options: {
    revision: string;
    jobId: string;
    permissionMode: "supervised" | "full_access";
    title: string;
    branch: string;
  }) {
    const [repo] = await database.db
      .insert(repositoryConnections)
      .values({
        workspaceId,
        kind: "primary_application",
        url: "http://forgejo.test/org/app.git",
        ref: "main",
        status: "current",
      })
      .returning();
    const [run] = await database.db
      .insert(applicationIndexRuns)
      .values({
        workspaceId,
        connectionId: repo!.id,
        revision: options.revision,
        sourceUrl: "https://example.test/app",
        sourceRef: "main",
        jobId: options.jobId,
      })
      .returning();
    const pin = {
      kind: "code" as const,
      availability: "available" as const,
      connectionId: repo!.id,
      sourceGeneration: 1,
      snapshotId: run!.id,
      revision: options.revision,
    };
    const [profile] = await database.db
      .insert(workspaceAgentProfiles)
      .values({
        workspaceId,
        createdByUserId: requesterId,
        scope: "workspace_bot",
        name: options.jobId,
        provider: "fixture",
        model: "fixture",
      })
      .returning();
    const [thread] = await database.db
      .insert(interactiveThreads)
      .values({
        workspaceId,
        createdByUserId: requesterId,
        agentProfileId: profile!.id,
        title: options.title,
        branch: options.branch,
        baseRevision: options.revision,
        worktreePath: "unused",
        storagePath: "unused",
        permissionMode: options.permissionMode,
      })
      .returning();
    const reviewDiff = "-a\n+b\n";
    const capture = {
      threadId: thread!.id,
      baseBytes: 1,
      worktreeBytes: 1,
      baseChecksum: commandBodyDigest("a"),
      worktreeChecksum: commandBodyDigest("b"),
      reviewDiffChecksum: commandBodyDigest(reviewDiff),
      reviewDiff,
    };

    const createSession = async (instruction: string) => {
      const sId = crypto.randomUUID();
      const aId = crypto.randomUUID();
      await database.db.insert(analysisSessions).values({
        id: sId,
        workspaceId,
        requestedByUserId: requesterId,
        operationId: crypto.randomUUID(),
        origin: { kind: "task", taskId: `workbench:${thread!.id}` },
        instruction,
        capabilities: ["core"],
        status: "running",
        attemptCount: 1,
        executionProvenance: {
          agent: "pi-durable",
          adapter: "test",
          provider: "fixture",
          model: "fixture",
        },
      });
      await database.db.insert(analysisSessionAttempts).values({
        id: aId,
        workspaceId,
        analysisSessionId: sId,
        attemptNumber: 1,
        operationId: crypto.randomUUID(),
        status: "running",
      });
      await database.db.insert(analysisSessionSources).values([
        {
          workspaceId,
          analysisSessionId: sId,
          kind: "context",
          availability: "unavailable",
          unavailableReason: "not_connected",
        },
        {
          workspaceId,
          analysisSessionId: sId,
          kind: "code",
          availability: "available",
          connectionId: repo!.id,
          sourceGeneration: 1,
          applicationIndexRunId: run!.id,
          revision: options.revision,
        },
      ]);
      return { sessionId: sId, attemptId: aId };
    };

    return { thread: thread!, pin, capture, createSession };
  }

  test("auto-approves sandboxed workbench commands in full_access mode while still denying disallowed commands", async () => {
    const fixture = await setupWorkbenchThreadFixture({
      revision: "b".repeat(40),
      jobId: "full-access",
      permissionMode: "full_access",
      title: "Full access thread",
      branch: "test-full-access",
    });
    const allowedSession = await fixture.createSession("Allowed command");
    const base = request();
    const allowedInput = commandRequestSchema.parse({
      ...base,
      analysisSessionId: allowedSession.sessionId,
      attemptId: allowedSession.attemptId,
      commandRequestId: crypto.randomUUID(),
      sources: [base.sources[0]!, fixture.pin],
    });
    const command = await recordCommandRequest(
      database.db,
      allowedInput,
      "capture-full-access",
      fixture.capture,
    );
    expect(command.status).toBe("execution_queued");
    const [receipt] = await readCommandReceipts(
      database.db,
      workspaceId,
      allowedSession.sessionId,
    );
    expect(receipt?.review).toMatchObject({
      outcome: "approved",
      reviewerUserId: requesterId,
      note: "Auto-approved (Full access mode)",
    });
    const [execution] = await database.db
      .select()
      .from(commandExecutions)
      .where(eq(commandExecutions.commandId, command.id));
    expect(execution).toBeTruthy();
    const job = {
      workspaceId,
      analysisSessionId: allowedSession.sessionId,
      attemptId: allowedSession.attemptId,
      commandId: command.id,
      policyDecisionId: execution!.policyDecisionId,
      operationId: execution!.operationId,
    };
    const body = await prepareCommandExecution(database.db, job);
    expect(body).toMatchObject({
      version: "workbench-execution-v1",
      reviewId: execution!.reviewId,
    });
    const digest = commandBodyDigest(JSON.stringify(body));
    expect(
      await verifyExecutionAuthority(
        database.db,
        job.policyDecisionId,
        job.operationId,
        digest,
        true,
      ),
    ).toMatchObject({ verified: true });

    const deniedSession = await fixture.createSession("Denied command");
    const deniedInput = commandRequestSchema.parse({
      ...allowedInput,
      analysisSessionId: deniedSession.sessionId,
      attemptId: deniedSession.attemptId,
      commandRequestId: crypto.randomUUID(),
      command: {
        executable: "bash",
        arguments: ["-c", "echo hi"],
        workingDirectory: ".",
      },
    });
    const denied = await recordCommandRequest(
      database.db,
      deniedInput,
      "capture-full-access-denied",
      fixture.capture,
    );
    expect(denied.status).toBe("policy_denied");
  });

  test("approvePendingWorkbenchCommands approves pending sandboxed commands and skips scoped access requests", async () => {
    const fixture = await setupWorkbenchThreadFixture({
      revision: "c".repeat(40),
      jobId: "switch-mode",
      permissionMode: "supervised",
      title: "Supervised thread",
      branch: "test-switch",
    });

    const createThreadCommand = async (tag: string) => {
      const created = await fixture.createSession(`Command ${tag}`);
      const base = request();
      const input = commandRequestSchema.parse({
        ...base,
        analysisSessionId: created.sessionId,
        attemptId: created.attemptId,
        commandRequestId: crypto.randomUUID(),
        sources: [base.sources[0]!, fixture.pin],
      });
      return recordCommandRequest(
        database.db,
        input,
        `workbench:${fixture.thread.id}:${tag}`,
        fixture.capture,
      );
    };

    const sandboxed = await createThreadCommand("sandboxed");
    const scoped = await createThreadCommand("scoped");
    await database.db
      .update(commandRequests)
      .set({ requestedDestination: "https://api.example.com" })
      .where(eq(commandRequests.id, scoped.id));

    const result = await approvePendingWorkbenchCommands(database.db, {
      workspaceId,
      threadId: fixture.thread.id,
      reviewerUserId: requesterId,
      requestId: "switch-to-full-access",
    });
    expect(result.approvedCount).toBe(1);

    const [sandboxedAfter] = await database.db
      .select()
      .from(commandRequests)
      .where(eq(commandRequests.id, sandboxed.id));
    const [scopedAfter] = await database.db
      .select()
      .from(commandRequests)
      .where(eq(commandRequests.id, scoped.id));
    expect(sandboxedAfter?.status).toBe("execution_queued");
    expect(scopedAfter?.status).toBe("waiting_for_approval");
  });

  test("alwaysAllow grants auto-approve matching approval_required commands on the same thread, never override deny, and restore prompts on revoke", async () => {
    const threadA = await setupWorkbenchThreadFixture({
      revision: "d".repeat(40),
      jobId: "always-allow-a",
      permissionMode: "supervised",
      title: "Thread A",
      branch: "test-always-allow-a",
    });
    const [threadBRow] = await database.db
      .insert(interactiveThreads)
      .values({
        workspaceId,
        createdByUserId: requesterId,
        agentProfileId: threadA.thread.agentProfileId,
        title: "Thread B",
        branch: "test-always-allow-b",
        baseRevision: "d".repeat(40),
        worktreePath: "unused",
        storagePath: "unused",
        permissionMode: "supervised",
      })
      .returning();
    const threadB = {
      ...threadA,
      thread: threadBRow!,
      capture: {
        ...threadA.capture,
        threadId: threadBRow!.id,
      },
    };

    const recordThreadCommand = async (
      fixture: typeof threadA,
      tag: string,
      command: {
        executable: string;
        arguments: string[];
        workingDirectory: string;
      },
    ) => {
      const created = await fixture.createSession(`Command ${tag}`);
      const base = request();
      const input = commandRequestSchema.parse({
        ...base,
        analysisSessionId: created.sessionId,
        attemptId: created.attemptId,
        commandRequestId: crypto.randomUUID(),
        command,
        sources: [base.sources[0]!, fixture.pin],
      });
      const recorded = await recordCommandRequest(
        database.db,
        input,
        `workbench:${fixture.thread.id}:${tag}`,
        fixture.capture,
      );
      return { recorded, sessionId: created.sessionId };
    };

    const first = await recordThreadCommand(threadA, "pnpm-test-1", {
      executable: "pnpm",
      arguments: ["test"],
      workingDirectory: ".",
    });
    expect(first.recorded.status).toBe("waiting_for_approval");

    await expect(
      reviewCommand(database.db, {
        workspaceId,
        analysisSessionId: first.sessionId,
        commandId: first.recorded.id,
        reviewerUserId: reviewerId,
        outcome: "denied",
        expectedDigest: first.recorded.digest,
        alwaysAllow: true,
        requestId: "deny-always-invalid",
      }),
    ).rejects.toMatchObject({ code: "command_review_invalid" });

    await reviewCommand(database.db, {
      workspaceId,
      analysisSessionId: first.sessionId,
      commandId: first.recorded.id,
      reviewerUserId: reviewerId,
      outcome: "approved",
      expectedDigest: first.recorded.digest,
      alwaysAllow: true,
      requestId: "approve-always-pnpm-test",
    });

    const grantsAfterCreate = await listThreadCommandGrants(
      database.db,
      workspaceId,
      threadA.thread.id,
    );
    expect(grantsAfterCreate).toHaveLength(1);
    expect(grantsAfterCreate[0]).toMatchObject({
      threadId: threadA.thread.id,
      executable: "pnpm",
      commandPrefix: ["test"],
      commandPattern: "pnpm test",
      grantedBy: {
        id: reviewerId,
        name: "Reviewer",
        email: "reviewer@example.com",
      },
    });
    const grantId = grantsAfterCreate[0]!.id;

    const createAudits = await database.db
      .select()
      .from(auditEvents)
      .where(
        and(
          eq(auditEvents.workspaceId, workspaceId),
          eq(auditEvents.action, "command_grant.created"),
          eq(auditEvents.targetId, grantId),
        ),
      );
    expect(createAudits).toHaveLength(1);
    expect(createAudits[0]).toMatchObject({
      actorId: reviewerId,
      outcome: "succeeded",
    });

    const second = await recordThreadCommand(threadA, "pnpm-test-2", {
      executable: "pnpm",
      arguments: ["test", "--run"],
      workingDirectory: ".",
    });
    expect(second.recorded.status).toBe("execution_queued");
    const [secondReceipt] = await readCommandReceipts(
      database.db,
      workspaceId,
      second.sessionId,
    );
    expect(secondReceipt?.review).toMatchObject({
      outcome: "approved",
      reviewerUserId: reviewerId,
    });

    const updated = {
      ...threadA,
      capture: { ...threadA.capture, worktreeChecksum: "f".repeat(64) },
    };
    const changed = await recordThreadCommand(updated, "pnpm-changed", {
      executable: "pnpm",
      arguments: ["test"],
      workingDirectory: ".",
    });
    expect(changed.recorded.status).toBe("waiting_for_approval");

    const nonMatching = await recordThreadCommand(threadA, "pnpm-build", {
      executable: "pnpm",
      arguments: ["build"],
      workingDirectory: ".",
    });
    expect(nonMatching.recorded.status).toBe("waiting_for_approval");

    const otherThread = await recordThreadCommand(threadB, "pnpm-test-b", {
      executable: "pnpm",
      arguments: ["test"],
      workingDirectory: ".",
    });
    expect(otherThread.recorded.status).toBe("waiting_for_approval");

    const gitDiffSafe = await recordThreadCommand(threadA, "git-diff-1", {
      executable: "git",
      arguments: ["diff", "--stat"],
      workingDirectory: ".",
    });
    expect(gitDiffSafe.recorded.status).toBe("waiting_for_approval");
    await reviewCommand(database.db, {
      workspaceId,
      analysisSessionId: gitDiffSafe.sessionId,
      commandId: gitDiffSafe.recorded.id,
      reviewerUserId: reviewerId,
      outcome: "approved",
      expectedDigest: gitDiffSafe.recorded.digest,
      alwaysAllow: true,
      requestId: "approve-always-git-diff",
    });

    const gitDiffDenied = await recordThreadCommand(
      threadA,
      "git-diff-denied",
      {
        executable: "git",
        arguments: ["diff", "--", "../../etc/passwd"],
        workingDirectory: ".",
      },
    );
    expect(gitDiffDenied.recorded.status).toBe("policy_denied");

    const [execution] = await database.db
      .select()
      .from(commandExecutions)
      .where(eq(commandExecutions.commandId, second.recorded.id));
    const body = await prepareCommandExecution(database.db, {
      workspaceId,
      analysisSessionId: second.sessionId,
      attemptId: execution!.attemptId,
      commandId: second.recorded.id,
      policyDecisionId: execution!.policyDecisionId,
      operationId: execution!.operationId,
    });
    expect(body?.version).toBe("workbench-execution-v1");
    const revoked = await revokeThreadCommandGrant(database.db, {
      workspaceId,
      threadId: threadA.thread.id,
      grantId,
      revokedByUserId: requesterId,
      requestId: "revoke-pnpm-test",
    });
    expect(revoked).toEqual({ id: grantId });
    expect(
      await verifyExecutionAuthority(
        database.db,
        execution!.policyDecisionId,
        execution!.operationId,
        commandBodyDigest(JSON.stringify(body)),
        true,
      ),
    ).toBeNull();

    const remainingGrants = await listThreadCommandGrants(
      database.db,
      workspaceId,
      threadA.thread.id,
    );
    expect(remainingGrants.map((g) => g.commandPattern)).toEqual(["git diff"]);

    const revokeAudits = await database.db
      .select()
      .from(auditEvents)
      .where(
        and(
          eq(auditEvents.workspaceId, workspaceId),
          eq(auditEvents.action, "command_grant.revoked"),
          eq(auditEvents.targetId, grantId),
        ),
      );
    expect(revokeAudits).toHaveLength(1);
    expect(revokeAudits[0]).toMatchObject({
      actorId: requesterId,
      outcome: "succeeded",
    });

    const afterRevoke = await recordThreadCommand(threadA, "pnpm-test-3", {
      executable: "pnpm",
      arguments: ["test"],
      workingDirectory: ".",
    });
    expect(afterRevoke.recorded.status).toBe("waiting_for_approval");

    const approve = async (item: typeof changed) =>
      reviewCommand(database.db, {
        workspaceId,
        analysisSessionId: item.sessionId,
        commandId: item.recorded.id,
        reviewerUserId: reviewerId,
        outcome: "approved",
        expectedDigest: item.recorded.digest,
        alwaysAllow: true,
        requestId: item.recorded.id,
      });
    await approve(afterRevoke);
    await approve(changed);
    const repeated = await recordThreadCommand(updated, "pnpm-updated", {
      executable: "pnpm",
      arguments: ["test"],
      workingDirectory: ".",
    });
    expect(repeated.recorded.status).toBe("execution_queued");
    const [pending] = await database.db
      .select()
      .from(commandExecutions)
      .where(eq(commandExecutions.commandId, repeated.recorded.id));
    const dispatched = await prepareCommandExecution(database.db, {
      workspaceId,
      analysisSessionId: repeated.sessionId,
      attemptId: pending!.attemptId,
      commandId: repeated.recorded.id,
      policyDecisionId: pending!.policyDecisionId,
      operationId: pending!.operationId,
    });
    expect(dispatched?.version).toBe("workbench-execution-v1");
    await database.db
      .delete(workspaceMemberships)
      .where(eq(workspaceMemberships.userId, reviewerId));
    expect(
      await verifyExecutionAuthority(
        database.db,
        pending!.policyDecisionId,
        pending!.operationId,
        commandBodyDigest(JSON.stringify(dispatched)),
        true,
      ),
    ).toBeNull();
  });

  test("concurrent approval and denial consume one decision and create only the winning outbox effect", async () => {
    const command = await recordCommandRequest(
      database.db,
      request(),
      "agent-event-1",
    );
    const input = {
      workspaceId,
      analysisSessionId: sessionId,
      commandId: command.id,
      reviewerUserId: reviewerId,
      requestId: "review-race",
    };
    const results = await Promise.allSettled([
      reviewCommand(database.db, { ...input, outcome: "approved" }),
      reviewCommand(database.db, { ...input, outcome: "denied" }),
    ]);
    expect(
      results.filter((result) => result.status === "fulfilled"),
    ).toHaveLength(1);
    expect(
      results.filter((result) => result.status === "rejected"),
    ).toMatchObject([{ reason: { code: "command_already_reviewed" } }]);
    const [review] = await database.db.select().from(commandReviews);
    const executions = await database.db.select().from(commandExecutions);
    if (review!.outcome === "approved") {
      expect(executions).toMatchObject([
        {
          reviewId: review!.id,
          operationId: review!.consumingOperationId,
          commandDigest: command.digest,
          state: "queued",
        },
      ]);
      expect(review!.consumedAt).toBeInstanceOf(Date);
      expect(
        await database.db
          .select()
          .from(jobOutbox)
          .where(eq(jobOutbox.queue, "command-execute")),
      ).toMatchObject([{ id: review!.consumingOperationId }]);
    } else {
      expect(executions).toEqual([]);
      expect(review!.consumingOperationId).toBeNull();
      expect(
        await database.db
          .select()
          .from(jobOutbox)
          .where(eq(jobOutbox.queue, "analysis-command-resume")),
      ).toHaveLength(1);
    }
    expect(await database.db.select().from(commandReviews)).toHaveLength(1);
    expect(await database.db.select().from(jobOutbox)).toHaveLength(2);
    expect(await database.db.select().from(analysisSessions)).toMatchObject([
      { status: "queued" },
    ]);
  });

  test.each([
    [
      "git",
      ["status", "--short"],
      "allow",
      "execution_queued",
      "command-execute",
    ],
    [
      "curl",
      ["https://example.com"],
      "deny",
      "policy_denied",
      "analysis-command-resume",
    ],
  ] as const)(
    "%s policy creates only its permitted durable effect",
    async (executable, args, outcome, status, queue) => {
      const command = await recordCommandRequest(
        database.db,
        request(executable, [...args]),
        "agent-event-1",
      );
      expect(command.status).toBe(status);
      expect(
        await database.db.select().from(commandPolicyDecisions),
      ).toMatchObject([{ outcome }]);
      expect(await database.db.select().from(commandExecutions)).toHaveLength(
        outcome === "allow" ? 1 : 0,
      );
      expect(await database.db.select().from(jobOutbox)).toMatchObject([
        { queue },
      ]);
      expect(await database.db.select().from(jobOutbox)).toHaveLength(1);
      expect(await database.db.select().from(analysisSessions)).toMatchObject([
        { status: "queued" },
      ]);
    },
  );

  test("expiry is durable and idempotent, rejects late approval, and queues only continuation", async () => {
    const command = await recordCommandRequest(
      database.db,
      request(),
      "agent-event-1",
    );
    const [decision] = await database.db.select().from(commandPolicyDecisions);
    const job = {
      workspaceId,
      analysisSessionId: sessionId,
      attemptId,
      commandId: command.id,
      policyDecisionId: decision!.id,
    };
    expect(await expireCommandReview(database.db, job)).toBe(false);
    await database.db
      .update(commandPolicyDecisions)
      .set({
        createdAt: new Date("2026-01-01T00:00:00Z"),
        expiresAt: new Date("2026-01-01T00:15:00Z"),
      })
      .where(eq(commandPolicyDecisions.id, decision!.id));
    await expect(
      reviewCommand(database.db, {
        workspaceId,
        analysisSessionId: sessionId,
        commandId: command.id,
        reviewerUserId: reviewerId,
        outcome: "approved",
        requestId: "late-review",
      }),
    ).rejects.toMatchObject({ code: "command_review_expired" });
    expect(await expireCommandReview(database.db, job)).toBe(true);
    expect(await expireCommandReview(database.db, job)).toBe(false);
    expect(await database.db.select().from(commandRequests)).toMatchObject([
      { status: "review_expired", completedAt: expect.any(Date) },
    ]);
    expect(await database.db.select().from(commandExecutions)).toEqual([]);
    expect(await database.db.select().from(commandReviews)).toEqual([]);
    expect(
      await database.db
        .select()
        .from(jobOutbox)
        .where(eq(jobOutbox.queue, "analysis-command-resume")),
    ).toHaveLength(1);
    expect(
      await database.db
        .select()
        .from(auditEvents)
        .where(eq(auditEvents.action, "command.review_expired")),
    ).toHaveLength(1);
  });

  test.each([
    ["lost-role", "command_forbidden"],
    ["nonmember", "command_not_found"],
    ["stale", "command_stale"],
    ["cancelled", "command_cancelled"],
    ["generation", "command_state_changed"],
    ["changed-digest", "command_digest_mismatch"],
  ])("%s cannot grant execution authority", async (scenario, code) => {
    const command = await recordCommandRequest(
      database.db,
      request(),
      "agent-event-1",
    );
    if (scenario === "lost-role")
      await database.db
        .update(workspaceMemberships)
        .set({ roles: ["viewer"] })
        .where(eq(workspaceMemberships.userId, reviewerId));
    if (scenario === "nonmember")
      await database.db
        .delete(workspaceMemberships)
        .where(eq(workspaceMemberships.userId, reviewerId));
    if (scenario === "stale")
      await database.db
        .update(analysisSessions)
        .set({ staleAt: new Date() })
        .where(eq(analysisSessions.id, sessionId));
    if (scenario === "cancelled")
      await database.db
        .update(analysisSessions)
        .set({
          cancellationRequestedAt: new Date(),
          cancellationRequestedByUserId: requesterId,
        })
        .where(eq(analysisSessions.id, sessionId));
    if (scenario === "generation")
      await database.db
        .update(analysisSessions)
        .set({ attemptCount: 2 })
        .where(eq(analysisSessions.id, sessionId));
    if (scenario === "changed-digest")
      await database.db
        .update(commandRequests)
        .set({
          request: commandRequestSchema.parse({
            ...command.request,
            command: {
              ...command.request.command,
              arguments: ["-e", "different()"],
            },
          }),
        })
        .where(eq(commandRequests.id, command.id));
    await expect(
      reviewCommand(database.db, {
        workspaceId,
        analysisSessionId: sessionId,
        commandId: command.id,
        reviewerUserId: reviewerId,
        outcome: "approved",
        requestId: scenario,
      }),
    ).rejects.toMatchObject({ code });
    expect(await database.db.select().from(commandReviews)).toEqual([]);
    expect(await database.db.select().from(commandExecutions)).toEqual([]);
    expect(await database.db.select().from(jobOutbox)).toHaveLength(1);
  });

  test.each([
    {
      requestedDestination: "https://example.com",
      expectedDestination: "https://example.com",
    },
    {
      requestedSecretName: "example-secret",
      expectedSecretName: "example-secret",
    },
  ])(
    "requires an independent review when the requester asks for extra access: %j",
    async (access) => {
      const command = await recordCommandRequest(
        database.db,
        request(),
        "agent-event-1",
      );
      const { requestedDestination, requestedSecretName, ...expectedAccess } =
        access;
      await database.db
        .update(commandRequests)
        .set({ requestedDestination, requestedSecretName })
        .where(eq(commandRequests.id, command.id));
      await expect(
        reviewCommand(database.db, {
          workspaceId,
          analysisSessionId: sessionId,
          commandId: command.id,
          reviewerUserId: requesterId,
          outcome: "approved",
          requestId: "self-review",
          expectedDigest: command.digest,
          ...expectedAccess,
        }),
      ).rejects.toMatchObject({ code: "command_self_review" });
      expect(await database.db.select().from(commandReviews)).toEqual([]);
      expect(await database.db.select().from(commandExecutions)).toEqual([]);
      expect(await database.db.select().from(jobOutbox)).toHaveLength(1);
    },
  );

  test("database rejects an execution without the consumed approval required by its decision", async () => {
    const command = await recordCommandRequest(
      database.db,
      request(),
      "agent-event-1",
    );
    const [decision] = await database.db.select().from(commandPolicyDecisions);
    await expect(
      database.db.insert(commandExecutions).values({
        workspaceId,
        analysisSessionId: sessionId,
        attemptId,
        commandId: command.id,
        policyDecisionId: decision!.id,
        policyOutcome: "approval_required",
        operationId: crypto.randomUUID(),
        commandDigest: command.digest,
        appliedLimits: commandLimits,
      }),
    ).rejects.toMatchObject({ cause: { code: "23514" } });
  });

  test.each([false, true])(
    "cancelling a pending command preserves its receipt and queues no continuation, approved=%s",
    async (approved) => {
      const command = await recordCommandRequest(
        database.db,
        request(),
        "agent-event-1",
      );
      if (approved)
        await reviewCommand(database.db, {
          workspaceId,
          analysisSessionId: sessionId,
          commandId: command.id,
          reviewerUserId: reviewerId,
          outcome: "approved",
          requestId: "approve",
        });
      await database.db.transaction(async (tx) => {
        await tx.execute(
          sql`select pg_advisory_xact_lock(hashtext(${`analysis-session:${sessionId}`}))`,
        );
        await cancelPendingCommands(
          tx,
          workspaceId,
          sessionId,
          requesterId,
          "cancel",
          new Date(),
        );
      });
      expect(await database.db.select().from(commandRequests)).toMatchObject([
        { status: "cancelled", completedAt: expect.any(Date) },
      ]);
      if (approved)
        expect(
          await database.db.select().from(commandExecutions),
        ).toMatchObject([
          { state: "cancelled", completedAt: expect.any(Date) },
        ]);
      expect(
        await database.db
          .select()
          .from(jobOutbox)
          .where(eq(jobOutbox.queue, "analysis-command-resume")),
      ).toEqual([]);
      expect(
        await database.db
          .select()
          .from(auditEvents)
          .where(eq(auditEvents.action, "command.cancelled")),
      ).toHaveLength(1);
    },
  );

  test("a late audit failure rolls approval, consumption, execution, events and outbox back together", async () => {
    const command = await recordCommandRequest(
      database.db,
      request(),
      "agent-event-1",
    );
    await database.db.execute(
      sql`alter table audit_events add constraint reject_command_queue_test check (action <> 'command.execution_queued') not valid`,
    );
    try {
      await expect(
        reviewCommand(database.db, {
          workspaceId,
          analysisSessionId: sessionId,
          commandId: command.id,
          reviewerUserId: reviewerId,
          outcome: "approved",
          requestId: "rollback",
        }),
      ).rejects.toThrow();
    } finally {
      await database.db.execute(
        sql`alter table audit_events drop constraint reject_command_queue_test`,
      );
    }
    expect(await database.db.select().from(commandReviews)).toEqual([]);
    expect(await database.db.select().from(commandExecutions)).toEqual([]);
    expect(await database.db.select().from(commandRequests)).toMatchObject([
      { status: "waiting_for_approval" },
    ]);
    expect(await database.db.select().from(analysisSessionEvents)).toHaveLength(
      2,
    );
    expect(await database.db.select().from(jobOutbox)).toHaveLength(1);
  });

  test("database rejects cross-workspace commands, cross-attempt execution, duplicate authority and incomplete terminals", async () => {
    const command = await recordCommandRequest(
      database.db,
      request(),
      "agent-event-1",
    );
    const [otherWorkspace] = await database.db
      .insert(workspaces)
      .values({ name: "Other", slug: "other" })
      .returning();
    await expect(
      database.db
        .update(commandRequests)
        .set({ workspaceId: otherWorkspace!.id })
        .where(eq(commandRequests.id, command.id)),
    ).rejects.toMatchObject({ cause: { code: "23503" } });
    await expect(
      database.db
        .update(commandRequests)
        .set({ status: "failed" })
        .where(eq(commandRequests.id, command.id)),
    ).rejects.toMatchObject({ cause: { code: "23514" } });
    await reviewCommand(database.db, {
      workspaceId,
      analysisSessionId: sessionId,
      commandId: command.id,
      reviewerUserId: reviewerId,
      outcome: "approved",
      requestId: "approve",
    });
    const [execution] = await database.db.select().from(commandExecutions);
    await expect(
      database.db
        .update(commandExecutions)
        .set({ attemptId: crypto.randomUUID() })
        .where(eq(commandExecutions.id, execution!.id)),
    ).rejects.toMatchObject({ cause: { code: "23503" } });
    await expect(
      database.db
        .update(commandExecutions)
        .set({ operationId: crypto.randomUUID() })
        .where(eq(commandExecutions.id, execution!.id)),
    ).rejects.toMatchObject({ cause: { code: "23503" } });
    await expect(
      database.db
        .insert(commandExecutions)
        .values({ ...execution!, id: crypto.randomUUID() }),
    ).rejects.toMatchObject({ cause: { code: "23505" } });
    await expect(
      database.db
        .update(commandReviews)
        .set({ consumedAt: null })
        .where(eq(commandReviews.id, execution!.reviewId!)),
    ).rejects.toMatchObject({ cause: { code: "23514" } });
  });
});
