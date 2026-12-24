import { sql } from "drizzle-orm";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { createDatabase } from "./index.js";

export async function migrateDatabase(connectionString: string) {
  const { db, pool } = createDatabase(connectionString);
  try {
    const origin = process.env.WEB_ORIGIN ?? "http://localhost:5173";
    await db.transaction(async (tx) => {
      await tx.execute(
        sql`select set_config('werkli.web_origin', ${origin}, true)`,
      );
      await migrate(tx, {
        migrationsFolder: new URL("../drizzle", import.meta.url).pathname,
      });
    });
  } finally {
    await pool.end();
  }
}

export async function backfillWorkspaceOwners(
  db: ReturnType<typeof createDatabase>["db"],
) {
  await db.transaction(async (tx) => {
    await tx.execute(sql`
      insert into workspace_owners (workspace_id, user_id)
      select m.workspace_id, m.user_id
      from workspace_memberships m
      join users u on u.id = m.user_id
      left join workspace_owners o on o.workspace_id = m.workspace_id
      where o.workspace_id is null and 'admin' = any(m.roles)
        and u.deactivated_at is null
        and coalesce(
          (
            select bool_and(a.actor_id is not distinct from m.user_id)
            from audit_events a
            where a.workspace_id = m.workspace_id
              and a.action = 'workspace.created' and a.outcome = 'succeeded'
          ),
          not exists (
            select 1 from workspace_memberships other
            where other.workspace_id = m.workspace_id
              and other.user_id <> m.user_id and 'admin' = any(other.roles)
          )
        )
      on conflict (workspace_id) do nothing
    `);
    const unresolved = await tx.execute<{ id: string }>(sql`
      select w.id from workspaces w
      left join workspace_owners o on o.workspace_id = w.id
      where o.workspace_id is null order by w.id
    `);
    if (unresolved.rows.length)
      throw new Error(
        `Ambiguous workspace ownership: ${unresolved.rows.map(({ id }) => id).join(", ")}`,
      );
  });
}
