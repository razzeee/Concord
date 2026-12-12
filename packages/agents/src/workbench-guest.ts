import { execFile, spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import {
  copyFile,
  cp,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { basename, dirname, join, relative, resolve } from "node:path";
import { promisify } from "node:util";
import {
  err,
  ExecutionError,
  FileError,
  type ExecutionEnv,
} from "@earendil-works/pi-durable/env";
import { Connection, RemoteExecutionEnv } from "@earendil-works/pi-env";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { workbenchAttachmentIdSchema } from "@concord/contracts";

type Thread = {
  worktreePath: string;
  storagePath: string;
  baseRevision: string | null;
};
const cwd = "/workspace";
const run = promisify(execFile);
const cleanEnv = { PATH: "/usr/sbin:/usr/bin:/sbin:/bin", LC_ALL: "C" };
function inspect(path: string) {
  return lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return undefined;
    throw error;
  });
}

async function prepare(
  directory: string,
  thread: Thread,
  image: string,
  digest: string,
) {
  const pin = thread.baseRevision;
  if (!pin || !/^[0-9a-f]{40}$/.test(pin))
    throw Error("Missing guest base revision");
  const hashes = await Promise.all(
    ["kernel", "boot.cpio"].map(async (name) => {
      const target = join(directory, name);
      await copyFile(join(image, name), target);
      return createHash("sha256")
        .update(await readFile(target))
        .digest("hex");
    }),
  );
  if (hashes.join("") !== digest)
    throw Error("Workbench guest image digest mismatch");
  const base = join(directory, "base");
  await mkdir(base);
  const git = (args: string[]) =>
    run("git", args, {
      cwd: thread.worktreePath,
      env: {
        ...cleanEnv,
        GIT_INDEX_FILE: join(directory, "index"),
        GIT_NO_REPLACE_OBJECTS: "1",
      },
      timeout: 60000,
    });
  await git(["read-tree", pin]);
  await git(["checkout-index", "-a", `--prefix=${base}/`]);
  await cp(thread.worktreePath, join(directory, "files"), {
    recursive: true,
    verbatimSymlinks: true,
    filter: (path) => basename(path) !== ".git",
  });
  const options = { cwd: directory, env: cleanEnv, timeout: 60000 };
  for (const [file, source] of [
    ["base.raw", "base"],
    ["workspace.raw", "files"],
  ] as const) {
    await run("fallocate", ["-l", "1G", file], options);
    await run(
      "mkfs.ext4",
      ["-q", "-m", "0", "-E", "nodiscard", "-d", source, file],
      options,
    );
    await rm(join(directory, source), { recursive: true });
  }
}

const operations = new Map<string, Promise<void>>();
export async function withWorkbenchFiles<T>(
  tree: string,
  work: () => Promise<T>,
): Promise<T> {
  const task = (operations.get(tree) ?? Promise.resolve()).then(work);
  const done = task.then(
    () => {},
    () => {},
  );
  operations.set(tree, done);
  try {
    return await task;
  } finally {
    if (operations.get(tree) === done) operations.delete(tree);
  }
}

