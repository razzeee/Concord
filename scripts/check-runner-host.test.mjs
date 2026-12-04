import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";
import * as doctor from "./check-runner-host.mjs";

const cli = new URL("./check-runner-host.mjs", import.meta.url);

function invoke(args) {
  return spawnSync(process.execPath, [cli.pathname, ...args], {
    encoding: "utf8",
    timeout: 5_000,
    maxBuffer: 64 * 1024,
  });
}

test("CLI help explains required arguments and the diagnostic scope", () => {
  const result = invoke(["--help"]);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /--user NAME --workspace-root ABSOLUTE/);
  assert.match(
    result.stdout,
    /prerequisites only; workload enforcement and pool verification still required/,
  );
});

test("CLI rejects missing, duplicate, unknown, positional and unsafe arguments", () => {
  for (const args of [
    [],
    ["--user", "runner"],
    ["--workspace-root", "/pool"],
    ["--user"],
    ["--help", "--wat"],
    ["--help", "extra"],
    ["--user", "runner", "--workspace-root", "relative"],
    ["--user", "-root", "--workspace-root", "/pool"],
    ["--user", "runner;id", "--workspace-root", "/pool"],
    ["--user", "runner", "--workspace-root", "/pool", "--user", "other"],
    ["--user", "runner", "--workspace-root", "/pool", "extra"],
    ["--user", "runner", "--workspace-root", "/pool", "--install"],
    ["--user", "runner", "--workspace-root", "/pool/../pool"],
    ["--user", "runner", "--workspace-root", "/pool/"],
    ["--user", "runner", "--workspace-root", "/pool", "toString", "extra"],
    ["--user", "runner", "--workspace-root", "/pool", "__proto__", "extra"],
    ["--user", "runner", "--workspace-root", "/pool", "constructor", "extra"],
    ["--user=runner", "--workspace-root", "/pool"],
    [
      "--user",
      "runner",
      "--workspace-root",
      "/pool",
      "--workspace-root",
      "/other",
    ],
    ["--user", "runner", "--workspace-root", "/pool\nsecret"],
    ["--user", "runner", "--workspace-root", "/"],
  ]) {
    const result = invoke(args);
    assert.equal(result.status, 2, JSON.stringify(args));
    assert.match(result.stderr, /Usage:/);
    assert.doesNotMatch(result.stderr, /\n\s+at /);
  }
});

test("setup help is noninteractive and does not claim execution is ready", () => {
  const result = spawnSync(
    "bash",
    [new URL("./setup-runner-host.sh", import.meta.url).pathname, "--help"],
    {
      encoding: "utf8",
      timeout: 5_000,
    },
  );
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /One-time administrator-guided Linux setup/);
  assert.match(
    result.stdout,
    /Only the read-only doctor is run with sudo, after explicit confirmation/,
  );
  assert.match(
    result.stdout,
    /proves prerequisites only, not workload enforcement/,
  );
  assert.doesNotMatch(result.stdout, /Stage 1/);
});

test("setup rejects unknown options and noninteractive input before any stage", () => {
  for (const args of [[], ["--yes"], ["--help", "--yes"]]) {
    const result = spawnSync(
      "bash",
      [new URL("./setup-runner-host.sh", import.meta.url).pathname, ...args],
      {
        input: "yes\nyes\nyes\n",
        encoding: "utf8",
        timeout: 5_000,
      },
    );
    assert.equal(result.status, args.length === 0 ? 1 : 2, result.stderr);
    assert.match(
      result.stderr,
      args.length === 0 ? /redirected input is refused/ : /Usage:/,
    );
    assert.doesNotMatch(result.stdout, /Stage 1/);
  }
});

const options = { user: "runner", workspaceRoot: "/pool" };
const userPrefix =
  "runuser --user runner -- /usr/bin/env -i PATH=/usr/bin:/usr/sbin:/bin:/sbin:/usr/local/bin:/usr/local/sbin LC_ALL=C LANG=C HOME=/home/runner XDG_RUNTIME_DIR=/run/user/1001 DBUS_SESSION_BUS_ADDRESS=unix:path=/run/user/1001/bus ";
