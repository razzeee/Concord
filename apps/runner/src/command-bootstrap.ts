import { randomUUID, createHash } from "node:crypto";
import { mkdir, open, readFile, link, unlink } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { constants } from "node:fs";
import { z } from "zod";
import { withCommandLock } from "./command-source-lock.js";
import {
  commandPoolInventorySchema,
  type CommandPoolInventory,
} from "./command-pool.js";
import { imagePattern, type CommandPodman } from "./command-podman.js";
import {
  engineCheckpointDigest,
  installEngineActivation,
  type EngineActivation,
  type EngineEligibility,
} from "./command-engine-state.js";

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
export type BootstrapRequest = Pick<
  Bootstrap,
  "poolId" | "serviceUid" | "serviceGid" | "image"
>;
const hash = (value: unknown) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");

async function exclusiveFile(directory: string, name: string, value: string) {
  const temporary = join(directory, `.${name}-${randomUUID()}`);
  const file = await open(temporary, "wx", 0o600);
  try {
    await file.writeFile(value);
    await file.sync();
  } finally {
    await file.close();
  }
  // link publishes a complete inode atomically without replacing existing identity.
  try {
    await link(temporary, join(directory, name));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    const existing = await open(
      join(directory, name),
      constants.O_RDONLY | constants.O_NOFOLLOW,
    );
    try {
      if (
        (await existing.stat()).size !== Buffer.byteLength(value) ||
        (await existing.readFile("utf8")) !== value
      )
        throw new Error("command_engine_identity_conflict");
      await existing.sync();
    } finally {
      await existing.close();
    }
  } finally {
    await unlink(temporary);
  }
  const parent = await open(directory, "r");
  try {
    await parent.sync();
  } finally {
    await parent.close();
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
    const state = bootstrapSchema.parse(
      JSON.parse(
        (
          db.prepare("SELECT value FROM bootstrap WHERE id=1").get() as {
            value: string;
          }
        ).value,
      ),
    );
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

// Explicit operator action only. A pre-existing directory without bootstrap state
// is legacy/unknown, never a request to initialize it as an empty Podman journal.
export async function bootstrapCommandPool(
  root: string,
  input: BootstrapRequest,
  client: CommandPodman,
) {
  const directory = join(root, "command-runtime");
  let fresh = false;
  try {
    await mkdir(directory, { mode: 0o700 });
    fresh = true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
  return withCommandLock(directory, "bootstrap", async () => {
    const db = new DatabaseSync(join(directory, "runtime.sqlite"));
    try {
      db.exec(
        "PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=5000",
      );
      if (fresh) {
        const state = bootstrapSchema.parse({
          version: "command-bootstrap-v1",
          engineKind: "rootless-podman",
          ...input,
          journalId: randomUUID(),
          state: "identity_persisted",
          markerId: null,
          inventoryDigest: null,
        });
        db.exec(
          "BEGIN IMMEDIATE; CREATE TABLE bootstrap(id INTEGER PRIMARY KEY CHECK(id=1),value TEXT NOT NULL); CREATE TABLE identity(id INTEGER PRIMARY KEY CHECK(id=1),value TEXT NOT NULL)",
        );
        db.prepare("INSERT INTO bootstrap VALUES(1,?)").run(
          JSON.stringify(state),
        );
        db.prepare("INSERT INTO identity VALUES(1,?)").run(state.journalId);
        db.exec("COMMIT");
        await exclusiveFile(directory, "identity", state.journalId);
      }
      const row = db.prepare("SELECT value FROM bootstrap WHERE id=1").get() as
        { value: string } | undefined;
      if (!row) throw new Error("command_bootstrap_state_missing");
      const state = bootstrapSchema.parse(JSON.parse(row.value));
      try {
        await readFile(join(directory, "identity"), "utf8");
      } catch (error) {
        if (
          (error as NodeJS.ErrnoException).code !== "ENOENT" ||
          state.state !== "identity_persisted"
        )
          throw error;
        await exclusiveFile(directory, "identity", state.journalId);
      }
      if (
        state.poolId !== input.poolId ||
        state.serviceUid !== input.serviceUid ||
        state.serviceGid !== input.serviceGid ||
        state.image !== input.image ||
        (await readFile(join(directory, "identity"), "utf8")) !==
          state.journalId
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

export async function verifyCommandBootstrap(
  root: string,
  input: BootstrapRequest,
  client: CommandPodman,
) {
  const database = new DatabaseSync(
    join(root, "command-runtime/runtime.sqlite"),
    { readOnly: true },
  );
  try {
    const row = database
      .prepare("SELECT value FROM bootstrap WHERE id=1")
      .get() as { value: string } | undefined;
    const state = bootstrapSchema.parse(
      row ? JSON.parse(row.value) : undefined,
    );
    if (
      !["marker_recorded", "inventory_finalized"].includes(state.state) ||
      state.poolId !== input.poolId ||
      state.serviceUid !== input.serviceUid ||
      state.serviceGid !== input.serviceGid ||
      state.image !== input.image ||
      !(await marker(client, state))
    )
      throw Error("command_bootstrap_identity_conflict");
    const identity = await open(
      join(root, "command-runtime/identity"),
      constants.O_RDONLY | constants.O_NOFOLLOW,
    );
    try {
      const info = await identity.stat();
      if (
        !info.isFile() ||
        info.nlink !== 1 ||
        info.uid !== process.getuid!() ||
        info.mode & 0o077 ||
        (await identity.readFile("utf8")) !== state.journalId
      )
        throw Error("command_bootstrap_identity_conflict");
    } finally {
      await identity.close();
    }
    return state;
  } finally {
    database.close();
  }
}

export async function finalizeCommandPool(
  root: string,
  input: CommandPoolInventory,
  client: CommandPodman,
) {
  const inventory = commandPoolInventorySchema.parse(input);
  const directory = join(root, "command-runtime");
  return withCommandLock(directory, "bootstrap", async () => {
    const db = new DatabaseSync(join(directory, "runtime.sqlite"));
    try {
      db.exec("PRAGMA synchronous=FULL");
      const state = bootstrapSchema.parse(
        JSON.parse(
          (
            db.prepare("SELECT value FROM bootstrap WHERE id=1").get() as {
              value: string;
            }
          ).value,
        ),
      );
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

// Caller must hold operator quiescence and re-assess all stores immediately
// before this boundary. No route or startup calls this finalization function.
export async function activateCommandEngine(
  root: string,
  activation: EngineActivation,
  reassess: () => Promise<{ digest: string; history: EngineEligibility[] }>,
) {
  return withCommandLock(
    join(root, "command-runtime"),
    "bootstrap",
    async () => {
      const assessment = await reassess();
      if (assessment.digest !== activation.assessmentDigest)
        throw new Error("command_cutover_assessment_changed");
      const runtime = new DatabaseSync(
        join(root, "command-runtime", "runtime.sqlite"),
      );
      const signed = new DatabaseSync(
        join(root, "command-state", "operations.sqlite"),
      );
      try {
        runtime.exec("PRAGMA synchronous=FULL");
        signed.exec("PRAGMA synchronous=FULL");
        const bootstrap = bootstrapSchema.parse(
          JSON.parse(
            (
              runtime
                .prepare("SELECT value FROM bootstrap WHERE id=1")
                .get() as { value: string }
            ).value,
          ),
        );
        if (
          bootstrap.state !== "inventory_finalized" ||
          bootstrap.journalId !== activation.journalId ||
          bootstrap.poolId !== activation.poolId ||
          bootstrap.markerId !== activation.markerId ||
          bootstrap.inventoryDigest !== activation.inventoryDigest ||
          bootstrap.serviceUid !== activation.serviceUid ||
          bootstrap.serviceGid !== activation.serviceGid
        )
          throw new Error("command_engine_activation_conflict");
        try {
          await exclusiveFile(
            join(root, "command-state"),
            "identity",
            activation.storeId,
          );
        } catch (error) {
          if (
            (error as NodeJS.ErrnoException).code !== "EEXIST" ||
            (await readFile(
              join(root, "command-state", "identity"),
              "utf8",
            )) !== activation.storeId
          )
            throw error;
        }
        installEngineActivation(signed, activation, assessment.history);
        const checkpoint = engineCheckpointDigest(activation);
        runtime.exec(
          "CREATE TABLE IF NOT EXISTS engine_checkpoint(id INTEGER PRIMARY KEY CHECK(id=1),checkpoint TEXT NOT NULL)",
        );
        runtime
          .prepare("INSERT OR IGNORE INTO engine_checkpoint VALUES(1,?)")
          .run(checkpoint);
        if (
          (
            runtime
              .prepare("SELECT checkpoint FROM engine_checkpoint WHERE id=1")
              .get() as { checkpoint: string }
          ).checkpoint !== checkpoint
        )
          throw new Error("command_engine_activation_conflict");
        try {
          await exclusiveFile(
            join(root, "command-runtime"),
            "activation.json",
            JSON.stringify(activation),
          );
        } catch (error) {
          if (
            (error as NodeJS.ErrnoException).code !== "EEXIST" ||
            (await readFile(
              join(root, "command-runtime", "activation.json"),
              "utf8",
            )) !== JSON.stringify(activation)
          )
            throw error;
        }
        signed
          .prepare(
            "UPDATE engine_activations SET state='finalized' WHERE id=1 AND checkpoint=?",
          )
          .run(checkpoint);
      } finally {
        runtime.close();
        signed.close();
      }
    },
  );
}
