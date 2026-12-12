import { access, constants, lstat, mkdir, rm, statfs } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { imageDigest, openCommandGuest } from "@concord/agents/command-guest";
import { commandResultSchema } from "@concord/contracts";
import {
  createCommandAdmission,
  type ExecutionIdentity,
  readJournalIdentity,
  verifyCommandStore,
} from "./command-admission.js";
import { createDestinationReader } from "./command-destination.js";
import { createSecretDelivery } from "./command-secret.js";
import { acquireCommandLock, withCommandLock } from "./command-source-lock.js";
import type { CommandRuntime } from "./commands.js";
import {
  collectGuestCommand,
  commandGuestConfiguration,
} from "./workbench-runtime.js";

export const unavailableCommandRuntime: CommandRuntime = {
  available: async () => false,
  reconcile: async () => ({ state: "unknown" }),
  recover: async () => null,
  fenceStart: async () => ({ state: "unknown" }),
  cancel: async () => ({ state: "unknown" }),
  execute: async () => {
    throw Error("command_runtime_unavailable");
  },
};

export async function createHostCommandRuntime({
  root,
  secretRoot,
  consumePrivate,
}: {
  root: string;
  secretRoot?: string;
  consumePrivate?: Parameters<typeof createSecretDelivery>[2];
}) {
  const config = commandGuestConfiguration();
  if (!config) {
    if (
      process.env.CONCORD_WORKBENCH_GUEST_DIR ||
      process.env.CONCORD_WORKBENCH_GUEST_SHA256
    )
      throw Error("command_runtime_configuration_invalid");
    return;
  }
  const { image, store, artifactRoot } = config;
  const id = await readJournalIdentity(root);
  await verifyCommandStore(root, id);
  const admission = createCommandAdmission(root);
  const journal = new DatabaseSync(
    join(root, "command-runtime", "runtime.sqlite"),
  );
  const slot = join(root, "command-state", "execution-slot");
  const cleanup = () => rm(slot, { recursive: true, force: true });
  const running = new Map<string, AbortController>();
  const history = (operation: string) =>
    journal
      .prepare("SELECT started,result FROM guest_runs WHERE id=?")
      .get(operation);
  const owner = await acquireCommandLock(root, "guest-runtime", 100).catch(
    (error) => {
      journal.close();
      throw error;
    },
  );
  try {
    journal.exec("PRAGMA synchronous=FULL; PRAGMA busy_timeout=5000");
    const grants = {
      deliver: createSecretDelivery(journal, secretRoot, consumePrivate),
      read: createDestinationReader(journal),
    };
    await withCommandLock(root, "execution-slot", cleanup);
    let verifiedImage: string | undefined;
    async function imageReady() {
      const versions = [];
      for (const name of ["kernel", "boot.cpio"]) {
        const path = join(image.directory, name);
        const info = await lstat(path, { bigint: true });
        if (!info.isFile() || !info.size || info.size > 268435456n)
          return false;
        await access(path, constants.R_OK);
        versions.push(`${info.dev}:${info.ino}:${info.ctimeNs}`);
      }
      const version = versions.join("/");
      if (version !== verifiedImage) {
        if ((await imageDigest(image.directory)) !== image.digest) return false;
        verifiedImage = version;
      }
      return true;
    }
    async function available() {
      try {
        if (
          process.platform !== "linux" ||
          process.arch !== "x64" ||
          !process.getuid?.()
        )
          return false;
        await verifyCommandStore(root, id);
        await access(
          artifactRoot,
          constants.R_OK | constants.W_OK | constants.X_OK,
        );
        await access("/dev/kvm", constants.R_OK | constants.W_OK);
        for (const tool of [
          "qemu-system-x86_64",
          "setpriv",
          "prlimit",
          "flock",
          "tar",
          "git",
          "fallocate",
          "chmod",
        ])
          await access(join("/usr/bin", tool), constants.X_OK);
        await access("/usr/sbin/mkfs.ext4", constants.X_OK).catch(() =>
          access("/usr/bin/mkfs.ext4", constants.X_OK),
        );
        const storage = await statfs(root);
        return (
          storage.bavail * storage.bsize >= 4 * 1024 ** 3 &&
          (await imageReady())
        );
      } catch {
        return false;
      }
    }
    async function fence(body: ExecutionIdentity) {
      await admission.assert(body);
      journal
        .prepare("INSERT OR IGNORE INTO guest_runs(id,started) VALUES(?,0)")
        .run(body.executionOperationId);
      return {
        state: history(body.executionOperationId)?.started
          ? "started"
          : "not_started",
      } as const;
    }
    const runtime: CommandRuntime = {
      available,
      async reconcile(body) {
        await admission.assert(body);
        const row = history(body.executionOperationId);
        return {
          state: !row ? "safe_to_create" : row.started ? "existing" : "unknown",
        };
      },
      async recover(body) {
        await admission.assert(body);
        const result = history(body.executionOperationId)?.result;
        if (typeof result !== "string") return null;
        await withCommandLock(root, "execution-slot", cleanup);
        return commandResultSchema.parse(JSON.parse(result));
      },
      fenceStart: fence,
      async cancel(body) {
        const status = await fence(body);
        running.get(body.executionOperationId)?.abort();
        return status;
      },
      async execute(body, verification, prepared, launch) {
        const operation = body.executionOperationId;
        const code = prepared.sources.find((source) => source.kind === "code");
        const context = prepared.sources.find(
          (source) => source.kind === "context",
        );
        if (!code || prepared.executionOperationId !== operation)
          throw Error("command_sources_missing");
        return withCommandLock(root, "execution-slot", async (lock) => {
          await admission.assert(body);
          if (history(operation)) throw Error("command_already_dispatched");
          await cleanup();
          await mkdir(slot, { mode: 0o700 });
          const controller = new AbortController();
          running.set(operation, controller);
          try {
            const guest = await openCommandGuest(
              slot,
              image,
              {
                code: code.path,
                ...(context ? { context: context.path } : {}),
              },
              controller.signal,
              lock.fd,
            );
            try {
              const { receipt } = await launch(async () => {
                await admission.assert(body);
                controller.signal.throwIfAborted();
                journal
                  .prepare("INSERT INTO guest_runs(id,started) VALUES(?,1)")
                  .run(operation);
                return {
                  receipt: collectGuestCommand(
                    guest,
                    image.digest,
                    body,
                    verification,
                    controller,
                    store,
                    grants,
                  ),
                };
              });
              const result = await receipt;
              journal
                .prepare("UPDATE guest_runs SET result=? WHERE id=?")
                .run(JSON.stringify(result), operation);
              return result;
            } finally {
              await guest.close();
            }
          } finally {
            running.delete(operation);
            await cleanup();
          }
        });
      },
    };
    return {
      ...runtime,
      async close() {
        journal.close();
        await owner.close();
      },
    };
  } catch (error) {
    journal.close();
    await owner.close();
    throw error;
  }
}
