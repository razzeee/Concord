import { createHash } from "node:crypto";
import { mkdir, lstat, readFile, realpath } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { acquireCommandLock, withCommandLock } from "./command-source-lock.js";

const path = z
  .string()
  .regex(/^\/[a-zA-Z0-9_./-]+$/)
  .refine(
    (s) =>
      s !== "/" &&
      s
        .split("/")
        .slice(1)
        .every((part) => part && part !== "." && part !== ".."),
  );
const id = z.number().int().positive().max(4294967294);
export const commandPoolInventorySchema = z
  .object({
    version: z.literal("command-pool-v2"),
    poolId: z.string().uuid(),
    engineKind: z.literal("rootless-podman"),
    markerId: z.string().regex(/^[0-9a-f]{64}$/),
    journalId: z.string().uuid(),
    serviceUid: id,
    serviceGid: id,
    subordinateUidStart: id,
    subordinateGidStart: id,
    socket: z.string(),
    workspaceRoot: path,
    filesystemUuid: z.string().uuid(),
    sourceRoot: path,
    slots: z
      .array(
        z
          .object({
            id: z.string().regex(/^slot-[0-9]{2}$/),
            path,
            projectId: id,
            uid: id,
            gid: id,
            bytes: z.literal(1073741824),
          })
          .strict(),
      )
      .min(1)
      .max(32),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (
      value.socket !== `/run/user/${value.serviceUid}/podman/podman.sock` ||
      value.sourceRoot.startsWith(`${value.workspaceRoot}/`) ||
      value.workspaceRoot.startsWith(`${value.sourceRoot}/`) ||
      value.workspaceRoot === value.sourceRoot ||
      value.slots.some(
        (s) =>
          s.path !== `${value.workspaceRoot}/${s.id}` ||
          s.uid !== value.subordinateUidStart + 999 ||
          s.gid !== value.subordinateGidStart + 999,
      ) ||
      new Set(value.slots.map((s) => s.id)).size !== value.slots.length ||
      new Set(value.slots.map((s) => s.projectId)).size !== value.slots.length
    )
      ctx.addIssue({
        code: "custom",
        message: "Invalid pool identity or UID mapping",
      });
  });
export type CommandPoolInventory = z.infer<typeof commandPoolInventorySchema>;
export type CommandSlot = CommandPoolInventory["slots"][number];

export async function readCommandPoolInventory(file: string) {
  const stat = await lstat(file);
  if (
    !stat.isFile() ||
    stat.uid !== 0 ||
    stat.mode & 0o022 ||
    stat.size > 65536 ||
    (await realpath(file)) !== file
  )
    throw new Error("command_pool_inventory_untrusted");
  // Every parent must also be administrator-owned and immutable to the runner.
  for (
    let parent = file.substring(0, file.lastIndexOf("/"));
    parent;
    parent = parent.substring(0, parent.lastIndexOf("/"))
  ) {
    const info = await lstat(parent);
    if (!info.isDirectory() || info.uid !== 0 || info.mode & 0o022)
      throw new Error("command_pool_inventory_untrusted");
  }
  return commandPoolInventorySchema.parse(
    JSON.parse(await readFile(file, "utf8")),
  );
}

