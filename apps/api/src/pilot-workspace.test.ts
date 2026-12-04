import { test, expect } from "vitest";
import { randomUUID } from "node:crypto";
import { createDatabase, migrateDatabase } from "@concord/database";
import {
  initializePilotInstallation,
  bootstrapPilotUsers,
} from "../../../packages/auth/dist/pilot.js";
import { createPilotWorkspace } from "./workspace-creation.js";

test.skipIf(!process.env.CONCORD_BOOTSTRAP_TEST_DATABASE_URL)(
  "owned pilot workspace resumes from its receipt and keeps normal provisioning/audit effects",
  async () => {
    const admin = createDatabase(
      process.env.CONCORD_BOOTSTRAP_TEST_DATABASE_URL!,
    );
    const name = `concord_fixture_${randomUUID().replaceAll("-", "")}`;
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
      const id = randomUUID(),
        fixture = randomUUID();
      await initializePilotInstallation(database.db, {
        id,
        planHash: "a".repeat(64),
        sourceHash: "b".repeat(64),
        database: identity,
      });
      await bootstrapPilotUsers(database.db, id, {
        administrator: "owner-password-independent",
        reviewer: "reviewer-password-independent",
      });
      const result = await database.db.transaction((tx) =>
        createPilotWorkspace(tx, id, fixture),
      );
      expect(
        await database.db.transaction((tx) =>
          createPilotWorkspace(tx, id, fixture),
        ),
      ).toEqual(result);
      expect(
        (
          await database.pool.query(
            "select role from workspace_memberships order by role",
          )
        ).rows.map((row) => row.role),
      ).toEqual(["admin", "engineer"]);
      expect(
        (
          await database.pool.query(
            "select count(*)::int as count from job_outbox where queue='workspace-created'",
          )
        ).rows,
      ).toEqual([{ count: 1 }]);
      expect(
        (
          await database.pool.query(
            "select count(*)::int as count from workspace_provisioning",
          )
        ).rows,
      ).toEqual([{ count: 1 }]);
      expect(
        (
          await database.pool.query(
            "select action from audit_events order by id",
          )
        ).rows.map((row) => row.action),
      ).toEqual(["workspace.created", "workspace.member_added"]);
      await database.pool.query(
        "update workspaces set slug='changed-by-operator'",
      );
      await expect(
        database.db.transaction((tx) => createPilotWorkspace(tx, id, fixture)),
      ).rejects.toThrow("pilot_fixture_identity_changed");
    } finally {
      await database?.pool.end();
      if (created) await admin.pool.query(`DROP DATABASE "${name}"`);
      await admin.pool.end();
    }
  },
  30000,
);
