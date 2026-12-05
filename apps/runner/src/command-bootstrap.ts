import { randomUUID, createHash } from "node:crypto";
import { lstat, mkdtemp, open, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { withCommandLock } from "./command-source-lock.js";
import {
  commandPoolInventorySchema,
  type CommandPoolInventory,
} from "./command-pool.js";
import { imagePattern, type CommandPodman } from "./command-podman.js";
import {
  readJournalIdentity,
  requireCommandStoreBinding,
  requireJournalIdentity,
  verifyCommandStore,
} from "./command-admission.js";
import { openCommandStore } from "./command-store.js";

const bootstrapSchema = z
  .object({
    version: z.literal("command-bootstrap-v1"),
    engineKind: z.literal("rootless-podman"),
    poolId: z.string().uuid(),
    serviceUid: z.number().int().positive(),
    serviceGid: z.number().int().positive(),
    image: z.string().regex(imagePattern),
    journalId: z.string().uuid(),
    state: z.enum([
      "identity_persisted",
      "creating_marker",
      "marker_recorded",
      "inventory_finalized",
    ]),
    markerId: z
      .string()
      .regex(/^[0-9a-f]{64}$/)
      .nullable(),
    inventoryDigest: z
      .string()
      .regex(/^[0-9a-f]{64}$/)
      .nullable(),
  })
  .strict();
type Bootstrap = z.infer<typeof bootstrapSchema>;
const bootstrapRequestSchema = bootstrapSchema.pick({
  poolId: true,
  serviceUid: true,
  serviceGid: true,
  image: true,
});
export type BootstrapRequest = z.infer<typeof bootstrapRequestSchema>;
export const parseBootstrapRequest = (input: unknown) =>
  bootstrapRequestSchema.parse(input);
const hash = (value: unknown) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");

async function syncPath(path: string) {
  const file = await open(path, "r");
  try {
    await file.sync();
  } finally {
    await file.close();
  }
}

async function initializeJournal(
  root: string,
  directory: string,
  input: BootstrapRequest,
) {
  try {
    await lstat(directory);
    return;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  const state = bootstrapSchema.parse({
    version: "command-bootstrap-v1",
    engineKind: "rootless-podman",
    ...input,
    journalId: randomUUID(),
    state: "identity_persisted",
    markerId: null,
    inventoryDigest: null,
  });
  const staging = await mkdtemp(join(root, ".command-runtime-"));
  try {
    const db = new DatabaseSync(join(staging, "runtime.sqlite"));
    try {
      db.exec(
        "PRAGMA synchronous=FULL; BEGIN IMMEDIATE; CREATE TABLE bootstrap(id INTEGER PRIMARY KEY CHECK(id=1),value TEXT NOT NULL); CREATE TABLE identity(id INTEGER PRIMARY KEY CHECK(id=1),value TEXT NOT NULL)",
      );
      db.prepare("INSERT INTO bootstrap VALUES(1,?)").run(
        JSON.stringify(state),
      );
      db.prepare("INSERT INTO identity VALUES(1,?)").run(state.journalId);
      db.exec("COMMIT");
    } finally {
      db.close();
    }
    const identity = await open(join(staging, "identity"), "wx", 0o600);
    try {
      await identity.writeFile(state.journalId);
      await identity.sync();
    } finally {
      await identity.close();
    }
    await syncPath(staging);
    await rename(staging, directory);
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}

async function marker(client: CommandPodman, state: Bootstrap) {
  const found = await client.inspect(
    state.markerId ?? `concord-pool-${state.poolId}`,
  );
  if (
    found &&
    (found.Name !== `concord-pool-${state.poolId}` ||
      found.State.Running ||
      !["created", "exited"].includes(found.State.Status) ||
      found.Mounts.length ||
      JSON.stringify(found.Config.Cmd) !== '["identity"]' ||
      found.Config.Labels["concord.pool"] !== state.poolId ||
      found.Config.Labels["concord.journal"] !== state.journalId ||
      found.Config.Labels["concord.engine"] !== state.engineKind ||
      found.Image !== (await client.image(state.image)))
  )
    throw new Error("command_bootstrap_marker_conflict");
  return found;
}

export async function verifyCommandPoolMarker(
  root: string,
  inventory: CommandPoolInventory,
  client: CommandPodman,
) {
  const db = new DatabaseSync(join(root, "command-runtime", "runtime.sqlite"), {
    readOnly: true,
  });
  try {
    const state = readBootstrap(db);
    if (
      state.state !== "inventory_finalized" ||
      state.poolId !== inventory.poolId ||
      state.journalId !== inventory.journalId ||
      state.markerId !== inventory.markerId ||
      state.serviceUid !== inventory.serviceUid ||
      state.serviceGid !== inventory.serviceGid ||
      state.inventoryDigest !== hash(inventory) ||
      !(await marker(client, state))
    )
      throw new Error("command_pool_journal_conflict");
  } finally {
    db.close();
  }
}

export async function bootstrapCommandPool(
  root: string,
  input: BootstrapRequest,
  client: CommandPodman,
) {
  const directory = join(root, "command-runtime");
  return withCommandLock(root, "command-pool-bootstrap", async () => {
    await initializeJournal(root, directory, input);
    const journalPath = join(directory, "runtime.sqlite");
    requireExistingJournal(journalPath);
    await syncPath(root);
    const db = new DatabaseSync(journalPath);
    try {
      db.exec(
        "PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=5000",
      );
      const state = readBootstrap(db);
      requireJournalIdentity(db, state.journalId);
      if (
        state.poolId !== input.poolId ||
        state.serviceUid !== input.serviceUid ||
        state.serviceGid !== input.serviceGid ||
        state.image !== input.image ||
        (await readJournalIdentity(root)) !== state.journalId
      )
        throw new Error("command_bootstrap_identity_conflict");
      await client.identity();
      let found = await marker(client, state);
      if (!found) {
        if (state.state !== "identity_persisted")
          throw new Error("command_bootstrap_creation_unresolved");
        state.state = "creating_marker";
        db.prepare("UPDATE bootstrap SET value=? WHERE id=1").run(
          JSON.stringify(state),
        );
        await client.create({
          name: `concord-pool-${state.poolId}`,
          image: state.image,
          sources: [],
          mode: "identity",
          labels: {
            "concord.pool": state.poolId,
            "concord.journal": state.journalId,
            "concord.engine": state.engineKind,
          },
        });
        found = await marker(client, state);
        if (!found) throw new Error("command_bootstrap_creation_unresolved");
      }
      if (state.markerId && state.markerId !== found.Id)
        throw new Error("command_bootstrap_marker_conflict");
      state.markerId = found.Id;
      if (state.state !== "inventory_finalized")
        state.state = "marker_recorded";
      db.prepare("UPDATE bootstrap SET value=? WHERE id=1").run(
        JSON.stringify(state),
      );
      return state;
    } finally {
      db.close();
    }
  });
}

export async function finalizeCommandPool(
  root: string,
  input: CommandPoolInventory,
  client: CommandPodman,
) {
  const inventory = commandPoolInventorySchema.parse(input);
  if (inventory.sourceRoot !== join(root, "command-sources"))
    throw new Error("command_bootstrap_inventory_conflict");
  const directory = join(root, "command-runtime");
  return withCommandLock(root, "command-pool-bootstrap", async () => {
    const journalPath = join(directory, "runtime.sqlite");
    requireExistingJournal(journalPath);
    const db = new DatabaseSync(journalPath);
    try {
      db.exec("PRAGMA synchronous=FULL");
      const state = readBootstrap(db);
      requireJournalIdentity(db, state.journalId);
      if ((await readJournalIdentity(root)) !== state.journalId)
        throw new Error("command_bootstrap_identity_conflict");
      if (
        !["marker_recorded", "inventory_finalized"].includes(state.state) ||
        state.markerId !== inventory.markerId ||
        state.journalId !== inventory.journalId ||
        state.poolId !== inventory.poolId ||
        state.serviceUid !== inventory.serviceUid ||
        state.serviceGid !== inventory.serviceGid ||
        (state.inventoryDigest && state.inventoryDigest !== hash(inventory)) ||
        !(await marker(client, state))
      )
        throw new Error("command_bootstrap_inventory_conflict");
      if (state.state === "inventory_finalized") {
        await verifyCommandStore(root, state.journalId);
        return state;
      }
      await bindCommandStore(root, state.journalId);
      await syncPath(join(root, "command-state"));
      await syncPath(root);
      state.inventoryDigest = hash(inventory);
      state.state = "inventory_finalized";
      db.exec(
        "BEGIN IMMEDIATE; CREATE TABLE IF NOT EXISTS inventory(id INTEGER PRIMARY KEY CHECK(id=1),digest TEXT NOT NULL)",
      );
      db.prepare("INSERT OR IGNORE INTO inventory VALUES(1,?)").run(
        state.inventoryDigest,
      );
      if (
        (
          db.prepare("SELECT digest FROM inventory WHERE id=1").get() as {
            digest: string;
          }
        ).digest !== state.inventoryDigest
      ) {
        db.exec("ROLLBACK");
        throw new Error("command_pool_inventory_changed");
      }
      db.prepare("UPDATE bootstrap SET value=? WHERE id=1").run(
        JSON.stringify(state),
      );
      db.exec("COMMIT");
      return state;
    } finally {
      db.close();
    }
  });
}

async function bindCommandStore(root: string, journalId: string) {
  const db = await openCommandStore(root);
  try {
    db.exec("BEGIN IMMEDIATE");
    const existing = db
      .prepare("SELECT journal_id FROM runtime_binding WHERE id=1")
      .get();
    if (!existing) {
      for (const table of [
        "operations",
        "nonces",
        "preparation_actions",
        "preparation_fences",
        "execution_admissions",
      ]) {
        if (db.prepare(`SELECT 1 FROM ${table} LIMIT 1`).get())
          throw new Error("command_store_not_empty");
      }
      db.prepare("INSERT INTO runtime_binding VALUES(1,?)").run(journalId);
    }
    requireCommandStoreBinding(db, journalId);
    db.exec("COMMIT");
  } finally {
    db.close();
  }
}

function readBootstrap(db: DatabaseSync) {
  const row = db.prepare("SELECT value FROM bootstrap WHERE id=1").get();
  if (typeof row?.value !== "string")
    throw new Error("command_bootstrap_state_missing");
  return bootstrapSchema.parse(JSON.parse(row.value));
}

function requireExistingJournal(path: string) {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    if (!db.prepare("SELECT 1 FROM bootstrap WHERE id=1").get())
      throw new Error("command_bootstrap_state_missing");
  } finally {
    db.close();
  }
}