export async function createCommandPool(
  root: string,
  input: CommandPoolInventory,
  verifyEmptySlot: (slot: CommandSlot, owned: boolean) => Promise<boolean>,
) {
  const inventory = commandPoolInventorySchema.parse(input);
  await mkdir(root, { recursive: true, mode: 0o700 });
  const databasePath = join(root, "runtime.sqlite");
  const db = new DatabaseSync(databasePath);
  db.exec(
    "PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=5000; CREATE TABLE IF NOT EXISTS inventory (id INTEGER PRIMARY KEY CHECK(id=1), digest TEXT NOT NULL); CREATE TABLE IF NOT EXISTS slots (id TEXT PRIMARY KEY, operation TEXT UNIQUE, state TEXT NOT NULL CHECK(state IN ('unverified','free','leased','quarantined')), verified INTEGER NOT NULL DEFAULT 0); CREATE TABLE IF NOT EXISTS released (operation TEXT PRIMARY KEY); CREATE TABLE IF NOT EXISTS runtime (id INTEGER PRIMARY KEY CHECK(id=1), identity TEXT NOT NULL)",
  );
  const digest = createHash("sha256")
    .update(JSON.stringify(inventory))
    .digest("hex");
  await withCommandLock(root, "pool", async () => {
    db.prepare("INSERT OR IGNORE INTO inventory VALUES (1, ?)").run(digest);
    if (
      (db.prepare("SELECT digest FROM inventory").get() as { digest: string })
        .digest !== digest
    )
      throw new Error("command_pool_inventory_changed");
    for (const slot of inventory.slots)
      db.prepare(
        "INSERT OR IGNORE INTO slots(id,state) VALUES (?, 'unverified')",
      ).run(slot.id);
  }).catch((error) => {
    db.close();
    throw error;
  });
  const lock = <T>(work: () => Promise<T>) =>
    withCommandLock(root, "pool", work);
  async function verifySlot(
    slot: CommandSlot,
    owner: string | null,
    release: boolean,
  ) {
    const slotLock = await acquireCommandLock(root, `slot:${slot.id}`, 0).catch(
      () => null,
    );
    if (!slotLock) return false;
    try {
      const claimed = await lock(async () => {
        const row = db
          .prepare("SELECT operation FROM slots WHERE id=?")
          .get(slot.id) as { operation: string | null };
        if (row.operation !== owner) return false;
        db.prepare(
          "UPDATE slots SET state='unverified',verified=0 WHERE id=?",
        ).run(slot.id);
        return true;
      });
      if (!claimed) return false;
      const good = await verifyEmptySlot(slot, owner !== null).catch(
        () => false,
      );
      return await lock(async () => {
        db.exec("BEGIN IMMEDIATE");
        try {
          db.prepare("UPDATE slots SET state=?, verified=? WHERE id=?").run(
            good ? "free" : "quarantined",
            good ? Date.now() : 0,
            slot.id,
          );
          if (good && release) {
            db.prepare("INSERT OR IGNORE INTO released VALUES (?)").run(owner!);
            db.prepare("UPDATE slots SET operation=NULL WHERE id=?").run(
              slot.id,
            );
          }
          db.exec("COMMIT");
          return good;
        } catch (error) {
          db.exec("ROLLBACK");
          throw error;
        }
      });
    } finally {
      await slotLock.close();
    }
  }
  return {
    inventory,
    databasePath,
    bindRuntime: (identity: string) =>
      lock(async () => {
        db.prepare("INSERT OR IGNORE INTO runtime VALUES (1, ?)").run(identity);
        if (
          (
            db.prepare("SELECT identity FROM runtime").get() as {
              identity: string;
            }
          ).identity !== identity
        )
          throw new Error("command_runtime_journal_lost");
      }),
    available: async () =>
      Boolean(
        db
          .prepare(
            "SELECT id FROM slots WHERE state='free' AND operation IS NULL",
          )
          .get(),
      ),
    verify: async () => {
      for (const slot of inventory.slots) {
        const row = db
          .prepare("SELECT operation FROM slots WHERE id=?")
          .get(slot.id) as { operation: string | null };
        if (!row.operation) await verifySlot(slot, null, false);
      }
    },
    lease: (
      operation: string,
      recordIntent?: (slot: CommandSlot, transaction: DatabaseSync) => void,
      authorize?: () => Promise<void>,
    ) =>
      lock(async () => {
        if (
          db
            .prepare("SELECT operation FROM released WHERE operation=?")
            .get(operation)
        )
          return null;
        const prior = db
          .prepare("SELECT id FROM slots WHERE operation=?")
          .get(operation) as { id: string } | undefined;
        if (prior) {
          if (recordIntent)
            throw new Error("command_pool_lease_requires_recovery");
          return inventory.slots.find((s) => s.id === prior.id)!;
        }
        const row = db
          .prepare(
            "SELECT id FROM slots WHERE state='free' AND operation IS NULL ORDER BY id LIMIT 1",
          )
          .get() as { id: string } | undefined;
        if (!row) return null;
        const slot = inventory.slots.find((s) => s.id === row.id)!;
        await authorize?.();
        db.exec("BEGIN IMMEDIATE");
        try {
          db.prepare(
            "UPDATE slots SET operation=?,state='leased' WHERE id=?",
          ).run(operation, row.id);
          recordIntent?.(slot, db);
          db.exec("COMMIT");
        } catch (error) {
          db.exec("ROLLBACK");
          throw error;
        }
        return slot;
      }),
    quarantine: (operation: string) =>
      lock(async () => {
        db.prepare(
          "UPDATE slots SET state='quarantined' WHERE operation=?",
        ).run(operation);
      }),
    release: async (operation: string) => {
      const row = db
        .prepare("SELECT id FROM slots WHERE operation=?")
        .get(operation) as { id: string } | undefined;
      if (!row)
        return Boolean(
          db
            .prepare("SELECT operation FROM released WHERE operation=?")
            .get(operation),
        );
      return verifySlot(
        inventory.slots.find((s) => s.id === row.id)!,
        operation,
        true,
      );
    },
    close: () => db.close(),
  };
}
export type CommandPool = Awaited<ReturnType<typeof createCommandPool>>;
