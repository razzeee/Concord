import { test, expect } from "vitest";
import { randomUUID } from "node:crypto";
import { createDatabase, migrateDatabase } from "@concord/database";
import { initializePilotInstallation, bootstrapPilotUsers } from "./pilot.js";

test.skipIf(!process.env.CONCORD_BOOTSTRAP_TEST_DATABASE_URL)(
  "pilot onboarding retains exact users/passwords and never adopts an unrelated email",
  async () => {
    const admin = createDatabase(
      process.env.CONCORD_BOOTSTRAP_TEST_DATABASE_URL!,
    );
    const name = `concord_onboarding_${randomUUID().replaceAll("-", "")}`;
    let created = false,
      database: ReturnType<typeof createDatabase> | undefined;
    try {
      await admin.pool.query(`CREATE DATABASE "${name}"`);
      created = true;
      const url = new URL(process.env.CONCORD_BOOTSTRAP_TEST_DATABASE_URL!);
      url.pathname = `/${name}`;
      await migrateDatabase(url.toString());
      database = createDatabase(url.toString());
      const identity = (
        await database.pool.query(
          "select current_database() as name,(select oid::text from pg_database where datname=current_database()) as oid,(select system_identifier::text from pg_control_system()) as system_identifier",
        )
      ).rows[0];
      const input = {
        id: randomUUID(),
        planHash: "a".repeat(64),
        sourceHash: "b".repeat(64),
        database: identity,
      };
      await initializePilotInstallation(database.db, input);
      const users = await bootstrapPilotUsers(database.db, input.id, {
        administrator: "independent-admin-password",
        reviewer: "independent-reviewer-password",
      });
      const before = (
        await database.pool.query(
          "select id,email,password_hash,is_administrator from users order by email",
        )
      ).rows;
      expect(before.map((row) => [row.email, row.is_administrator])).toEqual([
        ["admin@concord.invalid", true],
        ["reviewer@concord.invalid", false],
      ]);
      expect(
        await bootstrapPilotUsers(database.db, input.id, {
          administrator: "different-admin-password",
          reviewer: "different-reviewer-password",
        }),
      ).toEqual(users);
      expect(
        (
          await database.pool.query(
            "select id,email,password_hash,is_administrator from users order by email",
          )
        ).rows,
      ).toEqual(before);
      await expect(
        initializePilotInstallation(database.db, {
          ...input,
          id: randomUUID(),
        }),
      ).rejects.toThrow();
      await database.pool.query(
        "update users set is_administrator=true where email='reviewer@concord.invalid'",
      );
      await expect(
        bootstrapPilotUsers(database.db, input.id, {
          administrator: "independent-admin-password",
          reviewer: "independent-reviewer-password",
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
