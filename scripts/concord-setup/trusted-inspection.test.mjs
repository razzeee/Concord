import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile, cp } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { initializeRuntimeStores } from "./runtime-tool.mjs";
import {
  bootstrapCommandPool,
  verifyCommandBootstrap,
  finalizeCommandPool,
  activateCommandEngine,
} from "../../apps/runner/dist/command-bootstrap.js";
import { renderTransport } from "./trusted-inspection.mjs";

test("trusted inspection reads real stores and refuses changed identities, marker drift, and fresh history", async () => {
  // The inspector deliberately refuses writable ancestors such as /tmp.
  const root = await mkdtemp(join(process.cwd(), ".concord-inspection-"));
  const snapshot = await mkdtemp(join(tmpdir(), "concord-inspection-code-"));
  const input = {
    root,
    uid: process.getuid(),
    gid: process.getgid(),
    fresh: true,
    poolId: "11111111-1111-4111-8111-111111111111",
    storeId: "22222222-2222-4222-8222-222222222222",
    sourceStoreId: "33333333-3333-4333-8333-333333333333",
    image: `localhost/test@sha256:${"a".repeat(64)}`,
  };
  let marker;
  const client = {
    identity: async () => ({}),
    image: async () => `sha256:${"a".repeat(64)}`,
    inspect: async () => marker,
    create: async (spec) => {
      marker = {
        Id: "b".repeat(64),
        Name: spec.name,
        Image: `sha256:${"a".repeat(64)}`,
        State: { Running: false, Status: "created" },
        Mounts: [],
        Config: { Cmd: ["identity"], Labels: spec.labels },
      };
      return marker.Id;
    },
  };
  const dependencies = {
    run: (_program, args) =>
      JSON.stringify(
        args[0] === "container"
          ? [marker]
          : [{ Id: `sha256:${"a".repeat(64)}` }],
      ),
  };
  try {
    await cp(new URL("../", import.meta.url), join(snapshot, "scripts"), {
      recursive: true,
    });
    const { inspectRuntime } = await import(
      pathToFileURL(
        join(snapshot, "scripts/concord-setup/trusted-inspection.mjs"),
      ).href
    );
    await initializeRuntimeStores(root, input);
    const boot = await bootstrapCommandPool(
      root,
      {
        poolId: input.poolId,
        serviceUid: input.uid,
        serviceGid: input.gid,
        image: input.image,
      },
      client,
    );
    assert.deepEqual(
      (await inspectRuntime(input, dependencies)).bootstrap,
      boot,
    );
    assert.equal(
      (
        await verifyCommandBootstrap(
          root,
          {
            poolId: input.poolId,
            serviceUid: input.uid,
            serviceGid: input.gid,
            image: input.image,
          },
          client,
        )
      ).state,
      "marker_recorded",
    );
    await assert.rejects(
      inspectRuntime({ ...input, sourceStoreId: input.poolId }, dependencies),
      /inspection_store_identity_changed/,
    );
    marker.State.Running = true;
    await assert.rejects(
      inspectRuntime(input, dependencies),
      /inspection_marker_changed/,
    );
    marker.State.Running = false;
    const pool = {
      version: "command-pool-v2",
      poolId: input.poolId,
      engineKind: "rootless-podman",
      markerId: boot.markerId,
      journalId: boot.journalId,
      serviceUid: input.uid,
      serviceGid: input.gid,
      subordinateUidStart: 100000,
      subordinateGidStart: 200000,
      socket: `/run/user/${input.uid}/podman/podman.sock`,
      workspaceRoot: "/srv/concord-workspaces",
      filesystemUuid: "44444444-4444-4444-8444-444444444444",
      sourceRoot: "/srv/concord-runner/command-sources",
      slots: [
        {
          id: "slot-01",
          path: "/srv/concord-workspaces/slot-01",
          projectId: 10001,
          uid: 100999,
          gid: 200999,
          bytes: 1073741824,
        },
      ],
    };
    const finalized = await finalizeCommandPool(root, pool, client);
    input.poolPath = join(root, "pool.json");
    await writeFile(input.poolPath, JSON.stringify(pool), { mode: 0o600 });
    const activation = {
      version: "command-engine-activation-v1",
      activationId: "55555555-5555-4555-8555-555555555555",
      storeId: input.storeId,
      journalId: boot.journalId,
      poolId: input.poolId,
      markerId: boot.markerId,
      engineKind: "rootless-podman",
      serviceUid: input.uid,
      serviceGid: input.gid,
      inventoryDigest: finalized.inventoryDigest,
      assessmentDigest: "c".repeat(64),
    };
    await activateCommandEngine(root, activation, async () => ({
      digest: activation.assessmentDigest,
      history: [],
    }));
    assert.deepEqual(
      (await inspectRuntime({ ...input, checkpoint: true }, dependencies))
        .activation,
      activation,
    );
    const runtimeDb = new DatabaseSync(
      join(root, "command-runtime/runtime.sqlite"),
    );
    const checkpoint = runtimeDb
      .prepare("SELECT checkpoint FROM engine_checkpoint WHERE id=1")
      .get().checkpoint;
    runtimeDb
      .prepare("UPDATE engine_checkpoint SET checkpoint=? WHERE id=1")
      .run("d".repeat(64));
    await assert.rejects(
      inspectRuntime({ ...input, checkpoint: true }, dependencies),
      /inspection_runtime_checkpoint_changed/,
    );
    runtimeDb
      .prepare("UPDATE engine_checkpoint SET checkpoint=? WHERE id=1")
      .run(checkpoint);
    runtimeDb.close();
    const db = new DatabaseSync(join(root, "command-state/operations.sqlite"));
    db.exec("UPDATE engine_activations SET state='prepared' WHERE id=1");
    await assert.rejects(
      inspectRuntime({ ...input, checkpoint: true }, dependencies),
      /inspection_signed_checkpoint_changed/,
    );
    db.exec("UPDATE engine_activations SET state='finalized' WHERE id=1");
    db.prepare("INSERT INTO nonces VALUES (?)").run("retained-admission");
    db.close();
    await assert.rejects(
      inspectRuntime(input, dependencies),
      /inspection_history_present/,
    );
    assert.equal(
      (await inspectRuntime({ ...input, fresh: false }, dependencies)).local
        .signed.records.nonces.length,
      1,
    );
    await writeFile(join(root, "command-runtime/identity"), input.poolId);
    await assert.rejects(
      inspectRuntime(input, dependencies),
      /inspection_runtime_identity_changed/,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
    await rm(snapshot, { recursive: true, force: true });
  }
});

test("transport rendering refuses fixture path substitution", () => {
  assert.throws(
    () => renderTransport("../../foreign"),
    /inspection_fixture_invalid/,
  );
  assert.throws(
    () => renderTransport("11111111-1111-4111-8111-111111111111\n"),
    /inspection_fixture_invalid/,
  );
});
