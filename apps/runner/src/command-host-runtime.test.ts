import { expect, test, vi } from "vitest";
import {
  createHostCommandRuntime,
  createRuntimeSocketCheck,
  readOnlyProbeSources,
} from "./command-host-runtime.js";
import { mkdtemp, mkdir, writeFile, chmod, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("production runtime is opt-in and incomplete provisioning never reaches Docker", async () => {
  const run = vi.fn(async () => {
    throw new Error("must not invoke Docker");
  });
  const sources = {
    fence: async () => {},
    cleanup: async () => "completed" as const,
  };
  expect(
    await createHostCommandRuntime({
      root: "/unprovisioned",
      sources,
      environment: {},
      transport: run,
    }),
  ).toBeUndefined();
  await expect(
    createHostCommandRuntime({
      root: "/unprovisioned",
      sources,
      environment: { RUNNER_ROOTLESS_SOCKET: "/var/run/docker.sock" },
      transport: run,
    }),
  ).rejects.toThrow("command_runtime_configuration_invalid");
  expect(run).not.toHaveBeenCalled();
});

test("readiness requires writable host canaries and a real nested mount, not an ordinary directory", async () => {
  const root = await mkdtemp(join(tmpdir(), "readonly-probe-"));
  const probe = join(root, "readiness-probe");
  await mkdir(join(probe, "nested"), { recursive: true });
  for (const file of [join(probe, "top"), join(probe, "nested", "child")]) {
    await writeFile(file, "concord-readonly-probe-v1\n");
    await chmod(file, 0o666);
  }
  try {
    await expect(readOnlyProbeSources(root, async () => false)).rejects.toThrow(
      "command_recursive_probe_missing",
    );
    expect(await readOnlyProbeSources(root, async () => true)).toEqual([
      { kind: "code", path: probe },
      { kind: "context", path: probe },
    ]);
    await chmod(join(probe, "top"), 0o444);
    await expect(readOnlyProbeSources(root, async () => true)).rejects.toThrow(
      "command_readonly_probe_invalid",
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("a replacement socket invalidates readiness, revalidates daemon and journal, and remains usable for cleanup", async () => {
  let inode = 1,
    daemon = "original",
    journalValid = true,
    ready = true;
  const invalidated = vi.fn(() => {
    ready = false;
  });
  const verifyJournal = vi.fn(async () => {
    if (!journalValid) throw new Error("journal replaced");
  });
  const check = createRuntimeSocketCheck({
    socket: "/run/user/1234/podman/podman.sock",
    uid: 1234,
    gid: 1234,
    inspect: async () => ({
      isSocket: () => true,
      uid: 1234,
      gid: 1234,
      mode: 0o660,
      dev: 1,
      ino: inode,
      ctimeMs: inode,
    }),
    identity: async () => {
      if (daemon !== "original") throw new Error("command_daemon_changed");
    },
    verifyJournal,
    invalidate: invalidated,
  });
  await check();
  inode = 2;
  await check();
  expect(ready).toBe(false);
  ready = true;
  await check();
  expect(ready).toBe(true);
  inode = 3;
  daemon = "wrong";
  await expect(check()).rejects.toThrow("command_daemon_changed");
  expect(ready).toBe(false);
  daemon = "original";
  journalValid = false;
  await expect(check()).rejects.toThrow("journal replaced");
  journalValid = true;
  await check();
  await check();
  expect(verifyJournal).toHaveBeenCalledTimes(6);
});
