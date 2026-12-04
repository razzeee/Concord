import { constants } from "node:fs";
import { lstat, open, readFile, stat, type FileHandle } from "node:fs/promises";
import { dirname, join } from "node:path";
import { spawn } from "node:child_process";
import {
  pilotMaintenanceSchema,
  idSchema,
  type PilotMaintenance,
} from "@concord/contracts";
import { assertEmergencyOpen } from "../../../scripts/concord-setup/emergency-gate.mjs";

type Options = {
  root: string;
  installationId: string;
  poolId: string;
  readState?: () => Promise<unknown>;
  trustedUid?: number;
  emergency?: () => Promise<number>;
};
export type MaintenanceOwnership = Pick<FileHandle, "fd" | "close">;
const physicalOwners = new Map<
  string,
  { file: FileHandle; references: number; generation: number }
>();

export function pilotMaintenanceOptions(
  poolId: string,
  environment: NodeJS.ProcessEnv = process.env,
): Options | undefined {
  if (!environment.CONCORD_INSTALLATION_ID) return undefined;
  const installationId = idSchema.parse(environment.CONCORD_INSTALLATION_ID);
  return {
    root: "/etc/concord/deployments/concord-pilot/maintenance",
    installationId,
    poolId,
  };
}

async function state(options: Options) {
  await (
    options.emergency ??
    (() =>
      assertEmergencyOpen(
        join(options.root, "emergency"),
        options.installationId,
        undefined,
        options.trustedUid ?? 0,
      ))
  )();
  let value: unknown;
  if (options.readState) value = await options.readState();
  else {
    for (let path = options.root; ; path = dirname(path)) {
      const info = await lstat(path);
      if (!info.isDirectory() || info.uid !== 0 || info.mode & 0o022)
        throw Error("maintenance_parent_untrusted");
      if (path === "/") break;
    }
    const file = await open(
      join(options.root, "state.json"),
      constants.O_RDONLY | constants.O_NOFOLLOW,
    );
    try {
      const info = await file.stat();
      if (
        !info.isFile() ||
        info.uid !== 0 ||
        info.nlink !== 1 ||
        info.mode & 0o022 ||
        info.size > 1048576
      )
        throw Error("maintenance_state_untrusted");
      value = JSON.parse(await file.readFile("utf8"));
    } finally {
      await file.close();
    }
  }
  const result = pilotMaintenanceSchema.parse(value);
  if (
    result.installationId !== options.installationId ||
    result.poolId !== options.poolId ||
    new Set(result.operations).size !== result.operations.length
  )
    throw Error("maintenance_identity_changed");
  return result;
}

async function lock(
  options: Options,
  name: "ownership.lock" | "admission.lock",
  exclusive: boolean,
): Promise<FileHandle> {
  const file = await open(
    join(options.root, name),
    constants.O_RDONLY | constants.O_NOFOLLOW,
  );
  try {
    const info = await file.stat();
    if (
      !info.isFile() ||
      info.nlink !== 1 ||
      info.uid !== (options.trustedUid ?? 0) ||
      info.mode & 0o022
    )
      throw Error("maintenance_lock_untrusted");
    await new Promise<void>((resolve, reject) => {
      const child = spawn(
        "/usr/bin/flock",
        [exclusive ? "--exclusive" : "--shared", "--nonblock", "3"],
        {
          env: { PATH: "/usr/bin:/bin" },
          cwd: "/",
          stdio: ["ignore", "ignore", "ignore", file.fd],
        },
      );
      child.once("error", () => reject(Error("maintenance_locked")));
      child.once("close", (code) =>
        code === 0 ? resolve() : reject(Error("maintenance_locked")),
      );
    });
    return file;
  } catch (error) {
    await file.close();
    throw error;
  }
}

async function ownedPhysical(current: PilotMaintenance) {
  const bootId = (
    await readFile("/proc/sys/kernel/random/boot_id", "utf8")
  ).trim();
  const processStat = await readFile("/proc/self/stat", "utf8");
  const startTime = processStat
    .slice(processStat.lastIndexOf(")") + 2)
    .split(" ")[19];
  const namespace = await stat("/proc/self/ns/pid");
  return (
    current.phase === "physical" &&
    current.owner?.pid === process.pid &&
    current.owner.bootId === bootId &&
    current.owner.startTime === startTime &&
    current.owner.pidNamespace === String(namespace.ino)
  );
}

// The file description remains locked until close, including across inherited FDs.
export async function acquireMaintenanceOwnership(
  options: Options,
  mode: "normal" | "physical",
): Promise<MaintenanceOwnership> {
  const initial = await state(options);
  const key = `${options.root}:${options.installationId}:${options.poolId}`;
  const existing = mode === "physical" ? physicalOwners.get(key) : undefined;
  if (existing) {
    if (
      !(await ownedPhysical(initial)) ||
      existing.generation !== initial.generation
    )
      throw Error("maintenance_owner_unverified");
    existing.references++;
    let closed = false;
    return {
      fd: existing.file.fd,
      close: async () => {
        if (!closed) {
          closed = true;
          if (--existing.references === 0) {
            physicalOwners.delete(key);
            await existing.file.close();
          }
        }
      },
    };
  }
  const held = await lock(options, "ownership.lock", mode === "physical");
  try {
    const current = await state(options);
    if (
      mode === "normal"
        ? !["normal", "restoring"].includes(current.phase)
        : !(await ownedPhysical(current))
    )
      throw Error("maintenance_owner_unverified");
    if (mode === "physical") {
      const entry = {
        file: held,
        references: 1,
        generation: current.generation,
      };
      physicalOwners.set(key, entry);
      let closed = false;
      return {
        fd: held.fd,
        close: async () => {
          if (!closed) {
            closed = true;
            if (--entry.references === 0) {
              physicalOwners.delete(key);
              await held.close();
            }
          }
        },
      };
    }
    return held;
  } catch (error) {
    await held.close();
    throw error;
  }
}

export async function withMaintenanceAdmission<T>(
  options: Options,
  operation: string,
  work: () => Promise<T>,
) {
  await state(options);
  const held = await lock(options, "admission.lock", false);
  try {
    const current = await state(options);
    if (
      current.phase !== "normal" &&
      !(
        current.operations.includes(operation) &&
        (current.phase === "draining" || (await ownedPhysical(current)))
      )
    )
      throw Error("maintenance_admission_blocked");
    return await work();
  } finally {
    await held.close();
  }
}
