import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import {
  commandExecutionRequestSchema,
  commandLimits,
  commandRequestSchema,
  digestCommandRequest,
} from "@concord/contracts";
import { createCommandPool } from "./command-pool.js";
import { createCommandRuntime } from "./command-runtime.js";
import {
  inventory,
  runtimeBinding,
  attestationFixture,
  podmanContainerFixture as containerFixture,
} from "./command-runtime-fixtures.js";
import {
  PodmanCommandError as DockerCommandError,
  type CommandPodman as CommandDocker,
} from "./command-podman.js";
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { createRuntimeSocketCheck } from "./command-socket.js";

async function fixture() {
  const id = crypto.randomUUID();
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
  return commandExecutionRequestSchema.parse({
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
}
const image = `example/command@sha256:${"b".repeat(64)}`;
const sources = {
  fence: vi.fn(async () => {}),
  cleanup: vi.fn(async () => "completed" as const),
};
function dockerFixture() {
  return {
    list: vi.fn(async () => []),
    identity: vi.fn(async () => ({
      engineKind: "rootless-podman" as const,
      version: "5.8.4" as const,
      runtime: "crun-1.28" as const,
    })),
    image: vi.fn(async () => `sha256:${"b".repeat(64)}`),
    inspect: vi.fn<CommandDocker["inspect"]>(async () => null),
    create: vi.fn<CommandDocker["create"]>(async () => "c".repeat(64)),
    start: vi.fn(async () => {}),
    remove: vi.fn(async () => {}),
    control: vi.fn<CommandDocker["control"]>(async () => Buffer.from("{}")),
  };
}

async function runtimeFixture(slots = 1, socket?: () => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), "runtime-review-"));
  const pool = await createCommandPool(
    join(root, "pool"),
    {
      ...inventory,
      slots: Array.from({ length: slots }, (_, i) => ({
        ...inventory.slots[0]!,
        id: `slot-0${i + 1}`,
        path: `${inventory.workspaceRoot}/slot-0${i + 1}`,
        projectId: 10001 + i,
      })),
    },
    async () => true,
  );
  await pool.verify();
  const request = await fixture(),
    docker = dockerFixture();
  let clock = Date.now(),
    configurationDigest = "",
    container: ReturnType<typeof containerFixture> | null = null;
  const objects = new Map<string, Buffer>();
  const store = {
    bucket: "command-results",
    put: vi.fn(async (key: string, bytes: Uint8Array) => {
      objects.set(key, Buffer.from(bytes));
    }),
    get: async (artifact: { key: string }) => objects.get(artifact.key)!,
    close: () => {},
  };
  docker.create.mockImplementation(async (spec) => {
    container = containerFixture(spec);
    return container.Id;
  });
  docker.inspect.mockImplementation(async () => container);
  docker.remove.mockImplementation(async () => {
    container = null;
  });
  const report = () => ({
    version: "command-supervisor-v1",
    operation: request.executionOperationId,
    configurationDigest,
    state: "terminal",
    reason: "process_exited",
    exitCode: 0,
    signal: null,
    startedAt: "2026-09-07T00:00:00.000Z",
    completedAt: "2026-09-07T00:00:01.000Z",
    stdoutBytes: 1,
    stderrBytes: 1,
    diffBytes: 1,
    stdoutChecksum: createHash("sha256").update("x").digest("hex"),
    stderrChecksum: createHash("sha256").update("x").digest("hex"),
    diffChecksum: createHash("sha256").update("x").digest("hex"),
    changedFiles: { complete: true, files: [] },
  });
  const control: CommandDocker["control"] = async (_name, input) => {
    if (input.action === "attest") return attestationFixture(input);
    if (input.action === "configure")
      configurationDigest = String(input.configurationDigest);
    if (input.action === "status") return Buffer.from(JSON.stringify(report()));
    if (input.action === "read-artifact") return Buffer.from("x");
    return Buffer.from('{"accepted":true}');
  };
  docker.control.mockImplementation(control);
  const options = {
    root,
    podman: docker,
    pool,
    image,
    sources,
    store,
    ready: async () => true,
    now: () => clock,
    ...(await runtimeBinding(root, pool, docker.identity)),
    ...(socket ? { checkSocket: socket } : {}),
  };
  let runtime = await createCommandRuntime(options);
  const prepared = {
    version: "command-source-manifest-v1" as const,
    executionOperationId: request.executionOperationId,
    descriptorDigest: "e".repeat(64),
    sources: [{ kind: "code" as const, revision: "a".repeat(40), path: root }],
  };
  return {
    get runtime() {
      return runtime;
    },
    options,
    request,
    prepared,
    docker,
    store,
    pool,
    control,
    report,
    advance: (ms = 300001) => {
      clock += ms;
    },
    restart: async () => {
      await runtime.close();
      runtime = await createCommandRuntime(options);
    },
    start: () =>
      runtime.execute(request, "d".repeat(64), prepared, async (create) =>
        create(),
      ),
    recover: () => runtime.recover(request, "d".repeat(64)),
    close: async () => {
      await runtime.close();
      pool.close();
      await rm(root, { recursive: true, force: true });
    },
  };
}

