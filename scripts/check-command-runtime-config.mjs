#!/usr/bin/env node
import {
  lstat,
  realpath,
  statfs,
  readFile,
  readdir,
  open,
  readlink,
  stat,
} from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { accessSync, constants } from "node:fs";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import { checkRunnerHost } from "./check-runner-host.mjs";

async function readProcessFile(path) {
  const file = await open(path, "r");
  try {
    const bytes = Buffer.alloc(65537);
    let size = 0;
    while (size < bytes.length) {
      const { bytesRead } = await file.read(
        bytes,
        size,
        bytes.length - size,
        null,
      );
      if (!bytesRead) break;
      size += bytesRead;
    }
    if (size > 65536) throw Error("service_process_unverified");
    return bytes.subarray(0, size);
  } finally {
    await file.close();
  }
}
export async function readPodmanProcessIdentity(
  pid,
  {
    readProc = readProcessFile,
    readExecutable = readlink,
    statExecutable = stat,
  } = {},
) {
  if (!/^[1-9][0-9]*$/.test(pid)) throw Error("service_process_unverified");
  const bytes = await readProc(`/proc/${pid}/stat`);
  if (bytes.length > 65536) throw Error("service_process_unverified");
  const text = bytes.toString(),
    end = text.lastIndexOf(")");
  const fields = text
    .slice(end + 1)
    .trim()
    .split(/\s+/);
  // stat's comm field may contain spaces and ')'; starttime is field 22.
  if (
    !text.startsWith(`${pid} (`) ||
    end < 0 ||
    fields.length < 20 ||
    ["Z", "X", "x"].includes(fields[0]) ||
    !/^[0-9]+$/.test(fields[19])
  )
    throw Error("service_process_unverified");
  const executable = await readExecutable(`/proc/${pid}/exe`);
  const actual = await statExecutable(`/proc/${pid}/exe`, { bigint: true });
  const installed = await statExecutable("/usr/bin/podman", { bigint: true });
  if (actual.dev !== installed.dev || actual.ino !== installed.ino)
    throw Error("service_command_unverified");
  return {
    startTime: fields[19],
    executable,
    device: actual.dev.toString(),
    inode: actual.ino.toString(),
    commandLine: await readProc(`/proc/${pid}/cmdline`),
  };
}
function qualifiedProcess(identity) {
  if (
    identity.executable !== "/usr/bin/podman" ||
    !/^[0-9]+$/.test(identity.startTime) ||
    !Buffer.isBuffer(identity.commandLine) ||
    identity.commandLine.length > 65536 ||
    !identity.commandLine.equals(
      Buffer.from("/usr/bin/podman\0system\0service\0"),
    )
  )
    throw Error("service_command_unverified");
}
export async function checkPodmanServiceConfiguration(
  account,
  {
    fs,
    show,
    managerEnvironment,
    processIdentity = readPodmanProcessIdentity,
    processEnvironment = async (pid) =>
      (await readProcessFile(`/proc/${pid}/environ`))
        .toString()
        .split("\0")
        .filter(Boolean),
  },
) {
  const config = "/etc/concord/podman-containers.conf",
    hooks = "/etc/concord/podman-hooks",
    mounts = `${account.home}/.config/containers/mounts.conf`;
  for (const path of [config, hooks, mounts])
    for (
      let current = path;
      current;
      current = current.substring(0, current.lastIndexOf("/"))
    ) {
      const stat = await fs.lstat(current);
      if (
        ![0, account.uid].includes(stat.uid) ||
        stat.mode & 0o022 ||
        stat.isSymbolicLink()
      )
        throw Error("service_configuration_untrusted");
    }
  if (
    (await fs.readFile(config, "utf8")) !==
      (await readFile(
        new URL("./runner-podman-containers.conf", import.meta.url),
        "utf8",
      )) ||
    (await fs.readFile(mounts, "utf8")).trim() ||
    (await fs.readdir(hooks)).length
  )
    throw Error("service_defaults_unverified");
  const required =
    "CONTAINERS_CONF_OVERRIDE CONTAINERS_CONF_MODULES CONTAINERS_STORAGE_CONF CONTAINERS_REGISTRIES_CONF CONTAINERS_REGISTRIES_CONF_DIR CONTAINERS_POLICY CONTAINERS_MOUNTS_CONF CONTAINERS_HELPER_BINARY_DIR CONTAINER_HOST CONTAINER_CONNECTION STORAGE_DRIVER STORAGE_OPTS XDG_CONFIG_HOME XDG_CONFIG_DIRS".split(
      " ",
    );
  const unset = show("UnsetEnvironment").split(/\s+/);
  if (
    show("Environment") !== `CONTAINERS_CONF=${config}` ||
    ["EnvironmentFiles", "PassEnvironment", "PAMName"].some((key) =>
      show(key),
    ) ||
    required.some((key) => !unset.includes(key)) ||
    unset.some((key) => key.split("=")[0] === "CONTAINERS_CONF")
  )
    throw Error("service_environment_unverified");
  const sensitive = (key) =>
    /^(CONTAINERS?_|STORAGE_|PODMAN_|XDG_CONFIG_)/.test(key);
  for (const line of managerEnvironment().split("\n").filter(Boolean)) {
    const key = line.split("=")[0];
    if (sensitive(key) && key !== "CONTAINERS_CONF" && !unset.includes(key))
      throw Error("service_environment_unverified");
    if (key === "HOME" && line !== `HOME=${account.home}`)
      throw Error("service_environment_unverified");
    if (
      key === "XDG_RUNTIME_DIR" &&
      line !== `XDG_RUNTIME_DIR=/run/user/${account.uid}`
    )
      throw Error("service_environment_unverified");
  }
  if (
    !/^\{ path=\/usr\/bin\/podman ; argv\[\]=\/usr\/bin\/podman system service ;[^{}]*\}$/.test(
      show("ExecStart"),
    ) ||
    ["ExecStartPre", "ExecStartPost"].some((key) => show(key))
  )
    throw Error("service_command_unverified");
  const pid = show("MainPID");
  if (!/^(0|[1-9][0-9]*)$/.test(pid))
    throw Error("service_environment_unverified");
  if (pid !== "0") {
    const before = await processIdentity(pid);
    qualifiedProcess(before);
    const actual = await processEnvironment(pid);
    if (
      actual.filter((line) => line.startsWith("CONTAINERS_CONF=")).join("") !==
        `CONTAINERS_CONF=${config}` ||
      actual.filter((line) => line.startsWith("HOME=")).join("") !==
        `HOME=${account.home}` ||
      actual.filter((line) => line.startsWith("XDG_RUNTIME_DIR=")).join("") !==
        `XDG_RUNTIME_DIR=/run/user/${account.uid}` ||
      actual.some(
        (line) =>
          sensitive(line.split("=")[0]) && !line.startsWith("CONTAINERS_CONF="),
      )
    )
      throw Error("service_environment_unverified");
    const after = await processIdentity(pid);
    qualifiedProcess(after);
    if (
      show("MainPID") !== pid ||
      ["startTime", "executable", "device", "inode"].some(
        (key) => before[key] !== after[key],
      ) ||
      !before.commandLine.equals(after.commandLine)
    )
      throw Error("service_process_changed");
  }
}

