import { DatabaseSync } from "node:sqlite";
import {
  pilotMaintenanceOptions,
  withMaintenanceAdmission,
} from "@concord/commands/runtime-maintenance";
import { createHash } from "node:crypto";
import { open, readFile, lstat } from "node:fs/promises";
import { constants } from "node:fs";
import { join } from "node:path";
import { z } from "zod";

const digest = z.string().regex(/^[0-9a-f]{64}$/);
export const engineActivationSchema = z
  .object({
    version: z.literal("command-engine-activation-v1"),
    activationId: z.string().uuid(),
    storeId: z.string().uuid(),
    journalId: z.string().uuid(),
    poolId: z.string().uuid(),
    markerId: digest,
    engineKind: z.literal("rootless-podman"),
    serviceUid: z.number().int().positive(),
    serviceGid: z.number().int().positive(),
    inventoryDigest: digest,
    assessmentDigest: digest,
  })
  .strict();
export type EngineActivation = z.infer<typeof engineActivationSchema>;
export type ExecutionIdentity = {
  executionOperationId: string;
  policyDecisionId: string;
  commandDigest: string;
  executionBodyDigest?: string;
  descriptorDigest?: string;
};
export type EngineEligibility = ExecutionIdentity & {
  engineKind: "rootless-docker" | "rootless-podman";
  evidence: "historical" | "never_dispatched" | "new_admission";
};
export const engineCheckpointDigest = (activation: EngineActivation) =>
  createHash("sha256")
    .update(JSON.stringify(engineActivationSchema.parse(activation)))
    .digest("hex");