test("repeated status transport failure never acknowledges unread output or removes a running sandbox", async () => {
  const f = await runtimeFixture();
  f.docker.control.mockImplementation(async (name, input, max) => {
    if (input.action === "status") throw new Error("pids prevent docker exec");
    return f.control(name, input, max);
  });
  try {
    await expect(f.start()).rejects.toThrow();
    for (let i = 0; i < 6; i++) {
      f.advance();
      expect(await f.recover()).toBeNull();
    }
    expect(f.docker.remove).not.toHaveBeenCalled();
    expect(
      f.docker.control.mock.calls.some(
        ([, request]) => request.action === "ack-collected",
      ),
    ).toBe(false);
    f.docker.control.mockImplementation(f.control);
    f.advance();
    expect(await f.recover()).toMatchObject({
      state: "completed",
      stdout: { artifact: { bytes: 1 } },
    });
  } finally {
    await f.close();
  }
});

test("the attested configure and status exchange keep a destination bound to its execution", async () => {
  const f = await runtimeFixture();
  const id = f.request.executionOperationId;
  const origin = "https://packages.example.org";
  const command = commandRequestSchema.parse({
    ...f.request.command,
    command: {
      executable: "node",
      arguments: ["index.js"],
      workingDirectory: ".",
    },
  });
  const digest = await digestCommandRequest(command);
  Object.assign(f.request, {
    command,
    commandDigest: digest,
    reviewId: id,
    policy: {
      outcome: "approval_required",
      policyVersion: "command-policy-v1",
      ruleId: "command.local-tool-review",
      reason: "local_tool_requires_review",
      limits: commandLimits,
    },
    destinationGrant: {
      origin,
      operationId: id,
      reviewId: id,
      commandDigest: digest,
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    },
  });
  let answered = false;
  f.docker.control.mockImplementation(async (name, input, max) => {
    if (input.action === "configure") expect(input.destination).toBe(origin);
    if (input.action === "status" && !answered)
      return Buffer.from(
        JSON.stringify({
          ...f.report(),
          state: "running",
          destinationRequest: { id: 1, url: "https://different.example.org/" },
        }),
      );
    if (input.action === "destination-response") {
      expect(input).toMatchObject({
        operation: id,
        destinationResponse: { id: 1, status: 403 },
      });
      answered = true;
    }
    return f.control(name, input, max);
  });
  try {
    await expect(f.start()).rejects.toThrow("command_runtime_pending");
    expect(answered).toBe(true);
    f.advance();
    expect(await f.recover()).toMatchObject({
      state: "completed",
      commandDigest: digest,
    });
  } finally {
    await f.close();
  }
});

test("runtime independently rejects ineligible identities before reconciliation, fencing or allocation", async () => {
  const f = await runtimeFixture();
  f.options.admission.assert = async () => {
    throw new Error("missing admission");
  };
  try {
    expect(await f.runtime.reconcile(f.request)).toEqual({ state: "unknown" });
    await expect(f.start()).rejects.toThrow();
    await expect(f.runtime.fenceStart(f.request)).rejects.toThrow();
    await expect(f.recover()).rejects.toThrow();
    expect(f.docker.inspect).not.toHaveBeenCalled();
    expect(f.docker.create).not.toHaveBeenCalled();
    expect(f.docker.remove).not.toHaveBeenCalled();
  } finally {
    await f.close();
  }
});

