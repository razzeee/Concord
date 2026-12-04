import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { DatabaseSync } from "node:sqlite";
import { expect, test, vi } from "vitest";
import { createCommandPool } from "./command-pool.js";
import { removeAbandonedSlotHelpers } from "./command-host-runtime.js";
import { createCommandPodman } from "./command-podman.js";
import {
  inventory,
  podmanContainerFixture,
} from "./command-runtime-fixtures.js";

test.each(["lookalike name", "operation label"])(
  "ambiguous helper ownership preserves every container on the slot: %s",
  async (conflict) => {
    const slot = inventory.slots[0]!;
    const name = `concord-probe-${inventory.poolId}-${slot.id}`;
    const labels = {
      "concord.pool": inventory.poolId,
      "concord.slot": slot.id,
    };
    const helper = podmanContainerFixture({
      name,
      labels,
      image: "local",
      slot: slot.path,
      sources: [],
    });
    helper.Mounts = [
      {
        Source: slot.path,
        Destination: "/workspace",
        Type: "bind",
        Options: [],
        RW: true,
        Propagation: "private",
      },
    ];
    const other = structuredClone(helper);
    other.Id = "b".repeat(64);
    other.Name = `concord-maintenance-${inventory.poolId}-${slot.id}`;
    if (conflict === "lookalike name") other.Name += "-other";
    else other.Config.Labels["concord.operation"] = randomUUID();
    const containers = [helper, other];
    const remove = vi.fn();
    await expect(
      removeAbandonedSlotHelpers(
        {
          list: async () => containers.map((c) => ({ id: c.Id, name: c.Name })),
          inspect: async (id) => containers.find((c) => c.Id === id) ?? null,
          remove,
        },
        inventory.poolId,
        slot,
      ),
    ).rejects.toThrow("command_slot_container_conflict");
    expect(remove).not.toHaveBeenCalled();
  },
);

test.runIf(process.env.CONCORD_CONTAINER_RETENTION_IMAGE)(
  "slot verification removes the abandoned helper and preserves the recovery lease across reopen",
  async () => {
    const cli = promisify(execFile);
    const root = await mkdtemp(join(tmpdir(), "container-retention-"));
    const uid = process.getuid!();
    const socket = `/run/user/${uid}/podman/podman.sock`;
    const client = createCommandPodman(socket);
    const poolId = randomUUID(),
      operation = randomUUID();
    const slots = ["slot-01", "slot-02"].map((id, i) => ({
      ...inventory.slots[0]!,
      id,
      path: join(root, id),
      projectId: 10001 + i,
    }));
    const config = {
      ...inventory,
      poolId,
      slots,
      workspaceRoot: root,
      socket,
      serviceUid: uid,
    };
    const openPool = () =>
      createCommandPool(join(root, "journal"), config, async (slot) => {
        await removeAbandonedSlotHelpers(client, poolId, slot);
        return true;
      });
    const containers: string[] = [];
    let pool = await openPool();
    try {
      for (const slot of slots) await mkdir(slot.path);
      await pool.verify();
      const leased = await pool.lease(operation);
      expect(leased?.id).toBe(slots[0]!.id);
      const create = async (
        slot: (typeof slots)[number],
        name: string,
        labels: string[],
      ) => {
        const { stdout } = await cli("podman", [
          "--url",
          `unix://${socket}`,
          "create",
          "--pull=never",
          "--name",
          name,
          "--label",
          `concord.pool=${poolId}`,
          "--label",
          `concord.slot=${slot.id}`,
          ...labels,
          "--cap-drop=ALL",
          "--user=1000:1000",
          "--network=none",
          "--log-driver=none",
          "--read-only",
          "--mount",
          `type=bind,src=${slot.path},dst=/workspace`,
          "--entrypoint=/bin/true",
          process.env.CONCORD_CONTAINER_RETENTION_IMAGE!,
          "fixture",
        ]);
        containers.push(stdout.trim());
        return stdout.trim();
      };
      const protectedId = await create(
        slots[0]!,
        `concord-command-${operation}`,
        ["--label", `concord.operation=${operation}`],
      );
      const orphan = await create(
        slots[1]!,
        `concord-maintenance-${poolId}-${slots[1]!.id}`,
        [],
      );
      // Both containers precede the simulated 30-day retention cutoff. Age
      // alone never authorizes removal of an execution with unresolved state.
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(Date.now() + 31 * 86400_000);
      const cutoff = Date.now() - 30 * 86400_000;
      for (const id of containers) {
        const { stdout } = await cli("podman", [
          "--url",
          `unix://${socket}`,
          "inspect",
          id,
        ]);
        expect(Date.parse(JSON.parse(stdout)[0].Created)).toBeLessThan(cutoff);
      }
      pool.close();
      pool = await openPool();
      expect(await client.inspect(orphan)).toMatchObject({ Id: orphan });
      await pool.verify();
      expect(await client.inspect(orphan)).toBeNull();
      expect(await client.inspect(protectedId)).toMatchObject({
        Id: protectedId,
        Config: { Labels: { "concord.operation": operation } },
      });
      const db = new DatabaseSync(pool.databasePath, { readOnly: true });
      try {
        expect(
          db
            .prepare("select operation,state from slots where id=?")
            .get(slots[0]!.id),
        ).toMatchObject({ operation, state: "leased" });
        expect(
          db.prepare("select state from slots where id=?").get(slots[1]!.id),
        ).toMatchObject({ state: "free" });
      } finally {
        db.close();
      }
      console.info("Slot cleanup", { orphan, protectedId, operation });
    } finally {
      vi.useRealTimers();
      pool.close();
      for (const id of containers)
        await cli("podman", [
          "--url",
          `unix://${socket}`,
          "rm",
          "--ignore",
          id,
        ]);
      await rm(root, { recursive: true, force: true });
    }
  },
  60_000,
);