function editingEnvironment(
  remote: RemoteExecutionEnv,
  thread: Thread,
  stop: () => void,
): ExecutionEnv {
  const tree = thread.worktreePath;
  const writing = new Set<string>();
  const write: ExecutionEnv["writeFile"] = async (path, content, context) => {
    const rel = relative(cwd, resolve(cwd, path));
    if (writing.has(rel))
      return err(
        new FileError(
          "invalid",
          "Concurrent Workbench edit. Read the file again.",
          path,
        ),
      );
    writing.add(rel);
    return withWorkbenchFiles(tree, async () => {
      const parts = rel.split("/");
      const refused = () =>
        err<void, FileError>(
          new FileError("permission_denied", "Unsafe Workbench write", path),
        );
      if (
        !rel ||
        parts[0] === ".." ||
        parts.includes(".git") ||
        parts[0] === ".pi" ||
        (parts[0] === ".agents" && parts[1] === "skills")
      )
        return refused();
      let target = tree;
      for (const part of parts) {
        target = join(target, part);
        const info = await inspect(target);
        if (info?.isSymbolicLink()) return refused();
      }
      const temporary = join(thread.storagePath, `.concord-${randomUUID()}`);
      try {
        const result = await remote.writeFile(join(cwd, rel), content, context);
        if (!result.ok) {
          stop();
          return result;
        }
        await mkdir(dirname(target), { recursive: true });
        const info = await inspect(target);
        await writeFile(temporary, content, {
          flag: "wx",
          mode: info?.mode ?? 0o644,
        });
        await rename(temporary, target);
        return result;
      } catch {
        stop();
        await rm(temporary, { force: true });
        return err<void, FileError>(
          new FileError("unknown", "Workbench write failed", path),
        );
      }
    }).finally(() => writing.delete(rel));
  };
  const readAttachment = async (path: string) => {
    const name = basename(path);
    if (path !== `/tmp/attachments/${name}`) return;
    const [id, ext, ...extra] = name.split(".");
    if (
      !workbenchAttachmentIdSchema.safeParse(id).success ||
      extra.length ||
      ext !== id?.split("-").at(-1)
    )
      throw Error("Invalid attachment");
    const source = join(thread.storagePath, "attachments", "claimed", name);
    if (!(await lstat(source)).isFile()) throw Error("Invalid attachment");
    const result = await remote.writeFile(
      path,
      await readFile(source),
      BACKGROUND_CONTEXT,
    );
    if (!result.ok) throw result.error;
  };
  const denied = async () =>
    err<never, FileError>(
      new FileError("permission_denied", "Unsupported editing operation"),
    );
  return {
    id: remote.id,
    cwd,
    absolutePath: remote.absolutePath.bind(remote),
    joinPath: remote.joinPath.bind(remote),
    canonicalPath: remote.canonicalPath.bind(remote),
    readTextFile: remote.readTextFile.bind(remote),
    readBinaryFile: remote.readBinaryFile.bind(remote),
    readTextLines: remote.readTextLines.bind(remote),
    async openBinaryReader(path, options, context) {
      await readAttachment(path);
      return remote.openBinaryReader(path, options, context);
    },
    openTextLineReader: remote.openTextLineReader.bind(remote),
    openDirReader: remote.openDirReader.bind(remote),
    fileInfo: remote.fileInfo.bind(remote),
    listDir: remote.listDir.bind(remote),
    listFiles: remote.listFiles.bind(remote),
    exists: remote.exists.bind(remote),
    watch: remote.watch.bind(remote),
    writeFile: write,
    appendFile: denied,
    truncateFile: denied,
    flushFile: denied,
    flushDir: denied,
    renameFile: denied,
    createDir: denied,
    remove: denied,
    createTempDir: denied,
    createTempFile: denied,
    exec: async () =>
      err(new ExecutionError("shell_unavailable", "Use request_command")),
    cleanup: async () => {},
  };
}

