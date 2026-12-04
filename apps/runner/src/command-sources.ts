import { spawn } from "node:child_process";
import { constants } from "node:fs";
import {
  mkdir,
  open,
  readdir,
  lstat,
  readlink,
  realpath,
  rename,
  symlink,
  unlink,
  rmdir,
  statfs,
  type FileHandle,
} from "node:fs/promises";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  commandPreparationLimits,
  commandSourceDescriptorSchema,
  commandSourcePreparationSchema,
  digestCommandSourceDescriptor,
  type CommandSourceDescriptor,
  type CommandSourcePreparation,
  type CommandExecutionRequest,
} from "@concord/contracts";
import { acquireCommandLock, withCommandLock } from "./command-source-lock.js";
import {
  CommandSourceDeadline,
  CommandSourceError,
} from "./command-source-deadline.js";
import {
  acquireMaintenanceOwnership,
  pilotMaintenanceOptions,
  withMaintenanceAdmission,
  type MaintenanceOwnership,
} from "@concord/commands/runtime-maintenance";
import { readCommandPoolInventory } from "./command-pool.js";
export { CommandSourceError } from "./command-source-deadline.js";

type Source = CommandSourceDescriptor["sources"][number];
export type PreparedCommandSources = {
  version: "command-source-manifest-v1";
  executionOperationId: string;
  descriptorDigest: string;
  sources: { kind: "context" | "code"; revision: string; path: string }[];
};
type Options = {
  trustedHttpOrigins?: string[];
  certificateAuthorityFile?: string;
  // This capability is only injected by local Git tests, never by a request.
  localRepository?: (source: Source) => string;
  limits?: Partial<Record<keyof typeof commandPreparationLimits, number>>;
};

async function regularFile(
  path: string,
  maxBytes: number,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const info = await file.stat();
    if (!info.isFile() || info.size > maxBytes)
      throw new CommandSourceError("source_unsafe");
    return await file.readFile({ signal });
  } finally {
    await file.close();
  }
}

async function walk(
  path: string,
  visit: (
    path: string,
    info: Awaited<ReturnType<typeof lstat>>,
  ) => Promise<void>,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  const info = await lstat(path);
  if (info.isDirectory())
    for (const name of await readdir(path))
      await walk(join(path, name), visit, signal);
  signal?.throwIfAborted();
  await visit(path, info);
}

