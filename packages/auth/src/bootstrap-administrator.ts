import { hash } from "argon2";
import { sql } from "drizzle-orm";
import { users, type createDatabase } from "@concord/database";

type Database = Omit<ReturnType<typeof createDatabase>["db"], "$client">;

export async function bootstrapAdministrator(
  db: Database,
  email: string,
  password: string,
) {
  const normalizedEmail = email.trim().toLowerCase();
  if (!normalizedEmail || password.length < 12) {
    throw new Error(
      "A valid email and password of at least 12 characters are required",
    );
  }
  const passwordHash = await hash(password);
  const result = await db.execute<{ created: boolean }>(sql`
    insert into ${users} (email, name, password_hash, is_administrator)
    values (${normalizedEmail}, 'Administrator', ${passwordHash}, true)
    on conflict (lower(email)) do update set is_administrator = true
    returning xmax = 0 as created
  `);
  return result.rows[0]?.created ?? false;
}
