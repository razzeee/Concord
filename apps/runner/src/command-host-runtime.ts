import { createHash, randomUUID, randomBytes } from "node:crypto";
import { commandBodyDigest } from "@concord/commands/protocol";
import {
  expectedAttestation,
  validateAttestation,
} from "./command-attestation.js";
import {
  lstat,
  realpath,
  readdir,
  statfs,
  readFile,
  access,
} from "node:fs/promises";
import { constants } from "node:fs";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { createCommandArtifactStore } from "@concord/commands/artifact-store";
import {
  createCommandPodman,
  imagePattern,
  type PodmanTransport,
} from "./command-podman.js";
import { createEngineGuard } from "./command-engine-state.js";
import { verifyCommandPoolMarker } from "./command-bootstrap.js";
import {
  createCommandPool,
  readCommandPoolInventory,
  type CommandSlot,
} from "./command-pool.js";
import { createCommandRuntime } from "./command-runtime.js";
import type { CommandSources } from "./command-sources.js";
import type { CommandRuntime } from "./commands.js";
import { createRuntimeSocketCheck } from "./command-socket.js";
import {
  acquireMaintenanceOwnership,
  pilotMaintenanceOptions,
  withMaintenanceAdmission,
} from "@concord/commands/runtime-maintenance";
export { createRuntimeSocketCheck } from "./command-socket.js";

// Called with the slot locked and claimed for verification. Maintenance
// helpers have no durable lease of their own once that lock is released.
export async function removeAbandonedSlotHelpers(
  podman: Pick<
    ReturnType<typeof createCommandPodman>,
    "list" | "inspect" | "remove"
  >,
  poolId: string,
  slot: CommandSlot,
) {
  const helpers: string[] = [];
  for (const { name, id } of await podman.list(poolId)) {
    const existing = await podman.inspect(id);
    if (!existing || existing.Name !== name)
      throw new Error("command_container_identity_conflict");
    if (!existing.Mounts.some((mount) => mount.Source === slot.path)) continue;
    const labels = existing.Config.Labels;
    if (
      (name !== `concord-maintenance-${poolId}-${slot.id}` &&
        name !== `concord-probe-${poolId}-${slot.id}`) ||
      labels["concord.pool"] !== poolId ||
      labels["concord.slot"] !== slot.id ||
      "concord.operation" in labels
    )
      throw new Error("command_slot_container_conflict");
    helpers.push(id);
  }
  for (const id of helpers) {
    await podman.remove(id);
    if (await podman.inspect(id))
      throw new Error("command_container_removal_pending");
  }
  return helpers.length > 0;
}

export const unavailableCommandRuntime: CommandRuntime = {
  available: async () => false,
  reconcile: async () => ({ state: "unknown" }),
  recover: async () => null,
  fenceStart: async () => ({ state: "unknown" }),
  cancel: async () => ({ state: "unknown" }),
  execute: async () => {
    throw new Error("command_runtime_unavailable");
  },
};

export async function readOnlyProbeSources(
  sourceRoot: string,
  nestedMount: (path: string) => Promise<boolean> = async (path) => {
    const result = await promisify(execFile)(
      "/usr/bin/findmnt",
      ["--json", "--mountpoint", path, "--output", "TARGET,OPTIONS"],
      {
        env: { PATH: "/usr/bin:/bin", LANG: "C" },
        timeout: 10_000,
        maxBuffer: 65536,
      },
    );
    const mounts = JSON.parse(result.stdout).filesystems;
    return (
      Array.isArray(mounts) &&
      mounts.length === 1 &&
      mounts[0].target === path &&
      String(mounts[0].options).split(",").includes("rw")
    );
  },
) {
  const root = join(sourceRoot, "readiness-probe");
  for (const directory of [root, join(root, "nested")]) {
    const info = await lstat(directory);
    if (
      (await realpath(directory)) !== directory ||
      !info.isDirectory() ||
      (info.mode & 0o005) !== 0o005
    )
      throw new Error("command_readonly_probe_invalid");
  }
  for (const file of [join(root, "top"), join(root, "nested", "child")]) {
    const info = await lstat(file);
    if (
      !info.isFile() ||
      info.size !== 26 ||
      (info.mode & 0o222) !== 0o222 ||
      (await readFile(file, "utf8")) !== "concord-readonly-probe-v1\n"
    )
      throw new Error("command_readonly_probe_invalid");
    await access(file, constants.W_OK).catch(() => {
      throw new Error("command_readonly_probe_invalid");
    });
  }
  if (!(await nestedMount(join(root, "nested"))))
    throw new Error("command_recursive_probe_missing");
  return [
    { kind: "code" as const, path: root },
    { kind: "context" as const, path: root },
  ];
}