const dockerCommand = `${userPrefix}/usr/bin/podman --remote --url unix:///run/user/1001/podman/podman.sock info --format json`;
const serviceCommand = `${userPrefix}/usr/bin/systemctl --user is-active podman.socket`;
const enabledCommand = `${userPrefix}/usr/bin/systemctl --user is-enabled podman.socket`;
const mountCommand =
  "findmnt --json --mountpoint /pool --output TARGET,FSTYPE,OPTIONS";
const quotaCommand = "xfs_quota -x -c state -p -- /pool";
const quotaState = `Project quota state on /pool (/dev/mapper/workspaces)
  Accounting: ON
  Enforcement: ON
  Inode: #131 (2 blocks, 2 extents)
`;

function fixture() {
  const calls = [];
  const files = {
    "/etc/subuid": "runner:100000:65536\nother:200000:65536\n",
    "/etc/subgid": "1001:100000:65536\nother:200000:65536\n",
    "/sys/fs/cgroup/user.slice/user-1001.slice/user@1001.service/cgroup.controllers":
      "cpu io memory pids\n",
  };
  const responses = {
    "getent passwd runner": "runner:x:1001:1001::/home/runner:/bin/bash\n",
    "id -u runner": "1001\n",
    "id -Gn runner": "runner\n",
    "loginctl show-user 1001 --property=Linger --value": "yes\n",
    "systemctl show user@1001.service --property=ControlGroup --value":
      "/user.slice/user-1001.slice/user@1001.service\n",
    "systemctl show user@1001.service --property=Delegate --value": "yes\n",
    [serviceCommand]: "active\n",
    [enabledCommand]: "enabled\n",
    [dockerCommand]: JSON.stringify({
      version: { Version: "5.8.4" },
      host: {
        security: { rootless: true },
        cgroupManager: "systemd",
        cgroupVersion: "v2",
        ociRuntime: { name: "crun", version: "crun version 1.28\n" },
      },
    }),
    [mountCommand]: JSON.stringify({
      filesystems: [
        { target: "/pool", fstype: "xfs", options: "rw,relatime,prjquota" },
      ],
    }),
    [quotaCommand]: quotaState,
  };
  const deps = {
    platform: "linux",
    uid: 0,
    fs: {
      accessSync() {},
      readFileSync(file) {
        assert.ok(Object.hasOwn(files, file), `Unexpected read: ${file}`);
        return files[file];
      },
      realpathSync(file) {
        return file;
      },
      lstatSync() {
        return { isDirectory: () => true, isSymbolicLink: () => false };
      },
    },
    run(command, args, settings) {
      calls.push({ command, args, settings });
      const key = [command.split("/").at(-1), ...args].join(" ");
      assert.ok(Object.hasOwn(responses, key), `Unexpected command: ${key}`);
      return responses[key];
    },
  };
  return { deps, calls, files, responses };
}

test("host checks reject non-Linux and unprivileged invocations before any external access", () => {
  for (const override of [{ platform: "darwin" }, { uid: 1000 }]) {
    const f = fixture();
    Object.assign(f.deps, override);
    f.deps.fs = new Proxy(
      {},
      {
        get() {
          assert.fail("Unexpected filesystem access");
        },
      },
    );
    const result = doctor.checkRunnerHost(options, f.deps);
    assert.equal(result.ok, false);
    assert.match(result.checks.at(-1).message, /Linux|root/);
    assert.equal(f.calls.length, 0);
  }
});

test("systemd and Podman checks accept a lingering, delegated rootless v2 socket", () => {
  const f = fixture();
  const result = doctor.checkRunnerHost(options, f.deps);
  for (const name of [
    "Linger",
    "Cgroup delegation",
    "User Podman socket",
    "Rootless Podman",
  ]) {
    assert.equal(
      result.checks.find((check) => check.name === name)?.ok,
      true,
      JSON.stringify(result),
    );
  }
});

