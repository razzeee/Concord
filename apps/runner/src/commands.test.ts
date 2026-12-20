import { execFile } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import {
  cp,
  link,
  mkdir,
  mkdtemp,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { expect, test, vi } from "vitest";
import { differs, oracleProperty, pass } from "@tanstack/oracles";
import fc from "fast-check";
import {
  commandExecutionRequestSchema,
  commandLimits,
  commandRequestSchema,
  digestCommandRequest,
  type CommandResult,
} from "@concord/contracts";
import {
  commandBodyDigest,
  readRunnerCapabilities,
  signCommandRequest,
} from "@concord/commands/protocol";
import {
  createRunnerApp as createProductionRunnerApp,
  type RunnerAppOptions,
} from "./app.js";
import {
  initializeGuestJournal,
  verifyRestoredJournal,
} from "./command-bootstrap.js";
import { createHostCommandRuntime } from "./command-host-runtime.js";
import { createSecretDelivery } from "./command-secret.js";
import { createDestinationReader } from "./command-destination.js";
import {
  createRunnerAppWithStubAdmission,
  legacyCommandJournal,
} from "./command-runtime-fixtures.js";
import type { CommandRunnerOptions, CommandRuntime } from "./commands.js";

function createRunnerAppWithRuntimeStub(
  options: Omit<RunnerAppOptions, "commands"> & {
    commands?: Omit<CommandRunnerOptions, "runtime"> & {
      runtime?: Omit<CommandRuntime, "reconcile">;
    };
  },
) {
  return createRunnerAppWithStubAdmission({
    ...options,
    commands: options.commands
      ? {
          ...options.commands,
          runtime: options.commands.runtime
            ? {
                reconcile: async () => ({ state: "safe_to_create" }),
                ...options.commands.runtime,
              }
            : undefined,
          sources: {
            prepare: async () => {
              throw new Error("unexpected preparation");
            },
            recoverExecution: async (request) => ({
              version: "command-source-manifest-v1",
              executionOperationId: request.executionOperationId,
              descriptorDigest: "a".repeat(64),
              sources: [
                {
                  kind: "code",
                  revision: "a".repeat(40),
                  path: "/injected/code",
                },
              ],
            }),
            fence: async () => {},
            cleanup: async () => "completed",
            lock: async (_id, work) => work(undefined as never),
          },
        }
      : undefined,
  });
}

test("runner is unavailable without provisioning and rejects unsigned execution without calling runtime", async () => {
  const root = await mkdtemp(join(tmpdir(), "command-runner-"));
  const app = await createRunnerAppWithRuntimeStub({
    checkoutRoot: root,
    token: "a".repeat(32),
    logger: false,
  });
  try {
    expect(
      (
        await app.inject({
          url: "/capabilities",
          headers: { authorization: `Bearer ${"a".repeat(32)}` },
        })
      ).json(),
    ).toMatchObject({ execution: false, reason: "runtime_not_provisioned" });
    expect(
      (
        await app.inject({
          method: "POST",
          url: "/commands/executions",
          headers: { authorization: `Bearer ${"a".repeat(32)}` },
          payload: {},
        })
      ).statusCode,
    ).not.toBe(404);
  } finally {
    await app.close();
    await rm(root, { recursive: true, force: true });
  }
});

test("an unbound store refuses signed side effects but can replay a cached receipt", async () => {
  const fixture = await signedExecutionFixture();
  const root = await mkdtemp(join(tmpdir(), "command-unbound-route-"));
  const effect = vi.fn(async () => {
    throw new Error("unexpected unbound store effect");
  });
  const runtime = {
    available: async () => true,
    recover: effect,
    reconcile: effect,
    fenceStart: effect,
    execute: effect,
    cancel: effect,
  };
  const sources = {
    prepare: effect,
    recoverExecution: effect,
    fence: effect,
    cleanup: effect,
    lock: effect,
  };
  const options = {
    checkoutRoot: root,
    token: fixture.token,
    logger: false,
    commands: {
      signingKeys: { v1: fixture.key },
      runtime,
      sources,
      verifyDecision: effect,
    },
  };
  const app = await createProductionRunnerApp(options);
  try {
    expect((await app.inject(fixture.post())).statusCode).toBe(409);
    const cancel = {
      version: "command-cancellation-v1",
      requestOperationId: crypto.randomUUID(),
      executionOperationId: fixture.input.executionOperationId,
      policyDecisionId: fixture.input.policyDecisionId,
      commandDigest: fixture.input.commandDigest,
    };
    const body = JSON.stringify(cancel),
      route = `/commands/executions/${cancel.executionOperationId}/cancel`;
    expect(
      (
        await app.inject({
          method: "POST",
          url: route,
          payload: body,
          headers: {
            authorization: `Bearer ${fixture.token}`,
            "content-type": "application/json",
            ...signCommandRequest(
              { ...cancel, body, method: "POST", route },
              { keyId: "v1", key: fixture.key },
            ),
          },
        })
      ).statusCode,
    ).toBe(409);
    const db = new DatabaseSync(
      join(root, "command-state", "operations.sqlite"),
    );
    const receipt = {
      version: "command-not-started-v1",
      executionOperationId: fixture.input.executionOperationId,
      commandDigest: fixture.input.commandDigest,
      signedBodyDigest: commandBodyDigest(fixture.body),
      reason: "verification_denied",
      sourceCleanup: "pending",
    };
    db.prepare(
      "INSERT INTO operations(id,execution_id,action,digest,body,result) VALUES(?,?,'execute',?,?,?)",
    ).run(
      fixture.input.requestOperationId,
      fixture.input.executionOperationId,
      commandBodyDigest(fixture.body),
      fixture.body,
      JSON.stringify(receipt),
    );
    db.close();
    expect((await app.inject(fixture.post())).json()).toEqual(receipt);
    expect(effect).not.toHaveBeenCalled();
  } finally {
    await app.close();
    await rm(root, { recursive: true, force: true });
  }
});

async function signedExecutionFixture() {
  const id = crypto.randomUUID(),
    key = Buffer.alloc(32, 7).toString("base64"),
    token = "a".repeat(32);
  const command = commandRequestSchema.parse({
    version: "command-request-v1",
    workspaceId: id,
    analysisSessionId: id,
    attemptId: id,
    commandRequestId: id,
    generation: 1,
    command: {
      executable: "git",
      arguments: ["status", "--short"],
      workingDirectory: ".",
    },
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
        connectionId: id,
        sourceGeneration: 1,
        snapshotId: id,
        revision: "a".repeat(40),
      },
    ],
    limits: commandLimits,
    network: "none",
    secrets: [],
    resultContractVersion: "command-result-v1",
  });
  const input = commandExecutionRequestSchema.parse({
    version: "command-execution-v1",
    requestOperationId: id,
    executionOperationId: id,
    executionId: id,
    command,
    commandDigest: await digestCommandRequest(command),
    policyDecisionId: id,
    policy: {
      outcome: "allow",
      policyVersion: "command-policy-v1",
      ruleId: "command.git-read-only",
      reason: "read_only_git",
      limits: commandLimits,
    },
    reviewId: null,
    objectPrefix: `workspaces/${id}/sessions/${id}/commands/${id}/executions/${id}`,
  });
  const body = JSON.stringify(input);
  return {
    input,
    body,
    token,
    key,
    post: (payload = body, binding = input) => ({
      method: "POST" as const,
      url: "/commands/executions",
      payload,
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
        ...signCommandRequest(
          {
            ...binding,
            body: payload,
            method: "POST",
            route: "/commands/executions",
          },
          { keyId: "v1", key },
        ),
      },
    }),
  };
}

