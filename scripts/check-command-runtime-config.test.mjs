import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import {
  checkCommandRuntimeConfig,
  checkCommandRuntimePrerequisites,
  checkPodmanServiceConfiguration,
  readPodmanProcessIdentity,
} from "./check-command-runtime-config.mjs";

test("real service validator rejects unaccounted environment sources and required-variable removals", async () => {
  const template = await readFile(
    new URL("./runner-podman-containers.conf", import.meta.url),
    "utf8",
  );
  const removals =
    "CONTAINERS_CONF_OVERRIDE CONTAINERS_CONF_MODULES CONTAINERS_STORAGE_CONF CONTAINERS_REGISTRIES_CONF CONTAINERS_REGISTRIES_CONF_DIR CONTAINERS_POLICY CONTAINERS_MOUNTS_CONF CONTAINERS_HELPER_BINARY_DIR CONTAINER_HOST CONTAINER_CONNECTION STORAGE_DRIVER STORAGE_OPTS XDG_CONFIG_HOME XDG_CONFIG_DIRS";
  const properties = {
    Environment: "CONTAINERS_CONF=/etc/concord/podman-containers.conf",
    EnvironmentFiles: "",
    PassEnvironment: "",
    PAMName: "",
    UnsetEnvironment: removals,
    ExecStart:
      "{ path=/usr/bin/podman ; argv[]=/usr/bin/podman system service ; ignore_errors=no ; }",
    ExecStartPre: "",
    ExecStartPost: "",
    MainPID: "0",
  };
  const fs = {
    lstat: async () => ({ uid: 0, mode: 0o755, isSymbolicLink: () => false }),
    readFile: async (path) => (path.endsWith("mounts.conf") ? "" : template),
    readdir: async () => [],
  };
  const check = (override = {}, manager = "") =>
    checkPodmanServiceConfiguration(
      { home: "/home/runner", uid: 1234 },
      {
        fs,
        show: (key) => ({ ...properties, ...override })[key],
        managerEnvironment: () => manager,
        processIdentity: async () => ({
          startTime: "100",
          executable: "/usr/bin/podman",
          device: "1",
          inode: "2",
          commandLine: Buffer.from("/usr/bin/podman\0system\0service\0"),
        }),
        processEnvironment: async () => ["CONTAINERS_CONF_OVERRIDE=/untrusted"],
      },
    );
  await check();
  for (const override of [
    { EnvironmentFiles: "/etc/unsafe.env (ignore_errors=no)" },
    { PassEnvironment: "CONTAINERS_CONF_OVERRIDE" },
    { UnsetEnvironment: `${removals} CONTAINERS_CONF` },
    { UnsetEnvironment: "" },
    { PAMName: "login" },
  ])
    await assert.rejects(check(override));
  await assert.rejects(check({}, "CONTAINERS_UNKNOWN_MODULE=/untrusted"));
  await check({}, "CONTAINERS_CONF_OVERRIDE=/untrusted");
  await assert.rejects(check({ MainPID: "123" }, ""));
});

test("a corrected unit cannot attest a stale running command or a reused PID", async () => {
  const template = await readFile(
    new URL("./runner-podman-containers.conf", import.meta.url),
    "utf8",
  );
  const properties = {
    Environment: "CONTAINERS_CONF=/etc/concord/podman-containers.conf",
    EnvironmentFiles: "",
    PassEnvironment: "",
    PAMName: "",
    UnsetEnvironment:
      "CONTAINERS_CONF_OVERRIDE CONTAINERS_CONF_MODULES CONTAINERS_STORAGE_CONF CONTAINERS_REGISTRIES_CONF CONTAINERS_REGISTRIES_CONF_DIR CONTAINERS_POLICY CONTAINERS_MOUNTS_CONF CONTAINERS_HELPER_BINARY_DIR CONTAINER_HOST CONTAINER_CONNECTION STORAGE_DRIVER STORAGE_OPTS XDG_CONFIG_HOME XDG_CONFIG_DIRS",
    ExecStart:
      "{ path=/usr/bin/podman ; argv[]=/usr/bin/podman system service ; ignore_errors=no ; }",
    ExecStartPre: "",
    ExecStartPost: "",
    MainPID: "123",
  };
  const fs = {
    lstat: async () => ({ uid: 0, mode: 0o755, isSymbolicLink: () => false }),
    readFile: async (path) => (path.endsWith("mounts.conf") ? "" : template),
    readdir: async () => [],
  };
  let generation = "100",
    executable = "/usr/bin/podman",
    commandLine = Buffer.from("/usr/bin/podman\0system\0service\0"),
    reuse = false;
  const dependencies = {
    fs,
    show: (key) => properties[key],
    managerEnvironment: () => "",
    processIdentity: async () => ({
      startTime: generation,
      executable,
      device: "1",
      inode: "2",
      commandLine,
    }),
    processEnvironment: async () => {
      if (reuse) generation = "101";
      return [
        "CONTAINERS_CONF=/etc/concord/podman-containers.conf",
        "HOME=/home/runner",
        "XDG_RUNTIME_DIR=/run/user/1234",
      ];
    },
  };
  const check = () =>
    checkPodmanServiceConfiguration(
      { home: "/home/runner", uid: 1234 },
      dependencies,
    );
  await check();
  commandLine = Buffer.from(
    "/usr/bin/podman\0--hooks-dir=/other\0system\0service\0",
  );
  await assert.rejects(check(), /service_command_unverified/);
  for (const malformed of [
    "/usr/bin/podman\0system\0service",
    "/usr/bin/podman system service\0",
  ]) {
    commandLine = Buffer.from(malformed);
    await assert.rejects(check(), /service_command_unverified/);
  }
  commandLine = Buffer.from("/usr/bin/podman\0system\0service\0");
  executable = "/other/podman";
  await assert.rejects(check(), /service_command_unverified/);
  executable = "/usr/bin/podman";
  commandLine = Buffer.alloc(65537);
  await assert.rejects(check(), /service_command_unverified/);
  commandLine = Buffer.from("/usr/bin/podman\0system\0service\0");
  reuse = true;
  await assert.rejects(check(), /service_process_changed/);
});

