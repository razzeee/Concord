import { AsyncLocalStorage } from "node:async_hooks";
import { execFile, spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import {
  copyFile,
  cp,
  lstat,
  mkdir,
  mkdtemp,
  open,
  readFile,
  readdir,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { basename, dirname, join, relative, resolve } from "node:path";
import { promisify } from "node:util";
import type {
  ConversationId,
  ToolExecutionResult,
  ToolPark,
} from "@earendil-works/pi-durable";
import {
  err,
  ok,
  ExecutionError,
  FileError,
  type ExecutionEnv,
  type BinaryReader,
  type TextLineReader,
  type Result,
} from "@earendil-works/pi-durable/env";
import { RemoteExecutionEnv } from "@earendil-works/pi-env";
import { guestConnection } from "./guest-transport.js";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import {
  attachmentDataName,
  claimedDir,
  findProtectedWorktreePrefix,
  isRelativePathWithinRoot,
} from "./workbench-paths.js";

const editRead = new AsyncLocalStorage<Map<string, number>>();
type PendingRead = { remember: () => void; emptyFile: boolean };
const pendingReads = new AsyncLocalStorage<Set<PendingRead>>();
export async function withToolRead<T extends ToolExecutionResult | ToolPark>(
  fromStart: boolean,
  read: () => Promise<T>,
) {
  const pending = new Set<PendingRead>();
  const result = await pendingReads.run(pending, read);
  if (fromStart && !result.isError && !result.diagnostics?.length)
    for (const { remember, emptyFile } of pending)
      if (result.output?.length || emptyFile) remember();
  return result;
}

function attachmentPath(path: string) {
  return join("/tmp/attachments", basename(path));
}
export function withEditRead<T>(edit: () => Promise<T>) {
  return editRead.run(new Map(), edit);
}

export type GuestImage = { directory: string; digest: string };
type Thread = {
  worktreePath: string;
  storagePath: string;
  baseRevision: string | null;
};
const cwd = "/workspace";
const run = promisify(execFile);
const cleanEnv = { PATH: "/usr/sbin:/usr/bin:/sbin:/bin", LC_ALL: "C" };
function lstatIfPresent(path: string) {
  return lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return undefined;
    throw error;
  });
}

const imageFiles = ["kernel", "boot.cpio"];
export async function imageDigest(directory: string) {
  const hashes = await Promise.all(
    imageFiles.map(async (name) => {
      const target = join(directory, name);
      return createHash("sha256")
        .update(await readFile(target))
        .digest("hex");
    }),
  );
  return hashes.join("");
}

function worktreeGit(tree: string, args: string[]) {
  return run("git", args, {
    cwd: tree,
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
    maxBuffer: 32 * 1024 * 1024,
    timeout: 10000,
  });
}

function markForDiff(tree: string, pathspecArgs: string[]) {
  return worktreeGit(tree, [
    "--literal-pathspecs",
    "add",
    "--intent-to-add",
    ...pathspecArgs,
  ]);
}

export async function copyGuestImage(directory: string, image: GuestImage) {
  for (const name of imageFiles) {
    const source = await lstat(join(image.directory, name));
    if (!source.isFile() || source.size > 256 * 1024 ** 2)
      throw Error("Invalid guest image");
    await copyFile(join(image.directory, name), join(directory, name));
  }
  if ((await imageDigest(directory)) !== image.digest)
    throw Error("Workbench guest image digest mismatch");
}

