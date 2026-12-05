import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import {
  commandSourcePreparationSchema,
  digestCommandSourceDescriptor,
  commandExecutionRequestSchema,
  commandRequestSchema,
  commandLimits,
  digestCommandRequest,
  type CommandResult,
} from "@concord/contracts";
import {
  signCommandRequest,
  commandBodyDigest,
} from "@concord/commands/protocol";
import { createRunnerAppWithStubAdmission } from "./command-runtime-fixtures.js";
import { CommandSourceError } from "./command-sources.js";
import { withCommandLock } from "./command-source-lock.js";
import { CommandSourceDeadline } from "./command-source-deadline.js";

test("signed preparation verifies independently and never journals credential bytes, including WAL", async () => {
  const root = await mkdtemp(join(tmpdir(), "command-preparation-")),
    id = crypto.randomUUID(),
    key = Buffer.alloc(32, 8).toString("base64");
  const descriptor = {
    version: "command-source-descriptor-v1",
    workspaceId: id,
    analysisSessionId: id,
    attemptId: id,
    commandRequestId: id,
    executionId: id,
    executionOperationId: id,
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
        revision: "c".repeat(40),
        url: "https://git.example.test/app",
      },
    ],
  };
  const input = commandSourcePreparationSchema.parse({
    version: "command-source-preparation-v1",
    requestOperationId: crypto.randomUUID(),
    executionOperationId: id,
    policyDecisionId: id,
    commandDigest: "a".repeat(64),
    executionBodyDigest: "b".repeat(64),
    descriptor,
    descriptorDigest: await digestCommandSourceDescriptor(descriptor),
    credentials: [
      {
        kind: "code",
        connectionId: id,
        credential: { token: "DO-NOT-PERSIST-PREPARATION-CANARY" },
      },
    ],
  });
  let verified = false;
  const prepare = vi.fn(async () => {
    expect(verified).toBe(true);
    return {
      version: "command-source-manifest-v1" as const,
      executionOperationId: id,
      descriptorDigest: input.descriptorDigest,
      sources: [
        {
          kind: "code" as const,
          revision: "c".repeat(40),
          path: "/private/not-for-receipts",
        },
      ],
    };
  });
  const app = await createRunnerAppWithStubAdmission({
    token: "runner-token-12345678901234567890",
    checkoutRoot: root,
    logger: false,
    commands: {
      signingKeys: { v1: key },
      verifyPreparation: async () => {
        verified = true;
        return { verified: true, verificationDigest: "d".repeat(64) };
      },
      sources: {
        prepare,
        recoverExecution: async () => null,
        fence: async () => {},
        cleanup: async () => "completed",
        lock: async (_id, work) => work(undefined as never),
      },
    },
  });
  const route = `/commands/executions/${id}/prepare`;
  const post = (value: unknown) => {
    const body = JSON.stringify(value);
    return app.inject({
      method: "POST",
      url: route,
      payload: body,
      headers: {
        authorization: "Bearer runner-token-12345678901234567890",
        "content-type": "application/json",
        ...signCommandRequest(
          {
            ...commandSourcePreparationSchema.parse(value),
            method: "POST",
            route,
            body,
          },
          { keyId: "v1", key },
        ),
      },
    });
  };
  try {
    const response = await post(input);
    expect(response.statusCode, response.body).toBe(200);
    expect(response.json()).toMatchObject({
      version: "command-source-preparation-result-v1",
      state: "prepared",
      descriptorDigest: input.descriptorDigest,
    });
    expect(response.body).not.toMatch(/CANARY|private|git.example/);
    expect((await post(input)).json()).toEqual(response.json());
    expect(prepare).toHaveBeenCalledTimes(1);
    expect((await post({ ...input, credentials: [] })).statusCode).toBe(409);
    const retryable = { ...input, requestOperationId: crypto.randomUUID() };
    prepare.mockRejectedValueOnce(
      new CommandSourceError("source_credentials_rejected", true),
    );
    const failed = await post(retryable);
    expect(failed.json()).toMatchObject({
      version: "command-source-delivery-failure-v1",
      retryable: true,
    });
    expect((await post(retryable)).json()).toEqual(failed.json());
    expect(prepare).toHaveBeenCalledTimes(2);
    for (const file of await readdir(join(root, "command-state")))
      expect(
        (await readFile(join(root, "command-state", file))).includes(
          Buffer.from("DO-NOT-PERSIST-PREPARATION-CANARY"),
        ),
        file,
      ).toBe(false);
  } finally {
    await app.close();
    await rm(root, { recursive: true, force: true });
  }
});