async function scopedFixture() {
  const { input } = await signedExecutionFixture();
  const reviewed = {
    ...input,
    reviewId: crypto.randomUUID(),
    policy: {
      ...input.policy,
      outcome: "approval_required",
      ruleId: "command.git-local-review",
      reason: "local_git_requires_review",
    },
  };
  const grant = {
    reviewId: reviewed.reviewId,
    operationId: input.executionOperationId,
    commandDigest: input.commandDigest,
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
  };
  return { reviewed, grant };
}

test("a secret cannot alias another workspace's file or be delivered twice after restart", async () => {
  const { reviewed, grant } = await scopedFixture();
  const body = commandExecutionRequestSchema.parse({
    ...reviewed,
    secretGrant: { ...grant, executionId: reviewed.executionId, name: "TOKEN" },
  });
  const root = await mkdtemp(join(tmpdir(), "scoped-secret-"));
  try {
    const workspace = join(root, body.command.workspaceId);
    await mkdir(workspace);
    const other = join(root, crypto.randomUUID());
    await mkdir(other);
    const file = join(workspace, "TOKEN");
    await writeFile(join(other, "TOKEN"), "other");
    await link(join(other, "TOKEN"), file);
    const path = join(root, "uses.sqlite");
    const receive = vi.fn(async (bytes: number[]) => {
      expect(Buffer.from(bytes).toString()).toBe("fixture");
    });
    {
      using db = new DatabaseSync(path);
      const deliver = createSecretDelivery(db, root);
      await expect(deliver(body, receive)).rejects.toThrow(
        "command_secret_unavailable",
      );
      await rm(file);
      await writeFile(file, "fixture");
      await deliver(body, receive);
    }
    using reopened = new DatabaseSync(path);
    await expect(
      createSecretDelivery(reopened, root)(body, receive),
    ).rejects.toThrow("command_secret_unavailable");
    expect(receive).toHaveBeenCalledTimes(1);
    expect(receive.mock.calls[0]![0]).toEqual(Array(7).fill(0));
  } finally {
    await rm(root, { recursive: true });
  }
});

