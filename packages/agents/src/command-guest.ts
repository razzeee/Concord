import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { openProcess, RemoteExecutionEnv } from "@earendil-works/pi-env";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import {
  commandLimits,
  type Command,
  type CommandResult,
} from "@concord/contracts";
import { guestConnection } from "./guest-transport.js";
import {
  copyGuestImage,
  makeGuestDisks,
  type GuestImage,
} from "./workbench-guest.js";

async function restore(directory: string, name: string, bytes: Buffer) {
  const archive = join(directory, `${name}.tar.gz`);
  const target = join(directory, name);
  await mkdir(target);
  await writeFile(archive, bytes);
  await promisify(execFile)(
    "tar",
    ["--no-same-owner", "-xzf", archive, "-C", target],
    {
      env: { PATH: "/usr/bin:/bin" },
      timeout: 60000,
    },
  );
}

export async function openCommandGuest(
  root: string,
  image: GuestImage,
  capture: { base: Buffer; worktree: Buffer },
  reviewDiffChecksum: string,
  signal: AbortSignal,
) {
  if (process.getuid?.() === 0)
    throw Error("Workbench guests require an unprivileged user");
  const directory = await mkdtemp(join(root, "command-guest-"));
  let stopped: Promise<void> | undefined;
  const connection = guestConnection(directory, {
    signal,
    timeout: commandLimits.wallTimeMs + 60000,
    started(child) {
      stopped = new Promise((resolve) => child.once("close", () => resolve()));
    },
  });
  async function close() {
    connection.close();
    await stopped;
    await rm(directory, { force: true, recursive: true });
  }
  async function run(
    argv: string[],
    cwd = "/workspace",
    limit: number = commandLimits.stdoutBytes,
  ) {
    const stdout: Buffer[] = [],
      stderr: Buffer[] = [];
    let out = 0,
      err = 0;
    const child = await openProcess(connection, {
      cwd,
      argv,
      inheritEnv: false,
      env: {
        PATH: "/bin",
        HOME: "/tmp",
        LC_ALL: "C",
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_CONFIG_GLOBAL: "/dev/null",
      },
      onStdout(bytes) {
        out += bytes.length;
        if (out > limit) connection.close();
        else stdout.push(Buffer.from(bytes));
      },
      onStderr(bytes) {
        err += bytes.length;
        if (err > commandLimits.stderrBytes) connection.close();
        else stderr.push(Buffer.from(bytes));
      },
    });
    child.closeStdin();
    const exitCode = await child.exited;
    return {
      exitCode,
      stdout: Buffer.concat(stdout),
      stderr: Buffer.concat(stderr),
    };
  }
  async function git(dir: string, tree: string, ...args: string[]) {
    const result = await run(
      ["git", `--git-dir=${dir}`, `--work-tree=${tree}`, ...args],
      tree,
      commandLimits.diffBytes,
    );
    if (result.exitCode !== 0) throw Error("Guest Git failed");
    return result.stdout;
  }
  async function baseline(dir: string) {
    await git(dir, "/base", "init", "-q", "--template=");
    const remote = new RemoteExecutionEnv({
      connection,
      cwd: "/workspace",
      id: randomUUID(),
    });
    const attributes = await remote.writeFile(
      `${dir}/info/attributes`,
      "* -filter -text -ident -working-tree-encoding !diff\n",
      BACKGROUND_CONTEXT,
    );
    if (!attributes.ok) throw attributes.error;
    await git(dir, "/base", "add", "-f", "-A", "--", ".");
    await git(
      dir,
      "/base",
      "-c",
      "user.name=Concord",
      "-c",
      "user.email=guest@concord.invalid",
      "commit",
      "-qm",
      "Base",
      "--allow-empty",
    );
  }
  const diffArgs = [
    "diff",
    "--cached",
    "--no-renames",
    "--no-ext-diff",
    "--no-textconv",
  ];
  async function stage(dir: string) {
    await baseline(dir);
    const workspaceGit = (...args: string[]) => git(dir, "/workspace", ...args);
    await workspaceGit("read-tree", "--empty");
    await workspaceGit("add", "-f", "-A", "--", ".");
    return workspaceGit;
  }
  try {
    await copyGuestImage(directory, image);
    await restore(directory, "base", capture.base);
    await restore(directory, "files", capture.worktree);
    await makeGuestDisks(directory);
    await connection.info();
    const checkout = await stage("/workspace/.git");
    const reviewed = await checkout(...diffArgs, "--binary");
    if (
      createHash("sha256")
        .update(reviewed.length ? reviewed : "(no diff)")
        .digest("hex") !== reviewDiffChecksum
    )
      throw Error("command_review_diff_mismatch");
    await checkout("read-tree", "HEAD");
    return {
      close,
      execute(command: Command) {
        return run(
          [command.executable, ...command.arguments],
          `/workspace/${command.workingDirectory}`,
        );
      },
      async changes() {
        const workspaceGit = await stage(`/tmp/${randomUUID()}`);
        const names = await workspaceGit(...diffArgs, "--name-status", "-z");
        const entries = new TextDecoder("utf8", { fatal: true })
          .decode(names)
          .split("\0");
        const files: CommandResult["changedFiles"]["files"] = [];
        for (let i = 0; i < entries.length - 1; i += 2) {
          const change = entries[i];
          files.push({
            path: entries[i + 1]!,
            change:
              change === "A"
                ? "added"
                : change === "D"
                  ? "deleted"
                  : "modified",
          });
        }
        files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
        const diff = await workspaceGit(...diffArgs, "--binary");
        return { files, diff };
      },
    };
  } catch (error) {
    await close();
    throw error;
  }
}
