import { createRunnerApp, type RunnerAppOptions } from "./app.js";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { openCommandStore } from "./command-store.js";

export async function legacyCommandJournal(root: string) {
  const id = crypto.randomUUID();
  const runtime = join(root, "command-runtime");
  await mkdir(runtime);
  await writeFile(join(runtime, "identity"), id, { mode: 0o600 });
  const journal = new DatabaseSync(join(runtime, "runtime.sqlite"));
  journal.exec(`CREATE TABLE identity(id INTEGER PRIMARY KEY,value TEXT);
    INSERT INTO identity VALUES(1,'${id}');
    CREATE TABLE bootstrap(id INTEGER PRIMARY KEY,value TEXT);
    INSERT INTO bootstrap VALUES(1,'{"state":"inventory_finalized","journalId":"${id}","inventoryDigest":"digest"}');
    CREATE TABLE inventory(id INTEGER PRIMARY KEY,digest TEXT);
    INSERT INTO inventory VALUES(1,'digest');
    CREATE TABLE slots(operation TEXT,state TEXT);
    CREATE TABLE executions(id TEXT,phase TEXT,fenced INTEGER,result TEXT)`);
  const state = await openCommandStore(root);
  state.prepare("INSERT INTO runtime_binding VALUES(1,?)").run(id);
  return { state, journal };
}

export function createRunnerAppWithStubAdmission(options: RunnerAppOptions) {
  return createRunnerApp({
    ...options,
    commands: options.commands
      ? {
          ...options.commands,
          admission: options.commands.admission ?? {
            assertReceipt: async () => {},
            assert: async () => {},
            admit: async (_db, _identity, action) => action(),
          },
        }
      : undefined,
  });
}
