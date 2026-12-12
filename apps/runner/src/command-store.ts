import { DatabaseSync } from "node:sqlite";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";

// Shared by route registration and the service-UID, no-listener bootstrap.
export async function openCommandStore(root: string) {
  await mkdir(join(root, "command-state"), { recursive: true, mode: 0o700 });
  const state = new DatabaseSync(
    join(root, "command-state", "operations.sqlite"),
  );
  try {
    state.exec(
      "PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=5000; CREATE TABLE IF NOT EXISTS runtime_binding (id INTEGER PRIMARY KEY CHECK(id=1), journal_id TEXT NOT NULL); CREATE TABLE IF NOT EXISTS execution_admissions (execution_id TEXT PRIMARY KEY, decision TEXT NOT NULL, digest TEXT NOT NULL, body_digest TEXT, descriptor TEXT); CREATE TABLE IF NOT EXISTS nonces (nonce TEXT PRIMARY KEY); CREATE TABLE IF NOT EXISTS operations (id TEXT PRIMARY KEY, execution_id TEXT NOT NULL, action TEXT NOT NULL, digest TEXT NOT NULL, body TEXT NOT NULL, verification_digest TEXT, result TEXT)",
    );
    state.exec(
      "CREATE TABLE IF NOT EXISTS preparation_actions (id TEXT PRIMARY KEY, execution_id TEXT NOT NULL, action TEXT NOT NULL, digest TEXT NOT NULL, binding TEXT NOT NULL, result TEXT); CREATE TABLE IF NOT EXISTS preparation_fences (execution_id TEXT PRIMARY KEY, body TEXT NOT NULL)",
    );
    state.exec(
      "CREATE TABLE IF NOT EXISTS workbench_dispatch (id TEXT PRIMARY KEY, pending_result TEXT)",
    );
    return state;
  } catch (error) {
    state.close();
    throw error;
  }
}
