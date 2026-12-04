import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import {
  createDatabase,
  migrateDatabase,
} from "../../packages/database/dist/index.js";
import { initializeWorkerQueues } from "../../apps/worker/dist/queue-bootstrap.js";
import { assessPostgresCutover } from "../../packages/commands/dist/runtime-cutover.js";
import { inspectFreshPostgres } from "./trusted-inspection.mjs";
import { applicationTask } from "./application-tool.mjs";

test(
  "native inspection SQL matches the application assessment and refuses foreign database authority",
  { skip: !process.env.CONCORD_BOOTSTRAP_TEST_DATABASE_URL },
  async () => {
    const url = process.env.CONCORD_BOOTSTRAP_TEST_DATABASE_URL;
    const admin = createDatabase(url),
      name = `concord_inspection_${randomUUID().replaceAll("-", "")}`;
    let database,
      created = false;
    try {
      await admin.pool.query(`CREATE DATABASE "${name}"`);
      created = true;
      const target = new URL(url);
      target.pathname = `/${name}`;
      await migrateDatabase(target.toString());
      database = createDatabase(target.toString());
      await initializeWorkerQueues({
        executeSql: (sql, values) => database.pool.query(sql, values),
      });
      const expected = {
        installationId: randomUUID(),
        planHash: "a".repeat(64),
        sourceHash: "b".repeat(64),
      };
      await database.pool.query(
        "INSERT INTO pilot_installations(id,plan_hash,source_hash,database_oid,database_system_identifier) SELECT $1,$2,$3,(SELECT oid::text FROM pg_database WHERE datname=current_database()),system_identifier::text FROM pg_control_system()",
        [expected.installationId, expected.planHash, expected.sourceHash],
      );
      const execute = async (sql) => {
        const client = await database.pool.connect();
        try {
          const results = await client.query(sql);
          return JSON.stringify(
            results.find((result) => result.command === "SELECT").rows[0]
              .json_build_object,
          );
        } finally {
          await client.query("ROLLBACK");
          client.release();
        }
      };
      const native = await inspectFreshPostgres(execute, expected);
      const application = await assessPostgresCutover(database.db, true);
      const priorUrl = process.env.DATABASE_ADMIN_URL,
        priorPassword = process.env.DATABASE_ADMIN_PASSWORD;
      try {
        process.env.DATABASE_ADMIN_URL = target.toString();
        process.env.DATABASE_ADMIN_PASSWORD = "private-test-only";
        const identity = await applicationTask({ action: "identity" });
        assert.deepEqual(
          await applicationTask({ action: "identity", database: identity }),
          identity,
        );
        for (const key of ["name", "oid", "system_identifier"])
          await assert.rejects(
            applicationTask({
              action: "identity",
              database: { ...identity, [key]: "foreign" },
            }),
            /application_database_changed/,
          );
      } finally {
        if (priorUrl === undefined) delete process.env.DATABASE_ADMIN_URL;
        else process.env.DATABASE_ADMIN_URL = priorUrl;
        if (priorPassword === undefined)
          delete process.env.DATABASE_ADMIN_PASSWORD;
        else process.env.DATABASE_ADMIN_PASSWORD = priorPassword;
      }
      assert.deepEqual(native.postgres.records, application.records);
      assert.equal(native.postgres.digest, application.digest);
      for (const key of ["installationId", "planHash", "sourceHash"])
        await assert.rejects(
          inspectFreshPostgres(execute, { ...expected, [key]: "foreign" }),
          /inspection_database_authority_changed/,
        );
      await database.pool.query(
        "UPDATE pilot_installations SET database_oid='foreign'",
      );
      await assert.rejects(
        inspectFreshPostgres(execute, expected),
        /inspection_database_authority_changed/,
      );
      await database.pool.query(
        "UPDATE pilot_installations SET database_oid=(SELECT oid::text FROM pg_database WHERE datname=current_database())",
      );
      await database.pool.query(
        "INSERT INTO job_outbox(id,queue,payload) VALUES ($1,'command-cancel','{}')",
        [randomUUID()],
      );
      await assert.rejects(
        inspectFreshPostgres(execute, expected),
        /inspection_postgres_not_fresh/,
      );
      const retained = {
        ...expected,
        database: {
          database: application.metadata.database,
          databaseOid: application.metadata.database_oid,
          systemIdentifier: application.metadata.system_identifier,
        },
      };
      assert.deepEqual(
        (await inspectFreshPostgres(execute, retained, false)).database,
        retained.database,
      );
      await assert.rejects(
        inspectFreshPostgres(
          execute,
          {
            ...retained,
            database: { ...retained.database, databaseOid: "foreign" },
          },
          false,
        ),
        /inspection_database_authority_changed/,
      );
      await database.pool.query(
        "DELETE FROM pgboss.queue WHERE name='penpot-poll'",
      );
      await assert.rejects(
        inspectFreshPostgres(execute, retained, false),
        /inspection_queue_schema_changed/,
      );
    } finally {
      await database?.pool.end();
      if (created) await admin.pool.query(`DROP DATABASE "${name}"`);
      await admin.pool.end();
    }
  },
);
