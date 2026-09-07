import { spawn } from "node:child_process";
import { z } from "zod";

export const supervisorResultSchema = z.object({
  version: z.literal("command-supervisor-v1"), operation: z.string().uuid(), state: z.enum(["running", "terminal"]),
  configurationDigest: z.string().regex(/^[0-9a-f]{64}$/), stdoutChecksum: z.string().regex(/^[0-9a-f]{64}$/), stderrChecksum: z.string().regex(/^[0-9a-f]{64}$/), diffChecksum: z.string().regex(/^[0-9a-f]{64}$/).nullable(),
  reason: z.enum(["process_exited", "cancelled", "wall_time_limit", "stdout_limit", "stderr_limit", "sandbox_setup_failed", "collection_failed", "disk_limit", "memory_limit", "process_limit", "changed_file_limit", "diff_limit"]),
  exitCode: z.number().int().min(0).max(255).nullable(), signal: z.string().regex(/^SIG[A-Z0-9]+$/).nullable(),
  startedAt: z.string().datetime(), completedAt: z.string().datetime(),
  stdoutBytes: z.number().int().min(0).max(10485760), stderrBytes: z.number().int().min(0).max(10485760), diffBytes: z.number().int().min(0).max(20971520).nullable(),
  diffBytesLowerBound: z.number().int().nonnegative().optional(),
  changedFiles: z.object({ complete: z.boolean(), files: z.array(z.object({ path: z.string().max(4096), previousPath: z.string().max(4096).optional(), change: z.enum(["added", "modified", "deleted", "renamed", "mode_changed"]) }).strict()).max(10000) }).strict(),
}).strict();
export type SupervisorResult = z.infer<typeof supervisorResultSchema>;
export type SandboxSpec = { name: string; image: string; slot?: string; sources: { kind: "code" | "context"; path: string }[]; labels: Record<string, string>; mode?: "serve" | "clean" | "probe" | "identity"; projectId?: number; filesystemUuid?: string };
export const imagePattern = /^[a-zA-Z0-9][a-zA-Z0-9./:_-]*@sha256:[0-9a-f]{64}$/;

export type DockerRun = (args: string[], options?: { input?: Buffer; timeoutMs?: number; maxBytes?: number }) => Promise<Buffer>;

export class DockerCommandError extends Error {
  constructor(readonly outcome: "not_dispatched" | "rejected" | "unknown") { super("command_docker_unavailable"); }
}
export function dockerFailure(args: string[], diagnostic: string, interrupted: boolean) {
  // Only pre-allocation validation responses establish rejection. Generic daemon
  // errors, EOF, signals, truncated diagnostics and timeouts remain ambiguous.
  const create = args.includes("create") && args.includes("container");
  const rejected = /^(?:unknown (?:shorthand )?flag:|invalid argument [^\n]+ for "--[a-z-]+" flag:|invalid reference format(?:\r?\n|$)|Error response from daemon: (?:invalid mount config for type |invalid volume specification: |No such image: |Invalid container name ))/.test(diagnostic);
  return new DockerCommandError(!interrupted && create && rejected ? "rejected" : "unknown");
}

// The CLI receives no ambient Docker context, credentials, proxies or configuration.
export const runCommandDocker: DockerRun = (args, options = {}) => new Promise((resolve, reject) => {
  const child = spawn("/usr/bin/docker", args, { env: { PATH: "/usr/bin:/bin", HOME: "/nonexistent", DOCKER_CONFIG: "/nonexistent", LANG: "C" }, stdio: ["pipe", "pipe", "pipe"], detached: true });
  const chunks: Buffer[] = [];
  let size = 0, failed = false, diagnostic = "", diagnosticBytes = 0;
  const fail = () => { failed = true; try { process.kill(-child.pid!, "SIGKILL"); } catch {} };
  const timer = setTimeout(fail, options.timeoutMs ?? 10_000);
  child.stdout.on("data", (chunk: Buffer) => { size += chunk.length; if (size > (options.maxBytes ?? 1_048_576)) fail(); else chunks.push(chunk); });
  child.stderr.on("data", (bytes: Buffer) => { diagnosticBytes += bytes.length; if (diagnosticBytes <= 65536) diagnostic += bytes.toString("utf8"); });
  child.stdin.on("error", () => {});
  child.once("error", () => { clearTimeout(timer); reject(new DockerCommandError("not_dispatched")); });
  child.once("close", (code) => { clearTimeout(timer); if (failed || code !== 0) reject(dockerFailure(args, diagnostic, failed || code === null || diagnosticBytes > 65536)); else resolve(Buffer.concat(chunks)); });
  child.stdin.end(options.input);
});

