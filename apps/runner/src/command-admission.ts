import { DatabaseSync } from "node:sqlite";
import { open } from "node:fs/promises";
import { constants } from "node:fs";
import { join } from "node:path";
import { z } from "zod";

const digest = z.string().regex(/^[0-9a-f]{64}$/);
export type ExecutionIdentity = {
  executionOperationId: string;
  policyDecisionId: string;
  commandDigest: string;
  executionBodyDigest?: string;
  descriptorDigest?: string;
};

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

export function requireCommandStoreBinding(
  db: DatabaseSync,
  journalId: string,
) {
  const binding = db
    .prepare("SELECT journal_id FROM runtime_binding WHERE id=1")
    .get();
  if (binding?.journal_id !== journalId)
    throw new Error("command_store_binding_invalid");
}

// Called under the pool bootstrap lock, before the finalized inventory is published.
export function bindCommandStore(db: DatabaseSync, journalId: string) {
  transaction(db, () => {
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
  });
}

function bind(db: DatabaseSync, identity: ExecutionIdentity) {
  z.string().uuid().parse(identity.executionOperationId);
  z.string().uuid().parse(identity.policyDecisionId);
  digest.parse(identity.commandDigest);
  if (identity.executionBodyDigest !== undefined)
    digest.parse(identity.executionBodyDigest);
  if (identity.descriptorDigest !== undefined)
    digest.parse(identity.descriptorDigest);
  db.prepare(
    "INSERT OR IGNORE INTO execution_admissions VALUES(?,?,?,?,?)",
  ).run(
    identity.executionOperationId,
    identity.policyDecisionId,
    identity.commandDigest,
    identity.executionBodyDigest ?? null,
    identity.descriptorDigest ?? null,
  );
  const row = db
    .prepare("SELECT * FROM execution_admissions WHERE execution_id=?")
    .get(identity.executionOperationId) as {
    decision: string;
    digest: string;
    body_digest: string | null;
    descriptor: string | null;
  };
  if (
    row.decision !== identity.policyDecisionId ||
    row.digest !== identity.commandDigest ||
    (identity.executionBodyDigest &&
      row.body_digest &&
      row.body_digest !== identity.executionBodyDigest) ||
    (identity.descriptorDigest &&
      row.descriptor &&
      row.descriptor !== identity.descriptorDigest)
  )
    throw new Error("command_operation_conflict");
  db.prepare(
    "UPDATE execution_admissions SET body_digest=COALESCE(body_digest,?),descriptor=COALESCE(descriptor,?) WHERE execution_id=?",
  ).run(
    identity.executionBodyDigest ?? null,
    identity.descriptorDigest ?? null,
    identity.executionOperationId,
  );
}

function assertAdmitted(db: DatabaseSync, identity: ExecutionIdentity) {
  const row = db
    .prepare("SELECT * FROM execution_admissions WHERE execution_id=?")
    .get(identity.executionOperationId) as
    | {
        decision: string;
        digest: string;
        body_digest: string | null;
        descriptor: string | null;
      }
    | undefined;
  if (
    !row ||
    row.decision !== identity.policyDecisionId ||
    row.digest !== identity.commandDigest ||
    (identity.executionBodyDigest &&
      row.body_digest !== identity.executionBodyDigest) ||
    (identity.descriptorDigest && row.descriptor !== identity.descriptorDigest)
  )
    throw new Error("command_operation_not_admitted");
}

export function admitCommandAction<T>(
  db: DatabaseSync,
  identity: ExecutionIdentity,
  action: () => T,
) {
  return transaction(db, () => {
    bind(db, identity);
    return action();
  });
}

export async function readRuntimeJournalId(root: string) {
  const directory = join(root, "command-runtime");
  const file = await open(
    join(directory, "identity"),
    constants.O_RDONLY | constants.O_NOFOLLOW,
  );
  try {
    const stat = await file.stat();
    if (
      !stat.isFile() ||
      stat.nlink !== 1 ||
      stat.mode & 0o077 ||
      stat.size !== 36
    )
      throw new Error("command_runtime_journal_lost");
    const id = z
      .string()
      .uuid()
      .parse(await file.readFile("utf8"));
    const db = new DatabaseSync(join(directory, "runtime.sqlite"), {
      readOnly: true,
    });
    try {
      if (
        db.prepare("SELECT value FROM identity WHERE id=1").get()?.value !==
          id ||
        !db.prepare("SELECT 1 FROM inventory WHERE id=1").get()
      )
        throw new Error("command_runtime_journal_lost");
    } finally {
      db.close();
    }
    return id;
  } finally {
    await file.close();
  }
}

function withCommandStore<T>(
  root: string,
  journalId: string,
  action: (db: DatabaseSync) => T,
) {
  const db = new DatabaseSync(
    join(root, "command-state", "operations.sqlite"),
    { readOnly: true },
  );
  try {
    requireCommandStoreBinding(db, journalId);
    return action(db);
  } finally {
    db.close();
  }
}

export async function verifyCommandStore(root: string, journalId: string) {
  if ((await readRuntimeJournalId(root)) !== journalId)
    throw new Error("command_runtime_journal_lost");
  withCommandStore(root, journalId, () => undefined);
}

export function createCommandAdmission(root: string) {
  return {
    admit: async (
      db: DatabaseSync,
      identity: ExecutionIdentity,
      action: () => void,
    ) => {
      const journalId = await readRuntimeJournalId(root);
      withCommandStore(root, journalId, () => undefined);
      requireCommandStoreBinding(db, journalId);
      return admitCommandAction(db, identity, action);
    },
    assert: async (identity: ExecutionIdentity) => {
      const journalId = await readRuntimeJournalId(root);
      withCommandStore(root, journalId, (db) => assertAdmitted(db, identity));
    },
  };
}
export type CommandAdmission = ReturnType<typeof createCommandAdmission>;
