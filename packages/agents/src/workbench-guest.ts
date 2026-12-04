import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import {
  Connection,
  RemoteExecutionEnv,
  openProcess,
} from "@earendil-works/pi-env";
import { commandLimits } from "@concord/contracts";

const cwd = "/workspace/files";
const limits = [
  "--pull=never",
  "--network=none",
  "--http-proxy=false",
  "--ipc=none",
  "--log-driver=none",
  "--ulimit=core=0:0",
  "--unsetenv-all",
  "--env=PATH=/usr/local/bin:/usr/bin:/bin",
  "--no-hosts",
  "--read-only",
  "--read-only-tmpfs=false",
  "--user=65534:65534",
  "--cap-drop=ALL",
  "--security-opt=no-new-privileges",
  "--pids-limit=128",
  "--cpus=1",
  "--memory=512m",
  "--memory-swap=512m",
];

function podman(args: string[], input?: Buffer) {
  return new Promise<Buffer>((resolve, reject) => {
    const child = execFile(
      "podman",
      args,
      {
        encoding: "buffer",
        timeout: 60_000,
        maxBuffer: commandLimits.diffBytes,
      },
      (error, stdout) => (error ? reject(error) : resolve(stdout)),
    );
    child.stdin?.on("error", () => {}); // The exit status reports a closed input pipe.
    child.stdin?.end(input);
  });
}

