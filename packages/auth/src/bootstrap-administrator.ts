import { hash } from "argon2";
import { users, type createDatabase } from "@concord/database";

type Database = ReturnType<typeof createDatabase>["db"];

export async function bootstrapAdministrator(db: Database, email: string, password: string) {
  const normalizedEmail = email.trim().toLowerCase();
  if (!normalizedEmail || password.length < 12) {
    throw new Error("A valid email and password of at least 12 characters are required");
  }
  const inserted = await db.insert(users).values({
    email: normalizedEmail,
    name: "Administrator",
    passwordHash: await hash(password),
  }).onConflictDoNothing().returning({ id: users.id });
  return inserted.length === 1;
}
