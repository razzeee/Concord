import { mkdtemp, mkdir, rm, readFile, unlink } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import {
  bootstrapCommandPool,
  finalizeCommandPool,
  activateCommandEngine,
} from "./command-bootstrap.js";
import {
  readEngineCheckpoint,
  type EngineActivation,
} from "./command-engine-state.js";
import {
  inventory,
  podmanContainerFixture,
} from "./command-runtime-fixtures.js";
import type { CommandPodman, PodmanContainer } from "./command-podman.js";

test("interrupted marker creation reconciles one mount-free marker without starting or reallocating", async () => {
  const root = await mkdtemp(join(tmpdir(), "command-bootstrap-"));
  let marker: PodmanContainer | null = null,
    interrupted = true;
  const client = {
    identity: async () => ({
      engineKind: "rootless-podman" as const,
      version: "5.8.4" as const,
      runtime: "crun-1.28" as const,
    }),
    image: async () => `sha256:${"b".repeat(64)}`,
    inspect: async () => marker,
    list: vi.fn(async () => []),
    create: vi.fn<CommandPodman["create"]>(async (spec) => {
      marker = podmanContainerFixture(spec);
      marker.Config.Cmd = ["identity"];
      marker.State.Running = false;
      marker.State.Status = "created";
      if (interrupted) throw new Error("response lost");
      return marker.Id;
    }),
    start: vi.fn(async () => {}),
    remove: vi.fn(async () => {}),
    control: vi.fn(async () => Buffer.alloc(0)),
  };
  const input = {
    poolId: inventory.poolId,
    serviceUid: inventory.serviceUid,
    serviceGid: inventory.serviceGid,
    image: `example/image@sha256:${"b".repeat(64)}`,
  };
  try {
    await expect(bootstrapCommandPool(root, input, client)).rejects.toThrow(
      "response lost",
    );
    interrupted = false;
    const allocated = marker;
    marker = null;
    await expect(bootstrapCommandPool(root, input, client)).rejects.toThrow(
      "command_bootstrap_creation_unresolved",
    );
    expect(client.create).toHaveBeenCalledTimes(1);
    marker = allocated;
    const state = await bootstrapCommandPool(root, input, client);
    expect(state.state).toBe("marker_recorded");
    expect(client.create).toHaveBeenCalledTimes(1);
    expect(client.start).not.toHaveBeenCalled();
    expect(client.list).not.toHaveBeenCalled();
    expect(client.control).not.toHaveBeenCalled();
    await expect(readEngineCheckpoint(root)).rejects.toThrow();
    const finalized = await finalizeCommandPool(
      root,
      { ...inventory, journalId: state.journalId, markerId: state.markerId! },
      client,
    );
    await mkdir(join(root, "command-state"));
    const activation: EngineActivation = {
      version: "command-engine-activation-v1",
      activationId: crypto.randomUUID(),
      storeId: crypto.randomUUID(),
      journalId: state.journalId,
      poolId: state.poolId,
      markerId: state.markerId!,
      engineKind: "rootless-podman",
      serviceUid: state.serviceUid,
      serviceGid: state.serviceGid,
      inventoryDigest: finalized.inventoryDigest!,
      assessmentDigest: "d".repeat(64),
    };
    const reassess = async () => ({
      digest: activation.assessmentDigest,
      history: [],
    });
    await activateCommandEngine(root, activation, reassess);
    expect(await readEngineCheckpoint(root)).toEqual(activation);
    for (const boundary of [
      "signed-prepared",
      "runtime-checkpoint-missing",
      "checkpoint-file-missing",
    ]) {
      const signed = new DatabaseSync(
        join(root, "command-state", "operations.sqlite"),
      );
      signed.exec("UPDATE engine_activations SET state='prepared'");
      signed.close();
      if (boundary === "runtime-checkpoint-missing") {
        const runtime = new DatabaseSync(
          join(root, "command-runtime", "runtime.sqlite"),
        );
        runtime.exec("DELETE FROM engine_checkpoint");
        runtime.close();
      }
      if (boundary === "checkpoint-file-missing")
        await unlink(join(root, "command-runtime", "activation.json"));
      await expect(readEngineCheckpoint(root)).rejects.toThrow();
      await activateCommandEngine(root, activation, reassess);
      expect(await readEngineCheckpoint(root)).toEqual(activation);
      expect(client.create).toHaveBeenCalledTimes(1);
    }
    await activateCommandEngine(root, activation, reassess);
    await expect(
      activateCommandEngine(
        root,
        { ...activation, storeId: crypto.randomUUID() },
        reassess,
      ),
    ).rejects.toThrow();
    expect(
      await readFile(join(root, "command-runtime", "identity"), "utf8"),
    ).toBe(state.journalId);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("bootstrap refuses an existing untagged journal directory before any engine effects", async () => {
  const root = await mkdtemp(join(tmpdir(), "command-bootstrap-legacy-"));
  await mkdir(join(root, "command-runtime"));
  const effect = vi.fn(async (): Promise<never> => {
    throw new Error("unexpected engine effect");
  });
  const client: CommandPodman = {
    identity: effect,
    image: effect,
    inspect: effect,
    list: effect,
    create: effect,
    start: effect,
    remove: effect,
    control: effect,
  };
  try {
    await expect(
      bootstrapCommandPool(
        root,
        {
          poolId: inventory.poolId,
          serviceUid: 1234,
          serviceGid: 1234,
          image: `example/image@sha256:${"b".repeat(64)}`,
        },
        client,
      ),
    ).rejects.toThrow();
    expect(effect).not.toHaveBeenCalled();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
