import { test, expect, vi } from "vitest";
import { initializeWorkerQueues } from "./queue-bootstrap.js";
import { createDatabase } from "@concord/database";
import { randomUUID } from "node:crypto";

test("queue bootstrap uses supported SQL and queue API without starting consumers or timers", async () => {
  const executeSql = vi.fn(async (_sql: string) => ({ rows: [] }));
  const createQueue = vi.fn(async () => {});
  await initializeWorkerQueues({ executeSql }, { createQueue });
  expect(executeSql).toHaveBeenCalledTimes(1);
  expect(executeSql.mock.calls[0]?.[0]).toContain("CREATE SCHEMA");
  expect(createQueue).toHaveBeenCalledWith("command-execute", {
    retryLimit: 1000,
    retryDelay: 10,
  });
  expect(createQueue).toHaveBeenCalledWith("command-source-reconcile", {
    retryLimit: 2,
    retryDelay: 10,
  });
  expect(createQueue).toHaveBeenCalledWith("penpot-synchronize", {
    retryLimit: 2,
    retryDelay: 10,
    retryBackoff: true,
  });
  expect(createQueue).toHaveBeenCalledWith("penpot-webhook", {
    retryLimit: 2,
    retryDelay: 10,
  });
  expect(createQueue).toHaveBeenCalledWith("penpot-poll", {
    retryLimit: 2,
    retryDelay: 10,
  });
  expect(createQueue).toHaveBeenCalledWith("analysis-dispatch-cleanup", {
    retryLimit: 2,
    retryDelay: 10,
  });
  expect(createQueue).toHaveBeenCalledWith("penpot-document-cleanup", {
    retryLimit: 2,
    retryDelay: 10,
  });
  expect(createQueue).toHaveBeenCalledWith("command-output-cleanup", {
    retryLimit: 2,
    retryDelay: 10,
  });
  expect(createQueue).toHaveBeenCalledWith("workspace-event-cleanup", {
    retryLimit: 2,
    retryDelay: 10,
  });
  expect(createQueue).toHaveBeenCalledWith("workspace-import", {
    retryLimit: 1,
    expireInSeconds: 720,
    heartbeatSeconds: 30,
  });
  expect(createQueue).toHaveBeenCalledWith("import-credential-sweep", {
    retryLimit: 1,
    retryDelay: 10,
  });
  expect(createQueue).toHaveBeenCalledWith("schedule-sweep", {
    retryLimit: 2,
    retryDelay: 10,
  });
  expect(createQueue).toHaveBeenCalledTimes(23);
});

test.skipIf(!process.env.CONCORD_BOOTSTRAP_TEST_DATABASE_URL)(
  "fresh PostgreSQL receives real PgBoss schema/queues and no jobs",
  async () => {
    const url = process.env.CONCORD_BOOTSTRAP_TEST_DATABASE_URL!;
    const admin = createDatabase(url);
    const name = `concord_bootstrap_${randomUUID().replaceAll("-", "")}`;
    let created = false;
    let database: ReturnType<typeof createDatabase> | undefined;
    try {
      await admin.pool.query(`CREATE DATABASE "${name}"`);
      created = true;
      const target = new URL(url);
      target.pathname = `/${name}`;
      database = createDatabase(target.toString());
      await initializeWorkerQueues({
        executeSql: (text, values) => database!.pool.query(text, values),
      });
      expect(
        (
          await database.pool.query(
            "SELECT count(*)::int AS count FROM pgboss.job",
          )
        ).rows,
      ).toEqual([{ count: 0 }]);
      expect(
        (
          await database.pool.query(
            "SELECT name FROM pgboss.queue WHERE name LIKE 'command-%' ORDER BY name",
          )
        ).rows.map((row) => row.name),
      ).toEqual([
        "command-cancel",
        "command-execute",
        "command-output-cleanup",
        "command-review-expire",
        "command-source-reconcile",
      ]);
      await expect(
        initializeWorkerQueues({
          executeSql: (text, values) => database!.pool.query(text, values),
        }),
      ).rejects.toThrow();
    } finally {
      await database?.pool.end();
      if (created) await admin.pool.query(`DROP DATABASE "${name}"`);
      await admin.pool.end();
    }
  },
  30000,
);