async function removeTree(path: string, signal: AbortSignal) {
  let info;
  try {
    info = await lstat(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
  signal.throwIfAborted();
  if (!info.isDirectory()) {
    await unlink(path);
    return;
  }
  const directory = await open(
    path,
    constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW,
  );
  try {
    await directory.chmod(0o700);
  } finally {
    await directory.close();
  }
  for (const name of await readdir(path))
    await removeTree(join(path, name), signal);
  await rmdir(path);
}

export async function createCommandSources(
  inputRoot: string,
  options: Options = {},
) {
  if (!process.env.CONCORD_INSTALLATION_ID)
    return createOwnedCommandSources(inputRoot, options);
  const sourceId = process.env.CONCORD_SOURCE_STORE_ID;
  if (!sourceId || !/^[a-f0-9-]{36}$/.test(sourceId))
    throw Error("source_store_identity_missing");
  const sentinel = await open(
    join(inputRoot, "state", "identity"),
    constants.O_RDONLY | constants.O_NOFOLLOW,
  );
  try {
    const info = await sentinel.stat();
    if (
      !info.isFile() ||
      info.uid !== process.getuid!() ||
      info.nlink !== 1 ||
      info.mode & 0o077 ||
      (await sentinel.readFile("utf8")) !== sourceId
    )
      throw Error("source_store_identity_changed");
  } finally {
    await sentinel.close();
  }
  const databaseFile = await open(
    join(inputRoot, "state", "sources.sqlite"),
    constants.O_RDONLY | constants.O_NOFOLLOW,
  );
  try {
    const info = await databaseFile.stat();
    if (!info.isFile() || info.uid !== process.getuid!() || info.nlink !== 1)
      throw Error("source_store_identity_changed");
    const stored = new DatabaseSync(
      join(inputRoot, "state", "sources.sqlite"),
      { readOnly: true },
    );
    try {
      if (
        (
          stored
            .prepare("SELECT value FROM source_identity WHERE id=1")
            .get() as { value: string } | undefined
        )?.value !== sourceId
      )
        throw Error("source_store_identity_changed");
    } finally {
      stored.close();
    }
  } finally {
    await databaseFile.close();
  }
  const inventory = await readCommandPoolInventory(
    process.env.RUNNER_POOL_CONFIG!,
  );
  const maintenance = pilotMaintenanceOptions(inventory.poolId)!;
  const owner = await acquireMaintenanceOwnership(
    maintenance,
    process.env.CONCORD_PHYSICAL_ACCEPTANCE === "1" ? "physical" : "normal",
  );
  try {
    const sources = await createOwnedCommandSources(inputRoot, options, owner);
    return {
      ...sources,
      prepare: (...args: Parameters<typeof sources.prepare>) =>
        withMaintenanceAdmission(
          maintenance,
          args[0].executionOperationId,
          () => sources.prepare(...args),
        ),
      close: async () => {
        try {
          sources.close();
        } finally {
          await owner.close();
        }
      },
    };
  } catch (error) {
    await owner.close();
    throw error;
  }
}

async function createOwnedCommandSources(
  inputRoot: string,
  options: Options,
  maintenanceOwner?: MaintenanceOwnership,
) {
  const limits = { ...commandPreparationLimits, ...options.limits };
  await mkdir(inputRoot, { recursive: true, mode: 0o700 });
  const root = await realpath(inputRoot);
  for (const directory of [
    "mirrors",
    "staging",
    "bases",
    "empty-template",
    "state",
  ])
    await mkdir(join(root, directory), { recursive: true, mode: 0o700 });
  const state = new DatabaseSync(join(root, "state", "sources.sqlite"));
  state.exec(
    "PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=5000; CREATE TABLE IF NOT EXISTS targets (id TEXT PRIMARY KEY, digest TEXT NOT NULL, descriptor TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, deadline INTEGER NOT NULL, fenced INTEGER NOT NULL DEFAULT 0, manifest TEXT, cleanup TEXT NOT NULL DEFAULT 'pending'); CREATE TABLE IF NOT EXISTS reservations (slot INTEGER PRIMARY KEY, bytes INTEGER NOT NULL)",
  );
  state.exec(
    "CREATE TABLE IF NOT EXISTS deliveries (id TEXT PRIMARY KEY, execution_id TEXT NOT NULL, descriptor_digest TEXT NOT NULL)",
  );
  const lock = <T>(
    id: string,
    work: (file: FileHandle) => Promise<T>,
    deadline?: CommandSourceDeadline,
  ) => withCommandLock(root, `execution:${id}`, work, limits.lockMs, deadline);
  const environment = {
    PATH: "/usr/bin:/bin",
    HOME: join(root, "empty-template"),
    LANG: "C",
    LC_ALL: "C",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_ATTR_NOSYSTEM: "1",
    GIT_TERMINAL_PROMPT: "0",
    GIT_OPTIONAL_LOCKS: "0",
  };

  async function git(
    args: string[],
    settings: {
      cwd?: string;
      credential?: CommandSourcePreparation["credentials"][number]["credential"];
      url?: string;
      local?: boolean;
      signal?: AbortSignal;
      locks?: FileHandle[];
      consume?: (chunk: Buffer) => Promise<void>;
    } = {},
  ) {
    settings.signal?.throwIfAborted();
    const abort = AbortSignal.any([
      settings.signal ?? new AbortController().signal,
      AbortSignal.timeout(
        args.includes("fetch") ? limits.fetchMs : limits.gitMs,
      ),
    ]);
    const config: Record<string, string> = {
      "core.hooksPath": "/dev/null",
      "core.attributesFile": "/dev/null",
      "core.autocrlf": "false",
      "core.logAllRefUpdates": "false",
      "credential.helper": "",
      "http.followRedirects": "false",
      "http.sslVerify": "true",
      "protocol.allow": "never",
      [`protocol.${settings.local ? "file" : "https"}.allow`]: "always",
      ...(settings.local ? {} : { "protocol.http.allow": "always" }),
    };
    config["fetch.uriprotocols"] = "";
    config["transfer.bundleURI"] = "false";
    if (options.certificateAuthorityFile)
      config["http.sslCAInfo"] = options.certificateAuthorityFile;
    if (settings.credential && !settings.local) {
      const { username, token } = settings.credential;
      if (/[\r\n\0]/.test(token) || (username && /[\r\n\0:]/.test(username)))
        throw new CommandSourceError("source_credentials_rejected", true);
      config[`http.${settings.url}.extraHeader`] =
        `Authorization: ${username ? `Basic ${Buffer.from(`${username}:${token}`).toString("base64")}` : `Bearer ${token}`}`;
    }
    const env: Record<string, string> = {
      ...environment,
      GIT_CONFIG_COUNT: String(Object.keys(config).length),
      GIT_ALLOW_PROTOCOL: settings.local ? "file" : "https:http",
    };
    Object.entries(config).forEach(([key, value], index) => {
      env[`GIT_CONFIG_KEY_${index}`] = key;
      env[`GIT_CONFIG_VALUE_${index}`] = value;
    });
    const child = spawn("git", args, {
      cwd: settings.cwd,
      env,
      detached: true,
      stdio: [
        "ignore",
        "pipe",
        "pipe",
        ...(settings.locks ?? []).map((file) => file.fd),
        ...(maintenanceOwner ? [maintenanceOwner.fd] : []),
      ],
    });
    let killTimer: ReturnType<typeof setTimeout> | undefined;
    let stopping = false;
    const stop = () => {
      if (stopping || child.exitCode !== null || child.signalCode !== null)
        return;
      stopping = true;
      try {
        process.kill(-child.pid!, "SIGTERM");
      } catch {}
      killTimer = setTimeout(() => {
        try {
          process.kill(-child.pid!, "SIGKILL");
        } catch {}
      }, 2000);
    };
    abort.addEventListener("abort", stop, { once: true });
    let stderr = Buffer.alloc(0),
      bytes = 0;
    const output: Buffer[] = [];
    const exit = new Promise<number | null>((resolve, reject) => {
      child.once("error", () =>
        reject(new CommandSourceError("source_transport_unavailable", true)),
      );
      child.once("close", resolve);
    });
    void exit.catch(() => {});
    child.stderr!.on("data", (chunk: Buffer) => {
      if (stderr.length < limits.diagnosticBytes)
        stderr = Buffer.concat([
          stderr,
          chunk.subarray(0, limits.diagnosticBytes - stderr.length),
        ]);
    });
    try {
      if (abort.aborted) stop();
      for await (const chunk of child.stdout!) {
        if (settings.consume) await settings.consume(chunk as Buffer);
        else {
          bytes += (chunk as Buffer).length;
          if (bytes > limits.diagnosticBytes)
            throw new CommandSourceError("source_capacity_exhausted");
          output.push(chunk as Buffer);
        }
      }
      const code = await exit;
      if (abort.aborted)
        throw abort.reason instanceof CommandSourceError
          ? abort.reason
          : new CommandSourceError("source_deadline_exceeded", true);
      if (code !== 0) {
        const auth =
          /Authentication failed|could not read Username|returned error: 40[13]/i.test(
            stderr.toString("utf8"),
          );
        if (
          /unknown (?:option.*object-format|hash algorithm)|unsupported.*sha256/i.test(
            stderr.toString("utf8"),
          )
        )
          throw new CommandSourceError("source_object_format_unsupported");
        if (
          /not our ref|couldn't find remote ref|unadvertised object|not a valid object|invalid object name/i.test(
            stderr.toString("utf8"),
          )
        )
          throw new CommandSourceError("source_revision_unavailable");
        throw new CommandSourceError(
          auth ? "source_credentials_rejected" : "source_transport_unavailable",
          true,
        );
      }
      return Buffer.concat(output);
    } catch (error) {
      stop();
      await exit.catch(() => {});
      throw error;
    } finally {
      abort.removeEventListener("abort", stop);
      if (killTimer) clearTimeout(killTimer);
      stderr.fill(0);
    }
  }

  async function tree(
    repository: string,
    revision: string,
    signal: AbortSignal,
    visit: (entry: {
      mode: string;
      oid: string;
      path: string;
    }) => Promise<void>,
    locks: FileHandle[] = [],
  ) {
    let pending = Buffer.alloc(0);
    await git(["ls-tree", "-r", "-z", revision], {
      cwd: repository,
      signal,
      locks,
      consume: async (chunk) => {
        pending = Buffer.concat([pending, chunk]);
        let end;
        while ((end = pending.indexOf(0)) !== -1) {
          const record = pending.subarray(0, end);
          pending = pending.subarray(end + 1);
          const text = new TextDecoder("utf-8", { fatal: true }).decode(record);
          const match =
            /^(100644|100755|120000|160000) (?:blob|commit) ([a-f0-9]{40}|[a-f0-9]{64})\t([\s\S]+)$/.exec(
              text,
            );
          if (
            !match ||
            match[3]!
              .split("/")
              .some(
                (part) =>
                  !part ||
                  part === "." ||
                  part === ".." ||
                  part.toLowerCase() === ".git",
              ) ||
            match[3]!.includes("\\")
          )
            throw new CommandSourceError("source_unsafe");
          await visit({ mode: match[1]!, oid: match[2]!, path: match[3]! });
        }
        if (pending.length > limits.diagnosticBytes)
          throw new CommandSourceError("source_unsafe");
      },
    });
    if (pending.length) throw new CommandSourceError("source_unsafe");
  }

  async function validate(base: string, revision: string, signal: AbortSignal) {
    if (
      !(await lstat(base)).isDirectory() ||
      !(await lstat(join(base, ".git"))).isDirectory()
    )
      throw new CommandSourceError("source_unsafe");
    await walk(
      join(base, ".git"),
      async (_path, info) => {
        if (!info.isFile() && !info.isDirectory())
          throw new CommandSourceError("source_unsafe");
      },
      signal,
    );
    const metadata = await regularFile(
      join(base, ".git", "config"),
      limits.diagnosticBytes,
      signal,
    );
    if (
      metadata
        .toString()
        .split("\n")
        .some(
          (line) =>
            line &&
            !/^(?:\[(?:core|extensions)\]|\s+(?:repositoryformatversion = [01]|filemode = true|bare = false|logallrefupdates = true|objectformat = sha256))$/.test(
              line,
            ),
        )
    )
      throw new CommandSourceError("source_unsafe");
    for (const path of [
      "FETCH_HEAD",
      "objects/info/alternates",
      "commondir",
      "gitdir",
      "shallow",
    ]) {
      try {
        await lstat(join(base, ".git", path));
        throw new CommandSourceError("source_unsafe");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
    }
    if (
      (await git(["rev-parse", "HEAD"], { cwd: base, signal }))
        .toString()
        .trim() !== revision
    )
      throw new CommandSourceError("source_unsafe");
    await git(
      [
        "diff-index",
        "--cached",
        "--quiet",
        "--no-ext-diff",
        "--no-textconv",
        revision,
        "--",
      ],
      { cwd: base, signal },
    );
    await git(["fsck", "--full", "--no-reflogs"], { cwd: base, signal });
    if (
      (await git(["ls-files", "--others", "-z"], { cwd: base, signal })).length
    )
      throw new CommandSourceError("source_unsafe");
    await tree(base, revision, signal, async (entry) => {
      const path = join(base, entry.path);
      let parent = base;
      for (const segment of entry.path.split("/").slice(0, -1)) {
        parent = join(parent, segment);
        if (!(await lstat(parent)).isDirectory())
          throw new CommandSourceError("source_unsafe");
      }
      const info = await lstat(path);
      if (entry.mode === "160000") {
        if (!info.isDirectory() || (await readdir(path)).length)
          throw new CommandSourceError("source_unsafe");
        return;
      }
      const hash = createHash(revision.length === 64 ? "sha256" : "sha1");
      hash.update(
        `blob ${info.isSymbolicLink() ? (await readlink(path, { encoding: "buffer" })).length : info.size}\0`,
      );
      if (entry.mode === "120000") {
        if (!info.isSymbolicLink())
          throw new CommandSourceError("source_unsafe");
        hash.update(await readlink(path, { encoding: "buffer" }));
      } else {
        if (
          !info.isFile() ||
          Boolean(info.mode & 0o111) !== (entry.mode === "100755")
        )
          throw new CommandSourceError("source_unsafe");
        const file = await open(
          path,
          constants.O_RDONLY | constants.O_NOFOLLOW,
        );
        try {
          for await (const chunk of file.createReadStream({
            autoClose: false,
          })) {
            signal.throwIfAborted();
            hash.update(chunk);
          }
        } finally {
          await file.close();
        }
      }
      if (hash.digest("hex") !== entry.oid)
        throw new CommandSourceError("source_unsafe");
    });
  }

  async function recover(
    descriptor: CommandSourceDescriptor,
    locked = false,
    deadline = new CommandSourceDeadline(limits.passMs),
  ): Promise<PreparedCommandSources | null> {
    deadline.remaining();
    descriptor = commandSourceDescriptorSchema.parse(descriptor);
    const inspect = async () => {
      const record = state
        .prepare("SELECT digest, fenced FROM targets WHERE id = ?")
        .get(descriptor.executionOperationId) as
        { digest: string; fenced: number } | undefined;
      if (!record || record.fenced) return null;
      if (record.digest !== (await digestCommandSourceDescriptor(descriptor)))
        throw new CommandSourceError("source_provenance_invalid");
      const target = join(root, "bases", descriptor.executionOperationId);
      let raw;
      try {
        raw = await regularFile(
          join(target, "manifest.json"),
          limits.requestBytes,
          deadline.signal,
        );
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
        throw error;
      }
      deadline.remaining();
      const manifest = JSON.parse(raw.toString()) as PreparedCommandSources;
      const expected: PreparedCommandSources = {
        version: "command-source-manifest-v1",
        executionOperationId: descriptor.executionOperationId,
        descriptorDigest: record.digest,
        sources: descriptor.sources
          .filter((source) => source.availability === "available")
          .map((source) => ({
            kind: source.kind,
            revision: source.revision!,
            path: join(target, source.kind),
          })),
      };
      if (JSON.stringify(manifest) !== JSON.stringify(expected))
        throw new CommandSourceError("source_unsafe");
      const signal = deadline.signal;
      for (const source of manifest.sources)
        await validate(source.path, source.revision, signal);
      deadline.remaining();
      state
        .prepare("UPDATE targets SET manifest = ? WHERE id = ? AND fenced = 0")
        .run(JSON.stringify(manifest), descriptor.executionOperationId);
      deadline.remaining();
      return manifest;
    };
    return locked
      ? inspect()
      : lock(descriptor.executionOperationId, inspect, deadline);
  }

  async function usage(path: string, signal?: AbortSignal) {
    let bytes = 0;
    try {
      await walk(
        path,
        async (_path, info) => {
          bytes += Number(info.blocks) * 512;
        },
        signal,
      );
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    return bytes;
  }

  async function prepare(
    input: CommandSourcePreparation,
    verifyPublication: (signal: AbortSignal) => Promise<void> = async () => {},
    deadline = new CommandSourceDeadline(limits.passMs),
  ): Promise<PreparedCommandSources> {
    const request = commandSourcePreparationSchema.parse(input),
      descriptor = request.descriptor,
      id = request.executionOperationId;
    const controller = new AbortController(),
      signal = AbortSignal.any([controller.signal, deadline.signal]);
    let slot = -1,
      slotLock: FileHandle | undefined;
    let workspaceLock: FileHandle | undefined,
      preparationLock: FileHandle | undefined;
    const staging = join(root, "staging", id);
    try {
      deadline.remaining();
      if (
        (await digestCommandSourceDescriptor(descriptor)) !==
        request.descriptorDigest
      )
        throw new CommandSourceError("source_provenance_invalid");
      if (descriptor.sources[1]!.availability !== "available")
        throw new CommandSourceError("source_unavailable");
      const existing = await recover(descriptor, false, deadline);
      if (existing) return existing;
      for (let index = 0; index < 2; index++) {
        try {
          slotLock = await acquireCommandLock(
            root,
            `slot:${index}`,
            0,
            deadline,
          );
          slot = index;
          break;
        } catch {
          deadline.remaining();
        }
      }
      if (!slotLock)
        throw new CommandSourceError("source_capacity_exhausted", true);
      workspaceLock = await acquireCommandLock(
        root,
        `workspace:${descriptor.workspaceId}`,
        limits.lockMs,
        deadline,
      );
      preparationLock = await acquireCommandLock(
        root,
        `preparation:${id}`,
        limits.lockMs,
        deadline,
      );
      const cached = await recover(descriptor, false, deadline);
      if (cached) return cached;
      await lock(
        id,
        async () => {
          state
            .prepare(
              "INSERT OR IGNORE INTO targets(id, digest, descriptor, deadline) VALUES (?, ?, ?, ?)",
            )
            .run(
              id,
              request.descriptorDigest,
              JSON.stringify(descriptor),
              Date.now() + limits.deadlineMs,
            );
          const record = state
            .prepare("SELECT * FROM targets WHERE id = ?")
            .get(id) as {
            digest: string;
            fenced: number;
            attempts: number;
            deadline: number;
          };
          if (record.fenced || record.digest !== request.descriptorDigest)
            throw new CommandSourceError("source_verification_denied");
          if (record.deadline <= Date.now())
            throw new CommandSourceError("source_deadline_exceeded");
          if (record.attempts >= limits.attempts)
            throw new CommandSourceError("source_attempts_exhausted");
          // With the writer locks held, an unfinished prior delivery is a crashed
          // pass, not permission to fetch again under its old reservation.
          if (
            state
              .prepare("SELECT id FROM deliveries WHERE id = ?")
              .get(request.requestOperationId)
          )
            throw new CommandSourceError("source_transport_unavailable", true);
          state
            .prepare(
              "INSERT INTO deliveries(id, execution_id, descriptor_digest) VALUES (?, ?, ?)",
            )
            .run(request.requestOperationId, id, request.descriptorDigest);
          state
            .prepare("UPDATE targets SET attempts = attempts + 1 WHERE id = ?")
            .run(id);
        },
        deadline,
      );
      const reservation =
        limits.targetBytes +
        descriptor.sources.filter(
          (source) => source.availability === "available",
        ).length *
          limits.mirrorBytes;
      await withCommandLock(
        root,
        "capacity",
        async () => {
          state.prepare("DELETE FROM reservations WHERE slot = ?").run(slot);
          for (const abandoned of state
            .prepare("SELECT slot FROM reservations")
            .all() as { slot: number }[]) {
            let owner: FileHandle;
            try {
              owner = await acquireCommandLock(
                root,
                `slot:${abandoned.slot}`,
                0,
                deadline,
              );
            } catch {
              deadline.remaining();
              continue;
            }
            try {
              state
                .prepare("DELETE FROM reservations WHERE slot = ?")
                .run(abandoned.slot);
            } finally {
              await owner.close();
            }
          }
          const reserved = (
            state
              .prepare(
                "SELECT coalesce(sum(bytes), 0) AS bytes FROM reservations",
              )
              .get() as { bytes: number }
          ).bytes;
          const used = await usage(root, signal);
          if (
            (await lstat(join(root, "staging"))).dev !==
            (await lstat(join(root, "bases"))).dev
          )
            throw new CommandSourceError("source_unsafe");
          if (used + reserved + reservation > limits.totalBytes)
            throw new CommandSourceError("source_capacity_exhausted", true);
          for (const path of [
            root,
            join(root, "mirrors"),
            join(root, "staging"),
            join(root, "bases"),
          ]) {
            const disk = await statfs(path),
              free = disk.bavail * disk.bsize;
            if (
              !Number.isSafeInteger(free) ||
              free < limits.freeBytes + reserved + reservation
            )
              throw new CommandSourceError("source_capacity_exhausted", true);
          }
          state
            .prepare("INSERT INTO reservations(slot, bytes) VALUES (?, ?)")
            .run(slot, reservation);
        },
        limits.lockMs,
        deadline,
      );
      await removeTree(staging, signal);
      await mkdir(staging, { mode: 0o700 });
      const locks = [slotLock, workspaceLock, preparationLock];
      let checking = false;
      const capacityCheck = async () => {
        for (const path of [
          root,
          join(root, "mirrors"),
          join(root, "staging"),
          join(root, "bases"),
        ]) {
          const disk = await statfs(path),
            free = disk.bavail * disk.bsize;
          if (!Number.isSafeInteger(free) || free < limits.freeBytes)
            throw new CommandSourceError("source_capacity_exhausted");
        }
        if (
          (await usage(root, signal)) > limits.totalBytes ||
          (await usage(staging, signal)) > limits.targetBytes
        )
          throw new CommandSourceError("source_capacity_exhausted");
      };
      const timer = setInterval(() => {
        if (checking || signal.aborted) return;
        checking = true;
        void capacityCheck()
          .catch(() =>
            controller.abort(
              new CommandSourceError("source_capacity_exhausted"),
            ),
          )
          .finally(() => {
            checking = false;
          });
      }, 250);
      try {
        for (const source of descriptor.sources) {
          if (source.availability !== "available") continue;
          await capacityCheck();
          deadline.remaining();
          signal.throwIfAborted();
          const url = new URL(source.url!);
          if (
            url.protocol === "http:" &&
            !options.trustedHttpOrigins?.includes(url.origin)
          )
            throw new CommandSourceError("source_unsafe");
          const local = options.localRepository?.(source);
          const mirror = join(
            root,
            "mirrors",
            createHash("sha256")
              .update(
                JSON.stringify([
                  descriptor.workspaceId,
                  source.connectionId,
                  source.sourceGeneration,
                  source.url,
                ]),
              )
              .digest("hex"),
          );
          const base = join(staging, source.kind);
          await withCommandLock(
            root,
            `mirror:${mirror}`,
            async (mirrorLock) => {
              try {
                await lstat(mirror);
              } catch (error) {
                if ((error as NodeJS.ErrnoException).code !== "ENOENT")
                  throw error;
                await git(
                  [
                    "init",
                    "--bare",
                    `--object-format=${source.revision!.length === 64 ? "sha256" : "sha1"}`,
                    `--template=${join(root, "empty-template")}`,
                    mirror,
                  ],
                  { signal, locks: [...locks, mirrorLock] },
                );
              }
              if ((await usage(mirror, signal)) > limits.mirrorBytes)
                throw new CommandSourceError("source_capacity_exhausted");
              const monitor = setInterval(() => {
                void usage(mirror, signal)
                  .then((bytes) => {
                    if (bytes > limits.mirrorBytes)
                      controller.abort(
                        new CommandSourceError("source_capacity_exhausted"),
                      );
                  })
                  .catch(() => {});
              }, 250);
              try {
                const credential = request.credentials.find(
                  (entry) =>
                    entry.kind === source.kind &&
                    entry.connectionId === source.connectionId,
                )?.credential;
                try {
                  await git(
                    [
                      "--git-dir",
                      mirror,
                      "fetch",
                      "--no-tags",
                      "--no-recurse-submodules",
                      local ?? source.url!,
                      source.revision!,
                    ],
                    {
                      credential,
                      url: source.url,
                      local: Boolean(local),
                      signal,
                      locks: [...locks, mirrorLock],
                    },
                  );
                } catch (error) {
                  if (
                    !(error instanceof CommandSourceError) ||
                    error.reason !== "source_revision_unavailable"
                  )
                    throw error;
                  await git(
                    [
                      "--git-dir",
                      mirror,
                      "fetch",
                      "--no-tags",
                      "--no-recurse-submodules",
                      local ?? source.url!,
                      "+refs/heads/*:refs/remotes/source/*",
                    ],
                    {
                      credential,
                      url: source.url,
                      local: Boolean(local),
                      signal,
                      locks: [...locks, mirrorLock],
                    },
                  );
                }
                await git(
                  [
                    "--git-dir",
                    mirror,
                    "cat-file",
                    "-e",
                    `${source.revision}^{commit}`,
                  ],
                  { signal, locks: [...locks, mirrorLock] },
                );
                await git(
                  [
                    "init",
                    `--object-format=${source.revision!.length === 64 ? "sha256" : "sha1"}`,
                    `--template=${join(root, "empty-template")}`,
                    base,
                  ],
                  { signal, locks },
                );
                await git(
                  [
                    "fetch",
                    "--no-tags",
                    "--no-recurse-submodules",
                    mirror,
                    source.revision!,
                  ],
                  {
                    cwd: base,
                    local: true,
                    signal,
                    locks: [...locks, mirrorLock],
                  },
                );
              } finally {
                clearInterval(monitor);
              }
            },
            limits.lockMs,
            deadline,
          );
          await unlink(join(base, ".git", "FETCH_HEAD"));
          await git(["update-ref", "--no-deref", "HEAD", source.revision!], {
            cwd: base,
            signal,
            locks,
          });
          await git(["read-tree", source.revision!], {
            cwd: base,
            signal,
            locks,
          });
          let trackedBytes = 0;
          await tree(
            base,
            source.revision!,
            signal,
            async (entry) => {
              const path = join(base, entry.path);
              let parent = base;
              for (const segment of entry.path.split("/").slice(0, -1)) {
                parent = join(parent, segment);
                try {
                  await mkdir(parent, { mode: 0o700 });
                } catch (error) {
                  if ((error as NodeJS.ErrnoException).code !== "EEXIST")
                    throw error;
                }
                if (!(await lstat(parent)).isDirectory())
                  throw new CommandSourceError("source_unsafe");
              }
              if (entry.mode === "160000") {
                await mkdir(path, { mode: 0o700 });
                return;
              }
              const size = Number(
                (
                  await git(["cat-file", "-s", entry.oid], {
                    cwd: base,
                    signal,
                    locks,
                  })
                )
                  .toString()
                  .trim(),
              );
              trackedBytes += size;
              if (
                !Number.isSafeInteger(size) ||
                trackedBytes > limits.targetBytes
              )
                throw new CommandSourceError("source_capacity_exhausted");
              if (entry.mode === "120000") {
                const target = await git(["cat-file", "blob", entry.oid], {
                  cwd: base,
                  signal,
                  locks,
                });
                await symlink(target, path);
              } else {
                const file = await open(
                  path,
                  constants.O_WRONLY |
                    constants.O_CREAT |
                    constants.O_EXCL |
                    constants.O_NOFOLLOW,
                  entry.mode === "100755" ? 0o755 : 0o644,
                );
                try {
                  await git(["cat-file", "blob", entry.oid], {
                    cwd: base,
                    signal,
                    locks,
                    consume: async (chunk) => {
                      await file.writeFile(chunk);
                    },
                  });
                  await file.sync();
                } finally {
                  await file.close();
                }
              }
            },
            locks,
          );
          await validate(base, source.revision!, signal);
          await walk(
            base,
            async (path, info) => {
              if (info.isSymbolicLink()) return;
              const file = await open(
                path,
                constants.O_RDONLY | constants.O_NOFOLLOW,
              );
              try {
                await file.chmod(
                  info.isDirectory() || Number(info.mode) & 0o111
                    ? 0o555
                    : 0o444,
                );
                await file.sync();
              } finally {
                await file.close();
              }
            },
            signal,
          );
        }
        const manifest: PreparedCommandSources = {
          version: "command-source-manifest-v1",
          executionOperationId: id,
          descriptorDigest: request.descriptorDigest,
          sources: descriptor.sources
            .filter((source) => source.availability === "available")
            .map((source) => ({
              kind: source.kind,
              revision: source.revision!,
              path: join(root, "bases", id, source.kind),
            })),
        };
        const file = await open(join(staging, "manifest.json"), "wx", 0o600);
        try {
          await file.writeFile(JSON.stringify(manifest));
          await file.sync();
        } finally {
          await file.close();
        }
        await lock(
          id,
          async () => {
            signal.throwIfAborted();
            await deadline.verify(verifyPublication, limits.verificationMs);
            signal.throwIfAborted();
            const record = state
              .prepare("SELECT fenced FROM targets WHERE id = ?")
              .get(id) as { fenced: number };
            if (record.fenced)
              throw new CommandSourceError("source_verification_denied");
            const directory = await open(
              staging,
              constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW,
            );
            try {
              await directory.sync();
            } finally {
              await directory.close();
            }
            deadline.remaining();
            signal.throwIfAborted();
            await rename(staging, join(root, "bases", id));
            const parent = await open(join(root, "bases"), "r");
            try {
              await parent.sync();
            } finally {
              await parent.close();
            }
            deadline.remaining();
            state
              .prepare(
                "UPDATE targets SET manifest = ? WHERE id = ? AND fenced = 0",
              )
              .run(JSON.stringify(manifest), id);
          },
          deadline,
        );
        deadline.remaining();
        return manifest;
      } finally {
        clearInterval(timer);
      }
    } catch (error) {
      if (preparationLock && !deadline.expired) {
        try {
          await removeTree(
            staging,
            AbortSignal.any([
              deadline.signal,
              AbortSignal.timeout(
                Math.ceil(deadline.remaining(limits.cleanupMs)),
              ),
            ]),
          );
        } catch {
          state
            .prepare("UPDATE targets SET cleanup = 'failed' WHERE id = ?")
            .run(id);
        }
      }
      if (deadline.expired)
        throw new CommandSourceError("source_deadline_exceeded", true);
      if (error instanceof CommandSourceError) throw error;
      if (error instanceof Error && error.message === "source_lock_unavailable")
        throw new CommandSourceError("source_capacity_exhausted", true);
      throw new CommandSourceError(
        signal.aborted ? "source_deadline_exceeded" : "source_unsafe",
        signal.aborted,
      );
    } finally {
      state.prepare("DELETE FROM reservations WHERE slot = ?").run(slot);
      await preparationLock?.close();
      await workspaceLock?.close();
      await slotLock?.close();
    }
  }

  return {
    prepare,
    recover,
    lock,
    recoverExecution: async (
      request: CommandExecutionRequest,
      locked = false,
    ) => {
      const record = state
        .prepare("SELECT descriptor FROM targets WHERE id = ? AND fenced = 0")
        .get(request.executionOperationId) as
        { descriptor: string } | undefined;
      if (!record) return null;
      const descriptor = commandSourceDescriptorSchema.parse(
        JSON.parse(record.descriptor),
      );
      if (
        descriptor.executionId !== request.executionId ||
        descriptor.workspaceId !== request.command.workspaceId ||
        descriptor.analysisSessionId !== request.command.analysisSessionId ||
        descriptor.attemptId !== request.command.attemptId ||
        descriptor.commandRequestId !== request.command.commandRequestId ||
        descriptor.sources.some(
          ({ url: _url, ...pin }) =>
            JSON.stringify(pin) !==
            JSON.stringify(
              request.command.sources.find(
                (source) => source.kind === pin.kind,
              ),
            ),
        )
      )
        throw new CommandSourceError("source_provenance_invalid");
      return recover(descriptor, locked);
    },
    fence: (id: string) =>
      lock(id, async () => {
        // A fence may precede the first preparation delivery.
        state
          .prepare(
            "INSERT INTO targets(id, digest, descriptor, deadline, fenced) VALUES (?, '', '{}', 0, 1) ON CONFLICT(id) DO UPDATE SET fenced = 1",
          )
          .run(id);
      }),
    cleanup: async (
      id: string,
      released: boolean,
    ): Promise<"pending" | "completed" | "failed"> => {
      if (!released) return "pending";
      const signal = AbortSignal.timeout(limits.cleanupMs);
      return withCommandLock(
        root,
        `preparation:${id}`,
        () =>
          lock(id, async () => {
            const record = state
              .prepare("SELECT fenced FROM targets WHERE id = ?")
              .get(id) as { fenced: number } | undefined;
            if (!record?.fenced) return "pending";
            try {
              for (const directory of ["staging", "bases"]) {
                await removeTree(join(root, directory, id), signal);
                const parent = await open(
                  join(root, directory),
                  constants.O_RDONLY |
                    constants.O_DIRECTORY |
                    constants.O_NOFOLLOW,
                );
                try {
                  await parent.sync();
                } finally {
                  await parent.close();
                }
              }
              signal.throwIfAborted();
              state
                .prepare(
                  "UPDATE targets SET manifest = NULL, cleanup = 'completed' WHERE id = ?",
                )
                .run(id);
              return "completed";
            } catch {
              state
                .prepare("UPDATE targets SET cleanup = 'failed' WHERE id = ?")
                .run(id);
              return "failed";
            }
          }),
        limits.lockMs,
      ).catch(() => "failed" as const);
    },
    close: () => state.close(),
  };
}
export type CommandSources = Awaited<ReturnType<typeof createCommandSources>>;