test("process identity reader binds stat starttime and the actual executable inode", async () => {
  const fields = Array(50).fill("0");
  fields[0] = "S";
  fields[19] = "900";
  let pid = "123",
    oversize = false;
  const commandLine = Buffer.from("/usr/bin/podman\0system\0service\0");
  const dependencies = {
    readProc: async (path) =>
      path.endsWith("/stat")
        ? oversize
          ? Buffer.alloc(65537)
          : Buffer.from(`${pid} (podman (worker)) ${fields.join(" ")}\n`)
        : commandLine,
    readExecutable: async () => "/usr/bin/podman",
    statExecutable: async () => ({ dev: 1n, ino: 2n }),
  };
  assert.deepEqual(await readPodmanProcessIdentity("123", dependencies), {
    startTime: "900",
    executable: "/usr/bin/podman",
    device: "1",
    inode: "2",
    commandLine,
  });
  pid = "124";
  await assert.rejects(
    readPodmanProcessIdentity("123", dependencies),
    /service_process_unverified/,
  );
  pid = "123";
  oversize = true;
  await assert.rejects(
    readPodmanProcessIdentity("123", dependencies),
    /service_process_unverified/,
  );
  oversize = false;
  await assert.rejects(
    readPodmanProcessIdentity("123", {
      ...dependencies,
      statExecutable: async (path) => ({
        dev: 1n,
        ino: path.endsWith("/exe") ? 3n : 2n,
      }),
    }),
    /service_command_unverified/,
  );
});

