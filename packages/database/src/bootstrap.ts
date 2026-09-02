import { hash } from "argon2";
import { eq, sql } from "drizzle-orm";
import { createDatabase, users } from "./index.js";

const email = process.env.BOOTSTRAP_EMAIL?.trim().toLowerCase();
const password = process.env.BOOTSTRAP_PASSWORD;
if (!email || !password || password.length < 12) {
  throw new Error("BOOTSTRAP_EMAIL and BOOTSTRAP_PASSWORD of at least 12 characters are required");
}

const { db, pool } = createDatabase();
const existing = await db.select({ id: users.id }).from(users).where(eq(sql`lower(${users.email})`, email)).limit(1);
if (existing.length === 0) {
  await db.insert(users).values({ email, name: "Administrator", passwordHash: await hash(password) });
  console.log(`Created bootstrap administrator ${email}`);
} else {
  console.log(`Bootstrap administrator ${email} already exists`);
}
await pool.end();