export async function createHostCommandRuntime(options: {
  root: string;
  sources: Pick<CommandSources, "fence" | "cleanup">;
  environment?: NodeJS.ProcessEnv;
  transport?: PodmanTransport;
}) {
  const env = options.environment ?? process.env;
  if (!env.CONCORD_INSTALLATION_ID)
    return createOwnedHostCommandRuntime(options);
  const inventory = await readCommandPoolInventory(env.RUNNER_POOL_CONFIG!);
  const maintenance = pilotMaintenanceOptions(inventory.poolId, env)!;
  const owner = await acquireMaintenanceOwnership(
    maintenance,
    env.CONCORD_PHYSICAL_ACCEPTANCE === "1" ? "physical" : "normal",
  );
  try {
    const runtime = await createOwnedHostCommandRuntime(options);
    if (!runtime) {
      await owner.close();
      return runtime;
    }
    return {
      ...runtime,
      execute: (...args: Parameters<typeof runtime.execute>) =>
        withMaintenanceAdmission(
          maintenance,
          args[0].executionOperationId,
          () => runtime.execute(...args),
        ),
      close: async () => {
        try {
          await runtime.close();
        } finally {
          await owner.close();
        }
      },
    };
  } catch (error) {
    await owner.close();
    throw error;
  }
}

