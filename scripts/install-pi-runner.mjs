import { randomUUID } from "node:crypto";
import { lstat, mkdir, open, realpath } from "node:fs/promises";
import { dirname, isAbsolute, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { WorkbenchGuest } from "../packages/agents/dist/workbench-guest.js";
import { createDatabase } from "../packages/database/dist/index.js";
import { assessPostgresCutover } from "../packages/commands/dist/runtime-cutover.js";
import { openCommandStore } from "../apps/runner/dist/command-store.js";
import {
  assertStandalonePiEnvironment,
  installEngineActivation,
  piActivationSchema,
  requireEngineActivation,
} from "../apps/runner/dist/command-engine-state.js";

const root = process.env.RUNNER_CHECKOUT_ROOT,
  image = process.env.CONCORD_WORKBENCH_IMAGE;
assertStandalonePiEnvironment(process.env);
if (
  !root ||
  !isAbsolute(root) ||
  (await realpath(dirname(root))) !== dirname(root) ||
  !image ||
  !process.getuid()
)
  throw Error("Expected a fresh standalone rootless runner");
const parent = await lstat(dirname(root));
if (parent.uid !== process.getuid() || parent.mode & 0o022)
  throw Error("Runner root requires a private service-owned parent");
const guest = await WorkbenchGuest.create(image);
try {
  await guest.run(["git", "--version"]);
} finally {
  await guest.remove();
}

const database = createDatabase();
const pg = await database.pool.connect();
let store;
try {
  await pg.query("BEGIN");
  await pg.query("SET LOCAL lock_timeout='5s'");
  // Serialize installers and keep the fresh evidence stable through publication.
  await pg.query(`LOCK TABLE pi_runner_installations IN EXCLUSIVE MODE`);
  await pg.query(`LOCK TABLE pilot_installations, command_requests, command_policy_decisions, command_executions,
    job_outbox, command_source_targets, command_source_deliveries IN SHARE MODE`);
  if ((await pg.query("SELECT 1 FROM pilot_installations")).rowCount)
    throw Error("Pilot installations require managed setup");
  if (
    (await pg.query("SELECT to_regclass('pgboss.job') AS queue")).rows[0].queue
  )
    await pg.query("LOCK TABLE pgboss.job IN SHARE MODE");
  const assessment = await assessPostgresCutover(database.db, true);
  if (
    Object.values(assessment.records).some(
      (value) => Array.isArray(value) && value.length,
    )
  )
    throw Error("Existing command history requires migration");

  const bound = (
    await pg.query("SELECT activation_id FROM pi_runner_installations")
  ).rows[0];
  let activation;
  const info = await lstat(root).catch((error) => {
    if (error.code !== "ENOENT") throw error;
    return null;
  });
  if (!info) {
    if (bound)
      throw Error("Database already bound to a Pi runner; restore its store");
    await mkdir(root, { mode: 0o700 });
    store = await openCommandStore(root);
    activation = piActivationSchema.parse({
      version: "pi-command-installation-v1",
      activationId: randomUUID(),
      storeId: randomUUID(),
      serviceUid: process.getuid(),
      serviceGid: process.getgid(),
      image: image.replace(/^sha256:/, ""),
      assessmentDigest: assessment.digest,
    });
    installEngineActivation(store, activation, []);
  } else {
    if (
      !info.isDirectory() ||
      info.uid !== process.getuid() ||
      info.mode & 0o077
    )
      throw Error("Invalid existing runner root");
    const path = join(root, "command-state", "operations.sqlite");
    if ((await realpath(path)) !== path)
      throw Error("Invalid signed store path");
    store = new DatabaseSync(path);
    const row = store
      .prepare("SELECT binding FROM engine_activations WHERE id=1")
      .get();
    activation = piActivationSchema.parse(JSON.parse(row.binding));
    if (
      activation.serviceUid !== process.getuid() ||
      activation.serviceGid !== process.getgid() ||
      activation.image !== image.replace(/^sha256:/, "") ||
      activation.assessmentDigest !== assessment.digest ||
      store.prepare("SELECT id FROM operations LIMIT 1").get() ||
      store.prepare("SELECT id FROM preparation_actions LIMIT 1").get()
    )
      throw Error("Runner store is not a matching fresh installation");
  }
  if (bound && bound.activation_id !== activation.activationId)
    throw Error("Pi installation identity conflict");
  for (const path of [join(root, "command-state"), root, dirname(root)]) {
    const directory = await open(path, "r");
    try {
      await directory.sync();
    } finally {
      await directory.close();
    }
  }
  if (!bound)
    await pg.query(
      "INSERT INTO pi_runner_installations(activation_id) VALUES($1)",
      [activation.activationId],
    );
  await pg.query("COMMIT");
  // A lost acknowledgement can resume with the same prepared identities.
  store
    .prepare("UPDATE engine_activations SET state='finalized' WHERE id=1")
    .run();
  requireEngineActivation(store, activation);
  console.log(`RUNNER_PI_INSTALLATION_ID=${activation.activationId}`);
} catch (error) {
  await pg.query("ROLLBACK");
  throw error;
} finally {
  store?.close();
  pg.release();
  await database.pool.end();
}
