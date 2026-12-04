import { test, expect, vi } from "vitest";
import { randomUUID } from "node:crypto";
import {
  createDatabase,
  migrateDatabase,
  pilotInstallations,
  jobOutbox,
} from "@concord/database";
import { dispatchOutbox } from "./service.js";
vi.mock("../../../scripts/concord-setup/emergency-gate.mjs", () => ({
  assertEmergencyOpen: async () => 0,
}));

test.skipIf(!process.env.CONCORD_BOOTSTRAP_TEST_DATABASE_URL)(
  "draining dispatches admitted work behind more than 20 unrelated outbox rows",
  async () => {
    const url = process.env.CONCORD_BOOTSTRAP_TEST_DATABASE_URL!;
    const admin = createDatabase(url);
    const name = `concord_drain_${randomUUID().replaceAll("-", "")}`;
    let database: ReturnType<typeof createDatabase> | undefined;
    let created = false;
    try {
      await admin.pool.query(`CREATE DATABASE "${name}"`);
      created = true;
      const target = new URL(url);
      target.pathname = `/${name}`;
      await migrateDatabase(target.toString());
      database = createDatabase(target.toString());
      const installation = randomUUID(),
        operation = randomUUID(),
        admitted = randomUUID();
      vi.stubEnv("CONCORD_INSTALLATION_ID", installation);
      await database.db.insert(pilotInstallations).values({
        id: installation,
        planHash: "a".repeat(64),
        sourceHash: "b".repeat(64),
        databaseOid: "1",
        databaseSystemIdentifier: "2",
        phase: "draining",
        drainOperations: [operation],
      });
      await database.db.insert(jobOutbox).values(
        Array.from({ length: 25 }, () => ({
          id: randomUUID(),
          queue: "context-reindex",
          payload: {},
          createdAt: new Date("2020-01-01"),
        })),
      );
      await database.db.insert(jobOutbox).values({
        id: admitted,
        queue: "command-cancel",
        payload: { executionOperationId: operation },
        createdAt: new Date("2021-01-01"),
      });
      const sent: string[] = [];
      await dispatchOutbox(
        database.db,
        {
          send: async (queue) => {
            sent.push(queue);
            return randomUUID();
          },
        },
        true,
      );
      expect(sent).toEqual(["command-cancel"]);
      expect(
        (
          await database.pool.query(
            "SELECT id FROM job_outbox WHERE dispatched_at IS NOT NULL",
          )
        ).rows,
      ).toEqual([{ id: admitted }]);
      await dispatchOutbox(
        database.db,
        {
          send: async () => {
            throw Error("unadmitted_work_dispatched");
          },
        },
        true,
      );
    } finally {
      vi.unstubAllEnvs();
      await database?.pool.end();
      if (created) await admin.pool.query(`DROP DATABASE "${name}"`);
      await admin.pool.end();
    }
  },
  30000,
);