async function prepare(directory: string, thread: Thread, image: GuestImage) {
  const pin = thread.baseRevision;
  if (!pin || !/^[0-9a-f]{40}$/.test(pin))
    throw Error("Missing guest base revision");
  await copyGuestImage(directory, image);
  const { stdout: ignored } = await worktreeGit(thread.worktreePath, [
    "ls-files",
    "--others",
    "--ignored",
    "--exclude-standard",
    "--directory",
    "-z",
  ]);
  if (ignored)
    throw Error(
      "Remove ignored files from the Workbench worktree before opening a guest.",
    );
  const { stdout: drafts } = await worktreeGit(thread.worktreePath, [
    "ls-files",
    "--others",
    "--exclude-standard",
    "-z",
  ]);
  if (drafts) {
    const paths = join(directory, "drafts");
    await writeFile(paths, drafts);
    await markForDiff(thread.worktreePath, [
      `--pathspec-from-file=${paths}`,
      "--pathspec-file-nul",
    ]);
  }
  const { stdout: index } = await worktreeGit(thread.worktreePath, [
    "ls-files",
    "--stage",
    "-z",
  ]);
  const submodules = new Set(
    index
      .split("\0")
      .filter((entry) => entry.startsWith("160000 "))
      .map((entry) =>
        join(thread.worktreePath, entry.slice(entry.indexOf("\t") + 1)),
      ),
  );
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
  await run("chmod", ["-R", "a+rX", "--", base], {
    env: cleanEnv,
    timeout: 60000,
  });
  await cp(thread.worktreePath, join(directory, "files"), {
    recursive: true,
    verbatimSymlinks: true,
    async filter(path) {
      if (submodules.has(path) && (await readdir(path)).length)
        throw Error(
          "Remove populated submodules before opening a Workbench guest.",
        );
      return basename(path) !== ".git";
    },
  });
  await makeGuestDisks(directory);
}

export async function prepareGuestFile(
  directory: string,
  leaseFd: number | undefined,
  tool: string,
  args: string[],
) {
  const child = spawn(tool, args, {
    cwd: directory,
    env: cleanEnv,
    timeout: 60000,
    killSignal: "SIGKILL",
    stdio: ["ignore", "ignore", "ignore", leaseFd ?? "ignore"],
  });
  const [code] = await once(child, "close");
  if (code !== 0) throw Error(`Guest preparation failed: ${tool}`);
}

export async function makeGuestDisks(
  directory: string,
  leaseFd?: number,
  prepared?: { code: string; context?: string },
) {
  const disks = new Map([
    ["base.raw", prepared?.code ?? "base"],
    ["workspace.raw", prepared?.code ?? "files"],
  ]);
  if (prepared?.context) disks.set("context.raw", prepared.context);
  for (const [file, source] of disks) {
    await prepareGuestFile(directory, leaseFd, "fallocate", ["-l", "1G", file]);
    await prepareGuestFile(directory, leaseFd, "mkfs.ext4", [
      "-q",
      "-m",
      "0",
      "-E",
      "nodiscard",
      "-d",
      source,
      file,
    ]);
    const disk = await lstat(join(directory, file));
    if (disk.blocks * 512 < 1024 ** 3)
      throw Error("Guest disk reservation failed");
    if (!prepared) await rm(join(directory, source), { recursive: true });
  }
}

async function acquireLock(path: string, seconds: number) {
  const file = await open(path, "r");
  try {
    const child = spawn("flock", ["-x", "-w", String(seconds), "3"], {
      env: cleanEnv,
      stdio: ["ignore", "ignore", "ignore", file.fd],
    });
    const [code] = await once(child, "close");
    if (code !== 0) throw Error("Workbench file lock unavailable");
    return file;
  } catch (error) {
    await file.close();
    throw error;
  }
}

export async function withWorkbenchFiles<T>(
  tree: string,
  work: () => Promise<T>,
): Promise<T> {
  if (process.env.CONCORD_WORKBENCH_GUEST_DIR === undefined) return work();
  const lock = await acquireLock(tree, 60);
  try {
    return await work();
  } finally {
    await lock.close();
  }
}