export async function checkCommandRuntimeConfig(env, dependencies = {}) {
  const { readCommandPoolInventory } =
    await import("../apps/runner/dist/command-pool.js");
  const { readEngineCheckpoint } =
    await import("../apps/runner/dist/command-engine-state.js");
  await checkCommandRuntimePrerequisites(env, dependencies);
  const pool = await (dependencies.inventory ?? readCommandPoolInventory)(
    env.RUNNER_POOL_CONFIG,
  );
  const activation = await (dependencies.activation ?? readEngineCheckpoint)(
    env.RUNNER_CHECKOUT_ROOT,
  );
  if (
    activation.poolId !== pool.poolId ||
    activation.markerId !== pool.markerId ||
    activation.journalId !== pool.journalId
  )
    throw new Error("pool_marker_invalid");
  return { ok: true };
}

export async function checkCommandRuntimePrerequisites(env, dependencies = {}) {
  const { readCommandPoolInventory } =
    await import("../apps/runner/dist/command-pool.js");
  const { imagePattern, createCommandPodman } =
    await import("../apps/runner/dist/command-podman.js");
  const { verifyCommandPoolMarker } =
    await import("../apps/runner/dist/command-bootstrap.js");
  const { readOnlyProbeSources } =
    await import("../apps/runner/dist/command-host-runtime.js");
  const tool =
    dependencies.tool ??
    ((name) => {
      for (const directory of [
        "/usr/bin",
        "/usr/sbin",
        "/bin",
        "/sbin",
        "/usr/local/bin",
        "/usr/local/sbin",
      ]) {
        try {
          accessSync(`${directory}/${name}`, constants.X_OK);
          return `${directory}/${name}`;
        } catch {
          /* Fixed trusted locations only. */
        }
      }
      throw new Error("tool_unavailable");
    });
  const run =
    dependencies.run ??
    ((name, args) =>
      execFileSync(tool(name), args, {
        env: { PATH: "/usr/bin:/bin:/usr/sbin", LANG: "C", LC_ALL: "C" },
        cwd: "/",
        timeout: 10000,
        maxBuffer: 1048576,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      }).trim());
  const fs = dependencies.fs ?? { lstat, realpath, statfs, readFile, readdir };
  for (const name of [
    "RUNNER_POOL_CONFIG",
    "RUNNER_ROOTLESS_SOCKET",
    "RUNNER_WORKSPACE_ROOT",
    "RUNNER_SOURCE_ROOT",
    "RUNNER_CHECKOUT_ROOT",
    "RUNNER_COMMAND_IMAGE",
    "RUNNER_ISOLATION_POOL_ID",
    "RUNNER_SERVICE_UID",
    "RUNNER_SERVICE_GID",
  ])
    if (!env[name]) throw new Error("configuration_missing");
  const pool = await (dependencies.inventory ?? readCommandPoolInventory)(
    env.RUNNER_POOL_CONFIG,
  );
  if (
    pool.poolId !== env.RUNNER_ISOLATION_POOL_ID ||
    pool.socket !== env.RUNNER_ROOTLESS_SOCKET ||
    pool.workspaceRoot !== env.RUNNER_WORKSPACE_ROOT ||
    pool.sourceRoot !== env.RUNNER_SOURCE_ROOT ||
    pool.sourceRoot !== `${env.RUNNER_CHECKOUT_ROOT}/command-sources` ||
    String(pool.serviceUid) !== env.RUNNER_SERVICE_UID ||
    String(pool.serviceGid) !== env.RUNNER_SERVICE_GID ||
    !imagePattern.test(env.RUNNER_COMMAND_IMAGE)
  )
    throw new Error("configuration_mismatch");
  const account = run("getent", ["passwd", String(pool.serviceUid)]).split(":");
  if (
    account.length !== 7 ||
    account[2] !== String(pool.serviceUid) ||
    account[3] !== String(pool.serviceGid)
  )
    throw new Error("service_identity_invalid");
  const prerequisite = (dependencies.host ?? checkRunnerHost)({
    user: account[0],
    workspaceRoot: pool.workspaceRoot,
  });
  if (!prerequisite.ok) throw new Error("host_prerequisites_unverified");
  for (const [file, start] of [
    ["/etc/subuid", pool.subordinateUidStart],
    ["/etc/subgid", pool.subordinateGidStart],
  ]) {
    const assigned = (await fs.readFile(file, "utf8"))
      .split("\n")
      .map((line) => line.split(":"))
      .filter(
        ([owner]) => owner === account[0] || owner === String(pool.serviceUid),
      );
    if (
      assigned.length !== 1 ||
      Number(assigned[0][1]) !== start ||
      Number(assigned[0][2]) < 65536
    )
      throw new Error("subordinate_mapping_invalid");
  }
  const socket = await fs.lstat(pool.socket);
  if (
    !socket.isSocket() ||
    socket.uid !== pool.serviceUid ||
    socket.mode & 0o007
  )
    throw new Error("socket_untrusted");
  for (const path of [
    env.RUNNER_CHECKOUT_ROOT,
    pool.workspaceRoot,
    pool.sourceRoot,
  ])
    if (
      (await fs.realpath(path)) !== path ||
      !(await fs.lstat(path)).isDirectory()
    )
      throw new Error("path_invalid");
  const parent = await fs.lstat(pool.workspaceRoot);
  if (parent.uid !== 0 || parent.mode & 0o022)
    throw new Error("pool_parent_untrusted");
  for (const path of [env.RUNNER_CHECKOUT_ROOT, pool.sourceRoot]) {
    const stat = await fs.lstat(path);
    if (stat.uid !== pool.serviceUid || stat.mode & 0o077)
      throw new Error("private_storage_untrusted");
  }
  if ((await fs.statfs(pool.workspaceRoot)).type !== 0x58465342)
    throw new Error("pool_not_xfs");
  const asUser = (args) =>
    run("runuser", [
      "--user",
      account[0],
      "--",
      tool("env"),
      "-i",
      "PATH=/usr/bin:/bin",
      "LANG=C",
      `HOME=${account[5]}`,
      `XDG_RUNTIME_DIR=/run/user/${pool.serviceUid}`,
      ...args,
    ]);
  const serviceConfig =
    dependencies.serviceConfig ??
    (() =>
      checkPodmanServiceConfiguration(
        { home: account[5], uid: pool.serviceUid },
        {
          fs,
          show: (property) =>
            asUser([
              tool("systemctl"),
              "--user",
              "show",
              "podman.service",
              `--property=${property}`,
              "--value",
            ]),
          managerEnvironment: () =>
            asUser([tool("systemctl"), "--user", "show-environment"]),
        },
      ));
  await serviceConfig();
  for (const [flag, path] of [
    ["-r", env.RUNNER_POOL_CONFIG],
    ["-w", env.RUNNER_CHECKOUT_ROOT],
    ["-w", pool.sourceRoot],
    ["-x", pool.workspaceRoot],
  ])
    asUser([tool("test"), flag, path]);
  const podman = dependencies.podman ?? createCommandPodman(pool.socket);
  await podman.identity();
  await serviceConfig();
  await podman.image(env.RUNNER_COMMAND_IMAGE);
  await (dependencies.verifyMarker ?? verifyCommandPoolMarker)(
    env.RUNNER_CHECKOUT_ROOT,
    pool,
    podman,
  );
  const mounts = JSON.parse(
    run("findmnt", [
      "--json",
      "--mountpoint",
      pool.workspaceRoot,
      "--output",
      "UUID,FSTYPE,OPTIONS",
    ]),
  ).filesystems;
  if (
    mounts?.length !== 1 ||
    mounts[0].uuid !== pool.filesystemUuid ||
    mounts[0].fstype !== "xfs" ||
    !String(mounts[0].options)
      .split(",")
      .some((v) => v === "prjquota" || v === "pquota")
  )
    throw new Error("filesystem_identity_invalid");
  const report = run("xfs_quota", [
    "-x",
    "-c",
    "report -p -b -n -N",
    "--",
    pool.workspaceRoot,
  ]);
  const quotas = new Map(
    [...report.matchAll(/^[ \t]*#?(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s+/gm)].map(
      (match) => [Number(match[1]), Number(match[4]) * 1024],
    ),
  );
  for (const slot of pool.slots) {
    const stat = await fs.lstat(slot.path);
    if (
      !stat.isDirectory() ||
      (await fs.realpath(slot.path)) !== slot.path ||
      stat.uid !== slot.uid ||
      stat.gid !== slot.gid ||
      quotas.get(slot.projectId) !== 1073741824
    )
      throw new Error("slot_quota_invalid");
    const attributes = run("xfs_io", ["-r", "-c", "stat", slot.path]);
    const project = /^fsxattr\.projid\s*=\s*(\d+)\s*$/m.exec(attributes);
    const flags = /^fsxattr\.xflags\s*=\s*(0x[0-9a-f]+)/im.exec(attributes);
    if (
      Number(project?.[1]) !== slot.projectId ||
      !(Number(flags?.[1]) & 0x200)
    )
      throw new Error("slot_inheritance_invalid");
  }
  await (dependencies.readonly ?? readOnlyProbeSources)(pool.sourceRoot);
  return { ok: true, activation: "unchecked" };
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  try {
    await checkCommandRuntimeConfig(process.env);
    console.log(
      "PASS read-only host, daemon, pinned image, per-slot quota and probe-fixture prerequisites. Actual enforcement remains mandatory.",
    );
  } catch {
    console.error(
      "FAIL rootless runtime prerequisites. Read-only inspection requires administrator access to the dedicated service and quota state. Provision the host, pinned image, enforced XFS pool and recursive read-only probe fixture described in docs/runner-host.md. No volumes were reset; no automatic sudo, host changes or fallback.",
    );
    process.exitCode = 1;
  }
}
