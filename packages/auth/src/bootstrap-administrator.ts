import { hash } from "argon2";
import { sql } from "drizzle-orm";
import { users, type createDatabase } from "@werkli/database";
import { claimHandle, suggestHandle } from "./handles.js";

type Database = Omit<ReturnType<typeof createDatabase>["db"], "$client">;

export async function bootstrapAdministrator(
  db: Database,
  email: string,
  password: string,
  identity?: { origin: string; handle: string },
) {
  const normalizedEmail = email.trim().toLowerCase();
  if (!normalizedEmail || password.length < 12) {
    throw new Error(
      "A valid email and password of at least 12 characters are required",
    );
  }
  const passwordHash = await hash(password);
  return db.transaction(async (tx) => {
    const result = await tx.execute<{ id: string; created: boolean }>(sql`
    insert into ${users} (email, name, password_hash, is_administrator)
    values (${normalizedEmail}, 'Administrator', ${passwordHash}, true)
    on conflict (lower(email)) do update set is_administrator = true
    returning id, xmax = 0 as created
  `);
    const row = result.rows[0];
    if (!row?.created) return false;
    await claimHandle(
      tx,
      row.id,
      identity?.origin ?? process.env.WEB_ORIGIN ?? "http://localhost:5173",
      identity?.handle ?? (await suggestHandle(tx)),
    );
    return true;
  });
}