test.each(["materializer", "verification"])(
  "an obsolete %s failure cannot fence a newer prepared delivery",
  async (failureAt) => {
    const root = await mkdtemp(join(tmpdir(), "command-obsolete-")),
      id = crypto.randomUUID(),
      key = Buffer.alloc(32, 8).toString("base64"),
      token = "runner-token-12345678901234567890";
    const descriptor = {
      version: "command-source-descriptor-v1",
      workspaceId: id,
      analysisSessionId: id,
      attemptId: id,
      commandRequestId: id,
      executionId: id,
      executionOperationId: id,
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
          revision: "c".repeat(40),
          url: "https://git.example.test/app",
        },
      ],
    };
    const older = commandSourcePreparationSchema.parse({
      version: "command-source-preparation-v1",
      requestOperationId: crypto.randomUUID(),
      executionOperationId: id,
      policyDecisionId: id,
      commandDigest: "a".repeat(64),
      executionBodyDigest: "b".repeat(64),
      descriptor,
      descriptorDigest: await digestCommandSourceDescriptor(descriptor),
      credentials: [],
    });
    const newer = { ...older, requestOperationId: crypto.randomUUID() };
    let release = () => {},
      entered = () => {},
      published = false;
    const paused = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const resume = new Promise<void>((resolve) => {
      release = resolve;
    });
    const manifest = {
      version: "command-source-manifest-v1" as const,
      executionOperationId: id,
      descriptorDigest: older.descriptorDigest,
      sources: [
        {
          kind: "code" as const,
          revision: "c".repeat(40),
          path: "/private/code",
        },
      ],
    };
    const fence = vi.fn(async () => {
      published = false;
    });
    const options = {
      token,
      checkoutRoot: root,
      logger: false,
      commands: {
        signingKeys: { v1: key },
        verifyPreparation: async (
          _decision: string,
          request: import("@concord/contracts").CommandPreparationVerification,
        ) => {
          if (
            failureAt === "verification" &&
            request.requestOperationId === older.requestOperationId
          ) {
            entered();
            await resume;
            return { verified: false };
          }
          return { verified: true, verificationDigest: "d".repeat(64) };
        },
        sources: {
          prepare: async (request: typeof older) => {
            if (request.requestOperationId === older.requestOperationId) {
              entered();
              await resume;
              throw new CommandSourceError("source_unsafe");
            }
            published = true;
            return manifest;
          },
          recoverExecution: async () => (published ? manifest : null),
          fence,
          cleanup: async () => "completed" as const,
          lock: <T>(
            execution: string,
            work: Parameters<typeof withCommandLock<T>>[2],
          ) => withCommandLock(root, execution, work),
        },
      },
    };
    const first = await createRunnerAppWithStubAdmission(options),
      second = await createRunnerAppWithStubAdmission(options);
    const route = `/commands/executions/${id}/prepare`;
    const post = (app: typeof first, input: typeof older) => {
      const body = JSON.stringify(input);
      return app.inject({
        method: "POST",
        url: route,
        payload: body,
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
          ...signCommandRequest(
            { ...input, method: "POST", route, body },
            { keyId: "v1", key },
          ),
        },
      });
    };
    const pending = post(first, older);
    try {
      await paused;
      expect((await post(second, newer)).json()).toMatchObject({
        state: "prepared",
      });
      release();
      expect((await pending).json()).toMatchObject({
        version: "command-source-delivery-failure-v1",
        retryable: false,
      });
      expect(fence).not.toHaveBeenCalled();
      expect(published).toBe(true);
      expect((await post(second, newer)).json()).toMatchObject({
        state: "prepared",
      });
    } finally {
      release();
      await pending;
      await first.close();
      await second.close();
      await rm(root, { recursive: true, force: true });
    }
  },
);

test.each(["initial", "publication"])(
  "the preparation pass deadline includes %s verification and cannot restart",
  async (phase) => {
    const root = await mkdtemp(
        join(tmpdir(), "command-verification-deadline-"),
      ),
      id = crypto.randomUUID(),
      key = Buffer.alloc(32, 8).toString("base64"),
      token = "runner-token-12345678901234567890";
    const descriptor = {
      version: "command-source-descriptor-v1",
      workspaceId: id,
      analysisSessionId: id,
      attemptId: id,
      commandRequestId: id,
      executionId: id,
      executionOperationId: id,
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
          revision: "c".repeat(40),
          url: "https://git.example.test/app",
        },
      ],
    };
    const input = commandSourcePreparationSchema.parse({
      version: "command-source-preparation-v1",
      requestOperationId: crypto.randomUUID(),
      executionOperationId: id,
      policyDecisionId: id,
      commandDigest: "a".repeat(64),
      executionBodyDigest: "b".repeat(64),
      descriptor,
      descriptorDigest: await digestCommandSourceDescriptor(descriptor),
      credentials: [],
    });
    const controller = new AbortController(),
      deadline = new CommandSourceDeadline(240_000, controller.signal);
    let release = () => {},
      entered = () => {};
    const resume = new Promise<void>((resolve) => {
        release = resolve;
      }),
      blocked = new Promise<void>((resolve) => {
        entered = resolve;
      });
    let verifications = 0;
    const prepare = vi.fn(
      async (
        _input: typeof input,
        verify: (signal: AbortSignal) => Promise<void> = async () => {},
        scope?: CommandSourceDeadline,
      ) => {
        expect(scope).toBe(deadline);
        await scope!.verify(verify);
        return {
          version: "command-source-manifest-v1" as const,
          executionOperationId: id,
          descriptorDigest: input.descriptorDigest,
          sources: [
            {
              kind: "code" as const,
              revision: "c".repeat(40),
              path: "/private/code",
            },
          ],
        };
      },
    );
    const app = await createRunnerAppWithStubAdmission({
      token,
      checkoutRoot: root,
      logger: false,
      commands: {
        signingKeys: { v1: key },
        preparationDeadline: () => deadline,
        verifyPreparation: async () => {
          verifications++;
          if (phase === "initial" || verifications === 2) {
            entered();
            await resume;
          }
          return { verified: true, verificationDigest: "d".repeat(64) };
        },
        sources: {
          prepare,
          recoverExecution: async () => null,
          fence: async () => {},
          cleanup: async () => "completed",
          lock: async (_id, work) => work(undefined as never),
        },
      },
    });
    const route = `/commands/executions/${id}/prepare`,
      body = JSON.stringify(input);
    const pending = app.inject({
      method: "POST",
      url: route,
      payload: body,
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
        ...signCommandRequest(
          { ...input, method: "POST", route, body },
          { keyId: "v1", key },
        ),
      },
    });
    try {
      await blocked;
      controller.abort();
      release();
      expect((await pending).json()).toMatchObject({
        version: "command-source-delivery-failure-v1",
        reason: "source_deadline_exceeded",
        retryable: true,
      });
      expect(prepare).toHaveBeenCalledTimes(phase === "initial" ? 0 : 1);
    } finally {
      release();
      await pending;
      await app.close();
      await rm(root, { recursive: true, force: true });
    }
  },
);