test("invalid preconfiguration evidence cannot reach configure", async () => {
  const f = await runtimeFixture();
  f.docker.control.mockImplementation(async (name, input, limit) =>
    input.action === "attest"
      ? Buffer.from("{}")
      : f.control(name, input, limit),
  );
  try {
    await expect(f.start()).rejects.toThrow();
    expect(
      f.docker.control.mock.calls.some(
        ([, input]) => input.action === "configure",
      ),
    ).toBe(false);
    expect(f.docker.create).toHaveBeenCalledTimes(1);
  } finally {
    await f.close();
  }
});

test("rejected socket prevents startup sweeps, recovery, absence proof, control and removal", async () => {
  let mode = 0o600;
  const socket = createRuntimeSocketCheck({
    socket: inventory.socket,
    uid: inventory.serviceUid,
    gid: inventory.serviceGid,
    inspect: async () => ({
      uid: inventory.serviceUid,
      gid: inventory.serviceGid,
      mode,
      dev: 1,
      ino: 1,
      ctimeMs: 1,
      isSocket: () => true,
    }),
    identity: async () => ({}),
    verifyJournal: async () => {},
    invalidate: () => {},
  });
  const f = await runtimeFixture(1, socket);
  try {
    f.docker.control.mockImplementation(async (name, input, max) => {
      if (input.action === "status") throw Error("unread");
      return f.control(name, input, max);
    });
    await expect(f.start()).rejects.toThrow();
    f.docker.inspect.mockClear();
    f.docker.control.mockClear();
    f.docker.remove.mockClear();
    mode = 0o666;
    f.advance();
    expect(await f.recover()).toBeNull();
    expect(await f.runtime.reconcile(f.request)).toEqual({ state: "existing" });
    expect(await f.runtime.fenceStart(f.request)).toEqual({ state: "unknown" });
    await expect(createCommandRuntime(f.options)).rejects.toThrow(
      "command_socket_untrusted",
    );
    expect(f.docker.inspect).not.toHaveBeenCalled();
    expect(f.docker.control).not.toHaveBeenCalled();
    expect(f.docker.remove).not.toHaveBeenCalled();
  } finally {
    await f.close();
  }
});

test.each(["authority", "image", "lease"])(
  "trusted replacement during async %s invalidates allocation before intent or lease",
  async (phase) => {
    let inode = 1,
      ready = true,
      enter = () => {},
      release = () => {};
    const entered = new Promise<void>((resolve) => {
        enter = resolve;
      }),
      barrier = new Promise<void>((resolve) => {
        release = resolve;
      });
    const invalidate = vi.fn(() => {
      ready = false;
    });
    const socket = createRuntimeSocketCheck({
      socket: inventory.socket,
      uid: inventory.serviceUid,
      gid: inventory.serviceGid,
      inspect: async () => ({
        uid: inventory.serviceUid,
        gid: inventory.serviceGid,
        mode: 0o600,
        dev: 1,
        ino: inode,
        ctimeMs: inode,
        isSocket: () => true,
      }),
      identity: async () => ({}),
      verifyJournal: async () => {},
      invalidate,
    });
    const f = await runtimeFixture(1, socket);
    f.options.ready = async () => ready;
    const journal = new DatabaseSync(f.pool.databasePath);
    try {
      if (phase === "image")
        f.docker.image.mockImplementationOnce(async () => {
          enter();
          await barrier;
          return `sha256:${"b".repeat(64)}`;
        });
      if (phase === "lease") {
        const lease = f.pool.lease;
        vi.spyOn(f.pool, "lease").mockImplementationOnce(async (...args) => {
          enter();
          await barrier;
          return lease(...args);
        });
      }
      const pending = f.runtime.execute(
        f.request,
        "d".repeat(64),
        f.prepared,
        async (create) => {
          if (phase === "authority") {
            enter();
            await barrier;
          }
          return create();
        },
      );
      const rejected = expect(pending).rejects.toThrow(
        "command_runtime_pending",
      );
      await entered;
      inode = 2;
      release();
      await rejected;
      expect(invalidate).toHaveBeenCalled();
      expect(f.docker.create).not.toHaveBeenCalled();
      expect(
        journal
          .prepare("SELECT phase,body,slot FROM executions WHERE id=?")
          .get(f.request.executionOperationId),
      ).toMatchObject({ phase: "absent", body: null, slot: null });
      expect(
        journal
          .prepare("SELECT id FROM slots WHERE operation IS NOT NULL")
          .all(),
      ).toEqual([]);
      expect(await f.pool.available()).toBe(true);
      expect(await f.runtime.available()).toBe(false);
      expect(await f.runtime.reconcile(f.request)).toEqual({
        state: "safe_to_create",
      });
      ready = true;
      expect(await f.start()).toMatchObject({ state: "completed" });
      expect(f.docker.create).toHaveBeenCalledTimes(1);
    } finally {
      release();
      journal.close();
      await f.close();
    }
  },
);

