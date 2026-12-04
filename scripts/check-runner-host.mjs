#!/usr/bin/env node
import path from "node:path";
import { pathToFileURL } from "node:url";
import * as filesystem from "node:fs";
import { execFileSync } from "node:child_process";

const scope =
  "prerequisites only; workload enforcement and pool verification still required";
const usage = `Usage: node scripts/check-runner-host.mjs --user NAME --workspace-root ABSOLUTE
       node scripts/check-runner-host.mjs --help

Read-only Linux host diagnostics. Run as root to inspect the selected user and quota state.
No installation, configuration changes, containers, or automatic sudo.
${scope}`;

function validate({ user, workspaceRoot }) {
  if (typeof user !== "string" || !/^[a-zA-Z_][a-zA-Z0-9_.-]*\$?$/.test(user)) {
    throw new Error("A valid --user NAME is required.");
  }
  if (
    typeof workspaceRoot !== "string" ||
    !path.posix.isAbsolute(workspaceRoot) ||
    path.posix.normalize(workspaceRoot) !== workspaceRoot ||
    workspaceRoot.endsWith("/") ||
    // oxlint-disable-next-line no-control-regex
    /[\x00-\x1f\x7f]/.test(workspaceRoot)
  ) {
    throw new Error("--workspace-root must be a canonical absolute path.");
  }
}

class DiagnosticError extends Error {}

