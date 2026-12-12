import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createDatabase } from "../packages/database/dist/index.js";
import {
  initializeGuestJournal,
  verifyRestoredJournal,
} from "../apps/runner/dist/command-bootstrap.js";

const root = process.env.RUNNER_CHECKOUT_ROOT;
const mode = process.argv[2];
if (!root || !["fresh", "upgrade", "verify"].includes(mode))
  throw Error("Set RUNNER_CHECKOUT_ROOT and specify fresh, upgrade or verify");
const { pool } = createDatabase();
try {
  const { rows } =
    await pool.query(`SELECT operation_id,signed_body_digest,completed_at,result IS NOT NULL AS receipt
    FROM command_executions`);
  if (
    rows.some((row) => !row.completed_at) ||
    (
      await pool.query(
        "SELECT 1 FROM command_source_targets WHERE reconciliation!='completed' OR source_cleanup!='completed' LIMIT 1",
      )
    ).rowCount
  )
    throw Error("command_operations_unresolved");
  if (mode === "fresh") {
    if (rows.some((row) => row.receipt))
      throw Error("command_history_requires_restore");
  } else {
    const state = new DatabaseSync(
      join(root, "command-state", "operations.sqlite"),
      { readOnly: true },
    );
    try {
      const retained = state.prepare(
        "SELECT 1 FROM operations WHERE id=? AND digest=? AND result IS NOT NULL",
      );
      for (const row of rows)
        if (
          row.receipt &&
          !retained.get(row.operation_id, row.signed_body_digest)
        )
          throw Error("command_receipt_missing");
    } finally {
      state.close();
    }
  }
  if (mode === "verify") await verifyRestoredJournal(root);
  else await initializeGuestJournal(root, mode);
} finally {
  await pool.end();
}