// Build a shallow, credential-free repository; never archive the source's config or hooks.
export async function pinnedGitMetadata(repository: string, revision: string) {
  if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})(?![\s\S])/.test(revision))
    throw Error("Invalid pinned revision");
  const directory = await mkdtemp(join(tmpdir(), "concord-pinned-"));
  const exec = promisify(execFile);
  const git = (args: string[]) =>
    exec("git", args, { cwd: directory, timeout: 60_000 });
  try {
    await git([
      "init",
      "--quiet",
      "--template=",
      `--object-format=${revision.length === 64 ? "sha256" : "sha1"}`,
      ".",
    ]);
    await git([
      "fetch",
      "--no-write-fetch-head",
      "--no-tags",
      "--depth=1",
      pathToFileURL(repository).href,
      revision,
    ]);
    await git(["update-ref", "HEAD", revision]);
    await git(["read-tree", revision]);
    await mkdir(join(directory, ".git/info"), { recursive: true });
    await writeFile(
      join(directory, ".git/info/attributes"),
      "* -text -ident !eol !filter !working-tree-encoding !diff\n",
    );
    return (
      await exec("tar", ["-cf", "-", ".git"], {
        cwd: directory,
        encoding: "buffer",
        maxBuffer: commandLimits.diffBytes,
      })
    ).stdout;
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

const operationLabel = "io.concord.workbench.operation";
type GuestResources = { container: string; volume: string; image: string };
export type GuestIdentity = GuestResources & { base?: GuestResources };

export class WorkbenchGuest {
  readonly connection: Connection;
  readonly env: RemoteExecutionEnv;

  private constructor(readonly identity: GuestIdentity) {
    this.connection = new Connection({
      command: ["podman", "exec", "-i", identity.container, "/opt/pi-env"],
    });
    this.env = new RemoteExecutionEnv({
      connection: this.connection,
      id: identity.container,
      cwd,
    });
  }

  static async checkImage(image: string) {
    if (!/^(?:sha256:)?[0-9a-f]{64}$/.test(image))
      throw Error("Expected a pinned Workbench image ID");
    if (
      (await podman(["info", "--format", "{{.Host.Security.Rootless}}"]))
        .toString()
        .trim() !== "true"
    )
      throw Error("Workbench requires rootless Podman");
    const [stored] = JSON.parse(
      (await podman(["image", "inspect", image])).toString(),
    );
    if (
      stored?.Id !== image.replace(/^sha256:/, "") ||
      Object.keys(stored.Config?.Volumes ?? {}).length
    )
      throw Error("Workbench image unavailable or declares extra volumes");
  }

  static async create(
    image: string,
    base?: GuestResources,
    operation?: string,
  ) {
    await WorkbenchGuest.checkImage(image);
    const labels = operation
      ? ["--label", `${operationLabel}=${operation}`]
      : [];
    const volume = `concord-workbench-${randomUUID()}`;
    await podman([
      "volume",
      "create",
      ...labels,
      "--opt",
      "type=tmpfs",
      "--opt",
      "device=tmpfs",
      "--opt",
      `o=size=${commandLimits.workspaceBytes},mode=1777`,
      volume,
    ]);
    let container: string | undefined;
    try {
      container = (
        await podman([
          "run",
          "-d",
          ...labels,
          ...limits,
          "-v",
          `${volume}:${cwd}:z`,
          ...(base ? ["-v", `${base.volume}:/inputs/code:ro,z`] : []),
          `--workdir=${cwd}`,
          "--entrypoint=/bin/sleep",
          image,
          "infinity",
        ])
      )
        .toString()
        .trim();
      const guest = new WorkbenchGuest({
        container,
        volume,
        image,
        ...(base ? { base } : {}),
      });
      try {
        await guest.verifyIsolation();
      } catch (error) {
        guest.connection.close();
        throw error;
      }
      return guest;
    } catch (error) {
      if (container) await podman(["rm", "-f", "-t", "0", container]);
      await podman(["volume", "rm", volume]);
      throw error;
    }
  }

  private async verifyIsolation() {
    const [mount, cgroups, devices, status] = await Promise.all([
      this.run(["stat", "-f", "-c", "%T %b %S", cwd]),
      this.run([
        "cat",
        "/sys/fs/cgroup/cpu.max",
        "/sys/fs/cgroup/memory.max",
        "/sys/fs/cgroup/memory.swap.max",
        "/sys/fs/cgroup/pids.max",
      ]),
      this.run(["cat", "/proc/net/dev"]),
      this.run(["cat", "/proc/self/status"]),
    ]);
    const [filesystem, blocks, blockSize] = mount.trim().split(" ");
    const [quota, period, memory, swap, pids] = cgroups
      .trim()
      .split(/\s+/)
      .map(Number);
    const interfaces = devices
      .split("\n")
      .filter((line) => line.includes(":"))
      .map((line) => line.split(":")[0]!.trim());
    if (
      filesystem !== "tmpfs" ||
      Number(blocks) * Number(blockSize) !== commandLimits.workspaceBytes ||
      !period ||
      quota !== commandLimits.cpus * period ||
      memory !== commandLimits.memoryBytes ||
      swap !== 0 ||
      pids !== commandLimits.processes ||
      interfaces.length !== 1 ||
      interfaces[0] !== "lo" ||
      !/^Uid:\s+65534\s+65534\s+65534\s+65534$/m.test(status) ||
      !/^CapEff:\s+0+$/m.test(status) ||
      !/^NoNewPrivs:\s+1$/m.test(status)
    )
      throw Error("Workbench isolation limits unavailable");
  }

  static async forExecution(
    image: string,
    metadata: Buffer,
    expectedRevision: string,
    operation?: string,
  ) {
    const base = await WorkbenchGuest.create(image, undefined, operation);
    try {
      await base.restore(metadata);
      if (
        (await base.run(["git", "rev-parse", "HEAD"])).trim() !==
        expectedRevision
      )
        throw Error("Workbench base revision mismatch");
      await base.run(["git", "checkout-index", "--all"]);
      return await WorkbenchGuest.create(image, base.identity, operation);
    } catch (error) {
      await base.remove();
      throw error;
    } finally {
      base.connection.close();
    }
  }

  static async reopen(identity: GuestIdentity) {
    if (!/^[0-9a-f]{64}$/.test(identity.container))
      throw Error("Invalid Workbench guest identity");
    const [state] = JSON.parse(
      (
        await podman(["inspect", "--type=container", identity.container])
      ).toString(),
    );
    if (
      state.Id !== identity.container ||
      !state.State.Running ||
      state.State.Paused ||
      state.Image !== identity.image.replace(/^sha256:/, "") ||
      !state.Mounts.some(
        (mount: { Name?: string; Destination: string }) =>
          mount.Name === identity.volume && mount.Destination === cwd,
      )
    ) {
      throw Error("The original Workbench guest is unavailable");
    }
    const guest = new WorkbenchGuest(identity);
    try {
      await guest.verifyIsolation();
      return guest;
    } catch (error) {
      guest.connection.close();
      throw error;
    }
  }

  async run(args: string[], directory = cwd) {
    const chunks: Buffer[] = [];
    let received = 0;
    const process = await this.process(
      args,
      directory,
      (bytes) => {
        received += bytes.length;
        if (received <= commandLimits.diffBytes)
          chunks.push(Buffer.from(bytes));
      },
      () => {},
    );
    process.closeStdin();
    const timeout = setTimeout(() => process.close(), 60_000);
    try {
      const code = await process.exited;
      if (code !== 0) throw Error(`Workbench ${args[0]} exited ${code}`);
      if (received > commandLimits.diffBytes)
        throw Error("Workbench output exceeds the retention limit");
      return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
        Buffer.concat(chunks),
      );
    } finally {
      clearTimeout(timeout);
    }
  }

  async restore(archive: Buffer) {
    await podman(
      [
        "exec",
        "-i",
        this.identity.container,
        "tar",
        "-C",
        cwd,
        "--no-same-owner",
        "-xf",
        "-",
      ],
      archive,
    );
  }

  async process(
    argv: string[],
    directory: string,
    onStdout: (bytes: Uint8Array) => void,
    onStderr: (bytes: Uint8Array) => void,
    beforeOpen?: () => void,
  ) {
    const path = await this.env.canonicalPath(directory, BACKGROUND_CONTEXT);
    if (!path.ok || (path.value !== cwd && !path.value.startsWith(`${cwd}/`)))
      throw Error("Command working directory is outside the worktree");
    beforeOpen?.();
    return openProcess(this.connection, {
      argv,
      cwd: path.value,
      inheritEnv: false,
      onStdout,
      onStderr,
    });
  }

  async capture() {
    const { container, volume, image } = this.identity;
    await podman(["pause", container]);
    try {
      return await podman([
        "run",
        "--rm",
        ...limits,
        "-v",
        `${volume}:${cwd}:ro,z`,
        "--entrypoint=tar",
        image,
        "-C",
        cwd,
        "--one-file-system",
        "--exclude=.git",
        "-cf",
        "-",
        ".",
      ]);
    } finally {
      await podman(["unpause", container]);
    }
  }

  async remove() {
    this.connection.close();
    await WorkbenchGuest.removeIdentity(this.identity);
  }

  static async removeOperation(operation: string) {
    if (!/^[a-f0-9-]{36}$/.test(operation))
      throw Error("Invalid Workbench operation");
    const filter = `label=${operationLabel}=${operation}`;
    const containers = (
      await podman(["ps", "-aq", "--no-trunc", "--filter", filter])
    )
      .toString()
      .trim();
    if (containers)
      await podman([
        "rm",
        "--ignore",
        "-f",
        "-t",
        "0",
        ...containers.split("\n"),
      ]);
    const volumes = (await podman(["volume", "ls", "-q", "--filter", filter]))
      .toString()
      .trim();
    if (volumes) await podman(["volume", "rm", ...volumes.split("\n")]);
  }

  static async removeIdentity(identity: GuestIdentity) {
    await WorkbenchGuest.removeResources(identity);
    if (identity.base) await WorkbenchGuest.removeResources(identity.base);
  }

  private static async removeResources(identity: GuestResources) {
    if (
      !/^[a-f0-9]{64}$/.test(identity.container) ||
      !/^concord-workbench-[a-f0-9-]{36}$/.test(identity.volume)
    )
      throw Error("Invalid guest identity");
    await podman(["rm", "--ignore", "-f", "-t", "0", identity.container]);
    try {
      await podman(["volume", "rm", identity.volume]);
    } catch (error) {
      try {
        await podman(["volume", "exists", identity.volume]);
      } catch (probe) {
        if ((probe as { code?: number }).code === 1) return;
        throw probe;
      }
      throw error;
    }
  }
}