const pool = {
  poolId: "test-pool",
  serviceUid: 1234,
  serviceGid: 1234,
  subordinateUidStart: 100000,
  subordinateGidStart: 100000,
  socket: "/run/user/1234/podman/podman.sock",
  workspaceRoot: "/srv/pool",
  sourceRoot: "/srv/runner/command-sources",
  filesystemUuid: "test-fs",
  markerId: "a".repeat(64),
  journalId: "test-journal",
  slots: [
    { path: "/srv/pool/slot-01", projectId: 10001, uid: 100999, gid: 100999 },
  ],
};
const env = {
  RUNNER_POOL_CONFIG: "/etc/concord/pool.json",
  RUNNER_ISOLATION_POOL_ID: pool.poolId,
  RUNNER_ROOTLESS_SOCKET: pool.socket,
  RUNNER_WORKSPACE_ROOT: pool.workspaceRoot,
  RUNNER_SOURCE_ROOT: pool.sourceRoot,
  RUNNER_CHECKOUT_ROOT: "/srv/runner",
  RUNNER_COMMAND_IMAGE: `test/image@sha256:${"a".repeat(64)}`,
  RUNNER_SERVICE_UID: "1234",
  RUNNER_SERVICE_GID: "1234",
};
function fixture(failure) {
  const calls = [];
  const podman = {
    identity: async () => {
      if (failure === "daemon") throw Error("unqualified");
    },
    image: async () => {
      if (failure === "image") throw Error("unqualified");
      return "a".repeat(64);
    },
    inspect: async () => ({
      Image: "a".repeat(64),
      State: { Running: false, Status: "created" },
      Mounts: [],
      Config: {
        Cmd: ["identity"],
        Labels: {
          "concord.pool": pool.poolId,
          "concord.journal": pool.journalId,
          "concord.engine": "rootless-podman",
        },
      },
    }),
  };
  return {
    calls,
    dependencies: {
      podman,
      verifyMarker: async () => {
        if (failure === "marker") throw Error("marker mismatch");
      },
      serviceConfig: async () => {
        if (failure === "defaults") throw Error("untrusted defaults");
      },
      activation: async () => pool,
      tool: (name) => `/usr/bin/${name}`,
      inventory: async () => pool,
      host: () => ({ ok: failure !== "host" }),
      readonly: async () => {
        if (failure === "recursive") throw Error("missing fixture");
      },
      fs: {
        readFile: async () =>
          `runner:${failure === "mapping" ? 200000 : 100000}:65536\n`,
        realpath: async (path) => path,
        statfs: async () => ({ type: 0x58465342 }),
        lstat: async (path) => ({
          isSocket: () => true,
          isDirectory: () => true,
          uid:
            path === pool.workspaceRoot
              ? 0
              : path.includes("slot-01")
                ? 100999
                : 1234,
          gid: 100999,
          mode: path === pool.socket ? 0o660 : 0o700,
        }),
      },
      run: (name, args) => {
        calls.push([name, args]);
        if (name === "getent")
          return "runner:x:1234:1234::/home/runner:/bin/sh";
        if (name === "runuser" && args.includes("/usr/bin/test")) {
          if (failure === "permissions") throw Error("denied");
          return "";
        }
        if (name === "runuser" && args.includes("info"))
          return JSON.stringify({
            ID: failure === "daemon" ? "wrong" : "daemon",
            SecurityOptions: ["name=rootless"],
            CgroupDriver: "systemd",
            CgroupVersion: "2",
          });
        if (name === "runuser")
          return JSON.stringify([
            {
              Id: `sha256:${"a".repeat(64)}`,
              Config: {
                Labels: {
                  "concord.supervisor":
                    failure === "image" ? "wrong" : "command-supervisor-v1",
                },
              },
            },
          ]);
        if (name === "findmnt")
          return JSON.stringify({
            filesystems: [
              { uuid: "test-fs", fstype: "xfs", options: "rw,prjquota" },
            ],
          });
        if (name === "xfs_quota")
          return `#10001 0 0 ${failure === "quota" ? 0 : 1048576} 00 [--------]\n`;
        if (name === "xfs_io")
          return `fsxattr.projid = 10001\nfsxattr.xflags = ${failure === "inheritance" ? "0x0" : "0x200"}\n`;
        throw Error("unexpected effect");
      },
    },
  };
}
test("preflight checks daemon, image, hard project quotas and inheritance, not just socket/XFS presence", async () => {
  for (const failure of [
    "host",
    "daemon",
    "image",
    "quota",
    "inheritance",
    "recursive",
    "mapping",
    "permissions",
    "defaults",
    "marker",
  ]) {
    const f = fixture(failure);
    await assert.rejects(checkCommandRuntimeConfig(env, f.dependencies));
  }
  const f = fixture();
  assert.deepEqual(await checkCommandRuntimeConfig(env, f.dependencies), {
    ok: true,
  });
  assert.ok(
    f.calls.every(
      ([, args]) =>
        !args.some((arg) =>
          ["create", "start", "exec", "mount", "limit", "project -s"].includes(
            arg,
          ),
        ),
    ),
  );
});
test("pre-activation prerequisites never claim activation and final preflight cannot bypass it", async () => {
  const f = fixture();
  f.dependencies.activation = async () => {
    throw Error("not_activated");
  };
  assert.deepEqual(
    await checkCommandRuntimePrerequisites(env, f.dependencies),
    { ok: true, activation: "unchecked" },
  );
  await assert.rejects(
    checkCommandRuntimeConfig(env, f.dependencies),
    /not_activated/,
  );
});
test("acceptance checks prerequisites before installing its destructive cleanup trap", async () => {
  const script = await readFile(
    new URL("./acceptance.sh", import.meta.url),
    "utf8",
  );
  assert.ok(
    script.indexOf("node scripts/check-command-runtime-config.mjs") <
      script.indexOf("trap cleanup EXIT"),
  );
  assert.ok(
    script.indexOf("node scripts/check-command-runtime-config.mjs") <
      script.indexOf("docker compose down"),
  );
});
test("runner image carries the root tsconfig needed by the isolation driver", async () => {
  const file = await readFile(
    new URL("../Dockerfile", import.meta.url),
    "utf8",
  );
  assert.match(file, /COPY --from=build[^\n]*\/app\/tsconfig\.json/);
});

test("socket replacement runbook recreates only the runner with the original deployment configuration", async () => {
  const doc = await readFile(
    new URL("../docs/runner-host.md", import.meta.url),
    "utf8",
  );
  const commands = [...doc.matchAll(/```sh\n([\s\S]*?)```/g)]
    .map((match) => match[1])
    .filter((command) => command.includes("--force-recreate runner"));
  assert.equal(commands.length, 2);
  for (const command of commands) {
    for (const required of [
      '--context "$APP_DOCKER_CONTEXT"',
      '--env-file "$DEPLOY_ENV_FILE"',
      '--project-name "$COMPOSE_PROJECT_NAME"',
      "-f compose.yaml",
      "-f compose.runner-rootless.yaml",
      "--no-deps",
      "--no-build",
      "--pull never",
    ])
      assert.ok(command.includes(required), required);
    assert.doesNotMatch(command, /\bdown\b|--volumes|--renew-anon-volumes/);
    assert.equal(spawnSync("bash", ["-n"], { input: command }).status, 0);
  }
  assert.ok(!commands[0].includes("compose.command-acceptance.yaml"));
  assert.ok(commands[1].includes("-f compose.command-acceptance.yaml"));
  const compose = await readFile(
    new URL("../compose.runner-rootless.yaml", import.meta.url),
    "utf8",
  );
  assert.match(compose, /socket inode/);
  assert.match(doc, /not fully automatic/);
});
