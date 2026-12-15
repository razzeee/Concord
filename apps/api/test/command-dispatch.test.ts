import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:net";
import {
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { sql } from "drizzle-orm";
import { beforeAll, expect, onTestFinished, test, vi } from "vitest";
import { openCommandGuest } from "@concord/agents/command-guest";
import { createSession, sessionCookieName } from "@concord/auth";
import { recordCommandRequest } from "@concord/commands";
import {
  createCommandArtifactStore,
  retainWorkbenchCapture,
} from "@concord/commands/artifact-store";
import {
  commandJobSchema,
  commandLimits,
  commandReceiptSchema,
  commandRequestSchema,
  commandResultSchema,
  type CommandExecutionRequest,
} from "@concord/contracts";
import {
  analysisSessionAttempts,
  analysisSessionSources,
  analysisSessions,
  applicationIndexRuns,
  createDatabase,
  interactiveThreads,
  jobOutbox,
  migrateDatabase,
  personalRunners,
  repositoryConnections,
  users,
  workspaceAgentProfiles,
  workspaceMemberships,
  workspaces,
} from "@concord/database";
import { createApp } from "../src/app.js";
import { createRunnerApp } from "../../runner/src/app.js";
import {
  initializeGuestJournal,
  verifyRestoredJournal,
} from "../../runner/src/command-bootstrap.js";
import { createWorkbenchRuntime } from "../../runner/src/workbench-runtime.js";
import { createHostCommandRuntime } from "../../runner/src/command-host-runtime.js";
import { createSecretDelivery } from "../../runner/src/command-secret.js";
import { createDestinationReader } from "../../runner/src/command-destination.js";
import { legacyCommandJournal } from "../../runner/src/command-runtime-fixtures.js";
import { withCommandLock } from "../../runner/src/command-source-lock.js";
import {
  createCommandRunnerClient,
  processCommandExecution,
} from "../../worker/src/commands.js";

vi.mock("@concord/agents/command-guest", async (original) => ({
  ...(await original<typeof import("@concord/agents/command-guest")>()),
  openCommandGuest: vi.fn(),
}));

const url = process.env.TEST_DATABASE_URL;
beforeAll(async () => {
  if (url) await migrateDatabase(url);
});

const secretName = "PACKAGE_READ_TOKEN";
type Scope = { secretName: string } | { destination: string };

async function createReview(scope?: Scope) {
  const root = await mkdtemp(join(tmpdir(), "dispatch-"));
  const { db, pool } = createDatabase(url!);
  onTestFinished(async () => {
    vi.unstubAllEnvs();
    await pool.end();
    await rm(root, { recursive: true, force: true });
  });
  const workspaceId = randomUUID(),
    sessionId = randomUUID(),
    attemptId = randomUUID();
  const threadId = randomUUID(),
    connectionId = randomUUID(),
    snapshotId = randomUUID();
  const revision = "a".repeat(40);
  const member = async (name: string) => {
    const id = randomUUID();
    await db.insert(users).values({
      id,
      name,
      email: `${id}@example.test`,
      passwordHash: "unused",
    });
    const { token } = await createSession(db, id);
    return { id, cookie: `${sessionCookieName}=${token}` };
  };
  const author = await member("Author"),
    reviewer = await member("Reviewer"),
    outsider = await member("Outsider");
  await db.insert(workspaces).values({
    id: workspaceId,
    name: "Dispatch",
    slug: `dispatch-${workspaceId}`,
    capabilities: ["core"],
  });
  await db.insert(workspaceMemberships).values([
    { workspaceId, userId: author.id, roles: ["admin"] },
    { workspaceId, userId: reviewer.id, roles: ["engineer"] },
  ]);
  const sourceUrl = "https://example.test/fixture.git";
  await db.insert(repositoryConnections).values({
    id: connectionId,
    workspaceId,
    kind: "primary_application",
    url: sourceUrl,
    ref: "main",
    status: "current",
    currentRevision: revision,
  });
  await db.insert(applicationIndexRuns).values({
    id: snapshotId,
    workspaceId,
    connectionId,
    revision,
    sourceUrl,
    sourceRef: "main",
    jobId: randomUUID(),
    status: "completed",
    current: true,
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
  });
  const agentProfileId = randomUUID();
  await db.insert(workspaceAgentProfiles).values({
    id: agentProfileId,
    workspaceId,
    createdByUserId: author.id,
    scope: "workspace_bot",
    name: "Dispatch",
    provider: "openai-compatible",
    model: "fixture",
    baseUrl: "http://127.0.0.1:1/v1",
  });
  await db.insert(interactiveThreads).values({
    id: threadId,
    workspaceId,
    number: 1,
    createdByUserId: author.id,
    agentProfileId,
    title: "Dispatch",
    branch: "main",
    baseBranch: "main",
    baseRevision: revision,
    applicationConnectionId: connectionId,
    applicationSourceGeneration: 1,
    worktreePath: join(root, "tree"),
    storagePath: join(root, "storage"),
    permissionMode: "supervised",
  });
  await db.insert(analysisSessions).values({
    id: sessionId,
    workspaceId,
    requestedByUserId: author.id,
    operationId: randomUUID(),
    workbenchCommand: !scope,
    origin: {
      kind: "task",
      taskId: scope ? "fixture" : `workbench:${threadId}`,
    },
    instruction: "Review fixture",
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
  const session = { workspaceId, analysisSessionId: sessionId };
  await db.insert(analysisSessionAttempts).values({
    ...session,
    id: attemptId,
    attemptNumber: 1,
    operationId: randomUUID(),
    status: "running",
  });
  await db.insert(analysisSessionSources).values([
    {
      ...session,
      kind: "context",
      availability: "unavailable",
      unavailableReason: "context repository is not configured",
    },
    {
      ...session,
      kind: "code",
      availability: "available",
      connectionId,
      sourceGeneration: 1,
      applicationIndexRunId: snapshotId,
      revision,
    },
  ]);
  const request = commandRequestSchema.parse({
    ...session,
    attemptId,
    commandRequestId: randomUUID(),
    version: "command-request-v1",
    generation: 1,
    command: { executable: "pnpm", arguments: ["test"], workingDirectory: "." },
    sources: [
      {
        kind: "context",
        availability: "unavailable",
        connectionId: null,
        sourceGeneration: null,
        snapshotId: null,
        revision: null,
      },
      {
        kind: "code",
        availability: "available",
        connectionId,
        sourceGeneration: 1,
        snapshotId,
        revision,
      },
    ],
    network: "none",
    secrets: [],
    limits: commandLimits,
    resultContractVersion: "command-result-v1",
  });
  vi.stubEnv("CONCORD_ARTIFACT_DIR", join(root, "artifacts"));
  vi.stubEnv("CONCORD_WORKBENCH_GUEST_DIR", join(root, "absent"));
  vi.stubEnv("CONCORD_WORKBENCH_GUEST_SHA256", "0".repeat(128));
  const commandArtifacts = createCommandArtifactStore()!;
  const capture = scope
    ? undefined
    : await retainWorkbenchCapture(
        commandArtifacts,
        request,
        threadId,
        author.id,
        Buffer.from("base"),
        Buffer.from("reviewed"),
        "-base\n+reviewed\n",
      );
  const command = await recordCommandRequest(
    db,
    request,
    randomUUID(),
    capture,
  );
  const runnerVerificationToken = randomUUID();
  const webOrigin = "http://web.test";
  const api = await createApp({
    databaseUrl: url!,
    webOrigin,
    publicApiUrl: "https://api.test",
    cookieSecure: false,
    repositoryEncryptionKey: randomBytes(32).toString("base64"),
    logger: false,
    commandArtifacts,
    runnerVerificationToken,
  });
  onTestFinished(async () => api.close());
  const detail = `/api/workspaces/${workspaceId}/analysis-sessions/${sessionId}`;
  const read = (cookie: string) =>
    api.inject({ method: "GET", url: detail, headers: { cookie } });
  const receipt = async () =>
    commandReceiptSchema.parse((await read(author.cookie)).json().commands[0]);
  const expectedDigest = command.digest;
  const headers = { cookie: author.cookie, origin: webOrigin };
  const setPolicy = (destinations: string[], secretNames: string[]) =>
    api.inject({
      method: "PUT",
      url: `/api/workspaces/${workspaceId}/command-access-policy`,
      headers,
      payload: { destinations, secretNames },
    });
  if (scope) {
    const policy = await setPolicy(
      "destination" in scope ? [scope.destination] : [],
      "secretName" in scope ? [scope.secretName] : [],
    );
    expect(policy.statusCode, policy.body).toBe(200);
    const kind = "secretName" in scope ? "secret" : "destination";
    const ask = await api.inject({
      method: "POST",
      url: `${detail}/commands/${command.id}/${kind}`,
      headers,
      payload: { expectedDigest, ...scope },
    });
    expect(ask.statusCode, ask.body).toBe(200);
  }
  const expectedScope = !scope
    ? {}
    : "secretName" in scope
      ? { expectedSecretName: scope.secretName }
      : { expectedDestination: scope.destination };
  const approve = (cookie: string) =>
    api.inject({
      method: "POST",
      url: `${detail}/commands/${command.id}/approve`,
      headers: { cookie, origin: webOrigin },
      payload: { expectedDigest, ...expectedScope },
    });
  expect((await approve(outsider.cookie)).statusCode).toBe(404);
  if (scope) expect((await approve(author.cookie)).statusCode).toBe(409);
  const approved = await approve(reviewer.cookie);
  expect(approved.statusCode, approved.body).toBe(200);
  const jobs = await db
    .select()
    .from(jobOutbox)
    .where(
      sql`${jobOutbox.queue}='command-execute' and ${jobOutbox.payload}->>'commandId'=${command.id}`,
    );
  expect(jobs).toHaveLength(1);
  const job = commandJobSchema.parse(jobs[0]!.payload);
  const changeRole = (previous: string, next: string) =>
    api.inject({
      method: "PATCH",
      url: `/api/workspaces/${workspaceId}/members/${reviewer.id}`,
      headers,
      payload: { expectedRoles: [previous], roles: [next] },
    });
  const verify = (action: "claim-workbench" | "verify") =>
    vi.fn(
      async (
        decision: string,
        operationId: string,
        signedBodyDigest: string,
      ) => {
        const response = await api.inject({
          method: "POST",
          url: `/api/internal/command-policy-decisions/${decision}/${action}`,
          headers: { authorization: `Bearer ${runnerVerificationToken}` },
          payload: { operationId, signedBodyDigest },
        });
        return response.json();
      },
    );
  return {
    root,
    db,
    workspaceId,
    revision,
    receipt,
    read,
    author,
    reviewer,
    outsider,
    job,
    changeRole,
    assignPersonalRunner: async () => {
      const personalRunnerId = randomUUID();
      await db.insert(personalRunners).values({
        id: personalRunnerId,
        ownerId: author.id,
        name: "Laptop",
        publicKey: randomBytes(32).toString("base64"),
        expiresAt: new Date(Date.now() + 60_000),
      });
      await db
        .update(interactiveThreads)
        .set({ personalRunnerId })
        .where(sql`${interactiveThreads.id} = ${threadId}`);
    },
    setPolicy,
    verify,
  };
}

async function fixture(scope?: Scope, upgrade = false) {
  const { root, db, workspaceId, revision, verify, ...review } =
    await createReview(scope);
  const { receipt, read, outsider, job } = review;
  const checkoutRoot = join(root, "runner");
  await mkdir(checkoutRoot);
  if (upgrade) {
    const pending = await receipt();
    expect(pending.execution).toMatchObject({
      operationId: job.operationId,
      state: "queued",
    });
    const { state, journal } = await legacyCommandJournal(checkoutRoot);
    state.close();
    journal.close();
    const identity = join(checkoutRoot, "command-runtime", "identity");
    const previous = await readFile(identity, "utf8");
    await initializeGuestJournal(checkoutRoot, "upgrade");
    expect(await readFile(identity, "utf8")).toBe(previous);
    expect(await receipt()).toEqual(pending);
    expect((await read(outsider.cookie)).statusCode).toBe(404);
  } else await initializeGuestJournal(checkoutRoot, "fresh");
  const token = randomUUID(),
    key = randomBytes(32).toString("base64");
  const secretRoot = join(root, "secrets");
  const canary = randomUUID();
  const code = join(root, "code");
  await mkdir(code);
  if (scope && "secretName" in scope) {
    for (const id of [randomUUID(), workspaceId]) {
      await mkdir(join(secretRoot, id), { recursive: true });
      await writeFile(
        join(secretRoot, id, scope.secretName),
        id === workspaceId ? canary : "unrelated",
      );
    }
  }
  let received = false;
  const execute = vi.fn(async (_command: unknown, bytes?: Uint8Array) => {
    received = Buffer.from(bytes ?? []).toString() === canary;
    return {
      exitCode: 0,
      stdout: Buffer.from(bytes ? canary : "once"),
      stderr: Buffer.from(bytes ? canary : ""),
    };
  });
  const unexpected = async (): Promise<never> => {
    throw Error("unexpected guest call");
  };
  const executeWithDestination =
    vi.fn<
      Awaited<ReturnType<typeof openCommandGuest>>["executeWithDestination"]
    >(unexpected);
  const guest = {
    execute,
    executeWithDestination,
    openPreview: unexpected,
    changes: async () => ({ files: [], diff: Buffer.alloc(0) }),
    close: async () => {},
  };
  vi.mocked(openCommandGuest).mockReset().mockResolvedValue(guest);
  const claimWorkbench = verify("claim-workbench");
  let port = 0;
  const start = async (interrupt?: "checkpoint" | "reply") => {
    const workbench = createWorkbenchRuntime(checkoutRoot, async () => true)!;
    if (interrupt === "checkpoint") {
      const run = workbench.execute;
      workbench.execute = (body, claim, _save, lease) =>
        run(
          body,
          claim,
          () => {
            throw Error("checkpoint interrupted");
          },
          lease,
        );
    }
    const host = scope
      ? await createHostCommandRuntime({ root: checkoutRoot, secretRoot })
      : undefined;
    const runner = await createRunnerApp({
      checkoutRoot,
      token,
      logger: false,
      commands: {
        signingKeys: { v1: key },
        claimWorkbench,
        workbench,
        runtime: host && { ...host, available: async () => true },
        verifyDecision: verify("verify"),
        sources: {
          prepare: unexpected,
          lock: (id, work) => withCommandLock(checkoutRoot, id, work),
          recoverExecution: async ({ executionOperationId }) => ({
            version: "command-source-manifest-v1",
            executionOperationId,
            descriptorDigest: "a".repeat(64),
            sources: [{ kind: "code", revision, path: code }],
          }),
          fence: async () => {},
          cleanup: async () => "completed",
        },
      },
    });
    runner.addHook("onClose", async () => host?.close());
    const dropped: string[] = [];
    if (interrupt === "reply")
      runner.addHook("onSend", async (request, reply, payload) => {
        if (request.method === "POST" && reply.statusCode === 200) {
          dropped.push(String(payload));
          reply.raw.destroy();
        }
        return payload;
      });
    const address = await runner.listen({ host: "127.0.0.1", port });
    port = Number(new URL(address).port);
    const client = createCommandRunnerClient(address, token, {
      keyId: "v1",
      key,
    });
    onTestFinished(async () => runner.close());
    return {
      runner,
      client,
      dropped,
      dispatch: () => processCommandExecution(db, job, client),
    };
  };
  return {
    ...review,
    start,
    checkoutRoot,
    execute,
    executeWithDestination,
    claimWorkbench,
    guest,
    canary,
    secretRoot,
    received: () => received,
  };
}

test.skipIf(!url)(
  "an approved command survives an Instance runner upgrade and needs both journals after a lost reply",
  { timeout: 20000 },
  async () => {
    const {
      start,
      receipt,
      read,
      author,
      reviewer,
      outsider,
      job,
      checkoutRoot,
      execute,
      claimWorkbench,
      executeWithDestination,
    } = await fixture(undefined, true);
    let instance = await start("reply");
    await expect(instance.dispatch()).rejects.toThrow();
    expect(instance.dropped).toHaveLength(1);
    const original = commandResultSchema.parse(
      JSON.parse(instance.dropped[0]!),
    );
    expect(execute).toHaveBeenCalledTimes(1);
    expect((await receipt()).execution).toMatchObject({
      operationId: job.operationId,
      state: "running",
      result: null,
    });
    await instance.runner.close();
    const path = join(checkoutRoot, "command-runtime", "runtime.sqlite");
    const identity = join(checkoutRoot, "command-runtime", "identity");
    const before = await readFile(identity, "utf8");
    await verifyRestoredJournal(checkoutRoot);
    const operations = join(checkoutRoot, "command-state");
    await rename(operations, `${operations}.lost`);
    const empty = await start();
    await expect(empty.dispatch()).rejects.toThrow(
      "workbench_operation_missing",
    );
    await empty.runner.close();
    await rename(operations, `${operations}.empty`);
    await rename(`${operations}.lost`, operations);
    instance = await start();
    await rename(path, `${path}.lost`);
    await expect(instance.dispatch()).rejects.toThrow(
      "workbench_journal_unavailable",
    );
    await rename(`${path}.lost`, path);
    using journal = new DatabaseSync(path);
    const saved = journal
      .prepare("SELECT result FROM guest_runs WHERE id=?")
      .get(job.operationId)!.result!;
    journal
      .prepare(
        "UPDATE guest_runs SET result=json_set(result,'$.exitCode',7) WHERE id=?",
      )
      .run(job.operationId);
    await expect(instance.dispatch()).rejects.toThrow(
      "workbench_journal_unavailable",
    );
    journal.prepare("DELETE FROM guest_runs WHERE id=?").run(job.operationId);
    await expect(instance.dispatch()).rejects.toThrow(
      "workbench_journal_unavailable",
    );
    expect((await receipt()).execution?.result).toBeNull();
    journal
      .prepare("INSERT INTO guest_runs VALUES(?,1,?)")
      .run(job.operationId, saved);
    await instance.dispatch();
    await instance.dispatch();
    const result = await receipt();
    expect(result.execution?.result).toEqual(original);
    for (const action of [
      "workbench_dispatched",
      "dispatch_unconfirmed",
      "operation_missing",
      "journal_unavailable",
      "finished",
    ])
      expect(
        result.audit.filter((event) => event.action === `command.${action}`),
      ).toEqual([
        expect.objectContaining({
          actorId: author.id,
          metadata: expect.objectContaining({ operationId: job.operationId }),
        }),
      ]);
    expect(result).toMatchObject({
      requestedByUserId: author.id,
      review: { reviewerUserId: reviewer.id },
      status: "completed",
      execution: {
        operationId: job.operationId,
        result: { exitCode: 0, stdout: { head: "once" } },
      },
    });
    expect((await read(outsider.cookie)).statusCode).toBe(404);
    expect(await readFile(identity, "utf8")).toBe(before);
    expect(claimWorkbench).toHaveBeenCalledTimes(1);
    expect(execute).toHaveBeenCalledTimes(1);
    expect(executeWithDestination).not.toHaveBeenCalled();
    expect(execute.mock.calls[0]?.[1]).toBeUndefined();
  },
);

test.skipIf(!url)(
  "a reviewed HTTPS read cannot change origin or retry after TLS failure and restart",
  async () => {
    let connections = 0;
    await using server = createServer((socket) => {
      connections++;
      socket.destroy();
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string")
      throw Error("missing listener");
    const destination = `https://127.0.0.1:${address.port}`;
    const {
      start,
      receipt,
      checkoutRoot,
      executeWithDestination,
      execute,
      reviewer,
    } = await fixture({ destination });
    const statuses: number[] = [];
    executeWithDestination.mockImplementation(
      async (_command, origin, read) => {
        for (const target of [
          "https://127.0.0.1:1/",
          `http://127.0.0.1:${address.port}/`,
          origin,
          origin,
        ])
          statuses.push((await read(target)).status);
        return {
          exitCode: 1,
          stdout: Buffer.alloc(0),
          stderr: Buffer.from("TLS failed"),
        };
      },
    );
    const first = await start();
    let approved!: CommandExecutionRequest;
    const send = first.client.execute;
    first.client.execute = async (body) => {
      approved = body;
      return send(body);
    };
    await first.dispatch();
    await first.runner.close();
    expect(statuses).toEqual([403, 403, 502, 403]);
    expect(executeWithDestination).toHaveBeenCalledTimes(1);
    expect(execute).not.toHaveBeenCalled();
    await verifyRestoredJournal(checkoutRoot);
    using journal = new DatabaseSync(
      join(checkoutRoot, "command-runtime", "runtime.sqlite"),
    );
    const read = createDestinationReader(journal);
    expect(
      await read(approved, destination, new AbortController().signal),
    ).toEqual({ status: 403 });
    await (await start()).dispatch();
    expect(connections).toBe(1);
    expect(await receipt()).toMatchObject({
      requestedDestination: destination,
      review: { reviewerUserId: reviewer.id },
      execution: { result: { exitCode: 1, stderr: { head: "TLS failed" } } },
    });
  },
);

test.skipIf(!url)(
  "a launch without a checkpoint stays unconfirmed across restart",
  async () => {
    const { start, execute, claimWorkbench, receipt } = await fixture();
    const first = await start("checkpoint");
    await expect(first.dispatch()).rejects.toThrow(
      "command_runner_unavailable",
    );
    await first.runner.close();
    const restarted = await start();
    await expect(restarted.dispatch()).rejects.toThrow(
      "command_runner_unavailable",
    );
    expect((await receipt()).execution).toMatchObject({
      state: "running",
      result: null,
    });
    expect(claimWorkbench).toHaveBeenCalledTimes(1);
    expect(execute).toHaveBeenCalledTimes(1);
  },
);

test.skipIf(!url)(
  "losing review access between dispatch and claim prevents launch even after access returns",
  async () => {
    const { start, execute, claimWorkbench, receipt, changeRole } =
      await fixture();
    const first = await start();
    const send = first.client.executeWorkbench!;
    first.client.executeWorkbench = async (body) => {
      expect((await changeRole("engineer", "viewer")).statusCode).toBe(200);
      return send(body);
    };
    await first.dispatch();
    expect((await receipt()).execution).toMatchObject({
      state: "failed",
      result: null,
    });
    expect((await changeRole("viewer", "engineer")).statusCode).toBe(200);
    await first.runner.close();
    await (await start()).dispatch();
    expect(claimWorkbench).toHaveBeenCalledTimes(1);
    expect(execute).not.toHaveBeenCalled();
  },
);

test.skipIf(!url)(
  "assigning a Personal runner between dispatch and claim prevents launch",
  async () => {
    const { start, execute, claimWorkbench, receipt, assignPersonalRunner } =
      await fixture();
    const first = await start();
    const send = first.client.executeWorkbench!;
    first.client.executeWorkbench = async (body) => {
      await assignPersonalRunner();
      return send(body);
    };
    await first.dispatch();
    expect(claimWorkbench).toHaveBeenCalledTimes(1);
    expect(execute).not.toHaveBeenCalled();
    expect((await receipt()).execution).toMatchObject({
      state: "failed",
      result: null,
    });
  },
);

test.skipIf(!url)(
  "revoking secret access after verification prevents delivery at launch",
  async () => {
    const { start, receipt, execute, setPolicy, guest } = await fixture({
      secretName,
    });
    const first = await start();
    vi.mocked(openCommandGuest).mockImplementationOnce(async () => {
      expect((await setPolicy([], [])).statusCode).toBe(200);
      return guest;
    });
    await expect(first.dispatch()).rejects.toThrow(
      "command_runner_unavailable",
    );
    expect(openCommandGuest).toHaveBeenCalledTimes(1);
    expect(execute).not.toHaveBeenCalled();
    await first.runner.close();
    expect((await setPolicy([], [secretName])).statusCode).toBe(200);
    await (await start()).dispatch();
    const denied = await receipt();
    expect(denied.execution).toMatchObject({ state: "failed", result: null });
    expect(denied.audit).toContainEqual(
      expect.objectContaining({ action: "command.verification_denied" }),
    );
    expect(execute).not.toHaveBeenCalled();
  },
);

test.skipIf(!url)(
  "only the approved execution gets the secret and its output stays withheld after restart",
  async () => {
    const {
      start,
      receipt,
      read,
      author,
      reviewer,
      outsider,
      job,
      checkoutRoot,
      execute,
      secretRoot,
      canary,
      received,
    } = await fixture({ secretName });
    const first = await start("reply");
    const send = first.client.execute;
    let approved!: CommandExecutionRequest;
    first.client.execute = async (body) => {
      approved = body;
      return send(body);
    };
    await expect(first.dispatch()).rejects.toThrow();
    expect(first.dropped).toHaveLength(1);
    expect(first.dropped[0]).not.toContain(canary);
    expect(received()).toBe(true);
    expect(execute.mock.calls[0]?.[1]?.every((byte) => byte === 0)).toBe(true);
    await first.runner.close();
    await verifyRestoredJournal(checkoutRoot);
    for (const file of [
      "command-runtime/runtime.sqlite",
      "command-state/operations.sqlite",
    ])
      expect((await readFile(join(checkoutRoot, file))).includes(canary)).toBe(
        false,
      );
    using journal = new DatabaseSync(
      join(checkoutRoot, "command-runtime", "runtime.sqlite"),
    );
    const deliver = vi.fn();
    await expect(
      createSecretDelivery(journal, secretRoot)(approved, deliver),
    ).rejects.toThrow("command_secret_unavailable");
    expect(deliver).not.toHaveBeenCalled();
    const restarted = await start();
    await restarted.dispatch();
    const result = await receipt();
    expect(result.execution?.result).toEqual(JSON.parse(first.dropped[0]!));
    expect(result).toMatchObject({
      requestedByUserId: author.id,
      review: { reviewerUserId: reviewer.id },
      status: "completed",
      execution: {
        operationId: job.operationId,
        result: {
          exitCode: 0,
          outputWithheld: "secret",
          stdout: { head: "", artifact: null },
          stderr: { head: "", artifact: null },
          changedFiles: { files: [] },
          diff: null,
        },
      },
    });
    expect((await read(author.cookie)).body).not.toContain(canary);
    expect((await read(reviewer.cookie)).body).not.toContain(canary);
    expect((await read(outsider.cookie)).statusCode).toBe(404);
    expect(execute).toHaveBeenCalledTimes(1);
  },
);