async function createOwnedHostCommandRuntime(options: {
  root: string;
  sources: Pick<CommandSources, "fence" | "cleanup">;
  environment?: NodeJS.ProcessEnv;
  transport?: PodmanTransport;
}) {
  const env = options.environment ?? process.env;
  const settings = [
    env.RUNNER_ROOTLESS_SOCKET,
    env.RUNNER_POOL_CONFIG,
    env.RUNNER_WORKSPACE_ROOT,
    env.RUNNER_SOURCE_ROOT,
    env.RUNNER_COMMAND_IMAGE,
  ];
  if (settings.every((s) => !s)) return undefined;
  if (settings.some((s) => !s) || !imagePattern.test(env.RUNNER_COMMAND_IMAGE!))
    throw new Error("command_runtime_configuration_invalid");
  const inventory = await readCommandPoolInventory(env.RUNNER_POOL_CONFIG!);
  if (
    inventory.socket !== env.RUNNER_ROOTLESS_SOCKET ||
    inventory.workspaceRoot !== env.RUNNER_WORKSPACE_ROOT ||
    inventory.sourceRoot !== env.RUNNER_SOURCE_ROOT ||
    inventory.sourceRoot !== join(options.root, "command-sources") ||
    process.getuid?.() !== inventory.serviceUid ||
    process.getgid?.() !== inventory.serviceGid
  )
    throw new Error("command_runtime_configuration_invalid");
  const store = createCommandArtifactStore(env);
  if (!store) throw new Error("command_runtime_store_missing");
  const podman = createCommandPodman(inventory.socket, options.transport);
  const engineGuard = createEngineGuard(options.root);
  const activation = await engineGuard.activation().catch((error) => {
    store.close();
    throw error;
  });
  if (
    activation.inventoryDigest !==
    createHash("sha256").update(JSON.stringify(inventory)).digest("hex")
  ) {
    store.close();
    throw new Error("command_pool_inventory_changed");
  }
  let checkedAt = 0,
    closed = false,
    probing: Promise<void> | undefined;
  let probeDeadline = Number.POSITIVE_INFINITY;
  const verifyJournal = () =>
    verifyCommandPoolMarker(options.root, inventory, podman);
  const checkSocket = createRuntimeSocketCheck({
    socket: inventory.socket,
    uid: inventory.serviceUid,
    gid: inventory.serviceGid,
    identity: podman.identity,
    verifyJournal,
    invalidate: () => {
      checkedAt = 0;
    },
  });
  async function hostChecks() {
    if (
      JSON.stringify(
        await readCommandPoolInventory(env.RUNNER_POOL_CONFIG!),
      ) !== JSON.stringify(inventory)
    )
      throw new Error("command_pool_inventory_changed");
    await checkSocket();
    await podman.image(env.RUNNER_COMMAND_IMAGE!);
    for (const path of [inventory.workspaceRoot, inventory.sourceRoot])
      if ((await realpath(path)) !== path || !(await lstat(path)).isDirectory())
        throw new Error("command_host_path_invalid");
    const poolRoot = await lstat(inventory.workspaceRoot);
    if (poolRoot.uid !== 0 || poolRoot.mode & 0o022)
      throw new Error("command_pool_parent_untrusted");
    if ((await statfs(inventory.workspaceRoot)).type !== 0x58465342)
      throw new Error("command_pool_not_xfs");
    const mount = await promisify(execFile)(
      "/usr/bin/findmnt",
      [
        "--json",
        "--mountpoint",
        inventory.workspaceRoot,
        "--output",
        "FSTYPE,OPTIONS",
      ],
      {
        env: { PATH: "/usr/bin:/bin", LANG: "C" },
        timeout: 10_000,
        maxBuffer: 65536,
      },
    );
    const filesystems = JSON.parse(mount.stdout).filesystems;
    if (
      !Array.isArray(filesystems) ||
      filesystems.length !== 1 ||
      filesystems[0].fstype !== "xfs" ||
      !String(filesystems[0].options)
        .split(",")
        .some((s) => s === "prjquota" || s === "pquota")
    )
      throw new Error("command_pool_mount_invalid");
  }
  async function verifySlot(slot: CommandSlot, owned: boolean) {
    if (Date.now() >= probeDeadline) return false;
    await hostChecks();
    if ((await realpath(slot.path)) !== slot.path) return false;
    const stat = await lstat(slot.path);
    if (!stat.isDirectory() || stat.uid !== slot.uid || stat.gid !== slot.gid)
      return false;
    const priorMaintenance = await removeAbandonedSlotHelpers(
      podman,
      inventory.poolId,
      slot,
    );
    if (!owned && !priorMaintenance && (await readdir(slot.path)).length !== 0)
      return false;
    const inputs = await readOnlyProbeSources(inventory.sourceRoot);
    for (const mode of ["clean", "probe"] as const) {
      if (Date.now() >= probeDeadline) return false;
      const name = `concord-${mode === "clean" ? "maintenance" : "probe"}-${inventory.poolId}-${slot.id}`;
      const operation = randomUUID(),
        token = randomBytes(32).toString("hex"),
        challenge = randomBytes(32).toString("hex");
      const configuration = {
        version: "command-supervisor-v1",
        operation,
        commandId: operation,
        command: { executable: mode, arguments: [], workingDirectory: "." },
        revision: "0".repeat(40),
      };
      const configurationDigest = commandBodyDigest(
        JSON.stringify(configuration),
      );
      const selected = mode === "probe" ? inputs : [];
      const expected = await expectedAttestation(
        commandBodyDigest(`${inventory.poolId}:${slot.id}:${mode}`),
        slot.projectId,
        inventory.filesystemUuid,
        selected.map((source) => ({ ...source, revision: "0".repeat(40) })),
        slot.path,
        inventory.socket,
        selected.flatMap((source) => [
          {
            path: join(source.path, "top"),
            destination: `/inputs/${source.kind}/top`,
          },
          {
            path: join(source.path, "nested", "child"),
            destination: `/inputs/${source.kind}/nested/child`,
          },
        ]),
      );
      await checkSocket();
      expected.containerId = await podman.create({
        name,
        image: env.RUNNER_COMMAND_IMAGE!,
        slot: slot.path,
        sources: selected,
        mode,
        projectId: slot.projectId,
        filesystemUuid: inventory.filesystemUuid,
        labels: { "concord.pool": inventory.poolId, "concord.slot": slot.id },
      });
      await checkSocket();
      await podman.start(name);
      const deadline = Math.min(
        probeDeadline,
        Date.now() + (mode === "clean" ? 30_000 : 180_000),
      );
      let success = false;
      try {
        await checkSocket();
        const binding = { operation, challenge, configurationDigest, expected };
        validateAttestation(
          await podman.control(
            name,
            {
              version: "command-supervisor-v1",
              action: "attest",
              token,
              ...binding,
            },
            262144,
          ),
          binding,
        );
        await checkSocket();
        const ack = JSON.parse(
          (
            await podman.control(name, {
              ...configuration,
              action: "configure",
              token,
              challenge,
              configurationDigest,
            })
          ).toString(),
        );
        if (ack.accepted !== true || Object.keys(ack).length !== 1)
          throw Error("command_probe_unacknowledged");
        while (Date.now() < deadline && !closed) {
          await checkSocket();
          let bytes: Buffer;
          try {
            bytes = await podman.control(name, {
              version: "command-supervisor-v1",
              action: "status",
              operation,
              token,
            });
          } catch {
            await delay(100);
            continue;
          }
          const report = JSON.parse(bytes.toString());
          if (
            report.operation !== operation ||
            report.configurationDigest !== configurationDigest
          )
            throw Error("command_probe_identity_invalid");
          if (report.state === "terminal") {
            success = report.success === true;
            break;
          }
          await delay(100);
        }
      } finally {
        await checkSocket();
        await podman.remove(name);
      }
      if (!success || (await podman.inspect(name))) return false;
    }
    return (await readdir(slot.path)).length === 0;
  }
  const pool = await createCommandPool(
    join(options.root, "command-runtime"),
    inventory,
    verifySlot,
  ).catch((error) => {
    store.close();
    throw error;
  });
  const runtime = await createCommandRuntime({
    root: options.root,
    podman,
    pool,
    engineGuard,
    checkSocket,
    image: env.RUNNER_COMMAND_IMAGE!,
    store,
    sources: options.sources,
    ready: async () => checkedAt > Date.now() - 60_000,
    proveJournal: async (identity) => {
      if (identity !== inventory.journalId)
        throw new Error("command_pool_journal_conflict");
      await verifyCommandPoolMarker(options.root, inventory, podman);
    },
  }).catch((error) => {
    pool.close();
    store.close();
    throw error;
  });
  async function check() {
    try {
      await hostChecks();
      const bytes = Buffer.from("concord-runtime-readiness-v1");
      const checksum = createHash("sha256").update(bytes).digest("hex");
      const artifact = {
        bucket: store!.bucket,
        key: `runtime-probes/${inventory.poolId}`,
        bytes: bytes.length,
        checksum,
        mediaType: "application/octet-stream" as const,
      };
      await store!.put(artifact.key, bytes, checksum);
      if (!(await store!.get(artifact)).equals(bytes))
        throw new Error("command_store_unverified");
      if (!checkedAt || !(await pool.available())) {
        probeDeadline = Date.now() + 600_000;
        await pool.verify();
        if (Date.now() >= probeDeadline)
          throw new Error("command_probe_timeout");
      }
      checkedAt = Date.now();
    } catch {
      checkedAt = 0;
    } finally {
      probeDeadline = Number.POSITIVE_INFINITY;
    }
  }
  function refresh() {
    if (!closed && !probing) {
      probing = check().finally(() => {
        probing = undefined;
      });
    }
  }
  refresh();
  const timer = setInterval(refresh, 30_000);
  timer.unref();
  return {
    ...runtime,
    close: async () => {
      closed = true;
      clearInterval(timer);
      await probing;
      await runtime.close();
      pool.close();
      store.close();
    },
  };
}
