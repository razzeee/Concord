import { createHash, randomUUID } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdir, mkdtemp, rm, statfs } from "node:fs/promises";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { createGunzip } from "node:zlib";
import { openProcess, RemoteExecutionEnv } from "@earendil-works/pi-env";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import {
  commandLimits,
  commandDestinationResponseSchema,
  type CommandDestinationResponse,
  type Command,
  type CommandResult,
} from "@concord/contracts";
import { guestConnection } from "./guest-transport.js";
import {
  copyGuestImage,
  makeGuestDisks,
  prepareGuestFile,
  type GuestImage,
} from "./workbench-guest.js";
export { imageDigest } from "./workbench-guest.js";

export async function stageWorkbenchDiff(
  base: string,
  files: string,
  git: (cwd: string, ...args: string[]) => Promise<Buffer>,
  writeAttributes: (attributes: string) => Promise<void>,
) {
  await git(base, "init", "-q", "--template=");
  await writeAttributes(
    "* -filter -text -ident -working-tree-encoding !diff\n",
  );
  await git(base, "add", "-f", "-A", "--", ".");
  await git(
    base,
    "-c",
    "user.name=Concord",
    "-c",
    "user.email=guest@concord.invalid",
    "commit",
    "-qm",
    "Base",
    "--allow-empty",
    "--no-gpg-sign",
  );
  await git(files, "read-tree", "--empty");
  await git(files, "add", "-f", "-A", "--", ".");
  return (...args: string[]) =>
    git(
      files,
      "diff",
      "--cached",
      "--no-renames",
      "--no-ext-diff",
      "--no-textconv",
      ...args,
    );
}

async function restore(
  directory: string,
  name: string,
  bytes: Buffer,
  leaseFd?: number,
) {
  const archive = join(directory, `${name}.tar`);
  const target = join(directory, name);
  await mkdir(target);
  await pipeline(
    [bytes],
    createGunzip(),
    async function* (chunks) {
      let size = 0;
      for await (const chunk of chunks) {
        size += chunk.length;
        if (size > 128 * 1024 ** 2)
          throw Error("command_capture_expanded_limit");
        yield chunk;
      }
    },
    createWriteStream(archive),
  );
  await prepareGuestFile(directory, leaseFd, "tar", [
    "--no-same-owner",
    "--same-permissions",
    "-xf",
    `${name}.tar`,
    "-C",
    name,
  ]);
  await rm(archive);
  if (name === "base")
    await prepareGuestFile(directory, leaseFd, "chmod", [
      "-R",
      "a+rX",
      "--",
      name,
    ]);
}