export function createCommandDocker(socket: string, run: DockerRun = runCommandDocker) {
  if (!/^\/run\/user\/[1-9][0-9]*\/docker\.sock$/.test(socket)) throw new Error("command_docker_socket_invalid");
  const call: DockerRun = (args, options) => run(["--host", `unix://${socket}`, ...args], options);
  const containerName = (name: string) => { if (!/^concord-(command|maintenance|probe|pool)-[a-zA-Z0-9-]+$/.test(name)) throw new Error("command_container_name_invalid"); return name; };
  const docker = {
    call,
    identity: async () => {
      const value = JSON.parse((await call(["info", "--format", "{{json .}}"])).toString());
      if (typeof value.ID !== "string" || !value.ID || !Array.isArray(value.SecurityOptions) || !value.SecurityOptions.includes("name=rootless") || value.CgroupDriver !== "systemd" || value.CgroupVersion !== "2") throw new Error("command_docker_not_rootless");
      return value as { ID: string; SecurityOptions: string[]; CgroupDriver: string; CgroupVersion: string };
    },
    image: async (image: string) => {
      if (!imagePattern.test(image)) throw new Error("command_image_unpinned");
      const value = JSON.parse((await call(["image", "inspect", image])).toString());
      if (!Array.isArray(value) || value.length !== 1 || !/^sha256:[0-9a-f]{64}$/.test(value[0]?.Id) || value[0]?.Config?.Labels?.["concord.supervisor"] !== "command-supervisor-v1" || Object.keys(value[0]?.Config?.Volumes ?? {}).length) throw new Error("command_image_invalid");
      return value[0].Id as string;
    },
    inspect: async (name: string): Promise<Record<string, any> | null> => {
      const ids = (await call(["container", "ls", "--all", "--no-trunc", "--filter", `name=^/${containerName(name)}$`, "--format", "{{.ID}}"])).toString().trim();
      if (!ids) return null;
      if (!/^[0-9a-f]{64}$/.test(ids)) throw new Error("command_container_ambiguous");
      const values = JSON.parse((await call(["container", "inspect", ids])).toString());
      if (!Array.isArray(values) || values.length !== 1 || values[0]?.Id !== ids || values[0]?.Name !== `/${name}`) throw new Error("command_container_ambiguous");
      return values[0];
    },
    create: async (spec: SandboxSpec) => {
      let dispatched = false;
      try {
      if (!imagePattern.test(spec.image)) throw new Error("command_image_unpinned");
      if (spec.mode === "identity" ? spec.slot || spec.sources.length : !spec.slot) throw new Error("command_mount_invalid");
      const mountPath = (path: string) => { if (!/^\/[a-zA-Z0-9_./-]+$/.test(path) || path.split("/").some((p) => p === ".." || p === ".")) throw new Error("command_mount_invalid"); return path; };
      const args = ["container", "create", "--name", containerName(spec.name), "--pull", "never", "--user", "1000:1000", "--read-only", "--cap-drop", "ALL", "--security-opt", "no-new-privileges", "--cpus", "1", "--memory", "536870912", "--memory-swap", "536870912", "--pids-limit", "128", "--network", "none", "--ipc", "none", "--log-driver", "none", "--restart", "no", "--ulimit", "core=0:0", "--entrypoint", "/usr/local/bin/concord-supervisor"];
      if (spec.slot) args.push("--mount", `type=bind,src=${mountPath(spec.slot)},dst=/workspace,bind-propagation=rprivate`);
      for (const source of spec.sources) args.push("--mount", `type=bind,src=${mountPath(source.path)},dst=/inputs/${source.kind},readonly,bind-recursive=readonly`);
      for (const [key, value] of Object.entries(spec.labels)) { if (!/^concord\.[a-z]+$/.test(key) || !/^[a-zA-Z0-9:.-]+$/.test(value)) throw new Error("command_label_invalid"); args.push("--label", `${key}=${value}`); }
      args.push(spec.image, spec.mode ?? "serve");
      if (spec.mode !== "identity") {
        if (!Number.isSafeInteger(spec.projectId) || spec.projectId! <= 0 || !z.string().uuid().safeParse(spec.filesystemUuid).success) throw new Error("command_project_invalid");
        args.push(String(spec.projectId), spec.filesystemUuid!);
      }
      dispatched = true;
      const id = (await call(args, { timeoutMs: 30_000 })).toString().trim();
      if (!/^[0-9a-f]{64}$/.test(id)) throw new Error("command_container_ambiguous");
      const values = JSON.parse((await call(["container", "inspect", id])).toString());
      const value = values?.[0], host = value?.HostConfig;
      const mounts = [...(spec.slot ? [{ Source: spec.slot, Destination: "/workspace", RW: true }] : []), ...spec.sources.map((source) => ({ Source: source.path, Destination: `/inputs/${source.kind}`, RW: false }))];
      if (!Array.isArray(values) || values.length !== 1 || value?.Id !== id || value?.Config?.User !== "1000:1000" || value.Config.Image !== spec.image || host?.Privileged !== false || host.ReadonlyRootfs !== true || host.NanoCpus !== 1000000000 || host.Memory !== 536870912 || host.MemorySwap !== 536870912 || host.PidsLimit !== 128 || host.NetworkMode !== "none" || host.IpcMode !== "none" || host.PidMode !== "" || host.LogConfig?.Type !== "none" || JSON.stringify(host.CapDrop) !== '["ALL"]' || !host.SecurityOpt?.includes("no-new-privileges") || (host.Devices?.length ?? 0) !== 0 || Object.keys(host.Tmpfs ?? {}).length !== 0 || !Array.isArray(value.Mounts) || value.Mounts.length !== mounts.length || mounts.some((expected) => !value.Mounts.some((actual: Record<string, unknown>) => actual.Type === "bind" && actual.Source === expected.Source && actual.Destination === expected.Destination && actual.RW === expected.RW && actual.Propagation === "rprivate"))) throw new Error("command_container_constraints_unverified");
      return id;
      } catch (error) { if (!dispatched) throw new DockerCommandError("not_dispatched"); throw error; }
    },
    start: async (name: string) => { await call(["container", "start", containerName(name)], { timeoutMs: 30_000 }); },
    remove: async (name: string) => { await call(["container", "rm", "--force", containerName(name)], { timeoutMs: 30_000 }); },
    control: async (name: string, request: Record<string, unknown>, maxBytes = 65536) => {
      const input = Buffer.from(JSON.stringify(request));
      if (input.length > 262144) throw new Error("command_control_invalid");
      return call(["container", "exec", "--user", "1001:1001", "--interactive", containerName(name), "/usr/local/bin/concord-supervisor", "control"], { input, maxBytes, timeoutMs: 10_000 });
    },
    // A stopped, mount-free daemon record binds the pool to one durable journal.
    // It prevents an empty replacement runner volume from claiming old absence.
    claimPool: async (pool: string, journal: string, image: string): Promise<void> => {
      const name = `concord-pool-${pool}`;
      let existing = await docker.inspect(name);
      if (!existing) {
        try { await docker.create({ name, image, sources: [], mode: "identity", labels: { "concord.pool": pool, "concord.journal": journal } }); }
        catch { /* A concurrent instance may have installed the same identity. */ }
        existing = await docker.inspect(name);
      }
      if (existing?.Config?.Labels?.["concord.pool"] !== pool || existing.Config.Labels["concord.journal"] !== journal || JSON.stringify(existing.Config.Cmd) !== '["identity"]' || existing.State?.Status !== "created" || (existing.Mounts?.length ?? -1) !== 0) throw new Error("command_pool_journal_conflict");
    },
  };
  return docker;
}
export type CommandDocker = ReturnType<typeof createCommandDocker>;
