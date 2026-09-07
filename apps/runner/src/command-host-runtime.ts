import { createHash } from "node:crypto";
import { lstat, realpath, readdir, statfs, readFile, access } from "node:fs/promises";
import { constants } from "node:fs";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { createCommandArtifactStore } from "@concord/commands/artifact-store";
import { createCommandDocker, imagePattern, type DockerRun } from "./command-docker.js";
import { createCommandPool, readCommandPoolInventory, type CommandSlot } from "./command-pool.js";
import { createCommandRuntime } from "./command-runtime.js";
import type { CommandSources } from "./command-sources.js";
import type { CommandRuntime } from "./commands.js";

export const unavailableCommandRuntime: CommandRuntime = {
  available: async () => false, reconcile: async () => ({ state: "unknown" }), recover: async () => null,
  fenceStart: async () => ({ state: "unknown" }), cancel: async () => ({ state: "unknown" }), execute: async () => { throw new Error("command_runtime_unavailable"); },
};

export async function readOnlyProbeSources(sourceRoot: string, nestedMount: (path: string) => Promise<boolean> = async (path) => {
  const result=await promisify(execFile)("/usr/bin/findmnt",["--json","--mountpoint",path,"--output","TARGET,OPTIONS"],{env:{PATH:"/usr/bin:/bin",LANG:"C"},timeout:10_000,maxBuffer:65536});
  const mounts=JSON.parse(result.stdout).filesystems;
  return Array.isArray(mounts)&&mounts.length===1&&mounts[0].target===path&&String(mounts[0].options).split(",").includes("rw");
}) {
  const root=join(sourceRoot,"readiness-probe");
  for(const directory of [root,join(root,"nested")]) { const info=await lstat(directory); if(await realpath(directory)!==directory || !info.isDirectory() || (info.mode&0o005)!==0o005) throw new Error("command_readonly_probe_invalid"); }
  for(const file of [join(root,"top"),join(root,"nested","child")]) {
    const info=await lstat(file);
    if(!info.isFile()||info.size!==26||(info.mode&0o222)!==0o222||await readFile(file,"utf8")!=="concord-readonly-probe-v1\n") throw new Error("command_readonly_probe_invalid");
    await access(file, constants.W_OK).catch(() => { throw new Error("command_readonly_probe_invalid"); });
  }
  if(!await nestedMount(join(root,"nested"))) throw new Error("command_recursive_probe_missing");
  return [{kind:"code" as const,path:root},{kind:"context" as const,path:root}];
}

type SocketInfo = { uid: number; mode: number; dev: number; ino: number; ctimeMs: number; isSocket(): boolean };
export function createRuntimeSocketCheck(options: { socket: string; uid: number; daemonId: string; inspect?: (path: string) => Promise<SocketInfo>; identity(): Promise<{ ID: string }>; verifyJournal(): Promise<void>; invalidate(): void }) {
  let accepted = "";
  const inspect = options.inspect ?? lstat;
  const fingerprint = (socket: SocketInfo) => `${socket.dev}:${socket.ino}:${socket.ctimeMs}`;
  return async () => {
    try {
      const socket = await inspect(options.socket);
      if (!socket.isSocket() || socket.uid !== options.uid || socket.mode & 0o007) throw new Error("command_socket_untrusted");
      const current = fingerprint(socket);
      if (accepted && accepted !== current) options.invalidate();
      if ((await options.identity()).ID !== options.daemonId) throw new Error("command_daemon_changed");
      await options.verifyJournal();
      if (fingerprint(await inspect(options.socket)) !== current) throw new Error("command_socket_changed_during_verification");
      // Adopt only a validated replacement. Invalidating the cached readiness
      // timestamp forces a full pool probe before new execution is advertised.
      accepted = current;
    } catch (error) { options.invalidate(); throw error; }
  };
}

