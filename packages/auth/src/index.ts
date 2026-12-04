import { createHash, randomBytes } from "node:crypto";
import { hash, verify } from "argon2";
import { and, eq, gt, isNull, ne, sql } from "drizzle-orm";
import {
  normalizeThemeConfig,
  type Capability,
  type WorkspaceRole,
} from "@concord/contracts";
import {
  sessions,
  users,
  workspaceMemberships,
  workspaces,
  type createDatabase,
} from "@concord/database";

export { bootstrapAdministrator } from "./bootstrap-administrator.js";

type Database = ReturnType<typeof createDatabase>["db"];
type SqlExecutor = Pick<Database, "execute">;
const sessionLifetimeMs = 1000 * 60 * 60 * 24 * 14;
export const sessionCookieName = "concord_session";
export const hashToken = (token: string) =>
  createHash("sha256").update(token).digest("hex");

export async function hashPassword(password: string) {
  return hash(password);
}

export async function verifyPassword(passwordHash: string, password: string) {
  return verify(passwordHash, password);
}

export async function authenticatePassword(
  db: Database,
  email: string,
  password: string,
) {
  const [user] = await db
    .select()
    .from(users)
    .where(eq(sql`lower(${users.email})`, email.toLowerCase()))
    .limit(1);
  if (
    !user ||
    user.deactivatedAt !== null ||
    !user.passwordHash ||
    !(await verify(user.passwordHash, password))
  )
    return null;
  return user;
}

export async function createSession(
  db: Pick<Database, "insert">,
  userId: string,
) {
  const token = randomBytes(32).toString("base64url");
  const expiresAt = new Date(Date.now() + sessionLifetimeMs);
  await db
    .insert(sessions)
    .values({ userId, tokenHash: hashToken(token), expiresAt });
  return { token, expiresAt };
}

export async function getSessionUser(db: Database, token: string | undefined) {
  if (!token) return null;
  const [result] = await db
    .select({
      id: users.id,
      email: users.email,
      name: users.name,
      isAdministrator: users.isAdministrator,
      themePreference: users.themePreference,
      themeConfig: users.themeConfig,
      avatarUrl: users.avatarDataUrl,
    })
    .from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .where(
      and(
        eq(sessions.tokenHash, hashToken(token)),
        gt(sessions.expiresAt, new Date()),
        isNull(users.deactivatedAt),
      ),
    )
    .limit(1);
  if (!result) return null;
  return { ...result, themeConfig: normalizeThemeConfig(result.themeConfig) };
}

export async function loadWorkspaceAccess(
  executor: SqlExecutor,
  userId: string,
  workspaceId: string,
  options: { forUpdate?: boolean } = {},
) {
  const lock = options.forUpdate ? sql` for update` : sql``;
  const workspace = await executor.execute<{
    capabilities: Capability[];
    archivedAt: Date | null;
  }>(sql`
    select ${workspaces.capabilities} as capabilities, ${workspaces.archivedAt} as "archivedAt" from ${workspaces}
    where ${workspaces.id} = ${workspaceId} limit 1${lock}
  `);
  if (!workspace.rows[0]) return null;
  const membership = await executor.execute<{
    role: WorkspaceRole;
    aiValidationEnabled: boolean;
  }>(sql`
    select ${workspaceMemberships.role} as role, ${workspaceMemberships.aiValidationEnabled} as "aiValidationEnabled" from ${workspaceMemberships}
    where ${workspaceMemberships.workspaceId} = ${workspaceId} and ${workspaceMemberships.userId} = ${userId}
    limit 1${lock}
  `);
  return membership.rows[0]
    ? {
        ...membership.rows[0],
        capabilities: workspace.rows[0].capabilities,
        archived: workspace.rows[0].archivedAt !== null,
      }
    : null;
}

export async function revokeSession(
  db: Pick<Database, "delete">,
  token: string | undefined,
) {
  if (token)
    await db.delete(sessions).where(eq(sessions.tokenHash, hashToken(token)));
}

export async function revokeUserSessions(
  db: Pick<Database, "delete">,
  userId: string,
  exceptToken?: string,
) {
  if (exceptToken) {
    await db
      .delete(sessions)
      .where(
        and(
          eq(sessions.userId, userId),
          ne(sessions.tokenHash, hashToken(exceptToken)),
        ),
      );
  } else {
    await db.delete(sessions).where(eq(sessions.userId, userId));
  }
}
