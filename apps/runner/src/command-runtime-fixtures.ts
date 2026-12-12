import type { CommandPoolInventory } from "./command-pool.js";
import type { CommandPool } from "./command-pool.js";
import { DatabaseSync } from "node:sqlite";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { CommandAdmission } from "./command-admission.js";
import {
  containerEnvOrigin,
  type AttestationExpected,
  type expectedAttestation,
} from "./command-attestation.js";
import type { SandboxSpec, PodmanContainer } from "./command-podman.js";
import { createRunnerApp, type RunnerAppOptions } from "./app.js";
import { createHash } from "node:crypto";
import { openCommandGuest } from "@concord/agents/command-guest";
import type { CommandArtifactStore } from "@concord/commands/artifact-store";
import type { CommandRuntime } from "./commands.js";
import { createSecretDelivery } from "./command-secret.js";
import { createDestinationReader } from "./command-destination.js";
import { collectGuestCommand } from "./workbench-runtime.js";

export function guestRuntimeFixture(
  root: string,
  archive: Buffer,
  store: CommandArtifactStore,
  journal?: DatabaseSync,
) {
  const image = {
    directory: process.env.CONCORD_WORKBENCH_GUEST_DIR!,
    digest: process.env.CONCORD_WORKBENCH_GUEST_SHA256!,
  };
  const grants = journal && {
    deliver: createSecretDelivery(journal, root),
    read: createDestinationReader(journal),
  };
  let launches = 0;
  const controller = new AbortController();
  const runtime: CommandRuntime = {
    available: async () => true,
    reconcile: async () => ({ state: "safe_to_create" }),
    recover: async () => null,
    fenceStart: async () => ({ state: "unknown" }),
    async cancel() {
      controller.abort();
      return { state: "started" };
    },
    async execute(body, verification, _, launch) {
      const guest = await openCommandGuest(
        root,
        image,
        { base: archive, worktree: archive },
        createHash("sha256").update("(no diff)").digest("hex"),
        controller.signal,
      );
      try {
        const { receipt } = await launch(async () => {
          launches++;
          return {
            receipt: collectGuestCommand(
              guest,
              image.digest,
              body,
              verification,
              controller,
              store,
              grants,
            ),
          };
        });
        return await receipt;
      } finally {
        await guest.close();
      }
    },
  };
  return {
    runtime,
    get launches() {
      return launches;
    },
  };
}

export function createRunnerAppWithStubAdmission(options: RunnerAppOptions) {
  const admission: CommandAdmission = {
    assert: async () => {},
    admit: async (_db, _identity, action) => action(),
  };
  return createRunnerApp({
    ...options,
    commands: options.commands
      ? {
          ...options.commands,
          admission: options.commands.admission ?? admission,
        }
      : undefined,
  });
}

export function podmanContainerFixture(spec: SandboxSpec): PodmanContainer {
  return {
    Id: "c".repeat(64),
    Name: spec.name,
    Image: `sha256:${"b".repeat(64)}`,
    ImageName: spec.image,
    EffectiveCaps: [],
    BoundingCaps: [],
    Config: {
      Image: spec.image,
      Labels: spec.labels,
      User: "1000:1000",
      Cmd: ["serve"],
      Entrypoint: ["/usr/local/bin/concord-supervisor"],
      Env: [],
    },
    State: { Running: true, Status: "running", OOMKilled: false, ExitCode: 0 },
    Mounts: [],
    HostConfig: {
      Privileged: false,
      ReadonlyRootfs: true,
      Memory: 536870912,
      MemorySwap: 536870912,
      CpuQuota: 100000,
      CpuPeriod: 100000,
      PidsLimit: 128,
      NetworkMode: "none",
      IpcMode: "none",
      PidMode: "private",
      UTSMode: "private",
      CgroupMode: "private",
      CapDrop: ["ALL"],
      SecurityOpt: ["no-new-privileges"],
      LogConfig: { Type: "none" },
      RestartPolicy: { Name: "no" },
      AutoRemove: false,
      Devices: [],
      Tmpfs: null,
      Ulimits: [{ Name: "core", Hard: 0, Soft: 0 }],
    },
  };
}

export const inventory: CommandPoolInventory = {
  version: "command-pool-v2",
  poolId: "11111111-1111-4111-8111-111111111111",
  engineKind: "rootless-podman",
  markerId: "a".repeat(64),
  journalId: "33333333-3333-4333-8333-333333333333",
  serviceUid: 1234,
  serviceGid: 1234,
  subordinateUidStart: 100000,
  subordinateGidStart: 100000,
  socket: "/run/user/1234/podman/podman.sock",
  workspaceRoot: "/srv/workspaces",
  filesystemUuid: "22222222-2222-4222-8222-222222222222",
  sourceRoot: "/srv/runner/command-sources",
  slots: [
    {
      id: "slot-01",
      path: "/srv/workspaces/slot-01",
      projectId: 10001,
      uid: 100999,
      gid: 100999,
      bytes: 1073741824,
    },
  ],
};

export async function runtimeBinding(
  root: string,
  pool: CommandPool,
  identity: () => Promise<unknown>,
) {
  await mkdir(join(root, "command-runtime"), { recursive: true });
  await writeFile(
    join(root, "command-runtime", "identity"),
    inventory.journalId,
    { mode: 0o600 },
  );
  const db = new DatabaseSync(pool.databasePath);
  db.exec(
    "CREATE TABLE IF NOT EXISTS identity(id INTEGER PRIMARY KEY,value TEXT NOT NULL)",
  );
  db.prepare("INSERT OR IGNORE INTO identity VALUES(1,?)").run(
    inventory.journalId,
  );
  db.close();
  return {
    admission: { assert: async () => {} },
    verifyStore: async () => {},
    checkSocket: async () => {
      await identity();
    },
    captureExpected: expectedFixture,
    proveJournal: async () => {},
  };
}

