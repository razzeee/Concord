import { test, expect } from "vitest";
import {
  createDatabase,
  migrateDatabase,
  pilotInstallations,
} from "@concord/database";
import { randomUUID } from "node:crypto";
import {
  assertPilotAdmission,
  transitionPilotMaintenance,
} from "./maintenance.js";

test.skipIf(!process.env.CONCORD_BOOTSTRAP_TEST_DATABASE_URL)(
  "maintenance waits for admitted transactions and blocks later admissions without expiry takeover",
  async () => {
    const admin = createDatabase(
      process.env.CONCORD_BOOTSTRAP_TEST_DATABASE_URL!,
    );
    const name = `concord_maintenance_${randomUUID().replaceAll("-", "")}`;
    let created = false,
      database: ReturnType<typeof createDatabase> | undefined;
    try {
      await admin.pool.query(`CREATE DATABASE "${name}"`);
      created = true;
      const url = new URL(process.env.CONCORD_BOOTSTRAP_TEST_DATABASE_URL!);
      url.pathname = `/${name}`;
      await migrateDatabase(url.toString());
      database = createDatabase(url.toString());
      const id = randomUUID(),
        env = { CONCORD_INSTALLATION_ID: id };
      await database.db.insert(pilotInstallations).values({
        id,
        planHash: "a".repeat(64),
        sourceHash: "b".repeat(64),
        databaseOid: "1",
        databaseSystemIdentifier: "2",
        phase: "normal",
      });
      let admit!: () => void, finish!: () => void;
      const admitted = new Promise<void>((resolve) => {
        admit = resolve;
      });
      const release = new Promise<void>((resolve) => {
        finish = resolve;
      });
      const first = database.db.transaction(async (tx) => {
        await assertPilotAdmission(tx, undefined, env, async () => {});
        admit();
        await release;
      });
      await admitted;
      let transitioned = false;
      const transition = transitionPilotMaintenance(database.db, {
        id,
        generation: 1,
        phase: "draining",
        owner: null,
      }).then((value) => {
        transitioned = true;
        return value;
      });
      await new Promise((resolve) => setTimeout(resolve, 30));
      expect(transitioned).toBe(false);
      finish();
      await first;
      expect((await transition).phase).toBe("draining");
      await expect(
        database.db.transaction((tx) =>
          assertPilotAdmission(tx, undefined, env, async () => {}),
        ),
      ).rejects.toThrow("command_maintenance");
      await expect(
        transitionPilotMaintenance(database.db, {
          id,
          generation: 1,
          phase: "physical",
          owner: null,
        }),
      ).rejects.toThrow();
      await expect(
        transitionPilotMaintenance(database.db, {
          id,
          generation: 2,
          phase: "normal",
          owner: null,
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
