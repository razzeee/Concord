import { randomUUID } from "node:crypto";
import { access, lstat, mkdir, rename, writeFile } from "node:fs/promises";
import { isDeepStrictEqual } from "node:util";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  readJournalIdentity,
  requireCommandStoreBinding,
  requireJournalIdentity,
  verifyCommandStore,
} from "./command-admission.js";
import { withCommandLock } from "./command-source-lock.js";
import { openCommandStore } from "./command-store.js";

function requireDrainedStore(state: DatabaseSync) {
  if (
    state
      .prepare(
        `SELECT 1 FROM operations WHERE result IS NULL AND
      (action!='revoke' OR NOT EXISTS (SELECT 1 FROM operations terminal WHERE terminal.id=operations.execution_id AND terminal.result IS NOT NULL))
      UNION ALL SELECT 1 FROM preparation_actions WHERE result IS NULL
      UNION ALL SELECT 1 FROM workbench_dispatch LIMIT 1`,
      )
      .get()
  )
    throw Error("command_operations_unresolved");
}

function requireMatchingReceipts(state: DatabaseSync, journal: DatabaseSync) {
  const saved = journal.prepare(
    "SELECT result FROM guest_runs WHERE id=? AND started=1",
  );
  const operation = state.prepare(
    "SELECT result FROM operations WHERE id=? AND action='execute'",
  );
  for (const row of journal
    .prepare("SELECT id FROM guest_runs WHERE started=1")
    .iterate()) {
    if (!operation.get(row.id!)?.result) throw Error("command_receipt_missing");
  }
  for (const row of state
    .prepare(
      "SELECT id,result FROM operations WHERE action='execute' AND json_extract(result,'$.version')='command-result-v1'",
    )
    .iterate()) {
    const result = saved.get(row.id!)?.result;
    if (typeof result !== "string" || typeof row.result !== "string")
      throw Error("command_receipt_missing");
    const original = JSON.parse(result);
    const retained = JSON.parse(row.result);
    delete original.sourceCleanup;
    delete retained.sourceCleanup;
    if (!isDeepStrictEqual(original, retained))
      throw Error("command_receipt_mismatch");
  }
}

export async function verifyRestoredJournal(root: string) {
  await verifyCommandStore(root, await readJournalIdentity(root));
  const state = new DatabaseSync(
    join(root, "command-state", "operations.sqlite"),
    { readOnly: true },
  );
  try {
    requireDrainedStore(state);
    const journal = new DatabaseSync(
      join(root, "command-runtime", "runtime.sqlite"),
      { readOnly: true },
    );
    try {
      if (
        journal
          .prepare(
            "SELECT 1 FROM guest_runs WHERE started=1 AND result IS NULL LIMIT 1",
          )
          .get()
      )
        throw Error("command_operations_unresolved");
      requireMatchingReceipts(state, journal);
    } finally {
      journal.close();
    }
  } finally {
    state.close();
  }
}

export async function initializeGuestJournal(
  root: string,
  mode: "fresh" | "upgrade",
) {
  await withCommandLock(root, "command-pool-bootstrap", async () => {
    const runtime = join(root, "command-runtime");
    const fresh = mode === "fresh";
    const statePath = join(root, "command-state", "operations.sqlite");
    if (!fresh)
      await Promise.all([
        access(statePath),
        access(join(runtime, "runtime.sqlite")),
      ]);
    const state = fresh
      ? await openCommandStore(root)
      : new DatabaseSync(statePath);
    try {
      state.exec("BEGIN IMMEDIATE");
      const binding = state
        .prepare("SELECT journal_id FROM runtime_binding WHERE id=1")
        .get()?.journal_id;
      const id = fresh ? randomUUID() : await readJournalIdentity(root);
      const directory = fresh ? `${runtime}-${id}` : runtime;
      if (fresh) {
        for (const table of [
          "nonces",
          "operations",
          "execution_admissions",
          "preparation_actions",
          "preparation_fences",
          "workbench_dispatch",
        ])
          if (state.prepare(`SELECT 1 FROM ${table} LIMIT 1`).get())
            throw Error("command_store_not_empty");
        await lstat(runtime).then(
          () => {
            throw Error("command_runtime_exists");
          },
          (error) => {
            if (error.code !== "ENOENT") throw error;
          },
        );
        if (typeof binding === "string") {
          if (!/^[a-f0-9-]{36}$/.test(binding))
            throw Error("command_store_binding_invalid");
          await rename(`${runtime}-${binding}`, runtime);
          await verifyRestoredJournal(root);
          return;
        }
        await mkdir(directory, { mode: 0o700 });
        await writeFile(join(directory, "identity"), id, {
          mode: 0o600,
          flag: "wx",
          flush: true,
        });
        state.prepare("INSERT INTO runtime_binding VALUES(1,?)").run(id);
      } else {
        requireCommandStoreBinding(state, id);
        requireDrainedStore(state);
      }
      const journal = new DatabaseSync(join(directory, "runtime.sqlite"));
      try {
        journal.exec("PRAGMA synchronous=FULL; BEGIN IMMEDIATE");
        if (fresh) {
          journal.exec(
            "CREATE TABLE identity(id INTEGER PRIMARY KEY CHECK(id=1), value TEXT NOT NULL)",
          );
          journal.prepare("INSERT INTO identity VALUES(1,?)").run(id);
        } else {
          requireJournalIdentity(journal, id);
          if (
            !journal
              .prepare(
                `SELECT 1 FROM bootstrap JOIN inventory USING(id)
            WHERE id=1 AND json_extract(value,'$.state')='inventory_finalized'
            AND json_extract(value,'$.journalId')=? AND json_extract(value,'$.inventoryDigest')=digest`,
              )
              .get(id)
          )
            throw Error("command_runtime_journal_lost");
          if (
            journal
              .prepare(
                "SELECT 1 FROM slots WHERE operation IS NOT NULL OR state IN ('leased','quarantined') LIMIT 1",
              )
              .get()
          )
            throw Error("command_operations_unresolved");
          const terminal = state.prepare(
            "SELECT 1 FROM operations WHERE id=? AND action='execute' AND result IS NOT NULL",
          );
          for (const row of journal
            .prepare(
              "SELECT id, phase, fenced, result IS NOT NULL AS collected FROM executions",
            )
            .iterate()) {
            if (row.phase === "absent" && row.fenced) continue;
            if (
              (row.phase !== "absent" &&
                !(row.phase === "complete" && row.collected)) ||
              !terminal.get(row.id!)
            )
              throw Error("command_operations_unresolved");
          }
        }
        journal.exec(`CREATE TABLE guest_binding(id INTEGER PRIMARY KEY CHECK(id=1),journal_id TEXT NOT NULL);
          CREATE TABLE guest_runs(id TEXT PRIMARY KEY,started INTEGER NOT NULL,result TEXT)`);
        if (!fresh)
          journal.exec(`INSERT INTO guest_runs SELECT id,phase='complete',result FROM executions;
          ALTER TABLE bootstrap RENAME TO retired_bootstrap`);
        journal.prepare("INSERT INTO guest_binding VALUES(1,?)").run(id);
        requireMatchingReceipts(state, journal);
        journal.exec("COMMIT");
        state.exec("COMMIT");
      } finally {
        journal.close();
      }
      if (fresh) await rename(directory, runtime);
      await verifyCommandStore(root, id);
    } finally {
      state.close();
    }
  });
}
