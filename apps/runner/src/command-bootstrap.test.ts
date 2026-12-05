import { mkdtemp, mkdir, rm, readFile, readdir } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import {
  bootstrapCommandPool,
  finalizeCommandPool,
} from "./command-bootstrap.js";
import {
  createCommandAdmission,
  verifyCommandStore,
} from "./command-admission.js";
import { openCommandStore } from "./command-store.js";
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
    await expect(verifyCommandStore(root, state.journalId)).rejects.toThrow();
    const configuredPool = {
      ...inventory,
      sourceRoot: join(root, "command-sources"),
      journalId: state.journalId,
      markerId: state.markerId!,
    };
    await expect(
      finalizeCommandPool(
        root,
        { ...configuredPool, sourceRoot: inventory.sourceRoot },
        client,
      ),
    ).rejects.toThrow("command_bootstrap_inventory_conflict");
    await finalizeCommandPool(root, configuredPool, client);
    await verifyCommandStore(root, state.journalId);
    const journal = new DatabaseSync(
      join(root, "command-runtime", "runtime.sqlite"),
    );
    journal
      .prepare("UPDATE bootstrap SET value=? WHERE id=1")
      .run(JSON.stringify(state));
    journal.close();
    await expect(verifyCommandStore(root, state.journalId)).rejects.toThrow(
      "command_runtime_journal_lost",
    );
    await finalizeCommandPool(root, configuredPool, client);
    await verifyCommandStore(root, state.journalId);
    expect(client.create).toHaveBeenCalledTimes(1);
    const signedPath = join(root, "command-state", "operations.sqlite");
    const operation = {
      executionOperationId: randomUUID(),
      policyDecisionId: randomUUID(),
      commandDigest: "a".repeat(64),
      executionBodyDigest: "b".repeat(64),
      descriptorDigest: "c".repeat(64),
    };
    const store = await openCommandStore(root);
    const admission = createCommandAdmission(root);
    try {
      await expect(
        admission.admit(store, operation, () => {
          throw new Error("action rejected");
        }),
      ).rejects.toThrow("action rejected");
      await expect(admission.assert(operation)).rejects.toThrow(
        "command_operation_not_admitted",
      );
      await admission.admit(store, operation, () => {});
    } finally {
      store.close();
    }
    const reopened = await openCommandStore(root);
    const recoveredAdmission = createCommandAdmission(root);
    try {
      await recoveredAdmission.assert(operation);
      for (const changed of [
        "executionBodyDigest",
        "descriptorDigest",
      ] as const) {
        const action = vi.fn();
        await expect(
          recoveredAdmission.admit(
            reopened,
            {
              ...operation,
              [changed]: "d".repeat(64),
            },
            action,
          ),
        ).rejects.toThrow("command_operation_conflict");
        expect(action).not.toHaveBeenCalled();
      }
    } finally {
      reopened.close();
    }
    const signed = new DatabaseSync(signedPath);
    signed.exec("DELETE FROM runtime_binding");
    signed.close();
    await expect(verifyCommandStore(root, state.journalId)).rejects.toThrow();
    await expect(
      finalizeCommandPool(root, configuredPool, client),
    ).rejects.toThrow();
    expect(
      await readFile(join(root, "command-runtime", "identity"), "utf8"),
    ).toBe(state.journalId);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("bootstrap refuses an existing untagged journal directory before any engine effects", async () => {
  const root = await mkdtemp(join(tmpdir(), "command-bootstrap-untagged-"));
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
    expect(await readdir(join(root, "command-runtime"))).toEqual([]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