async function boot(
  thread: Thread,
  image: string,
  digest: string,
  marker: string,
) {
  if (process.getuid?.() === 0)
    throw Error("Workbench guests require an unprivileged user");
  const directory = await mkdtemp(join(thread.storagePath, "guest-"));
  const lock = spawn(
    "flock",
    ["-w", "1", "-F", marker, "sh", "-c", "echo ready; exec cat >/dev/null"],
    { env: cleanEnv },
  );
  let closed = false;
  let started = false;
  const connection = new Connection({
    async transport(token, events) {
      if (started || closed) throw Error("Cannot replace a lost editing guest");
      started = true;
      const child = spawn(
        "setpriv",
        [
          "--pdeathsig",
          "KILL",
          "qemu-system-x86_64",
          "-accel",
          "kvm",
          "-cpu",
          "host",
          "-smp",
          "2",
          "-m",
          "896",
          "-nodefaults",
          "-display",
          "none",
          "-no-reboot",
          "-nic",
          "none",
          "-kernel",
          "kernel",
          "-initrd",
          "boot.cpio",
          "-append",
          `console=ttyS0 panic=1 quiet -- ${token}`,
          "-device",
          "virtio-serial-pci",
          "-chardev",
          "stdio,id=pi,signal=off",
          "-device",
          "virtserialport,chardev=pi,name=pi",
          "-drive",
          "file=workspace.raw,format=raw,if=virtio",
          "-drive",
          "file=base.raw,format=raw,if=virtio,readonly=on",
        ],
        { cwd: directory, env: cleanEnv, stdio: ["pipe", "pipe", "ignore"] },
      );
      child.once("error", () => events.end("Guest launch failed"));
      child.stdin.on("error", () => events.end("Guest disconnected"));
      child.stdout.on("data", events.data);
      child.stdout.once("end", () => events.end("Editing guest stopped"));
      return {
        write: (data) => child.stdin.write(data),
        close: () => child.kill("SIGKILL"),
      };
    },
  });
  function close() {
    if (closed) return;
    closed = true;
    connection.close();
    lock.stdin.end();
  }
  lock.once("close", close);
  try {
    await Promise.race([
      once(lock.stdout, "data"),
      once(lock, "exit").then(() => {
        throw Error("Editing guest already active");
      }),
    ]);
    await withWorkbenchFiles(thread.worktreePath, () =>
      prepare(directory, thread, image, digest),
    );
    const timeout = setTimeout(close, 30000);
    try {
      await connection.info();
    } finally {
      clearTimeout(timeout);
    }
    const remote = new RemoteExecutionEnv({
      connection,
      cwd,
      id: randomUUID(),
    });
    return {
      env: editingEnvironment(remote, thread, close),
      close,
      async check() {
        const result = await remote.fileInfo(cwd, BACKGROUND_CONTEXT);
        if (!result.ok) throw Error("Editing guest unavailable");
      },
    };
  } catch (error) {
    close();
    throw error;
  } finally {
    await rm(directory, { recursive: true, force: true }).catch((error) => {
      close();
      throw error;
    });
  }
}

const guests = new Map<
  string,
  {
    tree: string;
    pin: string | null;
    users: number;
    ready: ReturnType<typeof boot>;
  }
>();

export async function openEditingGuest(thread: Thread) {
  const image = process.env.CONCORD_WORKBENCH_GUEST_DIR;
  const digest = process.env.CONCORD_WORKBENCH_GUEST_SHA256;
  const marker = join(thread.storagePath, "editing-guest");
  if (image === undefined && digest === undefined && !(await inspect(marker)))
    return;
  if (!image || !digest) throw Error("Verified Workbench guest image required");
  await writeFile(marker, "", { flag: "a", mode: 0o600 });
  const entry = guests.get(marker) ?? {
    tree: thread.worktreePath,
    pin: thread.baseRevision,
    users: 0,
    ready: boot(thread, image, digest, marker),
  };
  if (entry.tree !== thread.worktreePath || entry.pin !== thread.baseRevision)
    throw Error("Editing guest identity mismatch");
  guests.set(marker, entry);
  entry.users++;
  let released = false;
  function closeEnvironment() {
    if (released) return;
    released = true;
    if (--entry.users === 0) {
      guests.delete(marker);
      void entry.ready.then(
        (guest) => guest.close(),
        () => {},
      );
    }
  }
  try {
    const guest = await entry.ready;
    await guest.check();
    return {
      env: guest.env,
      closeEnvironment,
      checkGuest: guest.check,
      attachmentPath: (path: string) =>
        join("/tmp/attachments", basename(path)),
    };
  } catch (error) {
    closeEnvironment();
    throw error;
  }
}
