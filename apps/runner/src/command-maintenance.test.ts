import { test, expect } from "vitest";
import { mkdtemp, open, rm, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  acquireMaintenanceOwnership,
  withMaintenanceAdmission,
} from "@concord/commands/runtime-maintenance";

test("physical ownership excludes live normal owners for its entire lifetime", async () => {
  const root = await mkdtemp(join(tmpdir(), "concord-maintenance-"));
  const state = {
    version: "concord-maintenance-v1",
    phase: "normal",
    installationId: "11111111-1111-4111-8111-111111111111",
    poolId: "22222222-2222-4222-8222-222222222222",
    generation: 1,
    owner: null as null | {
      bootId: string;
      pid: number;
      startTime: string;
      pidNamespace: string;
    },
    operations: [] as string[],
  };
  for (const name of ["ownership.lock", "admission.lock"]) {
    const file = await open(join(root, name), "wx", 0o600);
    await file.close();
  }
  const options = {
    root,
    installationId: state.installationId,
    poolId: state.poolId,
    readState: async () => state,
    trustedUid: process.getuid!(),
    emergency: async () => 0,
  };
  try {
    const normal = await acquireMaintenanceOwnership(options, "normal");
    state.phase = "physical";
    await expect(
      acquireMaintenanceOwnership(options, "physical"),
    ).rejects.toThrow();
    await normal.close();
    // A phase flag without a live owner identity is still insufficient.
    await expect(
      acquireMaintenanceOwnership(options, "physical"),
    ).rejects.toThrow();
    await expect(
      withMaintenanceAdmission(options, "unknown", async () => "admitted"),
    ).rejects.toThrow();
    const proc = await readFile("/proc/self/stat", "utf8");
    state.owner = {
      bootId: (
        await readFile("/proc/sys/kernel/random/boot_id", "utf8")
      ).trim(),
      pid: process.pid,
      startTime: proc.slice(proc.lastIndexOf(")") + 2).split(" ")[19]!,
      pidNamespace: String((await stat("/proc/self/ns/pid")).ino),
    };
    const physical = await acquireMaintenanceOwnership(options, "physical");
    try {
      state.operations = [state.installationId];
      expect(
        await withMaintenanceAdmission(
          options,
          state.installationId,
          async () => "owned",
        ),
      ).toBe("owned");
      await expect(
        withMaintenanceAdmission(options, "unowned", async () => "wrong"),
      ).rejects.toThrow();
      state.phase = "normal";
      await expect(
        acquireMaintenanceOwnership(options, "normal"),
      ).rejects.toThrow();
    } finally {
      await physical.close();
    }
    state.phase = "normal";
    expect(
      await withMaintenanceAdmission(options, "new", async () => "admitted"),
    ).toBe("admitted");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