test("trusted replacement after intent blocks create but permits conservative recovery without readiness", async () => {
  let inode = 1,
    ready = true;
  const socket = createRuntimeSocketCheck({
    socket: inventory.socket,
    uid: inventory.serviceUid,
    gid: inventory.serviceGid,
    inspect: async () => ({
      uid: inventory.serviceUid,
      gid: inventory.serviceGid,
      mode: 0o600,
      dev: 1,
      ino: inode,
      ctimeMs: inode,
      isSocket: () => true,
    }),
    identity: async () => ({}),
    verifyJournal: async () => {},
    invalidate: () => {
      ready = false;
    },
  });
  const f = await runtimeFixture(1, socket);
  f.options.ready = async () => ready;
  const capture = f.options.captureExpected;
  f.options.captureExpected = async (...args) => {
    const expected = await capture(...args);
    inode = 2;
    return expected;
  };
  const journal = new DatabaseSync(f.pool.databasePath);
  try {
    await expect(f.start()).rejects.toThrow("command_runtime_pending");
    expect(f.docker.create).not.toHaveBeenCalled();
    expect(ready).toBe(false);
    expect(
      journal
        .prepare("SELECT phase,slot FROM executions WHERE id=?")
        .get(f.request.executionOperationId),
    ).toMatchObject({ phase: "create_rejected", slot: "slot-01" });
    expect(await f.runtime.reconcile(f.request)).toEqual({ state: "existing" });
    expect(await f.recover()).toMatchObject({
      state: "failed",
      reason: "sandbox_setup_failed",
      cleanup: "completed",
    });
    expect(ready).toBe(false);
    ready = true;
    await expect(f.start()).rejects.toThrow();
    expect(f.docker.create).not.toHaveBeenCalled();
  } finally {
    journal.close();
    await f.close();
  }
});

test("cancel reconciles the configuring-before-delivery crash without ever configuring the workload", async () => {
  const f = await runtimeFixture();
  f.docker.control.mockImplementation(async (_name, input) => {
    if (input.action === "attest") return attestationFixture(input);
    if (input.action === "configure") throw new Error("crash before delivery");
    if (input.action === "fence-unconfigured")
      return Buffer.from('{"state":"not_configured"}');
    throw new Error("unconfigured supervisor rejects ordinary control");
  });
  try {
    await expect(f.start()).rejects.toThrow();
    expect(
      await f.runtime.cancel({
        version: "command-cancellation-v1",
        requestOperationId: crypto.randomUUID(),
        executionOperationId: f.request.executionOperationId,
        policyDecisionId: f.request.policyDecisionId,
        commandDigest: f.request.commandDigest,
      }),
    ).toEqual({ state: "started" });
    f.advance();
    expect(await f.recover()).toMatchObject({
      state: "cancelled",
      reason: "cancelled",
      exitCode: null,
      stdout: { artifact: null },
      cleanup: "completed",
      sourceCleanup: "completed",
    });
    expect(
      f.docker.control.mock.calls.filter(
        ([, input]) => input.action === "configure",
      ),
    ).toHaveLength(1);
    expect(f.docker.create).toHaveBeenCalledTimes(1);
  } finally {
    await f.close();
  }
});