// The only injectable boundaries are host identity, read-only filesystem operations and commands.
export function checkRunnerHost(
  options,
  {
    run = execFileSync,
    fs = filesystem,
    platform = process.platform,
    uid = process.getuid?.(),
  } = {},
) {
  const checks = [];
  let stage = "Arguments";
  const require = (condition, message) => {
    if (!condition) throw new DiagnosticError(message);
  };
  const check = (name, action) => {
    stage = name;
    const value = action();
    checks.push({ name, ok: true });
    return value;
  };
  const dirs = [
    "/usr/bin",
    "/usr/sbin",
    "/bin",
    "/sbin",
    "/usr/local/bin",
    "/usr/local/sbin",
  ];
  const env = { PATH: dirs.join(":"), LC_ALL: "C", LANG: "C" };
  const tools = {};
  const command = (name, args) =>
    run(tools[name], args, {
      encoding: "utf8",
      timeout: 10_000,
      maxBuffer: 1024 * 1024,
      killSignal: "SIGKILL",
      shell: false,
      cwd: "/",
      env,
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();

  try {
    check("Arguments", () => validate(options));
    const { user, workspaceRoot } = options;
    check("Host", () => {
      require(platform === "linux", "Linux is required.");
      require(uid ===
        0, "Run this diagnostic as root; it never invokes sudo automatically.");
    });
    check("Tools", () => {
      for (const name of [
        "id",
        "getent",
        "loginctl",
        "systemctl",
        "runuser",
        "env",
        "podman",
        "findmnt",
        "xfs_quota",
        "newuidmap",
        "newgidmap",
      ]) {
        for (const dir of dirs) {
          const candidate = `${dir}/${name}`;
          try {
            fs.accessSync(candidate, filesystem.constants.X_OK);
            tools[name] = candidate;
            break;
          } catch {
            /* Try the next fixed system directory, never ambient PATH. */
          }
        }
        require(tools[
          name
        ], `Required tool not found in system directories: ${name}.`);
      }
    });
    const account = check("Dedicated user", () => {
      const id = command("id", ["-u", user]);
      require(/^[0-9]+$/.test(id) &&
        Number(id) > 0 &&
        Number(id) < 4294967295, "The runner must be a non-root user.");
      const groups = command("id", ["-Gn", user]).split(/\s+/);
      require(!groups.includes(
        "docker",
      ), "The runner must not belong to the docker group.");
      const passwd = command("getent", ["passwd", user]).split(":");
      require(passwd.length === 7 &&
        passwd[0] === user &&
        passwd[2] === id &&
        path.posix.isAbsolute(passwd[5]) &&
        // oxlint-disable-next-line no-control-regex
        !/[\x00-\x1f\x7f]/.test(
          passwd[5],
        ), "Could not resolve a consistent runner account and absolute home directory.");
      return { id, home: passwd[5] };
    });
    for (const file of ["/etc/subuid", "/etc/subgid"]) {
      check(`Subordinate IDs ${file}`, () => {
        const ranges = fs
          .readFileSync(file, "utf8")
          .split("\n")
          .map((line) => line.trim())
          .filter((line) => line && !line.startsWith("#"))
          .map((line) => {
            const fields = line.split(":");
            require(fields.length === 3 &&
              fields[0] &&
              /^\d+$/.test(fields[1]) &&
              /^\d+$/.test(fields[2]), "Malformed subordinate ID entry.");
            const start = Number(fields[1]);
            const count = Number(fields[2]);
            require(Number.isSafeInteger(start) &&
              Number.isSafeInteger(count) &&
              start > 0 &&
              count > 0 &&
              start + count <= 4294967295, "Invalid subordinate ID range.");
            return { owner: fields[0], start, count, end: start + count };
          });
        const assigned = ranges.filter((range) =>
          [user, account.id].includes(range.owner),
        );
        require(assigned.some(
          (range) => range.count >= 65536,
        ), "The runner needs a contiguous subordinate ID range of at least 65536.");
        for (const range of assigned) {
          require(!ranges.some(
            (other) =>
              other !== range &&
              other.start < range.end &&
              range.start < other.end,
          ), "Overlapping subordinate ID ranges for the runner account.");
        }
      });
    }
    check("Linger", () => {
      require(command("loginctl", [
        "show-user",
        account.id,
        "--property=Linger",
        "--value",
      ]) ===
        "yes", "Enable linger for the runner account through host administration.");
    });
    check("Cgroup delegation", () => {
      const unit = `user@${account.id}.service`;
      const group = command("systemctl", [
        "show",
        unit,
        "--property=ControlGroup",
        "--value",
      ]);
      require(group.startsWith("/") &&
        group !== "/" &&
        path.posix.normalize(group) === group &&
        // oxlint-disable-next-line no-control-regex
        !/[\x00-\x1f\x7f]/.test(
          group,
        ), "The user manager must have a canonical ControlGroup.");
      require(command("systemctl", [
        "show",
        unit,
        "--property=Delegate",
        "--value",
      ]) ===
        "yes", "The systemd user manager must have cgroup delegation enabled.");
      const controllers = fs
        .readFileSync(`/sys/fs/cgroup${group}/cgroup.controllers`, "utf8")
        .trim()
        .split(/\s+/);
      require(["cpu", "memory", "pids"].every((name) =>
        controllers.includes(name),
      ), "The delegated cgroup must expose cpu, memory and pids controllers.");
    });
    const runtime = `/run/user/${account.id}`;
    // runuser/PAM can add environment variables, so clear the environment again after switching users.
    const asUser = (name, args) =>
      command("runuser", [
        "--user",
        user,
        "--",
        tools.env,
        "-i",
        ...Object.entries(env).map(([key, value]) => `${key}=${value}`),
        `HOME=${account.home}`,
        `XDG_RUNTIME_DIR=${runtime}`,
        `DBUS_SESSION_BUS_ADDRESS=unix:path=${runtime}/bus`,
        tools[name],
        ...args,
      ]);
    check("User Podman socket", () => {
      require(asUser("systemctl", ["--user", "is-enabled", "podman.socket"]) ===
        "enabled", "The selected user must have a persistently enabled podman.socket.");
      require(asUser("systemctl", ["--user", "is-active", "podman.socket"]) ===
        "active", "The selected user must have an active podman.socket; an idle API service is normal.");
    });
    check("Rootless Podman", () => {
      const info = JSON.parse(
        asUser("podman", [
          "--remote",
          "--url",
          `unix://${runtime}/podman/podman.sock`,
          "info",
          "--format",
          "json",
        ]),
      );
      require(info?.version?.Version === "5.8.4" &&
        info?.host?.security?.rootless ===
          true, "Podman 5.8.4 must report rootless operation.");
      require(info.host.cgroupManager === "systemd" &&
        info.host.cgroupVersion === "v2" &&
        info.host.ociRuntime?.name === "crun" &&
        /^crun version 1\.28(?:\n|$)/.test(
          info.host.ociRuntime.version,
        ), "Podman must use systemd cgroup v2 and qualified crun 1.28.");
    });
    check("Workspace path", () => {
      const stat = fs.lstatSync(workspaceRoot);
      require(!stat.isSymbolicLink() &&
        stat.isDirectory() &&
        fs.realpathSync(workspaceRoot) ===
          workspaceRoot, "Workspace root must be a canonical directory without symlinks in its path.");
    });
    check("XFS mount", () => {
      const mounts = JSON.parse(
        command("findmnt", [
          "--json",
          "--mountpoint",
          workspaceRoot,
          "--output",
          "TARGET,FSTYPE,OPTIONS",
        ]),
      ).filesystems;
      require(Array.isArray(mounts) &&
        mounts.length === 1 &&
        mounts[0]?.target === workspaceRoot &&
        mounts[0].fstype ===
          "xfs", "Workspace root must be an exact XFS mountpoint, not a directory within a mount.");
      require(typeof mounts[0].options === "string" &&
        mounts[0].options
          .split(",")
          .some((option) =>
            ["prjquota", "pquota"].includes(option),
          ), "The XFS mount must have prjquota or pquota enabled.");
    });
    check("Project quota state", () => {
      const state = command("xfs_quota", [
        "-x",
        "-c",
        "state -p",
        "--",
        workspaceRoot,
      ]);
      // Only accept this mount's project section, never user/group quota state.
      const sections = state.split(
        /(?=^(?:User|Group|Project) quota state on )/m,
      );
      const projects = sections.filter((section) =>
        section.startsWith("Project quota state on "),
      );
      require(projects.length === 1 &&
        projects[0].startsWith(
          `Project quota state on ${workspaceRoot} (`,
        ), "Could not identify project quota state for the workspace mount.");
      for (const field of ["Accounting", "Enforcement"]) {
        const values = [
          ...projects[0].matchAll(
            new RegExp(`^\\s*${field}:\\s*(\\S+)[ \\t]*$`, "gm"),
          ),
        ];
        require(values.length === 1 &&
          values[0][1] ===
            "ON", "XFS project quota accounting and enforcement must both be ON.");
      }
    });
    return { ok: true, checks };
  } catch (error) {
    checks.push({
      name: stage,
      ok: false,
      message:
        error instanceof DiagnosticError
          ? error.message
          : "Inspection failed: command unavailable, failed, timed out, or unreadable/invalid host data. Raw output suppressed.",
    });
    return { ok: false, checks };
  }
}

function main(args) {
  let options;
  try {
    options = {};
    for (let i = 0; i < args.length; i++) {
      const flag = args[i];
      if (flag === "--help" && args.length === 1) {
        console.log(usage);
        return;
      }
      const key = new Map([
        ["--user", "user"],
        ["--workspace-root", "workspaceRoot"],
      ]).get(flag);
      if (
        !key ||
        Object.hasOwn(options, key) ||
        !args[i + 1] ||
        args[i + 1].startsWith("--")
      ) {
        throw new Error(
          "Unknown, duplicate, positional, or incomplete option.",
        );
      }
      options[key] = args[++i];
    }
    validate(options);
  } catch (error) {
    console.error(`${error.message}\n${usage}`);
    process.exitCode = 2;
    return;
  }
  const result = checkRunnerHost(options);
  for (const check of result.checks) {
    console.log(
      `${check.ok ? "PASS" : "FAIL"} ${check.name}${check.message ? `: ${check.message}` : ""}`,
    );
  }
  console.log(scope);
  process.exitCode = result.ok ? 0 : 1;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
) {
  main(process.argv.slice(2));
}