test("only the reviewed command can spend the HTTPS read, even when TLS fails", async () => {
  const { reviewed, grant } = await scopedFixture();
  let connections = 0;
  await using server = createServer((socket) => {
    connections++;
    socket.destroy();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw Error("missing listener");
  const origin = `https://127.0.0.1:${address.port}`;
  const body = commandExecutionRequestSchema.parse({
    ...reviewed,
    destinationGrant: { ...grant, origin },
  });
  using db = new DatabaseSync(":memory:");
  const read = createDestinationReader(db);
  const signal = new AbortController().signal;
  expect(await read(body, "https://localhost/", signal)).toEqual({
    status: 403,
  });
  expect(
    await read(
      {
        ...body,
        command: { ...body.command, workspaceId: crypto.randomUUID() },
      },
      origin,
      signal,
    ),
  ).toEqual({ status: 403 });
  expect(await read(body, origin, signal)).toEqual({ status: 502 });
  expect(await read(body, origin, signal)).toEqual({ status: 403 });
  expect(connections).toBe(1);
});

test.each(["claim", "denial", "cancellation", "cleanup"])(
  "interrupted Workbench %s fences redispatch across restart",
  async (phase) => {
    const { input, token, key } = await signedExecutionFixture();
    const root = await mkdtemp(join(tmpdir(), "workbench-restart-"));
    await initializeGuestJournal(root, "fresh");
    const id = input.executionOperationId;
    const body = {
      ...input,
      version: "workbench-execution-v1",
      requestedByUserId: id,
      capture: {
        threadId: id,
        baseChecksum: "a".repeat(64),
        worktreeChecksum: "b".repeat(64),
        reviewDiffChecksum: "c".repeat(64),
        baseBytes: 1,
        worktreeBytes: 1,
      },
    };
    const claimWorkbench = vi.fn(async () => {
      if (phase === "claim") throw Error("response lost");
      if (phase === "denial") return { verified: false };
      return { verified: true, verificationDigest: "b".repeat(64) };
    });
    const empty = { head: "", tail: "", artifact: null, omittedBytes: 0 };
    const now = new Date().toISOString();
    let launch!: () => void, interrupt!: () => void;
    const launched = new Promise<void>((resolve) => {
      launch = resolve;
    });
    const interrupted = new Promise<void>((resolve) => {
      interrupt = resolve;
    });
    const cancellationId = crypto.randomUUID();
    let blocked = false;
    const options = {
      checkoutRoot: root,
      token,
      logger: false,
      commands: {
        signingKeys: { v1: key },
        claimWorkbench,
        workbench: {
          available: async () => true,
          reconcile: async () => {
            if (blocked) throw Error("cleanup blocked");
          },
          execute: async (
            _body: unknown,
            claim: () => Promise<string | null>,
            checkpoint: (receipt: CommandResult) => void,
          ) => {
            const verificationDigest = await claim();
            if (!verificationDigest) return;
            if (phase === "cancellation") {
              launch();
              await interrupted;
              throw Error("guest lost");
            }
            checkpoint({
              version: "command-result-v1",
              executionOperationId: id,
              commandDigest: input.commandDigest,
              verificationDigest,
              state: "cancelled",
              reason: "cancelled",
              exitCode: null,
              signal: null,
              limits: commandLimits,
              runtime: {
                kind: "qemu-kvm",
                imageDigest: `sha256:${"a".repeat(64)}`,
              },
              stdout: empty,
              stderr: empty,
              diff: null,
              changedFiles: { complete: false, files: [] },
              cleanup: "completed",
              startedAt: now,
              completedAt: now,
            });
            blocked = true;
            throw Error("cleanup interrupted");
          },
          cancel: async () => {
            interrupt();
            return { state: "unknown" as const };
          },
        },
      },
    };
    let app = await createProductionRunnerApp(options);
    const post = (cancel = false, recover = false) => {
      const route = cancel
        ? `/commands/executions/${id}/cancel`
        : recover
          ? "/commands/workbench-executions/recover"
          : "/commands/workbench-executions";
      const binding = cancel
        ? {
            version: "command-cancellation-v1",
            requestOperationId: cancellationId,
            executionOperationId: id,
            policyDecisionId: id,
            commandDigest: input.commandDigest,
          }
        : body;
      const payload = JSON.stringify(binding);
      return app.inject({
        method: "POST",
        url: route,
        payload,
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
          ...signCommandRequest(
            { ...binding, body: payload, method: "POST", route },
            { keyId: "v1", key },
          ),
        },
      });
    };
    try {
      expect((await post(false, true)).json()).toEqual({
        error: { code: "workbench_operation_missing" },
      });
      expect(claimWorkbench).not.toHaveBeenCalled();
      const first = post().then((response) => response.statusCode);
      if (phase === "cancellation") {
        await launched;
        expect((await post(true)).statusCode).toBe(503);
      }
      expect(await first).toBe(phase === "denial" ? 200 : 500);
      await app.close();
      app = await createProductionRunnerApp(options);
      const identity = join(root, "command-runtime", "identity");
      await rename(identity, `${identity}.lost`);
      expect((await post(false, true)).json()).toEqual({
        error: { code: "workbench_journal_unavailable" },
      });
      await rename(`${identity}.lost`, identity);
      if (phase === "denial") {
        expect((await post()).json()).toMatchObject({
          version: "command-not-started-v1",
          reason: "verification_denied",
        });
        expect((await post(true)).json()).toEqual({
          accepted: true,
          started: false,
        });
      } else if (phase === "cleanup") {
        expect((await post()).statusCode).toBe(503);
        blocked = false;
        const restored = await post(false, true);
        expect(restored.json()).toMatchObject({
          state: "cancelled",
          cleanup: "completed",
        });
        expect((await post()).body).toBe(restored.body);
        await verifyRestoredJournal(root);
        const journal = new DatabaseSync(
          join(root, "command-runtime", "runtime.sqlite"),
        );
        try {
          journal
            .prepare("UPDATE guest_runs SET result='{}' WHERE id=?")
            .run(id);
          expect((await post(false, true)).statusCode).toBe(424);
          await expect(verifyRestoredJournal(root)).rejects.toThrow(
            "command_receipt_mismatch",
          );
          journal.prepare("DELETE FROM guest_runs WHERE id=?").run(id);
          expect((await post()).statusCode).toBe(424);
          await expect(verifyRestoredJournal(root)).rejects.toThrow(
            "command_receipt_missing",
          );
          journal
            .prepare("INSERT INTO guest_runs VALUES(?,1,?)")
            .run(id, restored.body);
        } finally {
          journal.close();
        }
        expect((await post(true)).json()).toEqual({
          accepted: true,
          started: true,
        });
      } else {
        expect((await post(true)).statusCode).toBe(503);
        expect((await post(false, true)).json()).toEqual({
          error: { code: "workbench_dispatch_unconfirmed" },
        });
        expect((await post()).statusCode).toBe(409);
      }
      expect(claimWorkbench).toHaveBeenCalledTimes(1);
    } finally {
      await app.close();
      await rm(root, { recursive: true });
    }
  },
);

test("missing guest image disables execution even with signing, verification and an initialized journal", async () => {
  const root = await mkdtemp(join(tmpdir(), "guest-unavailable-"));
  try {
    vi.stubEnv("CONCORD_WORKBENCH_GUEST_DIR", join(root, "missing"));
    vi.stubEnv("CONCORD_WORKBENCH_GUEST_SHA256", "a".repeat(128));
    vi.stubEnv("CONCORD_ARTIFACT_DIR", root);
    await expect(createHostCommandRuntime({ root })).rejects.toThrow();
    await initializeGuestJournal(root, "fresh");
    const runtime = await createHostCommandRuntime({ root });
    const fixture = await signedExecutionFixture();
    const app = await createProductionRunnerApp({
      checkoutRoot: root,
      token: fixture.token,
      logger: false,
      commands: {
        signingKeys: { v1: fixture.key },
        verifyDecision: async () => ({
          verified: true,
          verificationDigest: "a".repeat(64),
        }),
        runtime,
      },
    });
    try {
      const response = await app.inject({
        url: "/capabilities",
        headers: { authorization: `Bearer ${fixture.token}` },
      });
      expect(response.json()).toMatchObject({
        execution: false,
        reason: "runtime_unavailable",
      });
      const endpoint = await app.listen({ host: "127.0.0.1", port: 0 });
      const { stdout } = await promisify(execFile)(
        process.execPath,
        [
          fileURLToPath(
            new URL("../../../scripts/runner-status.mjs", import.meta.url),
          ),
        ],
        { env: { RUNNER_URL: endpoint, RUNNER_TOKEN: fixture.token } },
      );
      expect(stdout.trim()).toBe("Instance runner: runtime_unavailable");
      expect((await app.inject(fixture.post())).statusCode).toBe(503);
    } finally {
      await app.close();
      await runtime?.close();
    }
  } finally {
    vi.unstubAllEnvs();
    await rm(root, { recursive: true, force: true });
  }
});

test("signed HTTP admission retains receipts and rolls back conflicting operations on restart", async () => {
  const fixture = await signedExecutionFixture();
  const root = await mkdtemp(join(tmpdir(), "command-finalized-route-"));
  const execute = vi.fn(async (): Promise<CommandResult> => {
    throw new Error("unexpected execution");
  });
  const verifyDecision = vi.fn(async () => ({ verified: false }));
  const options = {
    checkoutRoot: root,
    token: fixture.token,
    logger: false,
    commands: {
      signingKeys: { v1: fixture.key },
      verifyDecision,
      runtime: {
        execute,
        available: async () => true,
        recover: async () => null,
        reconcile: async () => ({ state: "safe_to_create" as const }),
        fenceStart: async () => ({ state: "unknown" as const }),
        cancel: async () => ({ state: "not_started" as const }),
      },
    },
  };
  let app: Awaited<ReturnType<typeof createProductionRunnerApp>> | undefined;
  try {
    await initializeGuestJournal(root, "fresh");
    app = await createProductionRunnerApp(options);
    const first = await app.inject(fixture.post());
    expect(first.statusCode, first.body).toBe(200);
    expect(first.json()).toMatchObject({
      version: "command-not-started-v1",
      reason: "verification_denied",
    });
    await app.close();
    app = await createProductionRunnerApp(options);
    expect((await app.inject(fixture.post())).json()).toEqual({
      ...first.json(),
      sourceCleanup: "completed",
    });

    const db = new DatabaseSync(
      join(root, "command-state", "operations.sqlite"),
    );
    try {
      const nonceCount = () =>
        db.prepare("SELECT count(*) AS total FROM nonces").get()?.total;
      const before = nonceCount();
      expect(
        (await app.inject(fixture.post(`${fixture.body}\n`))).statusCode,
      ).toBe(409);
      expect(nonceCount()).toBe(before);
      expect((await app.inject(fixture.post())).json()).toMatchObject({
        version: "command-not-started-v1",
        signedBodyDigest: commandBodyDigest(fixture.body),
      });
      const nextOperationId = crypto.randomUUID();
      const newDelivery = {
        ...fixture.input,
        executionOperationId: nextOperationId,
        requestOperationId: nextOperationId,
      };
      db.exec("DELETE FROM runtime_binding");
      const beforeUnbound = nonceCount();
      expect(
        (
          await app.inject(
            fixture.post(JSON.stringify(newDelivery), newDelivery),
          )
        ).statusCode,
      ).toBe(409);
      expect(nonceCount()).toBe(beforeUnbound);
      expect(
        db
          .prepare("SELECT 1 FROM execution_admissions WHERE execution_id=?")
          .get(nextOperationId),
      ).toBeUndefined();
    } finally {
      db.close();
    }
    expect(verifyDecision).toHaveBeenCalledTimes(1);
    expect(execute).not.toHaveBeenCalled();
  } finally {
    await app?.close();
    await rm(root, { recursive: true, force: true });
  }
});

test("permanent verification denial fences a never-started execution across restart while transient failure remains retryable", async () => {
  const fixture = await signedExecutionFixture();
  const root = await mkdtemp(join(tmpdir(), "command-denied-"));
  const runtime = {
    available: vi.fn(async () => true),
    recover: async () => null,
    fenceStart: async () => ({ state: "unknown" as const }),
    execute: vi.fn(async (): Promise<CommandResult> => {
      throw new Error("must not execute");
    }),
    cancel: async () => ({ state: "not_started" as const }),
  };
  const verifyDecision = vi.fn(async (): Promise<unknown> => ({
    verified: false,
  }));
  verifyDecision.mockRejectedValueOnce(new Error("temporary API outage"));
  const options = {
    checkoutRoot: root,
    token: fixture.token,
    logger: false,
    commands: { signingKeys: { v1: fixture.key }, runtime, verifyDecision },
  };
  let app = await createRunnerAppWithRuntimeStub(options);
  try {
    expect((await app.inject(fixture.post())).statusCode).toBe(503);
    runtime.available.mockResolvedValue(false);
    const rejected = await app.inject(fixture.post());
    expect(rejected.statusCode, rejected.body).toBe(200);
    expect(rejected.json()).toEqual({
      version: "command-not-started-v1",
      executionOperationId: fixture.input.executionOperationId,
      commandDigest: fixture.input.commandDigest,
      signedBodyDigest: commandBodyDigest(fixture.body),
      reason: "verification_denied",
      sourceCleanup: "pending",
    });
    await app.close();
    app = await createRunnerAppWithRuntimeStub(options);
    verifyDecision.mockResolvedValue({
      verified: true,
      verificationDigest: "b".repeat(64),
    });
    expect((await app.inject(fixture.post())).json()).toEqual({
      ...rejected.json(),
      sourceCleanup: "completed",
    });
    expect(verifyDecision).toHaveBeenCalledTimes(2);
    expect(runtime.execute).not.toHaveBeenCalled();
  } finally {
    await app.close();
    await rm(root, { recursive: true, force: true });
  }
});

test("a permanent denial wins against a concurrent late verification grant on another runner instance", async () => {
  const fixture = await signedExecutionFixture();
  const root = await mkdtemp(join(tmpdir(), "command-verification-race-"));
  let release = () => {},
    entered = () => {};
  const barrier = new Promise<void>((resolve) => {
    release = resolve;
  });
  const ready = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const runtime = {
    available: async () => true,
    recover: async () => null,
    fenceStart: async () => ({ state: "unknown" as const }),
    execute: vi.fn(async (): Promise<CommandResult> => {
      throw new Error("must not start after denial");
    }),
    cancel: async () => ({ state: "not_started" as const }),
  };
  const options = { checkoutRoot: root, token: fixture.token, logger: false };
  const first = await createRunnerAppWithRuntimeStub({
    ...options,
    commands: {
      signingKeys: { v1: fixture.key },
      runtime,
      verifyDecision: async () => {
        entered();
        await barrier;
        return { verified: true, verificationDigest: "b".repeat(64) };
      },
    },
  });
  const second = await createRunnerAppWithRuntimeStub({
    ...options,
    commands: {
      signingKeys: { v1: fixture.key },
      runtime,
      verifyDecision: async () => ({ verified: false }),
    },
  });
  try {
    const pending = first.inject(fixture.post());
    await ready;
    const denied = await second.inject(fixture.post());
    expect(denied.json()).toMatchObject({
      version: "command-not-started-v1",
      reason: "verification_denied",
    });
    release();
    expect((await pending).json()).toEqual(denied.json());
    expect(runtime.execute).not.toHaveBeenCalled();
  } finally {
    release();
    await first.close();
    await second.close();
    await rm(root, { recursive: true, force: true });
  }
});

function signedCancellation(
  fixture: Awaited<ReturnType<typeof signedExecutionFixture>>,
) {
  const cancellation = {
    version: "command-cancellation-v1",
    requestOperationId: crypto.randomUUID(),
    executionOperationId: fixture.input.executionOperationId,
    policyDecisionId: fixture.input.policyDecisionId,
    commandDigest: fixture.input.commandDigest,
  };
  const body = JSON.stringify(cancellation);
  const route = `/commands/executions/${cancellation.executionOperationId}/cancel`;
  return () => ({
    method: "POST" as const,
    url: route,
    payload: body,
    headers: {
      authorization: `Bearer ${fixture.token}`,
      "content-type": "application/json",
      ...signCommandRequest(
        { ...cancellation, body, method: "POST", route },
        { keyId: "v1", key: fixture.key },
      ),
    },
  });
}

test("cancellation after the grant-before-launch crash gap requires authoritative runtime proof, not recover null", async () => {
  const fixture = await signedExecutionFixture();
  const root = await mkdtemp(join(tmpdir(), "command-cancel-gap-"));
  let cancellationState: "unknown" | "not_started" = "unknown";
  const runtime = {
    available: vi.fn(async () => true),
    recover: vi.fn(async () => null),
    fenceStart: async () => ({ state: "unknown" as const }),
    execute: vi.fn(async (): Promise<CommandResult> => {
      throw new Error("crash before sandbox allocation");
    }),
    cancel: vi.fn(async () => ({ state: cancellationState })),
  };
  const verifyDecision = vi.fn(async (): Promise<unknown> => ({
    verified: true,
    verificationDigest: "b".repeat(64),
  }));
  const options = {
    checkoutRoot: root,
    token: fixture.token,
    logger: false,
    commands: { signingKeys: { v1: fixture.key }, runtime, verifyDecision },
  };
  let app = await createRunnerAppWithRuntimeStub(options);
  const cancellation = signedCancellation(fixture);
  const cancel = () => app.inject(cancellation());
  try {
    expect((await app.inject(fixture.post())).statusCode).toBe(503);
    await app.close();
    app = await createRunnerAppWithRuntimeStub(options);
    runtime.available.mockResolvedValue(false);
    verifyDecision.mockResolvedValue({ verified: false });
    expect((await cancel()).statusCode).toBe(503);
    expect((await app.inject(fixture.post())).statusCode).toBe(503);
    expect(runtime.execute).toHaveBeenCalledTimes(1);
    cancellationState = "not_started";
    expect((await cancel()).json()).toEqual({ accepted: true, started: false });
    await app.close();
    app = await createRunnerAppWithRuntimeStub(options);
    const stopped = await app.inject(fixture.post());
    expect(stopped.statusCode).toBe(200);
    expect(stopped.json()).toMatchObject({
      version: "command-not-started-v1",
      reason: "cancelled",
    });
    expect(runtime.execute).toHaveBeenCalledTimes(1);
    expect(verifyDecision).toHaveBeenCalledTimes(2);
  } finally {
    await app.close();
    await rm(root, { recursive: true, force: true });
  }
});

test.each([false, true])(
  "revocation after grant-before-launch crash terminalizes without user cancellation, immediate proof=%s",
  async (immediate) => {
    const fixture = await signedExecutionFixture();
    const root = await mkdtemp(join(tmpdir(), "command-revoked-gap-"));
    let runtimeState: "unknown" | "not_started" = immediate
      ? "not_started"
      : "unknown";
    const runtime = {
      available: vi.fn(async () => true),
      recover: vi.fn(async () => null),
      execute: vi.fn(async (): Promise<CommandResult> => {
        throw new Error("crash before sandbox allocation");
      }),
      fenceStart: vi.fn(async () => ({ state: runtimeState })),
      cancel: vi.fn(async () => ({ state: "unknown" as const })),
    };
    const verifyDecision = vi.fn(async (): Promise<unknown> => ({
      verified: true,
      verificationDigest: "b".repeat(64),
    }));
    const options = {
      checkoutRoot: root,
      token: fixture.token,
      logger: false,
      commands: { signingKeys: { v1: fixture.key }, runtime, verifyDecision },
    };
    let app = await createRunnerAppWithRuntimeStub(options);
    try {
      expect((await app.inject(fixture.post())).statusCode).toBe(503);
      await app.close();
      app = await createRunnerAppWithRuntimeStub(options);
      runtime.available.mockResolvedValue(false);
      verifyDecision.mockResolvedValue({ verified: false });
      const denied = await app.inject(fixture.post());
      expect(denied.statusCode, denied.body).toBe(immediate ? 200 : 503);
      if (immediate)
        expect(denied.json()).toMatchObject({
          version: "command-not-started-v1",
          reason: "verification_denied",
        });
      expect(runtime.fenceStart).toHaveBeenCalledWith(fixture.input);
      expect(runtime.execute).toHaveBeenCalledTimes(1);
      expect(runtime.cancel).not.toHaveBeenCalled();
      await app.close();
      app = await createRunnerAppWithRuntimeStub(options);
      // Restoring access cannot resurrect the operation while its durable
      // revocation fence is awaiting authoritative runtime reconciliation.
      verifyDecision.mockResolvedValue({
        verified: true,
        verificationDigest: "b".repeat(64),
      });
      runtimeState = "not_started";
      const stopped = await app.inject(fixture.post());
      expect(stopped.statusCode, stopped.body).toBe(200);
      expect(stopped.json()).toEqual({
        version: "command-not-started-v1",
        executionOperationId: fixture.input.executionOperationId,
        commandDigest: fixture.input.commandDigest,
        signedBodyDigest: commandBodyDigest(fixture.body),
        reason: "verification_denied",
        sourceCleanup: immediate ? "completed" : "pending",
      });
      await app.close();
      app = await createRunnerAppWithRuntimeStub(options);
      expect((await app.inject(fixture.post())).json()).toEqual({
        ...stopped.json(),
        sourceCleanup: "completed",
      });
      expect(runtime.execute).toHaveBeenCalledTimes(1);
      expect(runtime.fenceStart).toHaveBeenCalledTimes(immediate ? 1 : 2);
      expect(runtime.cancel).not.toHaveBeenCalled();
      expect(verifyDecision).toHaveBeenCalledTimes(2);
    } finally {
      await app.close();
      await rm(root, { recursive: true, force: true });
    }
  },
);

function completedReceipt(
  fixture: Awaited<ReturnType<typeof signedExecutionFixture>>,
): CommandResult {
  const artifact = (name: string) => ({
    bucket: "concord-results",
    key: `${fixture.input.objectPrefix}/${name}`,
    bytes: 0,
    mediaType: "application/octet-stream" as const,
    checksum:
      "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
  });
  return {
    version: "command-result-v1",
    executionOperationId: fixture.input.executionOperationId,
    commandDigest: fixture.input.commandDigest,
    verificationDigest: "b".repeat(64),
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
    sourceCleanup: "completed",
  };
}

oracleProperty({
  id: "command-retry",
  owns: ["src/commands.ts#registerCommandRoutes"],
  law: {
    statement:
      "One operation launches at most once. Retries preserve the first terminal outcome even after a lost response, cancellation or runner restart.",
    authority: "Signed retries and cancellation in commands.test.ts",
    limits:
      "One signed execution with simulated verification. The runtime can report a launch before its receipt is available.",
  },
  histories: {
    arbitrary: fc.array(
      fc.constantFrom(
        "approve" as const,
        "deny" as const,
        "interrupt" as const,
        "pending" as const,
        "receipt" as const,
        "cancel" as const,
        "restart" as const,
      ),
      { minLength: 1, maxLength: 7 },
    ),
    fixed: [
      {
        name: "retry and cancel after launch before the receipt is available",
        history: [
          "pending",
          "restart",
          "approve",
          "cancel",
          "restart",
          "approve",
          "receipt",
        ],
      },
      {
        name: "denial after a launch cannot replace its pending receipt",
        history: ["pending", "deny", "restart", "receipt", "deny"],
      },
      {
        name: "lost reply before restart",
        history: ["interrupt", "restart", "cancel", "approve", "approve"],
      },
      {
        name: "cancel before delivery",
        history: ["cancel", "restart", "approve", "cancel"],
      },
      {
        name: "denial survives approval",
        history: ["deny", "restart", "approve"],
      },
    ],
    runs: 10,
    fixedSeeds: [42],
  },
  async driver(history, observe) {
    const fixture = await signedExecutionFixture();
    const cancel = signedCancellation(fixture);
    const root = await mkdtemp(join(tmpdir(), "command-retry-"));
    let launches = 0;
    let receipt: CommandResult | null = null;
    let approved = true;
    let delivery: "interrupt" | "pending" | "normal" = "normal";
    const runtime: CommandRuntime = {
      available: async () => true,
      reconcile: async () => ({
        state: launches ? "existing" : "safe_to_create",
      }),
      recover: async () => receipt,
      fenceStart: async () => ({ state: launches ? "started" : "not_started" }),
      cancel: async () => ({ state: launches ? "started" : "not_started" }),
      execute: async (_request, _digest, _sources, launch) => {
        await launch(async () => {
          launches++;
        });
        if (delivery === "pending") throw new Error("Runtime receipt pending");
        receipt = completedReceipt(fixture);
        if (delivery === "interrupt") throw new Error("Lost runtime reply");
        return receipt;
      },
    };
    const open = () =>
      createRunnerAppWithRuntimeStub({
        checkoutRoot: root,
        token: fixture.token,
        logger: false,
        commands: {
          signingKeys: { v1: fixture.key },
          runtime,
          verifyDecision: async () =>
            approved
              ? { verified: true, verificationDigest: "b".repeat(64) }
              : { verified: false },
        },
      });
    let app = await open();
    try {
      for (const step of [...history, "approve", "restart", "approve"]) {
        if (step === "restart") {
          await app.close();
          app = await open();
          continue;
        }
        if (step === "receipt") {
          if (launches && !receipt) receipt = completedReceipt(fixture);
          continue;
        }
        approved = step !== "deny";
        delivery = step === "pending" || step === "interrupt" ? step : "normal";
        const response = await app.inject(
          step === "cancel" ? cancel() : fixture.post(),
        );
        const body = response.json();
        observe(step, {
          launches,
          status: response.statusCode,
          outcome:
            step === "cancel" ? body.started : (body.state ?? body.reason),
        });
      }
    } finally {
      await app.close();
      await rm(root, { recursive: true, force: true });
    }
  },
  model(history) {
    const requests = [...history, "approve", "approve"].filter(
      (step) => step !== "restart",
    );
    const firstRequest = requests.findIndex((step) => step !== "receipt");
    const first = requests[firstRequest];
    const outcome =
      first === "cancel"
        ? "cancelled"
        : first === "deny"
          ? "verification_denied"
          : "completed";
    const started = outcome === "completed";
    const ready = requests.indexOf("receipt", firstRequest);
    return requests.flatMap((step, i) => {
      if (step === "receipt") return [];
      const pending = first === "pending" && (ready < 0 || i < ready);
      const unavailable =
        (i === firstRequest && first === "interrupt") ||
        (pending && step !== "cancel");
      return {
        checkpoint: step,
        value: {
          launches: Number(started),
          status: unavailable ? 503 : 200,
          outcome:
            step === "cancel" ? started : unavailable ? undefined : outcome,
        },
      };
    });
  },
  check(_, trace, expected) {
    return (
      differs("retry", "stable receipt and launch count", trace, expected) ??
      pass
    );
  },
});

test.each([false, true])(
  "denied re-verification preserves an existing sandbox receipt, immediately collectable=%s",
  async (immediate) => {
    const fixture = await signedExecutionFixture();
    const root = await mkdtemp(join(tmpdir(), "command-revoked-existing-"));
    const receipt = completedReceipt(fixture);
    let collected: CommandResult | null = null;
    const runtime = {
      available: vi.fn(async () => true),
      recover: vi.fn(async () => collected),
      execute: vi.fn(async (): Promise<CommandResult> => {
        throw new Error("lost connection after sandbox creation");
      }),
      fenceStart: vi.fn(async () => {
        if (immediate) collected = receipt;
        return { state: "started" as const };
      }),
      cancel: vi.fn(async () => ({ state: "unknown" as const })),
    };
    const verifyDecision = vi.fn(async (): Promise<unknown> => ({
      verified: true,
      verificationDigest: "b".repeat(64),
    }));
    const options = {
      checkoutRoot: root,
      token: fixture.token,
      logger: false,
      commands: { signingKeys: { v1: fixture.key }, runtime, verifyDecision },
    };
    let app = await createRunnerAppWithRuntimeStub(options);
    try {
      expect((await app.inject(fixture.post())).statusCode).toBe(503);
      await app.close();
      app = await createRunnerAppWithRuntimeStub(options);
      runtime.available.mockResolvedValue(false);
      verifyDecision.mockResolvedValue({ verified: false });
      const denied = await app.inject(fixture.post());
      expect(runtime.fenceStart).toHaveBeenCalledWith(fixture.input);
      if (immediate) {
        expect(denied.statusCode, denied.body).toBe(200);
        expect(denied.json()).toEqual(receipt);
      } else {
        expect(denied.statusCode).toBe(503);
        expect(denied.json()).not.toHaveProperty(
          "version",
          "command-not-started-v1",
        );
        verifyDecision.mockResolvedValue({
          verified: true,
          verificationDigest: "b".repeat(64),
        });
        expect((await app.inject(fixture.post())).statusCode).toBe(503);
        collected = receipt;
      }
      await app.close();
      app = await createRunnerAppWithRuntimeStub(options);
      expect((await app.inject(fixture.post())).json()).toEqual(receipt);
      expect(runtime.execute).toHaveBeenCalledTimes(1);
      expect(runtime.cancel).not.toHaveBeenCalled();
      expect(verifyDecision).toHaveBeenCalledTimes(2);
    } finally {
      await app.close();
      await rm(root, { recursive: true, force: true });
    }
  },
);

test.each(["verification", "launch"])(
  "cancellation fences an in-flight %s before a sandbox exists",
  async (phase) => {
    const fixture = await signedExecutionFixture();
    const root = await mkdtemp(join(tmpdir(), "command-cancel-race-"));
    let release = () => {},
      entered = () => {},
      fenced = false,
      sandboxStarts = 0;
    const barrier = new Promise<void>((resolve) => {
      release = resolve;
    });
    const ready = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const runtime = {
      available: async () => true,
      recover: async () => null,
      fenceStart: async () => ({ state: "unknown" as const }),
      execute: vi.fn(async (): Promise<CommandResult> => {
        entered();
        await barrier;
        if (fenced) throw new Error("runtime launch was durably fenced");
        sandboxStarts += 1;
        throw new Error("unexpected sandbox creation");
      }),
      cancel: async () => {
        fenced = true;
        return { state: "not_started" as const };
      },
    };
    const app = await createRunnerAppWithRuntimeStub({
      checkoutRoot: root,
      token: fixture.token,
      logger: false,
      commands: {
        signingKeys: { v1: fixture.key },
        runtime,
        verifyDecision: async () => {
          if (phase === "verification") {
            entered();
            await barrier;
          }
          return { verified: true, verificationDigest: "b".repeat(64) };
        },
      },
    });
    try {
      const execution = app.inject(fixture.post());
      await ready;
      const cancellation = {
        version: "command-cancellation-v1",
        requestOperationId: crypto.randomUUID(),
        executionOperationId: fixture.input.executionOperationId,
        policyDecisionId: fixture.input.policyDecisionId,
        commandDigest: fixture.input.commandDigest,
      };
      const body = JSON.stringify(cancellation),
        route = `/commands/executions/${cancellation.executionOperationId}/cancel`;
      const cancelled = await app.inject({
        method: "POST",
        url: route,
        payload: body,
        headers: {
          authorization: `Bearer ${fixture.token}`,
          "content-type": "application/json",
          ...signCommandRequest(
            { ...cancellation, body, method: "POST", route },
            { keyId: "v1", key: fixture.key },
          ),
        },
      });
      expect(cancelled.json()).toEqual({ accepted: true, started: false });
      release();
      expect((await execution).json()).toMatchObject({
        version: "command-not-started-v1",
        reason: "cancelled",
      });
      expect(sandboxStarts).toBe(0);
      expect(runtime.execute).toHaveBeenCalledTimes(phase === "launch" ? 1 : 0);
    } finally {
      release();
      await app.close();
      await rm(root, { recursive: true, force: true });
    }
  },
);

test("signed retries retain nonce and operation history across restart and never bypass recorded verification", async () => {
  const root = await mkdtemp(join(tmpdir(), "command-replay-"));
  const id = crypto.randomUUID(),
    key = Buffer.alloc(32, 7).toString("base64"),
    token = "a".repeat(32);
  const command = commandRequestSchema.parse({
    version: "command-request-v1",
    workspaceId: id,
    analysisSessionId: id,
    attemptId: id,
    commandRequestId: id,
    generation: 1,
    command: {
      executable: "node",
      arguments: ["-e", "1"],
      workingDirectory: ".",
    },
    sources: ["context", "code"].map((kind) => ({
      kind,
      availability: "unavailable",
      connectionId: null,
      sourceGeneration: null,
      snapshotId: null,
      revision: null,
    })),
    limits: commandLimits,
    network: "none",
    secrets: [],
    resultContractVersion: "command-result-v1",
  });
  const objectPrefix = `workspaces/${id}/sessions/${id}/commands/${id}/executions/${id}`;
  const input = commandExecutionRequestSchema.parse({
    version: "command-execution-v1",
    requestOperationId: id,
    executionOperationId: id,
    executionId: id,
    command,
    commandDigest: await digestCommandRequest(command),
    policyDecisionId: id,
    policy: {
      outcome: "approval_required",
      policyVersion: "command-policy-v1",
      ruleId: "command.local-tool-review",
      reason: "local_tool_requires_review",
      limits: commandLimits,
    },
    reviewId: id,
    objectPrefix,
  });
  const artifact = (name: string) => ({
    bucket: "concord-results",
    key: `${objectPrefix}/${name}`,
    bytes: 0,
    mediaType: "application/octet-stream" as const,
    checksum:
      "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
  });
  const result: CommandResult = {
    version: "command-result-v1",
    executionOperationId: id,
    commandDigest: input.commandDigest,
    verificationDigest: "b".repeat(64),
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
  result.sourceCleanup = "completed";
  const runtime = {
    available: async () => true,
    recover: vi.fn(async (): Promise<CommandResult | null> => null),
    fenceStart: async () => ({ state: "unknown" as const }),
    execute: vi.fn(async () => result),
    cancel: vi.fn<CommandRuntime["cancel"]>(async () => ({ state: "started" })),
  };
  const verifyDecision = vi.fn(async () => ({
    verified: true,
    verificationDigest: "b".repeat(64),
  }));
  const options = {
    checkoutRoot: root,
    token,
    logger: false,
    commands: { signingKeys: { v1: key }, runtime, verifyDecision },
  };
  let app = await createRunnerAppWithRuntimeStub(options);
  const body = JSON.stringify(input);
  const headers = {
    authorization: `Bearer ${token}`,
    "content-type": "application/json",
    ...signCommandRequest(
      { ...input, body, method: "POST", route: "/commands/executions" },
      { keyId: "v1", key },
    ),
  };
  try {
    const first = await app.inject({
      method: "POST",
      url: "/commands/executions",
      headers,
      payload: body,
    });
    expect(first.statusCode, first.body).toBe(200);
    expect(first.json()).toMatchObject({ exitCode: 17, state: "completed" });
    expect(runtime.execute).toHaveBeenCalledTimes(1);
    expect(verifyDecision).toHaveBeenCalledTimes(1);
    await app.close();
    const restored = join(root, "restore");
    await cp(join(root, "command-state"), join(restored, "command-state"), {
      recursive: true,
    });
    const { state, journal } = await legacyCommandJournal(restored);
    journal
      .prepare("INSERT INTO executions VALUES(?,'complete',0,?)")
      .run(id, JSON.stringify(result));
    journal.close();
    state.close();
    await initializeGuestJournal(restored, "upgrade");
    const offline = await createProductionRunnerApp({
      ...options,
      checkoutRoot: restored,
      commands: { signingKeys: { v1: key } },
    });
    try {
      const endpoint = await offline.listen({ host: "127.0.0.1", port: 0 });
      expect(await readRunnerCapabilities(endpoint, token, 3000)).toEqual({
        runnerKind: "instance",
        execution: false,
        reason: "runtime_not_provisioned",
      });
      const request = {
        method: "POST" as const,
        url: "/commands/executions",
        payload: body,
      };
      expect((await offline.inject({ ...request, headers })).statusCode).toBe(
        409,
      );
      const replay = await offline.inject({
        ...request,
        headers: {
          ...headers,
          ...signCommandRequest(
            { ...input, body, method: "POST", route: request.url },
            { keyId: "v1", key },
          ),
        },
      });
      expect(replay.json()).toEqual(result);
      using restoredJournal = new DatabaseSync(
        join(restored, "command-runtime", "runtime.sqlite"),
      );
      restoredJournal
        .prepare(
          "UPDATE guest_runs SET result=json_set(result,'$.exitCode',0) WHERE id=?",
        )
        .run(id);
      const inconsistent = await offline.inject({
        ...request,
        headers: {
          ...headers,
          ...signCommandRequest(
            { ...input, body, method: "POST", route: request.url },
            { keyId: "v1", key },
          ),
        },
      });
      expect(inconsistent.statusCode).toBe(424);
    } finally {
      await offline.close();
    }
    app = await createRunnerAppWithRuntimeStub(options);
    expect(
      (
        await app.inject({
          method: "POST",
          url: "/commands/executions",
          headers,
          payload: body,
        })
      ).statusCode,
    ).toBe(409);
    const fresh = {
      ...headers,
      ...signCommandRequest(
        { ...input, body, method: "POST", route: "/commands/executions" },
        { keyId: "v1", key },
      ),
    };
    expect(
      (
        await app.inject({
          method: "POST",
          url: "/commands/executions",
          headers: fresh,
          payload: body,
        })
      ).statusCode,
    ).toBe(200);
    expect(runtime.execute).toHaveBeenCalledTimes(1);
    const altered = JSON.stringify({ ...input, reviewId: crypto.randomUUID() });
    const changed = {
      ...headers,
      ...signCommandRequest(
        {
          ...input,
          body: altered,
          method: "POST",
          route: "/commands/executions",
        },
        { keyId: "v1", key },
      ),
    };
    expect(
      (
        await app.inject({
          method: "POST",
          url: "/commands/executions",
          headers: changed,
          payload: altered,
        })
      ).statusCode,
    ).toBe(409);
    const cancellation = {
      version: "command-cancellation-v1",
      requestOperationId: crypto.randomUUID(),
      executionOperationId: id,
      policyDecisionId: crypto.randomUUID(),
      commandDigest: input.commandDigest,
    };
    const cancelBody = JSON.stringify(cancellation),
      cancelRoute = `/commands/executions/${id}/cancel`;
    const cancelHeaders = {
      ...headers,
      ...signCommandRequest(
        {
          ...cancellation,
          body: cancelBody,
          method: "POST",
          route: cancelRoute,
        },
        { keyId: "v1", key },
      ),
    };
    expect(
      (
        await app.inject({
          method: "POST",
          url: cancelRoute,
          headers: cancelHeaders,
          payload: cancelBody,
        })
      ).statusCode,
    ).toBe(409);
    expect(runtime.cancel).not.toHaveBeenCalled();
    const recoveryId = crypto.randomUUID();
    const recovery = {
      ...input,
      requestOperationId: recoveryId,
      executionOperationId: recoveryId,
    };
    const recoveryBody = JSON.stringify(recovery);
    const retryHeaders = () => ({
      ...headers,
      ...signCommandRequest(
        {
          ...recovery,
          body: recoveryBody,
          method: "POST",
          route: "/commands/executions",
        },
        { keyId: "v1", key },
      ),
    });
    runtime.execute.mockRejectedValueOnce(new Error("secret-runtime-error"));
    const failed = await app.inject({
      method: "POST",
      url: "/commands/executions",
      headers: retryHeaders(),
      payload: recoveryBody,
    });
    expect(failed.statusCode).toBe(503);
    expect(failed.body).not.toContain("secret-runtime-error");
    await app.close();
    app = await createRunnerAppWithRuntimeStub(options);
    runtime.recover.mockResolvedValueOnce({
      ...result,
      executionOperationId: recoveryId,
    });
    verifyDecision.mockRejectedValueOnce(
      new Error("authorization now revoked"),
    );
    const recovered = await app.inject({
      method: "POST",
      url: "/commands/executions",
      headers: retryHeaders(),
      payload: recoveryBody,
    });
    expect(recovered.statusCode, recovered.body).toBe(200);
    expect(runtime.execute).toHaveBeenCalledTimes(2);
    const neverStartedId = crypto.randomUUID();
    runtime.cancel.mockResolvedValueOnce({ state: "not_started" });
    const stop = {
      version: "command-cancellation-v1",
      requestOperationId: crypto.randomUUID(),
      executionOperationId: neverStartedId,
      policyDecisionId: input.policyDecisionId,
      commandDigest: input.commandDigest,
    };
    const stopBody = JSON.stringify(stop),
      stopRoute = `/commands/executions/${neverStartedId}/cancel`;
    const stopped = await app.inject({
      method: "POST",
      url: stopRoute,
      payload: stopBody,
      headers: {
        ...headers,
        ...signCommandRequest(
          { ...stop, body: stopBody, method: "POST", route: stopRoute },
          { keyId: "v1", key },
        ),
      },
    });
    expect(stopped.json()).toEqual({ accepted: true, started: false });
    expect(runtime.cancel).toHaveBeenCalledTimes(1);
    await app.close();
    app = await createRunnerAppWithRuntimeStub(options);
    verifyDecision.mockReset().mockResolvedValue({
      verified: true,
      verificationDigest: "b".repeat(64),
    });
    const late = {
        ...input,
        requestOperationId: neverStartedId,
        executionOperationId: neverStartedId,
      },
      lateBody = JSON.stringify(late);
    expect(
      (
        await app.inject({
          method: "POST",
          url: "/commands/executions",
          payload: lateBody,
          headers: {
            ...headers,
            ...signCommandRequest(
              {
                ...late,
                body: lateBody,
                method: "POST",
                route: "/commands/executions",
              },
              { keyId: "v1", key },
            ),
          },
        })
      ).json(),
    ).toMatchObject({ version: "command-not-started-v1", reason: "cancelled" });
    expect(runtime.execute).toHaveBeenCalledTimes(2);
  } finally {
    await app.close();
    await rm(root, { recursive: true, force: true });
  }
});