test.each([false, true])(
  "unconfigured cleanup survives remove failure, restart=%s, without requesting ordinary cancellation",
  async (restart) => {
    const f = await runtimeFixture();
    f.docker.control.mockImplementation(async (_name, input) => {
      if (input.action === "fence-unconfigured")
        return Buffer.from('{"state":"not_configured"}');
      throw new Error("unconfigured supervisor");
    });
    f.docker.remove.mockRejectedValueOnce(
      new Error("remove failed after cleanup was authorized"),
    );
    const cancellation = {
      version: "command-cancellation-v1" as const,
      requestOperationId: crypto.randomUUID(),
      executionOperationId: f.request.executionOperationId,
      policyDecisionId: f.request.policyDecisionId,
      commandDigest: f.request.commandDigest,
    };
    try {
      await expect(f.start()).rejects.toThrow();
      expect(await f.runtime.cancel(cancellation)).toEqual({
        state: "started",
      });
      f.advance();
      expect(await f.recover()).toBeNull();
      expect(f.docker.remove).toHaveBeenCalledTimes(1);
      if (restart) await f.restart();
      expect(await f.runtime.cancel(cancellation)).toEqual({
        state: "started",
      });
      f.advance();
      expect(await f.recover()).toMatchObject({
        state: "cancelled",
        reason: "cancelled",
        cleanup: "completed",
        exitCode: null,
        stdout: { artifact: null },
      });
      expect(f.docker.remove).toHaveBeenCalledTimes(2);
      expect(
        f.docker.control.mock.calls.some(
          ([, input]) => input.action === "cancel",
        ),
      ).toBe(false);
      expect(f.docker.create).toHaveBeenCalledTimes(1);
    } finally {
      await f.close();
    }
  },
);

test("two ambiguous creates cannot starve a third execution's collection", async () => {
  const f = await runtimeFixture(3);
  f.docker.create
    .mockRejectedValueOnce(new Error("unknown"))
    .mockRejectedValueOnce(new Error("unknown"));
  try {
    for (let i = 0; i < 2; i++) {
      const request = await fixture();
      await expect(
        f.runtime.execute(
          request,
          "d".repeat(64),
          { ...f.prepared, executionOperationId: request.executionOperationId },
          async (create) => create(),
        ),
      ).rejects.toThrow();
    }
    const inspect = f.docker.inspect.getMockImplementation()!;
    f.docker.inspect.mockImplementation(async (name) =>
      name.endsWith(f.request.executionOperationId) ? inspect(name) : null,
    );
    f.docker.control.mockImplementation(async (name, input, limit) => {
      if (input.action === "status") throw new Error("temporarily unavailable");
      return f.control(name, input, limit);
    });
    await expect(f.start()).rejects.toThrow();
    f.docker.control.mockImplementation(f.control);
    f.advance();
    await f.runtime.sweep();
    await f.runtime.sweep();
    expect(f.docker.remove).toHaveBeenCalledWith(
      `concord-command-${f.request.executionOperationId}`,
    );
  } finally {
    await f.close();
  }
});

test.each(["not_dispatched", "rejected"] as const)(
  "authoritative %s create failure is reclaimed without a second allocation",
  async (outcome) => {
    const f = await runtimeFixture();
    f.docker.create.mockRejectedValue(new DockerCommandError(outcome));
    try {
      await expect(f.start()).rejects.toThrow();
      f.advance();
      expect(await f.recover()).toMatchObject({
        state: "failed",
        reason: "sandbox_setup_failed",
        cleanup: "completed",
        stdout: { artifact: null },
      });
      expect(await f.pool.available()).toBe(true);
      await expect(f.start()).rejects.toThrow();
      expect(f.docker.create).toHaveBeenCalledTimes(1);
    } finally {
      await f.close();
    }
  },
);