export async function openCommandGuest(
  root: string,
  image: GuestImage,
  capture:
    | { base: Buffer; worktree: Buffer; reviewDiffChecksum: string }
    | { code: string; context?: string },
  signal: AbortSignal,
  leaseFd?: number,
) {
  if (process.getuid?.() === 0)
    throw Error("Workbench guests require an unprivileged user");
  const directory = await mkdtemp(join(root, "command-guest-"));
  let stopped: Promise<void> | undefined;
  let setupTimeout: NodeJS.Timeout | undefined;
  const connection = guestConnection(directory, {
    signal,
    leaseFd,
    contextDisk: "context" in capture && Boolean(capture.context),
    timeout: 0,
    started(child) {
      setupTimeout = setTimeout(() => child.kill("SIGKILL"), 60000);
      stopped = new Promise((resolve) => child.once("close", () => resolve()));
    },
  });
  async function close() {
    clearTimeout(setupTimeout);
    connection.close();
    await stopped;
    await rm(directory, { force: true, recursive: true });
  }
  async function run(
    argv: string[],
    cwd = "/workspace",
    limit: number = commandLimits.stdoutBytes,
    secret?: Uint8Array,
    env?: Record<string, string>,
  ) {
    const stdout: Buffer[] = [],
      stderr: Buffer[] = [];
    let stdoutBytes = 0,
      stderrBytes = 0;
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
        ...env,
      },
      onStdout(bytes) {
        if (secret) return;
        stdoutBytes += bytes.length;
        if (stdoutBytes > limit) connection.close();
        else stdout.push(Buffer.from(bytes));
      },
      onStderr(bytes) {
        if (secret) return;
        stderrBytes += bytes.length;
        if (stderrBytes > commandLimits.stderrBytes) connection.close();
        else stderr.push(Buffer.from(bytes));
      },
    });
    if (secret) child.write(secret);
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
  async function stage(dir: string) {
    const remote = new RemoteExecutionEnv({
      connection,
      cwd: "/workspace",
      id: randomUUID(),
    });
    return stageWorkbenchDiff(
      "/base",
      "/workspace",
      (cwd, ...args) => git(dir, cwd, ...args),
      async (contents) => {
        const attributes = await remote.writeFile(
          `${dir}/info/attributes`,
          contents,
          BACKGROUND_CONTEXT,
        );
        if (!attributes.ok) throw attributes.error;
      },
    );
  }
  try {
    const storage = await statfs(directory);
    if (storage.bavail * storage.bsize < 4 * 1024 ** 3)
      throw Error("command_guest_capacity");
    await copyGuestImage(directory, image);
    if ("code" in capture) {
      await makeGuestDisks(directory, leaseFd, capture);
    } else {
      await restore(directory, "base", capture.base, leaseFd);
      await restore(directory, "files", capture.worktree, leaseFd);
      await makeGuestDisks(directory, leaseFd);
    }
    await connection.info();
    if (
      (await run(["/bin/concord-command", "/bin/bash", "-c", "exit 0"]))
        .exitCode !== 0
    )
      throw Error("command_guest_limits_unavailable");
    if ("code" in capture) {
      if (
        (
          await run([
            "/bin/bash",
            "-c",
            "test -w .git && test -d /inputs/code/.git",
          ])
        ).exitCode !== 0
      )
        throw Error("command_guest_sources_unavailable");
    } else {
      const review = await stage("/workspace/.git");
      const reviewed = await review("--binary");
      if (
        createHash("sha256")
          .update(reviewed.length ? reviewed : "(no diff)")
          .digest("hex") !== capture.reviewDiffChecksum
      )
        throw Error("command_review_diff_mismatch");
      await git("/workspace/.git", "/workspace", "read-tree", "HEAD");
    }
    function execute(
      command: Command,
      secret?: Uint8Array,
      env?: Record<string, string>,
    ) {
      clearTimeout(setupTimeout);
      return run(
        [
          "/bin/concord-command",
          ...(secret ? ["/bin/concord-secret"] : []),
          command.executable,
          ...command.arguments,
        ],
        `/workspace/${command.workingDirectory}`,
        commandLimits.stdoutBytes,
        secret,
        env,
      );
    }
    return {
      close,
      async openPreview(script: string, onStdout: (bytes: Uint8Array) => void) {
        clearTimeout(setupTimeout);
        return openProcess(connection, {
          cwd: "/tmp",
          argv: [
            "/bin/concord-command",
            "/bin/node",
            "--input-type=module",
            "-e",
            script,
          ],
          inheritEnv: false,
          env: {
            PATH: "/bin",
            HOME: "/tmp",
            TMPDIR: "/tmp",
            PLAYWRIGHT_BROWSERS_PATH: "/opt/concord/browser-qa/browsers",
          },
          onStdout,
        });
      },
      async executeWithDestination(
        command: Command,
        origin: string,
        read: (url: string) => Promise<CommandDestinationResponse>,
      ) {
        clearTimeout(setupTimeout);
        const socket = `/tmp/${randomUUID()}`;
        let listening!: () => void;
        const ready = new Promise<void>((resolve) => {
          listening = resolve;
        });
        let started = false;
        let pending = Buffer.alloc(0);
        const relay = await openProcess(connection, {
          argv: [
            "/bin/concord-command",
            "/bin/node",
            "/bin/concord-destination.mjs",
            socket,
          ],
          cwd: "/tmp",
          inheritEnv: false,
          onStdout(bytes) {
            pending = Buffer.concat([pending, bytes]);
            if (pending.length > 4096) return connection.close();
            if (pending.at(-1) !== 10) return;
            const line = pending.subarray(0, -1).toString();
            pending = Buffer.alloc(0);
            if (!started) {
              if (line !== "ready") return connection.close();
              started = true;
              return listening();
            }
            void read(line)
              .then((reply) =>
                relay.write(
                  JSON.stringify(
                    commandDestinationResponseSchema.parse(reply),
                  ) + "\n",
                ),
              )
              .catch(() => connection.close());
          },
        });
        try {
          await Promise.race([
            ready,
            relay.exited.then(() => {
              throw Error("command_destination_unavailable");
            }),
          ]);
          return await execute(command, undefined, {
            CONCORD_DESTINATION_ORIGIN: origin,
            CONCORD_DESTINATION_SOCKET: socket,
          });
        } finally {
          relay.close();
        }
      },
      execute(command: Command, secret?: Uint8Array) {
        return execute(command, secret);
      },
      async changes() {
        const changes = await stage(`/tmp/${randomUUID()}`);
        const names = await changes("--raw", "--no-abbrev", "-z");
        const entries = new TextDecoder("utf8", { fatal: true })
          .decode(names)
          .split("\0");
        const files: CommandResult["changedFiles"]["files"] = [];
        for (let i = 0; i < entries.length - 1; i += 2) {
          const [, , before, after, change] = entries[i]!.split(" ");
          files.push({
            path: entries[i + 1]!,
            change:
              change === "A"
                ? "added"
                : change === "D"
                  ? "deleted"
                  : before === after
                    ? "mode_changed"
                    : "modified",
          });
        }
        files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
        const diff = await changes("--binary");
        return { files, diff };
      },
    };
  } catch (error) {
    await close();
    throw error;
  }
}