// Git metadata is always supplied by the trusted checkout. Never use an
// index, attributes configuration or hooks copied out of the editing guest.
export async function inspectWorkbenchCapture(
  image: string,
  base: Buffer,
  files: Buffer,
  before?: Buffer,
  operation?: string,
) {
  const guest = await WorkbenchGuest.create(image, undefined, operation);
  try {
    await guest.restore(base);
    let compare = "HEAD";
    if (before) {
      await guest.restore(before);
      await guest.run([
        "git",
        "-c",
        "core.hooksPath=/dev/null",
        "add",
        "-f",
        "-A",
        "--",
        ".",
      ]);
      compare = (await guest.run(["git", "write-tree"])).trim();
      await guest.run([
        "find",
        ".",
        "-mindepth",
        "1",
        "-maxdepth",
        "1",
        "!",
        "-name",
        ".git",
        "-exec",
        "rm",
        "-rf",
        "--",
        "{}",
        "+",
      ]);
    }
    await guest.restore(files);
    await guest.run([
      "git",
      "-c",
      "core.hooksPath=/dev/null",
      "add",
      "-f",
      "-A",
      "--",
      ".",
    ]);
    const diff = await guest.run([
      "git",
      "diff",
      "--cached",
      "--binary",
      "--no-ext-diff",
      "--no-textconv",
      compare,
    ]);
    const names = await guest.run([
      "git",
      "diff",
      "--cached",
      "--no-renames",
      "--name-status",
      "-z",
      compare,
    ]);
    const fields = names.split("\0");
    const changedFiles = [];
    for (let i = 0; i < fields.length - 1; i += 2)
      changedFiles.push({ status: fields[i]!, path: fields[i + 1]! });
    return { diff, changedFiles };
  } finally {
    await guest.remove();
  }
}