test("systemd prerequisites fail closed", () => {
  for (const [key, value, name] of [
    ["loginctl show-user 1001 --property=Linger --value", "no", "Linger"],
    [
      "systemctl show user@1001.service --property=ControlGroup --value",
      "",
      "Cgroup delegation",
    ],
    [
      "systemctl show user@1001.service --property=ControlGroup --value",
      "/../../etc",
      "Cgroup delegation",
    ],
    [
      "systemctl show user@1001.service --property=Delegate --value",
      "no",
      "Cgroup delegation",
    ],
    [serviceCommand, "inactive", "User Podman socket"],
    [enabledCommand, "disabled", "User Podman socket"],
    [enabledCommand, "enabled-runtime", "User Podman socket"],
  ]) {
    const f = fixture();
    f.responses[key] = value;
    const result = doctor.checkRunnerHost(options, f.deps);
    assert.equal(result.ok, false);
    assert.equal(result.checks.at(-1).name, name);
    assert.equal(result.checks.at(-1).ok, false);
  }
  for (const missing of ["cpu", "memory", "pids"]) {
    const f = fixture();
    f.files[
      "/sys/fs/cgroup/user.slice/user-1001.slice/user@1001.service/cgroup.controllers"
    ] = ["cpu", "memory", "pids"].filter((name) => name !== missing).join(" ");
    assert.match(
      doctor.checkRunnerHost(options, f.deps).checks.at(-1).message,
      /cpu, memory and pids/,
    );
  }
});

test("Podman must report qualified versions, rootless security and systemd cgroup v2", () => {
  const valid = JSON.parse(fixture().responses[dockerCommand]);
  for (const value of [
    {},
    null,
    { ...valid, version: { Version: "5.8.3" } },
    { ...valid, host: { ...valid.host, security: { rootless: false } } },
    { ...valid, host: { ...valid.host, cgroupManager: "cgroupfs" } },
    { ...valid, host: { ...valid.host, cgroupVersion: "v1" } },
    {
      ...valid,
      host: {
        ...valid.host,
        ociRuntime: { name: "crun", version: "crun version 1.27" },
      },
    },
  ]) {
    const f = fixture();
    f.responses[dockerCommand] = JSON.stringify(value);
    const result = doctor.checkRunnerHost(options, f.deps);
    assert.equal(result.ok, false);
    assert.equal(result.checks.at(-1).name, "Rootless Podman");
  }
});

