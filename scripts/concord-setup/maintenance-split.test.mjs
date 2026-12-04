import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, writeFile, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  createDatabase,
  migrateDatabase,
} from "../../packages/database/dist/index.js";
import { transitionPilotMaintenance } from "../../packages/commands/dist/maintenance.js";
import { createMaintenanceController } from "./maintenance-controller.mjs";

test(
  "a committed PostgreSQL physical owner resumes publication for only the same waiting process",
  { skip: !process.env.CONCORD_BOOTSTRAP_TEST_DATABASE_URL, timeout: 30000 },
  async () => {
    const root = await mkdtemp(join(tmpdir(), "concord-split-"));
    const admin = createDatabase(
        process.env.CONCORD_BOOTSTRAP_TEST_DATABASE_URL,
      ),
      name = `concord_split_${randomUUID().replaceAll("-", "")}`;
    let database,
      created = false,
      child,
      exited;
    try {
      await admin.pool.query(`CREATE DATABASE "${name}"`);
      created = true;
      const url = new URL(process.env.CONCORD_BOOTSTRAP_TEST_DATABASE_URL);
      url.pathname = `/${name}`;
      await migrateDatabase(url.toString());
      database = createDatabase(url.toString());
      const id = randomUUID(),
        fixtureId = randomUUID(),
        poolId = randomUUID(),
        operationId = randomUUID();
      await database.pool.query(
        "INSERT INTO pilot_installations(id,plan_hash,source_hash,database_oid,database_system_identifier,phase) VALUES($1,$2,$3,'1','2','draining')",
        [id, "a".repeat(64), "b".repeat(64)],
      );
      const entrypoint = new URL("./physical-entrypoint.mjs", import.meta.url)
        .href;
      child = spawn(
        process.execPath,
        [
          "--input-type=module",
          "-e",
          `import {readProcessIdentity} from ${JSON.stringify(entrypoint)}; const owner=await readProcessIdentity();process.send(owner);process.on('message',published=>{if(Object.keys(owner).some(key=>published[key]!==owner[key]))process.exit(3);process.send(owner);process.disconnect();});`,
        ],
        { stdio: ["ignore", "ignore", "inherit", "ipc"] },
      );
      exited = once(child, "exit");
      const [owner] = await once(child, "message");
      let interrupted = false,
        published = 0;
      const control = createMaintenanceController(
        { installationId: id, poolId },
        {
          emergency: async () => 0,
          application: async (input) => {
            if (input.action === "maintenance")
              return transitionPilotMaintenance(database.db, input.transition);
            const state = (
              await database.pool.query(
                'SELECT id,generation,phase,owner,drain_operations AS "drainOperations" FROM pilot_installations WHERE id=$1',
                [id],
              )
            ).rows[0];
            const unsettled = (
              await database.pool.query(
                "SELECT EXISTS(SELECT 1 FROM command_executions WHERE state IN ('queued','running')) AS value",
              )
            ).rows[0].value;
            return { state, unsettled };
          },
          docker: {},
          publish: async (data) => {
            if (!interrupted) {
              interrupted = true;
              throw Error("native_receipt_not_published");
            }
            await writeFile(
              join(root, "owner.json"),
              JSON.stringify(data.state.owner),
              { mode: 0o600 },
            );
            published++;
            return data.state;
          },
        },
      );
      const input = {
        phase: "physical",
        fixtureId,
        owner,
        host: { pid: child.pid },
        operations: [operationId],
      };
      await assert.rejects(control(input), /native_receipt_not_published/);
      const committed = (
        await database.pool.query(
          "SELECT generation,phase,owner FROM pilot_installations WHERE id=$1",
          [id],
        )
      ).rows[0];
      assert.equal(committed.phase, "physical");
      assert.deepEqual(committed.owner, owner);
      await assert.rejects(
        control({
          ...input,
          owner: { ...owner, startTime: String(Number(owner.startTime) + 1) },
        }),
        /maintenance_owner_changed/,
      );
      assert.equal(published, 0);
      assert.equal((await control(input)).phase, "physical");
      assert.equal(
        (
          await database.pool.query(
            "SELECT generation FROM pilot_installations WHERE id=$1",
            [id],
          )
        ).rows[0].generation,
        committed.generation,
      );
      const resumed = JSON.parse(
        await readFile(join(root, "owner.json"), "utf8"),
      );
      const continued = once(child, "message");
      child.send(resumed);
      assert.deepEqual((await continued)[0], owner);
      assert.deepEqual(await exited, [0, null]);
      assert.equal(published, 1);
    } finally {
      if (child && child.exitCode === null) child.kill();
      if (exited) await exited;
      await database?.pool.end();
      if (created) await admin.pool.query(`DROP DATABASE "${name}"`);
      await admin.pool.end();
      await rm(root, { recursive: true, force: true });
    }
  },
);
