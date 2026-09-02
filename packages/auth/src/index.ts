import { createHash, randomBytes } from "node:crypto";
import { verify } from "argon2";
import { and, eq, gt, sql } from "drizzle-orm";
import { sessions, users, type createDatabase } from "@concord/database";

export { bootstrapAdministrator } from "./bootstrap-administrator.js";

type Database = ReturnType<typeof createDatabase>["db"];
const sessionLifetimeMs = 1000 * 60 * 60 * 24 * 14;
export const sessionCookieName = "concord_session";
export const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");

export async function authenticatePassword(db: Database, email: string, password: string) {
  const [user] = await db.select().from(users).where(eq(sql`lower(${users.email})`, email.toLowerCase())).limit(1);
  if (!user || !(await verify(user.passwordHash, password))) return null;
  return user;
}

export async function createSession(db: Database, userId: string) {
  const token = randomBytes(32).toString("base64url");
  const expiresAt = new Date(Date.now() + sessionLifetimeMs);
  await db.insert(sessions).values({ userId, tokenHash: hashToken(token), expiresAt });
  return { token, expiresAt };
}

export async function getSessionUser(db: Database, token: string | undefined) {
  if (!token) return null;
  const [result] = await db.select({ id: users.id, email: users.email, name: users.name })
    .from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .where(and(eq(sessions.tokenHash, hashToken(token)), gt(sessions.expiresAt, new Date())))
    .limit(1);
  return result ?? null;
}

export async function revokeSession(db: Database, token: string | undefined) {
  if (token) await db.delete(sessions).where(eq(sessions.tokenHash, hashToken(token)));
}
