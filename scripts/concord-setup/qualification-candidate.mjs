import { spawnSync } from "node:child_process";
import { readdir, lstat } from "node:fs/promises";
import { join } from "node:path";
import { availableParallelism, release, totalmem } from "node:os";
import { bytesDigest, buildSourceHash, digest } from "./plan.mjs";
import { sourceManifest } from "./discover.mjs";
import { qualificationStages } from "./qualification.mjs";
import { openPath, readBounded } from "./qualification-files.mjs";

const limitBytes = 1048576;
const tools = [
  "/usr/bin/podman",
  "/usr/bin/crun",
  "/usr/bin/newuidmap",
  "/usr/bin/newgidmap",
  "/usr/sbin/mkfs.xfs",
  "/usr/sbin/xfs_io",
  "/usr/bin/mount",
  "/usr/sbin/useradd",
  "/usr/bin/systemctl",
  "/usr/sbin/semanage",
  "/usr/bin/node",
  "/usr/bin/rustc",
  "/usr/bin/python3",
];
export function recordQuery(argv) {
  const result = spawnSync(argv[0], argv.slice(1), {
    cwd: "/",
    env: { PATH: "/usr/bin:/usr/sbin", LANG: "C", LC_ALL: "C" },
    encoding: "utf8",
    timeout: 10000,
    maxBuffer: limitBytes,
    stdio: ["ignore", "pipe", "pipe"],
  });
  const stream = (value) => {
    const text = value ?? "";
    return {
      text,
      bytes: Buffer.byteLength(text),
      sha256: bytesDigest(text),
      limitBytes,
      truncated: Boolean(result.error),
    };
  };
  return {
    argv,
    exitCode: result.status,
    signal: result.signal,
    error: result.error?.code ?? null,
    stdout: stream(result.stdout),
    stderr: stream(result.stderr),
  };
}
async function fileIdentity(path) {
  const file = await openPath(path);
  try {
    const before = await file.stat();
    if (!before.isFile() || before.nlink !== 1 || before.size > 33554432)
      throw Error("candidate_file_unbounded");
    const data = await readBounded(file, 33554432);
    const after = await file.stat();
    if (
      before.size !== after.size ||
      before.mtimeMs !== after.mtimeMs ||
      before.ctimeMs !== after.ctimeMs
    )
      throw Error("candidate_file_changed");
    return {
      path,
      bytes: data.length,
      sha256: bytesDigest(data),
      uid: before.uid,
      mode: before.mode & 0o777,
    };
  } finally {
    await file.close();
  }
}

// Enumerates only existing cache contents. Never calls DNF, including cache-only
// DNF commands which can create logs or update bookkeeping.
export async function readCachedMetadata(root, query = recordQuery) {
  const files = [],
    unknown = [];
  let entries = 0;
  async function walk(path, depth) {
    try {
      const info = await lstat(path);
      if (info.isSymbolicLink()) throw Error("cache_symlink");
      if (info.isDirectory()) {
        if (depth > 8) throw Error("cache_depth");
        for (const name of (await readdir(path)).sort()) {
          if (++entries > 4096) throw Error("cache_entries");
          await walk(join(path, name), depth + 1);
        }
      } else if (
        info.isFile() &&
        /(?:repomd\.xml|\.(?:solv|xml|gz|xz|zst|rpm))$/.test(path)
      ) {
        const identity = await fileIdentity(path);
        const payload = path.endsWith(".rpm")
          ? {
              identity: query([
                "/usr/bin/rpm",
                "-qp",
                "--qf",
                "%{NEVRA}\t%{SIGPGP:pgpsig}\t%{SIGGPG:pgpsig}\n",
                path,
              ]),
              signature: query(["/usr/bin/rpm", "--checksig", path]),
            }
          : null;
        files.push({ ...identity, payload });
      }
    } catch (error) {
      unknown.push({ path, reason: error.code ?? error.message });
    }
  }
  await walk(root, 0);
  return {
    root,
    status: unknown.length ? "unknown" : "observed",
    files,
    unknown,
  };
}

export async function recordCandidate(root) {
  if (process.getuid() === 0) throw Error("nonroot_operator_required");
  const source = await sourceManifest(root);
  const observations = {};
  for (const [name, argv] of Object.entries({
    os: ["/usr/bin/cat", "/etc/os-release"],
    machine: ["/usr/bin/cat", "/etc/machine-id"],
    boot: ["/usr/bin/cat", "/proc/sys/kernel/random/boot_id"],
    packages: [
      "/usr/bin/rpm",
      "-qa",
      "--qf",
      "%{NAME}\t%{NEVRA}\t%{SOURCERPM}\n",
    ],
    qemu: ["/usr/bin/qemu-system-x86_64", "--version"],
    virsh: ["/usr/bin/virsh", "--version"],
  }))
    observations[name] = recordQuery(argv);
  const providers = tools.map((path) => ({
    path,
    result: recordQuery([
      "/usr/bin/rpm",
      "-qf",
      "--qf",
      "%{NAME}\t%{NEVRA}\t%{SOURCERPM}\n",
      path,
    ]),
  }));
  const caches = [];
  for (const path of ["/var/cache/libdnf5", "/var/cache/dnf"])
    caches.push(await readCachedMetadata(path));
  const host = {
    kernel: release(),
    cpus: availableParallelism(),
    memoryBytes: totalmem(),
    observations,
  };
  return {
    version: "concord-qualification-candidate-v1",
    profile: "fedora-44-x64-preinstalled",
    source: { ...source, sourceHash: buildSourceHash(source.manifest) },
    host,
    hostHash: digest(host),
    providers,
    caches,
    executable: false,
    qualified: false,
    stages: qualificationStages.map((id) => ({ id, status: "unmeasured" })),
    images: { status: "unknown" },
    writeBudgets: { status: "unmeasured" },
    blockers: [
      "physical_qualification_unmeasured",
      "immutable_image_inputs_unresolved",
      "write_budgets_unmeasured",
      "qualification_execution_required",
      ...(source.dirty ? ["source_snapshot_unverified"] : []),
      ...(caches.some((c) => c.status === "unknown")
        ? ["cached_metadata_unknown"]
        : []),
    ],
  };
}