test("each artifact reserves its own durable retry budget before upload, independent of status failures", async () => {
  const f = await runtimeFixture();
  const attempts: Record<string, number[]> = {
    stdout: [],
    stderr: [],
    diff: [],
  };
  const journal = new DatabaseSync(f.pool.databasePath);
  f.docker.control.mockImplementation(async (name, input, limit) => {
    if (input.action === "status") throw new Error("status unavailable");
    return f.control(name, input, limit);
  });
  const put = f.store.put.getMockImplementation()!;
  f.store.put.mockImplementation(async (key, bytes) => {
    const name = key.split("/").at(-1)!;
    const reserved = journal
      .prepare("SELECT attempts FROM runtime_artifacts WHERE id=? AND name=?")
      .get(f.request.executionOperationId, name) as { attempts: number };
    attempts[name]!.push(reserved.attempts);
    if (
      (name === "stdout" && reserved.attempts < 3) ||
      (name === "stderr" && reserved.attempts < 2)
    )
      throw new Error("upload failed");
    await put(key, bytes);
  });
  try {
    await expect(f.start()).rejects.toThrow();
    f.advance();
    expect(await f.recover()).toBeNull();
    f.docker.control.mockImplementation(f.control);
    f.advance();
    expect(await f.recover()).toBeNull();
    f.advance();
    expect(await f.recover()).toBeNull();
    f.advance();
    expect(await f.recover()).toMatchObject({ state: "completed" });
    expect(attempts).toEqual({ stdout: [1, 2, 3], stderr: [1, 2], diff: [1] });
  } finally {
    journal.close();
    await f.close();
  }
});

test("runtime fences authoritative absence durably and treats daemon uncertainty as unknown", async () => {
  const root = await mkdtemp(join(tmpdir(), "command-runtime-"));
  const pool = await createCommandPool(
    join(root, "pool"),
    inventory,
    async () => true,
  );
  const docker = dockerFixture(),
    request = await fixture();
  const options = {
    root,
    podman: docker,
    pool,
    image,
    sources,
    ready: async () => true,
    store: {
      bucket: "command-results",
      put: async () => {},
      get: async () => Buffer.alloc(0),
      close: () => {},
    },
    ...(await runtimeBinding(root, pool, docker.identity)),
  };
  let runtime = await createCommandRuntime(options);
  try {
    expect(await runtime.reconcile(request)).toEqual({
      state: "safe_to_create",
    });
    docker.identity.mockRejectedValueOnce(new Error("private host error"));
    expect(await runtime.fenceStart(request)).toEqual({ state: "unknown" });
    expect(await runtime.fenceStart(request)).toEqual({ state: "not_started" });
    await runtime.close();
    runtime = await createCommandRuntime(options);
    await expect(
      runtime.execute(
        request,
        "d".repeat(64),
        {
          version: "command-source-manifest-v1",
          executionOperationId: request.executionOperationId,
          descriptorDigest: "e".repeat(64),
          sources: [
            { kind: "code", revision: "a".repeat(40), path: "/base/code" },
          ],
        },
        async (create) => create(),
      ),
    ).rejects.toThrow();
    expect(docker.create).not.toHaveBeenCalled();
  } finally {
    await runtime.close();
    pool.close();
    await rm(root, { recursive: true, force: true });
  }
});