export const expectedFixture: typeof expectedAttestation = async (
  descriptorDigest,
  projectId,
  filesystemUuid,
  sources,
) => ({
  descriptorDigest,
  projectId,
  filesystemUuid,
  workspace: { device: "1", inode: "2" },
  inputs: sources.map((s) => ({
    kind: s.kind,
    revision: s.revision,
    device: "1",
    inode: "2",
  })),
  mounts: [
    {
      destination: "/workspace",
      root: "/slot",
      device: "0:1",
      filesystem: "xfs",
      source: "/dev/test",
      parentDestination: "/",
      identity: { device: "1", inode: "2" },
    },
    ...sources.map((s) => ({
      destination: `/inputs/${s.kind}`,
      root: `/base/${s.kind}`,
      device: "0:1",
      filesystem: "xfs",
      source: "/dev/test",
      parentDestination: "/",
      identity: { device: "1", inode: "2" },
    })),
  ],
  runtimeFilesystem: {
    root: "/",
    device: "0:2",
    filesystem: "tmpfs",
    source: "tmpfs",
  },
  containerId: "0".repeat(64),
  canaries: [],
});

export function attestationFixture(input: Record<string, unknown>) {
  const expected = input.expected as AttestationExpected;
  const mounts = [
    {
      destination: "/",
      root: "/",
      device: "0:3",
      filesystem: "overlay",
      source: "overlay",
      options: ["ro"],
    },
    ...expected.mounts.map((m) => ({
      ...m,
      options: [m.destination === "/workspace" ? "rw" : "ro"],
    })),
    {
      destination: "/run/.containerenv",
      ...containerEnvOrigin(expected),
      options: ["ro", "nosuid", "nodev", "noexec"],
    },
  ];
  for (const [destination, filesystem, flags] of [
    ["/proc", "proc", "rw,nosuid,nodev,noexec"],
    ["/sys", "sysfs", "ro,nosuid,nodev,noexec"],
    ["/sys/fs/cgroup", "cgroup2", "ro,nosuid,nodev,noexec"],
    ["/dev", "tmpfs", "ro,nosuid"],
    ["/dev/pts", "devpts", "rw,nosuid,noexec"],
    ["/dev/mqueue", "mqueue", "rw,nosuid,nodev,noexec"],
  ])
    mounts.push({
      destination: destination!,
      filesystem: filesystem!,
      source: filesystem!,
      root: "/",
      device: filesystem === "proc" ? "0:4" : "0:5",
      options: flags!.split(","),
    });
  for (const name of ["null", "zero", "full", "random", "urandom", "tty"])
    mounts.push({
      destination: `/dev/${name}`,
      filesystem: "tmpfs",
      source: "tmpfs",
      root: `/${name}`,
      device: "0:6",
      options: ["rw", "nosuid"],
    });
  for (const name of ["bus", "fs", "irq", "sys", "sysrq-trigger", "asound"])
    mounts.push({
      destination: `/proc/${name}`,
      filesystem: "proc",
      source: "proc",
      root: `/${name}`,
      device: "0:4",
      options: ["ro", "nosuid", "nodev", "noexec"],
    });
  for (const name of ["kcore", "keys", "timer_list", "interrupts"])
    mounts.push({
      destination: `/proc/${name}`,
      filesystem: "tmpfs",
      source: "tmpfs",
      root: "/null",
      device: "0:6",
      options: ["rw", "nosuid"],
    });
  for (const destination of [
    "/proc/acpi",
    "/proc/scsi",
    "/sys/firmware",
    "/sys/devices/virtual/powercap",
    "/sys/fs/selinux",
  ])
    mounts.push({
      destination,
      filesystem: expected.runtimeFilesystem.filesystem,
      source: expected.runtimeFilesystem.source,
      root: `${expected.runtimeFilesystem.root.replace(/\/$/, "")}/crun/.empty-directory`,
      device: expected.runtimeFilesystem.device,
      options: ["ro", "nosuid", "nodev"],
    });
  const records = mounts.map((m, i) => ({
    id: i + 1,
    parent: 1,
    root: m.root,
    destination: m.destination,
    device: m.device,
    filesystem: m.filesystem,
    source: m.source,
    options: m.options,
    propagation: [],
    superOptions: ["rw"],
  }));
  for (const m of records)
    m.parent =
      records
        .filter(
          (p) =>
            m.destination.startsWith(
              `${p.destination === "/" ? "" : p.destination}/`,
            ) && p.destination !== m.destination,
        )
        .sort((a, b) => b.destination.length - a.destination.length)[0]?.id ??
      0;
  return Buffer.from(
    JSON.stringify({
      version: "command-attestation-v2",
      operation: input.operation,
      challenge: input.challenge,
      configurationDigest: input.configurationDigest,
      expected,
      cpu: "100000 100000",
      memory: "536870912",
      swap: "0",
      pids: "128",
      uid: 1000,
      gid: 1000,
      pid: 1,
      seccompFilters: 1,
      core: [0, 0],
      namespaces: ["mnt", "pid", "net", "ipc", "uts", "cgroup", "user"].map(
        (kind) => `${kind}:[1]`,
      ),
      security: [
        "CapInh:0000000000000000",
        "CapPrm:0000000000000000",
        "CapEff:0000000000000000",
        "CapBnd:0000000000000000",
        "CapAmb:0000000000000000",
        "NoNewPrivs:1",
        "Seccomp:2",
      ],
      label: "system_u:system_r:container_t:s0",
      mounts: records,
    }),
  );
}