function transaction<T>(db: DatabaseSync, work: () => T): T {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = work();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

// Operator-only preparation. Never called from route/runtime startup.
export function installEngineActivation(
  db: DatabaseSync,
  input: EngineActivation,
  history: EngineEligibility[],
) {
  const activation = engineActivationSchema.parse(input);
  db.exec(
    "PRAGMA synchronous=FULL; CREATE TABLE IF NOT EXISTS engine_store (id INTEGER PRIMARY KEY CHECK(id=1), store_id TEXT NOT NULL UNIQUE); CREATE TABLE IF NOT EXISTS engine_activations (id INTEGER PRIMARY KEY CHECK(id=1), binding TEXT NOT NULL, checkpoint TEXT NOT NULL, state TEXT NOT NULL CHECK(state IN ('prepared','finalized'))); CREATE TABLE IF NOT EXISTS execution_engines (execution_id TEXT PRIMARY KEY, decision TEXT NOT NULL, digest TEXT NOT NULL, body_digest TEXT, descriptor TEXT, engine TEXT NOT NULL CHECK(engine IN ('rootless-docker','rootless-podman')), evidence TEXT NOT NULL CHECK(evidence IN ('historical','never_dispatched','new_admission')), activation TEXT NOT NULL)",
  );
  transaction(db, () => {
    db.prepare("INSERT OR IGNORE INTO engine_store VALUES(1,?)").run(
      activation.storeId,
    );
    if (
      (
        db.prepare("SELECT store_id FROM engine_store WHERE id=1").get() as {
          store_id: string;
        }
      ).store_id !== activation.storeId
    )
      throw new Error("command_engine_store_conflict");
    db.prepare(
      "INSERT OR IGNORE INTO engine_activations VALUES(1,?,?,'prepared')",
    ).run(JSON.stringify(activation), engineCheckpointDigest(activation));
    const current = db
      .prepare("SELECT binding FROM engine_activations WHERE id=1")
      .get() as { binding: string };
    if (current.binding !== JSON.stringify(activation))
      throw new Error("command_engine_activation_conflict");
    for (const entry of history)
      bind(db, activation, entry, entry.engineKind, entry.evidence);
  });
}

export function requireEngineActivation(
  db: DatabaseSync,
  input: EngineActivation,
) {
  const activation = engineActivationSchema.parse(input);
  const row = db
    .prepare(
      "SELECT binding, checkpoint, state FROM engine_activations WHERE id=1",
    )
    .get() as
    { binding: string; checkpoint: string; state: string } | undefined;
  const store = db
    .prepare("SELECT store_id FROM engine_store WHERE id=1")
    .get() as { store_id: string } | undefined;
  if (
    !row ||
    row.state !== "finalized" ||
    row.binding !== JSON.stringify(activation) ||
    row.checkpoint !== engineCheckpointDigest(activation) ||
    store?.store_id !== activation.storeId
  )
    throw new Error("command_engine_activation_unavailable");
}

function bind(
  db: DatabaseSync,
  activation: EngineActivation,
  identity: ExecutionIdentity,
  engine: EngineEligibility["engineKind"],
  evidence: EngineEligibility["evidence"],
) {
  z.string().uuid().parse(identity.executionOperationId);
  z.string().uuid().parse(identity.policyDecisionId);
  digest.parse(identity.commandDigest);
  if (identity.executionBodyDigest !== undefined)
    digest.parse(identity.executionBodyDigest);
  if (identity.descriptorDigest !== undefined)
    digest.parse(identity.descriptorDigest);
  db.prepare(
    "INSERT OR IGNORE INTO execution_engines VALUES(?,?,?,?,?,?,?,?)",
  ).run(
    identity.executionOperationId,
    identity.policyDecisionId,
    identity.commandDigest,
    identity.executionBodyDigest ?? null,
    identity.descriptorDigest ?? null,
    engine,
    evidence,
    activation.activationId,
  );
  const row = db
    .prepare("SELECT * FROM execution_engines WHERE execution_id=?")
    .get(identity.executionOperationId) as {
    decision: string;
    digest: string;
    body_digest: string | null;
    descriptor: string | null;
    engine: string;
    activation: string;
  };
  if (
    row.engine !== engine ||
    row.activation !== activation.activationId ||
    row.decision !== identity.policyDecisionId ||
    row.digest !== identity.commandDigest ||
    (identity.executionBodyDigest &&
      row.body_digest &&
      row.body_digest !== identity.executionBodyDigest) ||
    (identity.descriptorDigest &&
      row.descriptor &&
      row.descriptor !== identity.descriptorDigest)
  )
    throw new Error("command_engine_operation_conflict");
  db.prepare(
    "UPDATE execution_engines SET body_digest=COALESCE(body_digest,?),descriptor=COALESCE(descriptor,?) WHERE execution_id=?",
  ).run(
    identity.executionBodyDigest ?? null,
    identity.descriptorDigest ?? null,
    identity.executionOperationId,
  );
}

export function requirePodmanExecution(
  db: DatabaseSync,
  activation: EngineActivation,
  identity: ExecutionIdentity,
) {
  requireEngineActivation(db, activation);
  const row = db
    .prepare("SELECT * FROM execution_engines WHERE execution_id=?")
    .get(identity.executionOperationId) as
    | {
        decision: string;
        digest: string;
        body_digest: string | null;
        descriptor: string | null;
        engine: string;
        activation: string;
      }
    | undefined;
  if (
    !row ||
    row.engine !== "rootless-podman" ||
    row.activation !== activation.activationId ||
    row.decision !== identity.policyDecisionId ||
    row.digest !== identity.commandDigest ||
    (identity.executionBodyDigest &&
      row.body_digest !== identity.executionBodyDigest) ||
    (identity.descriptorDigest && row.descriptor !== identity.descriptorDigest)
  )
    throw new Error("command_engine_operation_ineligible");
}

export function admitEngineAction<T>(
  db: DatabaseSync,
  activation: EngineActivation,
  identity: ExecutionIdentity,
  action: () => T,
): T {
  return transaction(db, () => {
    requireEngineActivation(db, activation);
    bind(db, activation, identity, "rootless-podman", "new_admission");
    return action();
  });
}

export async function readEngineCheckpoint(
  root: string,
): Promise<EngineActivation> {
  const file = await open(
    join(root, "command-runtime", "activation.json"),
    constants.O_RDONLY | constants.O_NOFOLLOW,
  );
  let activation: EngineActivation;
  try {
    if ((await file.stat()).size > 4096)
      throw new Error("command_engine_checkpoint_invalid");
    activation = engineActivationSchema.parse(
      JSON.parse(await file.readFile("utf8")),
    );
  } finally {
    await file.close();
  }
  for (const [path, expected] of [
    [join(root, "command-state", "identity"), activation.storeId],
    [join(root, "command-runtime", "identity"), activation.journalId],
  ]) {
    const stat = await lstat(path!);
    if (
      !stat.isFile() ||
      stat.isSymbolicLink() ||
      stat.size !== 36 ||
      stat.mode & 0o077 ||
      (await readFile(path!, "utf8")) !== expected
    )
      throw new Error("command_engine_identity_invalid");
  }
  const db = new DatabaseSync(join(root, "command-runtime", "runtime.sqlite"), {
    readOnly: true,
  });
  try {
    const row = db
      .prepare("SELECT checkpoint FROM engine_checkpoint WHERE id=1")
      .get() as { checkpoint: string } | undefined;
    if (row?.checkpoint !== engineCheckpointDigest(activation))
      throw new Error("command_engine_checkpoint_invalid");
  } finally {
    db.close();
  }
  const signed = new DatabaseSync(
    join(root, "command-state", "operations.sqlite"),
    { readOnly: true },
  );
  try {
    requireEngineActivation(signed, activation);
  } finally {
    signed.close();
  }
  return activation;
}

export function createEngineGuard(root: string) {
  return {
    activation: () => readEngineCheckpoint(root),
    admit: async (
      db: DatabaseSync,
      identity: ExecutionIdentity,
      action: () => void,
    ) => {
      const activation = await readEngineCheckpoint(root);
      const maintenance = pilotMaintenanceOptions(activation.poolId);
      const admit = async () =>
        admitEngineAction(db, activation, identity, action);
      return maintenance
        ? withMaintenanceAdmission(
            maintenance,
            identity.executionOperationId,
            admit,
          )
        : admit();
    },
    assert: async (identity: ExecutionIdentity) => {
      const activation = await readEngineCheckpoint(root);
      const db = new DatabaseSync(
        join(root, "command-state", "operations.sqlite"),
        { readOnly: true },
      );
      try {
        requirePodmanExecution(db, activation, identity);
      } finally {
        db.close();
      }
    },
  };
}
export type EngineGuard = ReturnType<typeof createEngineGuard>;