test.each([
  { corrupt: false, upgrade: false, cleanupFailure: false },
  { corrupt: true, upgrade: false, cleanupFailure: false },
  { corrupt: false, upgrade: true, cleanupFailure: false },
  { corrupt: false, upgrade: false, cleanupFailure: true },
])(
  "artifact recovery: $corrupt corruption, $upgrade image upgrade, $cleanupFailure cleanup failure",
  async ({ corrupt, upgrade, cleanupFailure }) => {
    const root = await mkdtemp(join(tmpdir(), "command-runtime-result-"));
    let clean = true;
    const pool = await createCommandPool(
      join(root, "pool"),
      inventory,
      async () => clean,
    );
    await pool.verify();
    clean = !cleanupFailure;
    const docker = dockerFixture(),
      request = await fixture();
    let container: ReturnType<typeof containerFixture> | null = null;
    let terminal = !upgrade;
    const order: string[] = [];
    docker.create.mockImplementation(async (spec) => {
      container = containerFixture(spec);
      return "c".repeat(64);
    });
    docker.inspect.mockImplementation(async () => container);
    docker.remove.mockImplementation(async () => {
      order.push("remove");
      container = null;
    });
    let configurationDigest = "";
    const emptyChecksum =
      "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";
    docker.control.mockImplementation(async (_name, input) => {
      if (input.action === "attest") return attestationFixture(input);
      if (input.action === "configure")
        configurationDigest = String(input.configurationDigest);
      if (input.action === "status") {
        const identity = {
          version: "command-supervisor-v1",
          operation: request.executionOperationId,
          configurationDigest,
        };
        return Buffer.from(
          JSON.stringify(
            terminal
              ? {
                  ...identity,
                  state: "terminal",
                  reason: "process_exited",
                  exitCode: 7,
                  signal: null,
                  startedAt: "2026-09-07T00:00:00.000Z",
                  completedAt: "2026-09-07T00:00:01.000Z",
                  stdoutBytes: 3,
                  stderrBytes: 0,
                  diffBytes: 0,
                  stdoutChecksum: createHash("sha256")
                    .update(Buffer.from([1, 0, 255]))
                    .digest("hex"),
                  stderrChecksum: emptyChecksum,
                  diffChecksum: emptyChecksum,
                  changedFiles: { complete: true, files: [] },
                }
              : { ...identity, state: "running" },
          ),
        );
      }
      if (input.action === "read-artifact")
        return input.artifact === "stdout"
          ? Buffer.from([1, 0, 255])
          : Buffer.alloc(0);
      return Buffer.from('{"accepted":true}');
    });
    const objects = new Map<string, Buffer>();
    const store = {
      bucket: "command-results",
      put: async (key: string, bytes: Uint8Array) => {
        objects.set(key, Buffer.from(bytes));
      },
      get: async (artifact: { key: string }) => {
        order.push("verified");
        return corrupt ? Buffer.from("wrong") : objects.get(artifact.key)!;
      },
      close: () => {},
    };
    let now = Date.now();
    const options = {
      root,
      podman: docker,
      pool,
      image,
      sources: {
        fence: async () => {},
        cleanup: async () => {
          order.push("sources");
          return "completed" as const;
        },
      },
      store,
      ready: async () => true,
      now: () => now,
      ...(await runtimeBinding(root, pool, docker.identity)),
    };
    let runtime = await createCommandRuntime(options);
    try {
      let result = await runtime
        .execute(
          request,
          "d".repeat(64),
          {
            version: "command-source-manifest-v1",
            executionOperationId: request.executionOperationId,
            descriptorDigest: "e".repeat(64),
            sources: [{ kind: "code", revision: "a".repeat(40), path: root }],
          },
          async (create) => create(),
        )
        .catch(() => null);
      if (corrupt) {
        expect(result).toBeNull();
        now += 10001;
        expect(await runtime.recover(request, "d".repeat(64))).toBeNull();
        now += 10001;
        result = await runtime.recover(request, "d".repeat(64));
      }
      if (upgrade) {
        expect(result).toBeNull();
        await runtime.close();
        terminal = true;
        now += 10001;
        runtime = await createCommandRuntime({
          ...options,
          image: `example/command@sha256:${"f".repeat(64)}`,
          ready: async () => false,
        });
        result = await runtime.recover(request, "d".repeat(64));
      }
      if (cleanupFailure) {
        expect(result).toBeNull();
        for (let attempt = 0; attempt < 4; attempt++) {
          now += 30001;
          result = await runtime.recover(request, "d".repeat(64));
        }
      }
      expect(result).toMatchObject({
        state: corrupt || cleanupFailure ? "failed" : "completed",
        reason: corrupt
          ? "object_upload_failed"
          : cleanupFailure
            ? "cleanup_failed"
            : "process_exited",
        exitCode: 7,
        cleanup: cleanupFailure ? "failed" : "completed",
        sourceCleanup: "completed",
      });
      expect(result?.runtime.imageDigest).toBe(`sha256:${"b".repeat(64)}`);
      expect(objects.get(`${request.objectPrefix}/stdout`)).toEqual(
        Buffer.from([1, 0, 255]),
      );
      expect(order).toEqual([
        ...Array(corrupt ? 9 : 3).fill("verified"),
        "remove",
        ...Array(cleanupFailure ? 5 : 1).fill("sources"),
      ]);
      expect(await runtime.recover(request, "d".repeat(64))).toEqual(result);
      if (cleanupFailure) {
        clean = true;
        now += 300001;
        expect(await runtime.recover(request, "d".repeat(64))).toEqual(result);
        expect(await pool.available()).toBe(true);
      }
      expect(docker.create).toHaveBeenCalledTimes(1);
    } finally {
      await runtime.close();
      pool.close();
      await rm(root, { recursive: true, force: true });
    }
  },
);

