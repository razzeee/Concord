import { readFile, lstat, realpath } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import {
  availableParallelism,
  arch,
  homedir,
  release as kernelRelease,
} from "node:os";
import { dirname, join, resolve } from "node:path";
import { artifactDirectory, bytesDigest, paths } from "./plan.mjs";
import { openPath, readBounded } from "./qualification-files.mjs";

const environment = Object.freeze({
  PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
  HOME: process.env.HOME ?? "",
  LANG: "C",
  LC_ALL: "C",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_OPTIONAL_LOCKS: "0",
});
const run = (command, args, cwd = "/") =>
  execFileSync(command, args, {
    cwd,
    env: environment,
    timeout: 10000,
    maxBuffer: 8 * 1024 * 1024,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });

export async function sourceManifest(root) {
  root = resolve(root);
  const git = (args) =>
    run(
      "/usr/bin/git",
      [
        "-c",
        "core.fsmonitor=false",
        "-c",
        "core.hooksPath=/dev/null",
        "-c",
        "core.untrackedCache=false",
        ...args,
      ],
      root,
    );
  const commit = git(["rev-parse", "HEAD"]).trim();
  const dirty = Boolean(
    git(["status", "--porcelain", "--untracked-files=all"]).trim(),
  );
  const files = git(["ls-files", "-z"]).split("\0").filter(Boolean).sort();
  const manifest = [];
  for (const path of files) {
    if (
      path.startsWith("/") ||
      path.split("/").some((v) => !v || v === ".." || v === ".")
    )
      throw Error("source_path_invalid");
    const file = await openPath(join(root, path));
    try {
      const stat = await file.stat();
      if (!stat.isFile() || stat.nlink !== 1 || stat.size > 32 * 1024 * 1024)
        throw Error("source_file_invalid");
      manifest.push({
        path,
        bytes: stat.size,
        mode: stat.mode & 0o777,
        sha256: bytesDigest(await readBounded(file, 32 * 1024 * 1024)),
      });
    } finally {
      await file.close();
    }
  }
  let helperDigest = null;
  try {
    const file = await openPath(
      join(root, "tools/concord-setup-host/target/release/concord-setup-host"),
    );
    try {
      helperDigest = bytesDigest(await readBounded(file, 32 * 1024 * 1024));
    } finally {
      await file.close();
    }
  } catch {
    /* Preview reports missing prepared artifact. */
  }
  return { root, commit, dirty, manifest, helperDigest };
}