function editingEnvironment(
  remote: RemoteExecutionEnv,
  thread: Thread,
  stop: () => void,
  versions: Map<string, number>,
  mode: "direct" | "tools",
): ExecutionEnv {
  const tree = thread.worktreePath;
  const seen = new Map<string, number>();
  const key = (path: string) => relative(cwd, resolve(cwd, path));
  const version = (path: string) => versions.get(key(path)) ?? 0;
  async function readVersion(path: string) {
    await stageGuestAttachment(path);
    const current = version(path);
    const edit = editRead.getStore();
    const reads = edit ?? seen;
    const remember = () => reads.set(key(path), current);
    const pending = pendingReads.getStore();
    const observation = { remember, emptyFile: false };
    return (emptyFile = false) => {
      if (pending) {
        observation.emptyFile = emptyFile;
        pending.add(observation);
      } else if (edit || mode === "direct") remember();
    };
  }
  async function trackedRead<T>(
    path: string,
    open: () => Promise<Result<T, FileError>>,
    wrap?: (reader: T, remember: (emptyFile?: boolean) => void) => T,
  ) {
    const remember = await readVersion(path);
    const result = await open();
    if (!result.ok) return result;
    if (wrap) return ok<T, FileError>(wrap(result.value, remember));
    remember();
    return result;
  }
  const write: ExecutionEnv["writeFile"] = async (path, content, context) => {
    const rel = key(path);
    const expected = (editRead.getStore() ?? seen).get(rel);
    return withWorkbenchFiles(tree, async () => {
      const parts = rel.split("/");
      const refused = () =>
        err<void, FileError>(
          new FileError("permission_denied", "Unsafe Workbench write", path),
        );
      if (
        !rel ||
        !isRelativePathWithinRoot(rel) ||
        parts.includes(".git") ||
        findProtectedWorktreePrefix(cwd, resolve(cwd, path))
      )
        return refused();
      let target = tree;
      let info;
      for (const part of parts) {
        target = join(target, part);
        info = await lstatIfPresent(target);
        if (info?.isSymbolicLink()) return refused();
      }
      if (info && !info.isFile()) return refused();
      const ignored = await worktreeGit(tree, [
        "check-ignore",
        "-q",
        "--",
        rel,
      ]).then(
        () => true,
        (error: unknown) => {
          if (error instanceof Error && "code" in error && error.code === 1)
            return false;
          throw error;
        },
      );
      if (ignored)
        return err(
          new FileError("permission_denied", "Git ignores this file.", path),
        );
      if ((info && expected === undefined) || version(path) !== (expected ?? 0))
        return err(
          new FileError(
            "invalid",
            "Read the current file before writing.",
            path,
          ),
        );
      const temporary = join(thread.storagePath, `.concord-${randomUUID()}`);
      try {
        const result = await remote.writeFile(join(cwd, rel), content, context);
        if (!result.ok) {
          stop();
          return result;
        }
        await mkdir(dirname(target), { recursive: true });
        await writeFile(temporary, content, {
          flag: "wx",
          mode: info?.mode ?? 0o644,
        });
        await rename(temporary, target);
        if (!info)
          await markForDiff(tree, ["--", rel]).catch(async (error) => {
            await rm(target, { force: true });
            throw error;
          });
        const next = (expected ?? 0) + 1;
        versions.set(rel, next);
        if (!editRead.getStore() || seen.get(rel) === expected)
          seen.set(rel, next);
        return result;
      } catch {
        stop();
        await rm(temporary, { force: true });
        return err<void, FileError>(
          new FileError("unknown", "Workbench write failed", path),
        );
      }
    });
  };
  const stageGuestAttachment = async (path: string) => {
    const name = basename(path);
    if (path !== attachmentPath(name)) return;
    if (attachmentDataName(name.split(".")[0] ?? "") !== name)
      throw Error("Invalid attachment");
    const source = join(claimedDir(thread.storagePath), name);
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
    readTextFile: (path, context) =>
      trackedRead(path, () => remote.readTextFile(path, context)),
    readBinaryFile: (path, context) =>
      trackedRead(path, () => remote.readBinaryFile(path, context)),
    readTextLines: (path, options, context) =>
      options?.maxLines !== undefined && options.maxLines <= 0
        ? remote.readTextLines(path, options, context)
        : trackedRead(path, () => remote.readTextLines(path, options, context)),
    async openBinaryReader(path, options, context) {
      return trackedRead<BinaryReader>(
        path,
        () => remote.openBinaryReader(path, options, context),
        (reader, remember) => ({
          info: reader.info.bind(reader),
          scanLines: reader.scanLines.bind(reader),
          close: reader.close.bind(reader),
          async read(offset, length, ctx) {
            const bytes = await reader.read(offset, length, ctx);
            if (
              bytes.ok &&
              length > 0 &&
              (bytes.value.length > 0 || offset === 0)
            )
              remember(bytes.value.length === 0);
            return bytes;
          },
        }),
      );
    },
    async openTextLineReader(path, context) {
      return trackedRead<TextLineReader>(
        path,
        () => remote.openTextLineReader(path, context),
        (reader, remember) => ({
          close: reader.close.bind(reader),
          async readLine(ctx) {
            const line = await reader.readLine(ctx);
            if (line.ok) remember();
            return line;
          },
        }),
      );
    },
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

async function boot(thread: Thread, image: GuestImage, marker: string) {
  if (process.getuid?.() === 0)
    throw Error("Workbench guests require an unprivileged user");
  const lock = await acquireLock(marker, 1);
  const directory = await mkdtemp(join(thread.storagePath, "guest-")).catch(
    async (error) => {
      await lock.close();
      throw error;
    },
  );
  let closed = false;
  const connection = guestConnection(directory);
  function close() {
    if (closed) return;
    closed = true;
    connection.close();
    void lock.close();
  }
  try {
    await withWorkbenchFiles(thread.worktreePath, () =>
      prepare(directory, thread, image),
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
    const base = await remote.openDirReader("/base", BACKGROUND_CONTEXT);
    if (!base.ok) throw base.error;
    await base.value.close(BACKGROUND_CONTEXT);
    const versions = new Map<string, number>();
    return {
      editor: (mode: "direct" | "tools") =>
        editingEnvironment(remote, thread, close, versions, mode),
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
  if (
    image === undefined &&
    digest === undefined &&
    !(await lstatIfPresent(marker))
  )
    return;
  if (!image || !digest) throw Error("Verified Workbench guest image required");
  await writeFile(marker, "", { flag: "a", mode: 0o600 });
  const entry = guests.get(marker) ?? {
    tree: thread.worktreePath,
    pin: thread.baseRevision,
    users: 0,
    ready: boot(thread, { directory: image, digest }, marker),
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
    const editors = new Map<string, ExecutionEnv>();
    const env = guest.editor("direct");
    return {
      env,
      editorFor: (
        conversationId: ConversationId,
        actorId: string | undefined,
      ): ExecutionEnv => {
        if (!actorId)
          return {
            ...env,
            writeFile: async () =>
              err(
                new FileError(
                  "permission_denied",
                  "An edit needs one identified requester.",
                ),
              ),
          };
        const key = `${conversationId}:${actorId}`;
        const editor = editors.get(key) ?? guest.editor("tools");
        editors.set(key, editor);
        return editor;
      },
      closeEnvironment,
      checkGuest: guest.check,
      attachmentPath,
    };
  } catch (error) {
    closeEnvironment();
    throw error;
  }
}

export type GuestEditorFor = NonNullable<
  Awaited<ReturnType<typeof openEditingGuest>>
>["editorFor"];

export async function withEditingGuest<T>(
  thread: Thread,
  work: (guest: Awaited<ReturnType<typeof openEditingGuest>>) => Promise<T>,
) {
  const guest = await openEditingGuest(thread);
  try {
    return await work(guest);
  } finally {
    guest?.closeEnvironment();
  }
}