test.each(["unknown", "safe_to_create", "existing"] as const)(
  "only authoritative safe-to-create history requests preparation, history=%s",
  async (history) => {
    const root = await mkdtemp(join(tmpdir(), "command-history-")),
      id = crypto.randomUUID(),
      key = Buffer.alloc(32, 4).toString("base64"),
      token = "runner-token-12345678901234567890";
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
      network: "none",
      secrets: [],
      limits: commandLimits,
      resultContractVersion: "command-result-v1",
    });
    const request = commandExecutionRequestSchema.parse({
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
    const execute = vi.fn(async (): Promise<CommandResult> => {
      throw new Error("unexpected fresh launch");
    });
    let runtimeState: "unknown" | "not_started" | "started" =
      history === "existing" ? "started" : "unknown";
    const options = {
      token,
      checkoutRoot: root,
      logger: false,
      commands: {
        signingKeys: { v1: key },
        runtime: {
          available: async () => true,
          reconcile: async () => ({ state: history }),
          recover: async () => null,
          execute,
          fenceStart: async () => ({ state: runtimeState }),
          cancel: async () => ({ state: "unknown" as const }),
        },
        verifyDecision: async () => ({
          verified: true,
          verificationDigest: "b".repeat(64),
        }),
      },
    };
    let app = await createRunnerAppWithStubAdmission(options);
    const post = (
      route: string,
      input: {
        requestOperationId: string;
        executionOperationId: string;
        policyDecisionId: string;
      },
    ) => {
      const body = JSON.stringify(input);
      return app.inject({
        method: "POST",
        url: route,
        payload: body,
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
          ...signCommandRequest(
            { ...input, method: "POST", route, body },
            { keyId: "v1", key },
          ),
        },
      });
    };
    try {
      const response = await post("/commands/executions", request);
      expect(response.statusCode).toBe(
        history === "safe_to_create" ? 200 : 503,
      );
      if (history === "safe_to_create")
        expect(response.json()).toMatchObject({
          version: "command-preparation-required-v1",
        });
      const failure = {
        version: "command-source-failure-v1",
        requestOperationId: crypto.randomUUID(),
        executionOperationId: id,
        policyDecisionId: id,
        commandDigest: request.commandDigest,
        executionBodyDigest: commandBodyDigest(JSON.stringify(request)),
        descriptorDigest: "c".repeat(64),
        reason: "source_credentials_unavailable",
      };
      const route = `/commands/executions/${id}/prepare/fail`;
      expect((await post(route, failure)).json()).toMatchObject({
        state: history === "existing" ? "existing" : "pending",
        sourceCleanup: "pending",
      });
      await app.close();
      app = await createRunnerAppWithStubAdmission(options);
      expect((await post("/commands/executions", request)).statusCode).toBe(
        503,
      );
      if (history === "existing") {
        expect(execute).not.toHaveBeenCalled();
        return;
      }
      runtimeState = "not_started";
      expect((await post(route, failure)).json()).toMatchObject({
        state: "not_started",
        sourceCleanup: "completed",
        failureBodyDigest: commandBodyDigest(JSON.stringify(failure)),
      });
      expect(
        (await post("/commands/executions", request)).json(),
      ).toMatchObject({
        version: "command-not-started-v1",
        reason: failure.reason,
        sourceCleanup: "completed",
      });
      expect(execute).not.toHaveBeenCalled();
    } finally {
      await app.close();
      await rm(root, { recursive: true, force: true });
    }
  },
);
