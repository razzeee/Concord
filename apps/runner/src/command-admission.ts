import { DatabaseSync } from "node:sqlite";
import { open } from "node:fs/promises";
import { constants } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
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

function findAdmission(db: DatabaseSync, executionId: string) {
  return db
    .prepare("SELECT * FROM execution_admissions WHERE execution_id=?")
    .get(executionId) as
    | {
        decision: string;
        digest: string;
        body_digest: string | null;
        descriptor: string | null;
      }
    | undefined;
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
  const row = findAdmission(db, identity.executionOperationId);
  if (
    !row ||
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
  const row = findAdmission(db, identity.executionOperationId);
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

export async function readJournalIdentity(root: string) {
  const file = await open(
    join(root, "command-runtime", "identity"),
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
    return z
      .string()
      .uuid()
      .parse(await file.readFile("utf8"));
  } finally {
    await file.close();
  }
}

export function requireJournalIdentity(db: DatabaseSync, journalId: string) {
  if (
    db.prepare("SELECT value FROM identity WHERE id=1").get()?.value !==
    journalId
  )
    throw new Error("command_runtime_journal_lost");
}

export function requireMatchingReceipt(
  result: unknown,
  retainedResult: unknown,
) {
  if (typeof result !== "string" || typeof retainedResult !== "string")
    throw Error("command_receipt_missing");
  const original = JSON.parse(result);
  const retained = JSON.parse(retainedResult);
  delete original.sourceCleanup;
  delete retained.sourceCleanup;
  if (!isDeepStrictEqual(original, retained))
    throw Error("command_receipt_mismatch");
}

function boundRuntimeJournal(root: string, id: string, readOnly: boolean) {
  const db = new DatabaseSync(join(root, "command-runtime", "runtime.sqlite"), {
    readOnly,
  });
  try {
    requireJournalIdentity(db, id);
    if (
      !db
        .prepare("SELECT 1 FROM guest_binding WHERE id=1 AND journal_id=?")
        .get(id)
    )
      throw Error("command_runtime_journal_lost");
    if (!readOnly) db.exec("PRAGMA synchronous=FULL; PRAGMA busy_timeout=5000");
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

export async function openRuntimeJournal(
  root: string,
  state: DatabaseSync,
  readOnly = false,
) {
  const id = await readJournalIdentity(root);
  requireCommandStoreBinding(state, id);
  return boundRuntimeJournal(root, id, readOnly);
}

async function readRuntimeJournalId(root: string) {
  const id = await readJournalIdentity(root);
  boundRuntimeJournal(root, id, true).close();
  return id;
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
    assertReceipt: async (state: DatabaseSync, id: string, result: string) => {
      using journal = await openRuntimeJournal(root, state, true);
      const saved = journal
        .prepare("SELECT result FROM guest_runs WHERE id=? AND started=1")
        .get(id);
      requireMatchingReceipt(saved?.result, result);
    },
    admit: async (
      db: DatabaseSync,
      identity: ExecutionIdentity,
      action: () => void,
    ) => {
      const journalId = await readRuntimeJournalId(root);
      withCommandStore(root, journalId, () => undefined);
      return transaction(db, () => {
        requireCommandStoreBinding(db, journalId);
        bind(db, identity);
        action();
      });
    },
    assert: async (identity: ExecutionIdentity) => {
      const journalId = await readRuntimeJournalId(root);
      withCommandStore(root, journalId, (db) => assertAdmitted(db, identity));
    },
  };
}
export type CommandAdmission = ReturnType<typeof createCommandAdmission>;
