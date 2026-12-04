import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { describe, expect, test } from "vitest";
import { createDatabase } from "./index.js";
import { migrateDatabase } from "./migrate-database.js";

type Journal = { entries: Array<{ idx: number; tag: string; when: number }> };

describe("workspace_roles migration", () => {
  test("migration journal timestamps are strictly increasing so Drizzle never skips 0048", () => {
    const journal = JSON.parse(
      readFileSync(
        new URL("../drizzle/meta/_journal.json", import.meta.url),
        "utf8",
      ),
    ) as Journal;
    for (let i = 1; i < journal.entries.length; i++) {
      const prev = journal.entries[i - 1]!;
      const curr = journal.entries[i]!;
      expect(
        curr.when,
        `${curr.tag} must have a timestamp greater than ${prev.tag}`,
      ).toBeGreaterThan(prev.when);
    }
  });

  test.skipIf(!process.env.TEST_DATABASE_URL)(
    "upgrades an existing 0047 database with legacy role rows through 0048",
    async () => {
      const baseUrl = new URL(process.env.TEST_DATABASE_URL!);
      const adminUrl = new URL(baseUrl);
      adminUrl.pathname = "/postgres";
      const tempDbName = `concord_roles_mig_${randomUUID().replaceAll("-", "")}`;
      const tempUrl = new URL(baseUrl);
      tempUrl.pathname = `/${tempDbName}`;
      const admin = createDatabase(adminUrl.toString());
      let created = false;
      let temp: ReturnType<typeof createDatabase> | undefined;
      try {
        await admin.pool.query(`CREATE DATABASE "${tempDbName}"`);
        created = true;
        temp = createDatabase(tempUrl.toString());
        const journal = JSON.parse(
          readFileSync(
            new URL("../drizzle/meta/_journal.json", import.meta.url),
            "utf8",
          ),
        ) as Journal;
        await temp.pool.query(`CREATE SCHEMA IF NOT EXISTS drizzle`);
        await temp.pool.query(`
        CREATE TABLE IF NOT EXISTS drizzle.__drizzle_migrations (
          id serial PRIMARY KEY,
          hash text NOT NULL,
          created_at bigint
        )
      `);
        for (const entry of journal.entries) {
          if (entry.tag === "0048_workspace_roles") break;
          const sqlText = readFileSync(
            new URL(`../drizzle/${entry.tag}.sql`, import.meta.url),
            "utf8",
          );
          for (const stmt of sqlText
            .split("--> statement-breakpoint")
            .map((s) => s.trim())
            .filter(Boolean)) {
            await temp.pool.query(stmt);
          }
          await temp.pool.query(
            `INSERT INTO drizzle.__drizzle_migrations (hash, created_at) VALUES ($1, $2)`,
            [entry.tag, entry.when],
          );
        }
        const wsId = randomUUID();
        await temp.pool.query(
          `INSERT INTO workspaces (id, name, slug) VALUES ($1, 'Legacy', 'legacy')`,
          [wsId],
        );
        const legacyRoles = [
          "owner",
          "product_contributor",
          "designer",
          "engineer",
          "reviewer",
          "viewer",
        ] as const;
        const seededIds: Array<{ id: string; legacy: string }> = [];
        for (const legacy of legacyRoles) {
          const userId = randomUUID();
          seededIds.push({ id: userId, legacy });
          await temp.pool.query(
            `INSERT INTO users (id, email, name, password_hash) VALUES ($1, $2, $3, 'unused')`,
            [userId, `${legacy}@example.test`, legacy],
          );
          await temp.pool.query(
            `INSERT INTO workspace_memberships (workspace_id, user_id, role) VALUES ($1, $2, $3)`,
            [wsId, userId, legacy],
          );
        }

        await migrateDatabase(tempUrl.toString());

        const { rows } = await temp.pool.query<{
          user_id: string;
          role: string;
        }>(
          `SELECT user_id, role::text AS role FROM workspace_memberships WHERE workspace_id = $1`,
          [wsId],
        );
        const roleByUser = new Map(rows.map((row) => [row.user_id, row.role]));
        expect(
          seededIds.map(({ id, legacy }) => [legacy, roleByUser.get(id)]),
        ).toEqual([
          ["owner", "admin"],
          ["product_contributor", "product_owner"],
          ["designer", "designer"],
          ["engineer", "engineer"],
          ["reviewer", "engineer"],
          ["viewer", "viewer"],
        ]);
      } finally {
        await temp?.pool.end();
        if (created)
          await admin.pool.query(
            `DROP DATABASE IF EXISTS "${tempDbName}" WITH (FORCE)`,
          );
        await admin.pool.end();
      }
    },
    30_000,
  );
});