export async function createHostCommandRuntime(options: { root: string; sources: Pick<CommandSources, "fence" | "cleanup">; environment?: NodeJS.ProcessEnv; run?: DockerRun }) {
  const env = options.environment ?? process.env;
  const settings = [env.RUNNER_ROOTLESS_SOCKET, env.RUNNER_POOL_CONFIG, env.RUNNER_WORKSPACE_ROOT, env.RUNNER_SOURCE_ROOT, env.RUNNER_COMMAND_IMAGE];
  if (settings.every((s) => !s)) return undefined;
  if (settings.some((s) => !s) || !imagePattern.test(env.RUNNER_COMMAND_IMAGE!)) throw new Error("command_runtime_configuration_invalid");
  const inventory = await readCommandPoolInventory(env.RUNNER_POOL_CONFIG!);
  if (inventory.socket !== env.RUNNER_ROOTLESS_SOCKET || inventory.workspaceRoot !== env.RUNNER_WORKSPACE_ROOT || inventory.sourceRoot !== env.RUNNER_SOURCE_ROOT || inventory.sourceRoot !== join(options.root, "command-sources") || process.getuid?.() !== inventory.serviceUid || process.getgid?.() !== inventory.serviceGid) throw new Error("command_runtime_configuration_invalid");
  if (!env.S3_COMMAND_BUCKET) throw new Error("command_runtime_store_missing");
  const store = createCommandArtifactStore(env);
  if (!store) throw new Error("command_runtime_store_missing");
  const docker = createCommandDocker(inventory.socket, options.run);
  let checkedAt = 0, closed = false, probing: Promise<void> | undefined;
  let probeDeadline = Number.POSITIVE_INFINITY;
  let verifyJournal: () => Promise<void>;
  const checkSocket = createRuntimeSocketCheck({ socket: inventory.socket, uid: inventory.serviceUid, daemonId: inventory.daemonId, identity: docker.identity, verifyJournal: () => verifyJournal(), invalidate: () => { checkedAt = 0; } });
  async function hostChecks() {
    if (JSON.stringify(await readCommandPoolInventory(env.RUNNER_POOL_CONFIG!)) !== JSON.stringify(inventory)) throw new Error("command_pool_inventory_changed");
    await checkSocket();
    await docker.image(env.RUNNER_COMMAND_IMAGE!);
    for (const path of [inventory.workspaceRoot, inventory.sourceRoot]) if (await realpath(path) !== path || !(await lstat(path)).isDirectory()) throw new Error("command_host_path_invalid");
    const poolRoot = await lstat(inventory.workspaceRoot);
    if (poolRoot.uid !== 0 || poolRoot.mode & 0o022) throw new Error("command_pool_parent_untrusted");
    if ((await statfs(inventory.workspaceRoot)).type !== 0x58465342) throw new Error("command_pool_not_xfs");
    const mount = await promisify(execFile)("/usr/bin/findmnt", ["--json", "--mountpoint", inventory.workspaceRoot, "--output", "FSTYPE,OPTIONS"], { env: { PATH: "/usr/bin:/bin", LANG: "C" }, timeout: 10_000, maxBuffer: 65536 });
    const filesystems = JSON.parse(mount.stdout).filesystems;
    if (!Array.isArray(filesystems) || filesystems.length !== 1 || filesystems[0].fstype !== "xfs" || !String(filesystems[0].options).split(",").some((s) => s === "prjquota" || s === "pquota")) throw new Error("command_pool_mount_invalid");
  }
  async function verifySlot(slot: CommandSlot, owned: boolean) {
    if (Date.now() >= probeDeadline) return false;
    await hostChecks();
    if (await realpath(slot.path) !== slot.path) return false;
    const stat = await lstat(slot.path);
    if (!stat.isDirectory() || stat.uid !== slot.uid || stat.gid !== slot.gid) return false;
    const names = (await docker.call(["container", "ls", "--all", "--filter", `label=concord.pool=${inventory.poolId}`, "--format", "{{.Names}}"])).toString().trim().split("\n").filter(Boolean);
    let priorMaintenance = false;
    for (const name of names) {
      const existing = await docker.inspect(name);
      if (existing?.Mounts?.some((mount: { Source: string }) => mount.Source === slot.path)) {
        if (!name.startsWith(`concord-maintenance-${inventory.poolId}-${slot.id}`) && !name.startsWith(`concord-probe-${inventory.poolId}-${slot.id}`)) return false;
        if (existing.Config?.Labels?.["concord.pool"] !== inventory.poolId || existing.Config?.Labels?.["concord.slot"] !== slot.id) return false;
        priorMaintenance = true;
        await docker.remove(name);
        if (await docker.inspect(name)) return false;
      }
    }
    if (!owned && !priorMaintenance && (await readdir(slot.path)).length !== 0) return false;
    const inputs = await readOnlyProbeSources(inventory.sourceRoot);
    for (const mode of ["clean", "probe"] as const) {
      if (Date.now() >= probeDeadline) return false;
      const name = `concord-${mode === "clean" ? "maintenance" : "probe"}-${inventory.poolId}-${slot.id}`;
      await docker.create({ name, image: env.RUNNER_COMMAND_IMAGE!, slot: slot.path, sources: mode === "probe" ? inputs : [], mode, projectId: slot.projectId, filesystemUuid: inventory.filesystemUuid, labels: { "concord.pool": inventory.poolId, "concord.slot": slot.id } });
      await docker.start(name);
      const deadline = Math.min(probeDeadline, Date.now() + (mode === "clean" ? 30_000 : 180_000));
      let success = false;
      try {
        while (Date.now() < deadline && !closed) {
          const container = await docker.inspect(name);
          if (!container) break;
          if (!container.State?.Running) { success = container.State?.ExitCode === 0 && !container.State?.OOMKilled; break; }
          await delay(100);
        }
      } finally { await docker.remove(name); }
      if (!success || await docker.inspect(name)) return false;
    }
    return (await readdir(slot.path)).length === 0;
  }
  const pool = await createCommandPool(join(options.root, "command-runtime"), inventory, verifySlot).catch((error) => { store.close(); throw error; });
  const runtime = await createCommandRuntime({ root: options.root, docker, pool, image: env.RUNNER_COMMAND_IMAGE!, store, sources: options.sources, ready: async () => checkedAt > Date.now() - 60_000, proveJournal: (identity) => docker.claimPool(inventory.poolId, identity, env.RUNNER_COMMAND_IMAGE!) }).catch((error) => { pool.close(); store.close(); throw error; });
  verifyJournal = runtime.verifyIdentity;
  async function check() {
    try {
      await hostChecks();
      const bytes = Buffer.from("concord-runtime-readiness-v1");
      const checksum = createHash("sha256").update(bytes).digest("hex");
      const artifact = { bucket: store!.bucket, key: `runtime-probes/${inventory.poolId}`, bytes: bytes.length, checksum, mediaType: "application/octet-stream" as const };
      await store!.put(artifact.key, bytes, checksum);
      if (!(await store!.get(artifact)).equals(bytes)) throw new Error("command_store_unverified");
      if (!checkedAt || !await pool.available()) {
        probeDeadline = Date.now() + 600_000;
        await pool.verify();
        if (Date.now() >= probeDeadline) throw new Error("command_probe_timeout");
      }
      checkedAt = Date.now();
    } catch { checkedAt = 0; } finally { probeDeadline = Number.POSITIVE_INFINITY; }
  }
  function refresh() { if (!closed && !probing) { probing = check().finally(() => { probing = undefined; }); } }
  refresh();
  const timer = setInterval(refresh, 30_000); timer.unref();
  return { ...runtime, close: async () => { closed = true; clearInterval(timer); await probing; await runtime.close(); pool.close(); store.close(); } };
}