test("all commands are bounded, shell-free and independent of ambient environment", () => {
  const f = fixture();
  const overrides = {
    DOCKER_HOST: "tcp://secret",
    DOCKER_CONTEXT: "secret",
    DOCKER_CONFIG: "/secret",
    DOCKER_TLS_VERIFY: "1",
    DOCKER_CERT_PATH: "/secret",
    PATH: "/secret",
    HOME: "/secret",
    LD_PRELOAD: "/secret",
  };
  const previous = Object.fromEntries(
    Object.keys(overrides).map((key) => [key, process.env[key]]),
  );
  try {
    Object.assign(process.env, overrides);
    doctor.checkRunnerHost(options, f.deps);
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
  assert.ok(
    f.calls.some((call) =>
      call.args.includes("unix:///run/user/1001/podman/podman.sock"),
    ),
  );
  for (const { command, args, settings } of f.calls) {
    assert.ok(command.startsWith("/usr/bin/"));
    assert.ok(Array.isArray(args));
    assert.equal(settings.shell, false);
    assert.ok(settings.timeout > 0 && settings.timeout <= 10_000);
    assert.ok(settings.maxBuffer > 0 && settings.maxBuffer <= 1024 * 1024);
    assert.equal(settings.killSignal, "SIGKILL");
    assert.deepEqual(settings.stdio, ["ignore", "pipe", "pipe"]);
    assert.deepEqual(settings.env, {
      PATH: "/usr/bin:/usr/sbin:/bin:/sbin:/usr/local/bin:/usr/local/sbin",
      LC_ALL: "C",
      LANG: "C",
    });
    assert.doesNotMatch(
      JSON.stringify({ command, args, settings }),
      /secret|sudo/,
    );
    if (command.endsWith("/runuser")) {
      assert.deepEqual(args.slice(0, 6), [
        "--user",
        "runner",
        "--",
        "/usr/bin/env",
        "-i",
        "PATH=/usr/bin:/usr/sbin:/bin:/sbin:/usr/local/bin:/usr/local/sbin",
      ]);
      assert.ok(args.includes("HOME=/home/runner"));
      assert.ok(args.includes("XDG_RUNTIME_DIR=/run/user/1001"));
      assert.ok(
        args.includes("DBUS_SESSION_BUS_ADDRESS=unix:path=/run/user/1001/bus"),
      );
    }
  }
});

test("raw Podman errors and malformed output are never included in diagnostics", () => {
  for (const throws of [true, false]) {
    const f = fixture();
    const run = f.deps.run;
    f.deps.run = (command, args, settings) => {
      if (args.includes("info")) {
        if (throws) throw new Error("private-token SECRET Docker endpoint");
        return "private-token SECRET invalid JSON";
      }
      return run(command, args, settings);
    };
    const result = doctor.checkRunnerHost(options, f.deps);
    assert.equal(result.ok, false);
    assert.equal(result.checks.at(-1).name, "Rootless Podman");
    assert.doesNotMatch(JSON.stringify(result), /SECRET|private-token/);
  }
});

test("host checks reject root and docker-group users", () => {
  for (const [key, value] of [
    ["id -u runner", "0"],
    ["id -Gn runner", "runner docker"],
  ]) {
    const f = fixture();
    f.responses[key] = value;
    const result = doctor.checkRunnerHost(options, f.deps);
    assert.equal(result.ok, false);
    assert.match(result.checks.at(-1).message, /non-root|docker group/);
  }
});

test("subordinate ID ranges must be large enough, valid and non-overlapping", () => {
  for (const file of ["/etc/subuid", "/etc/subgid"]) {
    for (const content of [
      "runner:100000:65535\n",
      "other:100000:65536\n",
      "runner:100000:65536\nother:165535:10\n",
      "runner:100000:65536\n1001:120000:65536\n",
      "runner:100000:65536\nbroken\n",
      "runner:0:65536\n",
      "runner:4294967290:65536\n",
    ]) {
      const f = fixture();
      f.files[file] = content;
      const result = doctor.checkRunnerHost(options, f.deps);
      assert.equal(result.ok, false);
      assert.match(result.checks.at(-1).name, /Subordinate/);
    }
  }
});

test("unrelated subordinate ID overlaps do not block the runner account", () => {
  const f = fixture();
  for (const file of ["/etc/subuid", "/etc/subgid"]) {
    f.files[file] += "another:200000:65536\n";
  }
  assert.equal(doctor.checkRunnerHost(options, f.deps).ok, true);
});

test("complete host fixtures pass with either XFS project-quota mount option", () => {
  for (const option of ["prjquota", "pquota"]) {
    const f = fixture();
    f.responses[mountCommand] = JSON.stringify({
      filesystems: [
        { target: "/pool", fstype: "xfs", options: `rw,${option}` },
      ],
    });
    const result = doctor.checkRunnerHost(options, f.deps);
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.ok(result.checks.every((check) => check.ok));
    assert.equal(result.checks.at(-1).name, "Project quota state");
    assert.ok(
      f.calls.some(
        (call) =>
          call.command.endsWith("/xfs_quota") &&
          JSON.stringify(call.args) ===
            JSON.stringify(["-x", "-c", "state -p", "--", "/pool"]),
      ),
    );
  }
});

test("workspace must be a real canonical directory, including its ancestors", () => {
  for (const change of [
    { realpathSync: () => "/actual/pool" },
    {
      lstatSync: () => ({
        isSymbolicLink: () => true,
        isDirectory: () => true,
      }),
    },
    {
      lstatSync: () => ({
        isSymbolicLink: () => false,
        isDirectory: () => false,
      }),
    },
    {
      realpathSync: () => {
        throw new Error("SECRET missing path");
      },
    },
  ]) {
    const f = fixture();
    Object.assign(f.deps.fs, change);
    const result = doctor.checkRunnerHost(options, f.deps);
    assert.equal(result.ok, false);
    assert.equal(result.checks.at(-1).name, "Workspace path");
    assert.doesNotMatch(JSON.stringify(result), /SECRET/);
    assert.ok(!f.calls.some((call) => call.command.endsWith("/xfs_quota")));
  }
});

test("workspace must be exactly one XFS mount with project quotas enabled", () => {
  for (const mount of [
    { target: "/", fstype: "xfs", options: "rw,prjquota" },
    { target: "/pool", fstype: "ext4", options: "rw,prjquota" },
    { target: "/pool", fstype: "xfs", options: "rw,usrquota,grpquota" },
    { target: "/pool", fstype: "xfs", options: "rw,noprjquota" },
    { target: "/pool", fstype: "xfs", options: ["prjquota"] },
  ]) {
    const f = fixture();
    f.responses[mountCommand] = JSON.stringify({ filesystems: [mount] });
    const result = doctor.checkRunnerHost(options, f.deps);
    assert.equal(result.ok, false);
    assert.equal(result.checks.at(-1).name, "XFS mount");
  }
  for (const output of [
    "bad JSON SECRET",
    "{}",
    '{"filesystems":[]}',
    '{"filesystems":[{},{}]}',
  ]) {
    const f = fixture();
    f.responses[mountCommand] = output;
    const result = doctor.checkRunnerHost(options, f.deps);
    assert.equal(result.ok, false);
    assert.equal(result.checks.at(-1).name, "XFS mount");
    assert.doesNotMatch(JSON.stringify(result), /SECRET/);
  }
});

test("quota state must explicitly report project accounting AND enforcement ON", () => {
  for (const output of [
    "",
    quotaState.replace("Accounting: ON", "Accounting: OFF"),
    quotaState.replace("Enforcement: ON", "Enforcement: OFF"),
    quotaState.replace("Project quota", "User quota"),
    quotaState.replace("/pool", "/other"),
    "Project quota state on /pool (/dev/mapper/workspaces)\n  Accounting: ON\n",
    "Project quota state on /pool (/dev/mapper/workspaces)\n  Accounting: OFF\n  Enforcement: OFF\n" +
      quotaState.replace("Project quota", "Group quota"),
    quotaState + quotaState.replace("Enforcement: ON", "Enforcement: OFF"),
  ]) {
    const f = fixture();
    f.responses[quotaCommand] = output;
    const result = doctor.checkRunnerHost(options, f.deps);
    assert.equal(result.ok, false);
    assert.equal(result.checks.at(-1).name, "Project quota state");
  }
});

test("missing tools and failed external inspections stop cleanly without exposing raw errors", () => {
  const f = fixture();
  f.deps.fs.accessSync = (file) => {
    if (file.endsWith("/newuidmap"))
      throw new Error("SECRET permission denied");
  };
  const missing = doctor.checkRunnerHost(options, f.deps);
  assert.equal(missing.ok, false);
  assert.match(missing.checks.at(-1).message, /newuidmap/);
  assert.equal(f.calls.length, 0);
  const complete = fixture();
  assert.equal(doctor.checkRunnerHost(options, complete.deps).ok, true);
  for (const target of complete.calls) {
    const failure = fixture();
    const run = failure.deps.run;
    failure.deps.run = (command, args, settings) => {
      if (
        command === target.command &&
        JSON.stringify(args) === JSON.stringify(target.args)
      ) {
        throw Object.assign(new Error("SECRET host output"), {
          code: "ETIMEDOUT",
          stderr: "SECRET",
        });
      }
      return run(command, args, settings);
    };
    const result = doctor.checkRunnerHost(options, failure.deps);
    assert.equal(result.ok, false);
    assert.doesNotMatch(JSON.stringify(result), /SECRET/);
  }
});

test(
  "CLI rejects an unprivileged diagnostic invocation cleanly",
  {
    skip: process.platform !== "linux" || process.getuid?.() === 0,
  },
  () => {
    const result = invoke(["--user", "runner", "--workspace-root", "/pool"]);
    assert.equal(result.status, 1);
    assert.match(result.stdout, /FAIL Host: Run this diagnostic as root/);
    assert.match(
      result.stdout,
      /prerequisites only; workload enforcement and pool verification still required/,
    );
    assert.doesNotMatch(result.stdout, /ready|READY|RUNNER_.*=/);
    assert.equal(result.stderr, "");
  },
);