test("lost Docker create response never allocates a second sandbox or releases its slot", async () => {
  const root = await mkdtemp(join(tmpdir(), "command-runtime-loss-"));
  const pool = await createCommandPool(
    join(root, "pool"),
    inventory,
    async () => true,
  );
  await pool.verify();
  const docker = dockerFixture(),
    request = await fixture();
  docker.create.mockRejectedValue(new Error("response lost"));
  const runtime = await createCommandRuntime({
    root,
    podman: docker,
    pool,
    image,
    sources,
    ready: async () => true,
    store: {
      bucket: "command-results",
      put: async () => {},
      get: async () => Buffer.alloc(0),
      close: () => {},
    },
    ...(await runtimeBinding(root, pool, docker.identity)),
  });
  const prepared = {
    version: "command-source-manifest-v1" as const,
    executionOperationId: request.executionOperationId,
    descriptorDigest: "e".repeat(64),
    sources: [
      { kind: "code" as const, revision: "a".repeat(40), path: "/base/code" },
    ],
  };
  try {
    await expect(
      runtime.execute(request, "d".repeat(64), prepared, async (create) =>
        create(),
      ),
    ).rejects.toThrow();
    expect(await runtime.reconcile(request)).toEqual({ state: "existing" });
    expect(await runtime.recover(request, "d".repeat(64))).toBeNull();
    expect(
      await runtime.cancel({
        version: "command-cancellation-v1",
        requestOperationId: crypto.randomUUID(),
        executionOperationId: request.executionOperationId,
        policyDecisionId: request.policyDecisionId,
        commandDigest: request.commandDigest,
      }),
    ).toEqual({ state: "unknown" });
    await expect(
      runtime.execute(request, "d".repeat(64), prepared, async (create) =>
        create(),
      ),
    ).rejects.toThrow();
    expect(docker.create).toHaveBeenCalledTimes(1);
    expect(await pool.lease("other")).toBeNull();
  } finally {
    await runtime.close();
    pool.close();
    await rm(root, { recursive: true, force: true });
  }
});

test("a lost configuration response leaves cancellation unknown until the supervisor acknowledges it", async () => {
  const root = await mkdtemp(join(tmpdir(), "command-runtime-cancel-"));
  const pool = await createCommandPool(
    join(root, "pool"),
    inventory,
    async () => true,
  );
  await pool.verify();
  const request = await fixture(),
    docker = dockerFixture();
  let container: ReturnType<typeof containerFixture> | null = null;
  docker.create.mockImplementation(async (spec) => {
    container = containerFixture(spec);
    return "c".repeat(64);
  });
  docker.inspect.mockImplementation(async () => container);
  docker.control.mockImplementation(async (_name, input) => {
    if (input.action === "attest") return attestationFixture(input);
    if (input.action === "configure")
      throw new Error("configure response lost");
    return Buffer.alloc(0);
  });
  const runtime = await createCommandRuntime({
    root,
    podman: docker,
    pool,
    image,
    sources,
    store: {
      bucket: "command-results",
      put: async () => {},
      get: async () => Buffer.alloc(0),
      close: () => {},
    },
    ready: async () => true,
    ...(await runtimeBinding(root, pool, docker.identity)),
  });
  try {
    await expect(
      runtime.execute(
        request,
        "d".repeat(64),
        {
          version: "command-source-manifest-v1",
          executionOperationId: request.executionOperationId,
          descriptorDigest: "e".repeat(64),
          sources: [{ kind: "code", revision: "a".repeat(40), path: root }],
        },
        async (create) => create(),
      ),
    ).rejects.toThrow();
    const cancel = {
      version: "command-cancellation-v1" as const,
      requestOperationId: crypto.randomUUID(),
      executionOperationId: request.executionOperationId,
      policyDecisionId: request.policyDecisionId,
      commandDigest: request.commandDigest,
    };
    expect(await runtime.cancel(cancel)).toEqual({ state: "unknown" });
    docker.control.mockImplementation(async (_name, input) =>
      Buffer.from(
        input.action === "fence-unconfigured"
          ? '{"state":"configured"}'
          : '{"accepted":true}',
      ),
    );
    expect(await runtime.cancel(cancel)).toEqual({ state: "started" });
    expect(docker.create).toHaveBeenCalledTimes(1);
  } finally {
    await runtime.close();
    pool.close();
    await rm(root, { recursive: true, force: true });
  }
});
