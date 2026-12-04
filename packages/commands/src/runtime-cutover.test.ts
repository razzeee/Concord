import { expect, test } from "vitest";
import { createDatabase } from "@concord/database";
import { assessPostgresCutover, cutoverDigest } from "./runtime-cutover.js";
import { createRequire } from "node:module";

test("cutover digests bind row values independent of object property order", () => {
  expect(cutoverDigest({ a: 1, b: { c: 2 } })).toBe(
    cutoverDigest({ b: { c: 2 }, a: 1 }),
  );
  expect(cutoverDigest([{ id: "execution", result: null }])).not.toBe(
    cutoverDigest([]),
  );
  expect(
    cutoverDigest({ availableAt: new Date("2026-09-08T00:00:00Z") }),
  ).not.toBe(cutoverDigest({ availableAt: new Date("2026-09-08T00:00:01Z") }));
});

test.runIf(Boolean(process.env.TEST_DATABASE_URL))(
  "live pg-boss changes are observed even when PostgreSQL command/outbox rows do not change",
  async () => {
    const database = createDatabase(process.env.TEST_DATABASE_URL!);
    const id = crypto.randomUUID();
    let inserted = false;
    try {
      const exists = (
        await database.pool.query(
          "select to_regclass('pgboss.job') is not null as present",
        )
      ).rows[0].present;
      if (!exists) {
        const { PgBoss } = createRequire(
          new URL("../../../apps/worker/package.json", import.meta.url),
        )("pg-boss");
        const boss = new PgBoss(process.env.TEST_DATABASE_URL);
        try {
          await boss.start();
          await boss.createQueue("command-execute");
        } finally {
          await boss.stop();
        }
      }
      const before = await assessPostgresCutover(database.db);
      await database.pool.query(
        "insert into pgboss.job(id,name,data) values($1,'command-execute',$2)",
        [id, JSON.stringify({ operationId: id, policyDecisionId: id })],
      );
      inserted = true;
      const queued = await assessPostgresCutover(database.db);
      expect(queued.records.queue).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ id, state: "created" }),
        ]),
      );
      expect(queued.digest).not.toBe(before.digest);
      await database.pool.query(
        "update pgboss.job set state='active',started_on=now() where id=$1",
        [id],
      );
      expect((await assessPostgresCutover(database.db)).digest).not.toBe(
        queued.digest,
      );
    } finally {
      if (inserted)
        await database.pool.query("delete from pgboss.job where id=$1", [id]);
      await database.pool.end();
    }
  },
);
test.runIf(Boolean(process.env.TEST_DATABASE_URL))(
  "PostgreSQL assessment is repeatable without rewriting existing command authority",
  async () => {
    const database = createDatabase(process.env.TEST_DATABASE_URL!);
    try {
      const first = await assessPostgresCutover(database.db);
      const second = await assessPostgresCutover(database.db);
      expect(first.digest).toBe(second.digest);
      expect(first.metadata).toHaveProperty("database");
    } finally {
      await database.pool.end();
    }
  },
);