// No daemon request is made until procfs shows an already listening Unix endpoint.
export async function discoverHost(dependencies = {}) {
  const read = dependencies.read ?? ((path) => readFile(path, "utf8"));
  const command = dependencies.run ?? run;
  const blockers = [];
  const optional = async (name, work, fallback = null) => {
    try {
      return await work();
    } catch {
      blockers.push(`${name}_unverified`);
      return fallback;
    }
  };
  const release = await optional("os", () => read("/etc/os-release"), "");
  const os = Object.fromEntries(
    release
      .split("\n")
      .flatMap((line) =>
        /^([A-Z_]+)=(.*)$/.test(line)
          ? [
              [
                line.split("=")[0],
                line.slice(line.indexOf("=") + 1).replace(/^"|"$/g, ""),
              ],
            ]
          : [],
      ),
  );
  const facts = {
    os: os.ID ?? null,
    release: os.VERSION_ID ?? null,
    architecture: arch(),
    cpus: availableParallelism(),
    systemd: false,
    cgroupV2: false,
    selinux: null,
    packages: [],
    accounts: null,
    reserved: [],
    occupiedPorts: [],
    docker: null,
    privilegedInspection: null,
    blockers,
  };
  facts.operator = {
    uid: process.getuid?.() ?? null,
    gid: process.getgid?.() ?? null,
    groups: [
      ...new Set(
        [...(process.getgroups?.() ?? []), process.getgid?.()].filter(
          (value) => value !== undefined,
        ),
      ),
    ].sort((a, b) => a - b),
    home: homedir(),
    name: null,
  };
  facts.kernel = kernelRelease();
  const filesystemId = (path) => {
    const uuid = command("/usr/bin/findmnt", [
      "--noheadings",
      "--output",
      "UUID",
      "--target",
      path,
    ]).trim();
    if (
      !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(uuid) ||
      /^0{8}(?:-0{4}){3}-0{12}$/.test(uuid)
    )
      throw Error("filesystem_id_unverified");
    return uuid.toLowerCase();
  };
  facts.artifactDirectory = await optional("artifact_directory", async () => {
    const info = await (dependencies.stat ?? lstat)(artifactDirectory);
    if (
      !info.isDirectory() ||
      (await (dependencies.realpath ?? realpath)(artifactDirectory)) !==
        artifactDirectory
    )
      throw Error();
    const mount = JSON.parse(
      command("/usr/bin/findmnt", [
        "--json",
        "--output",
        "FSTYPE,VFS-OPTIONS",
        "--target",
        artifactDirectory,
      ]),
    ).filesystems;
    if (
      mount.length !== 1 ||
      !mount[0]["vfs-options"].split(",").includes("rw")
    )
      throw Error("artifact_mount_not_writable");
    if (mount[0].fstype === "btrfs") {
      let path = artifactDirectory;
      let current = info;
      while (current.ino !== 256) {
        if (dirname(path) === path)
          throw Error("artifact_subvolume_unverified");
        path = dirname(path);
        current = await (dependencies.stat ?? lstat)(path);
        if (current.dev !== info.dev)
          throw Error("artifact_subvolume_unverified");
      }
      if (
        command("/usr/bin/btrfs", [
          "property",
          "get",
          "-ts",
          path,
          "ro",
        ]).trim() !== "ro=false"
      )
        throw Error("artifact_subvolume_not_writable");
    }
    const acl = command("/usr/bin/getfacl", ["-cEn", "--", artifactDirectory]);
    return {
      filesystemId: filesystemId(artifactDirectory),
      owner: info.uid,
      acl: acl.trim().split("\n"),
    };
  });
  // Presence of the system manager directory is metadata, not a D-Bus activation.
  facts.systemd = await optional(
    "systemd_directory",
    async () =>
      (await (dependencies.stat ?? lstat)("/run/systemd/system")).isDirectory(),
    false,
  );
  facts.cgroupV2 = Boolean(
    await optional(
      "cgroup",
      () => read("/sys/fs/cgroup/cgroup.controllers"),
      "",
    ),
  );
  facts.selinux = await optional("selinux", async () =>
    (await read("/sys/fs/selinux/enforce")).trim() === "1"
      ? "Enforcing"
      : "Permissive",
  );
  facts.memory = await optional("memory", () => read("/proc/meminfo"));
  facts.bootId = await optional("boot", async () =>
    (await read("/proc/sys/kernel/random/boot_id")).trim(),
  );
  facts.machineId = await optional("machine", async () =>
    (await read("/etc/machine-id")).trim(),
  );
  facts.accounts = await optional("accounts", async () => {
    const parseRange = (text) =>
      text
        .split("\n")
        .filter(Boolean)
        .map((line) => {
          const [owner, start, count, extra] = line.split(":");
          if (
            extra !== undefined ||
            !/^\d+$/.test(start ?? "") ||
            !/^\d+$/.test(count ?? "")
          )
            throw Error();
          return { owner, start: Number(start), count: Number(count) };
        });
    return {
      users: command("/usr/bin/getent", ["passwd"])
        .trim()
        .split("\n")
        .filter(Boolean)
        .map((row) => {
          const p = row.split(":");
          if (p.length !== 7) throw Error("account_record_invalid");
          return {
            name: p[0],
            uid: Number(p[2]),
            gid: Number(p[3]),
            home: p[5],
          };
        }),
      groups: command("/usr/bin/getent", ["group"])
        .trim()
        .split("\n")
        .filter(Boolean)
        .map((row) => {
          const p = row.split(":");
          return {
            name: p[0],
            gid: Number(p[2]),
            members: p[3]?.split(",").filter(Boolean) ?? [],
          };
        }),
      subuids: parseRange(await read("/etc/subuid")),
      subgids: parseRange(await read("/etc/subgid")),
    };
  });
  const operator = facts.accounts?.users.find(
    (user) => user.uid === facts.operator.uid,
  );
  if (operator) {
    facts.operator.name = operator.name;
    facts.operator.home = operator.home;
  }
  facts.packages = await optional(
    "packages",
    async () =>
      command("/usr/bin/rpm", ["-qa", "--qf", "%{NAME}\t%{NEVRA}\n"])
        .trim()
        .split("\n")
        .filter(Boolean)
        .map((row) => {
          const [name, nevra] = row.split("\t");
          return { name, nevra };
        })
        .sort((a, b) => a.nevra.localeCompare(b.nevra)),
    [],
  );
  for (const path of [
    paths.config,
    paths.runtime,
    paths.backing,
    paths.workspace,
    paths.sourceStore,
    paths.home,
    paths.journal,
  ]) {
    try {
      await (dependencies.stat ?? lstat)(path);
      facts.reserved.push(path);
    } catch (error) {
      if (error.code !== "ENOENT") blockers.push("reserved_paths_unverified");
    }
  }
  for (const path of ["/proc/net/tcp", "/proc/net/tcp6"]) {
    const table = await optional("ports", () => read(path), "");
    for (const row of table.trim().split("\n").slice(1)) {
      const fields = row.trim().split(/\s+/);
      if (fields[3] === "0A")
        facts.occupiedPorts.push(Number.parseInt(fields[1].split(":")[1], 16));
    }
  }
  facts.occupiedPorts = [...new Set(facts.occupiedPorts)].sort((a, b) => a - b);
  await optional("docker", async () => {
    const context = command("/usr/bin/docker", ["context", "show"]).trim();
    const [configuration] = JSON.parse(
      command("/usr/bin/docker", ["context", "inspect", context]),
    );
    let endpoint = configuration.Endpoints.docker.Host;
    if (!endpoint.startsWith("unix:///")) throw Error();
    const pid = (await read("/run/docker.pid")).trim();
    if (
      !/^[1-9][0-9]+$/.test(pid) ||
      (await read(`/proc/${pid}/comm`)).trim() !== "dockerd"
    )
      throw Error();
    const generation = await read(`/proc/${pid}/stat`);
    endpoint = `unix://${await (dependencies.realpath ?? realpath)(endpoint.slice(7))}`;
    // Nonstandard endpoints require privileged owner inspection instead of
    // guessing that the default dockerd PID owns an arbitrary listening socket.
    if (endpoint !== "unix:///run/docker.sock") throw Error();
    const sockets = await read("/proc/net/unix");
    if (
      !sockets.split("\n").some((line) => {
        const fields = line.trim().split(/\s+/);
        return fields[3] === "00010000" && fields[7] === endpoint.slice(7);
      })
    )
      throw Error();
    const info = JSON.parse(
      command("/usr/bin/docker", [
        "--host",
        endpoint,
        "info",
        "--format",
        "{{json .}}",
      ]),
    );
    if (info.SecurityOptions?.some((v) => v.includes("rootless")))
      throw Error();
    const after = await read(`/proc/${pid}/stat`);
    const start = (value) =>
      value.slice(value.lastIndexOf(")") + 2).split(" ")[19];
    if (!start(generation) || start(generation) !== start(after)) throw Error();
    facts.docker = {
      context,
      endpoint,
      id: info.ID,
      root: info.DockerRootDir,
      compose: command("/usr/bin/docker", [
        "--host",
        endpoint,
        "compose",
        "version",
        "--short",
      ]).trim(),
      pid: Number(pid),
      startTime: start(after),
    };
  });
  if (facts.docker)
    facts.applicationFilesystemId = await optional(
      "application_filesystem",
      () => filesystemId(facts.docker.root),
    );
  return facts;
}
