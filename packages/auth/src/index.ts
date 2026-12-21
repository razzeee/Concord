import { createHash, createHmac, randomBytes } from "node:crypto";
import { hash, verify } from "argon2";
import { and, eq, gt, inArray, isNull, ne, sql } from "drizzle-orm";
import {
  normalizeThemeConfig,
  type Capability,
  type OrganizationRole,
  type ImpersonationActor,
  type User,
  type WorkspaceRole,
} from "@werkli/contracts";
import {
  sessions,
  users,
  workspaceMemberships,
  workspaceAvailable,
  workspaces,
  type createDatabase,
} from "@werkli/database";
import { verifyRepositoryAccess } from "./repository-access.js";

export function federationPassphrase(secret: string, identifier: string) {
  const key = Buffer.from(secret, "base64");
  if (key.length !== 32) throw new Error("Missing encryption key");
  return createHmac("sha256", key).update(`federation:${identifier}`).digest();
}
export * from "./repository-access.js";
export { activateRepositoryAccess } from "./repository-activation.js";

export { bootstrapAdministrator } from "./bootstrap-administrator.js";

type Database = ReturnType<typeof createDatabase>["db"];
type SqlExecutor = Pick<Database, "execute">;
const sessionLifetimeMs = 1000 * 60 * 60 * 24 * 14;
export const impersonationLifetimeMs = 1000 * 60 * 60;
export const sessionCookieName = "werkli_session";
export const hashToken = (token: string) =>
  createHash("sha256").update(token).digest("hex");

export type SessionUser = Omit<User, "avatarUrl"> & {
  avatarUrl: string | null;
};

export type SessionImpersonation = {
  impersonator: ImpersonationActor;
  originalSessionId: string;
  expiresAt: Date;
};

export type SessionContext = {
  sessionId: string;
  user: SessionUser;
  impersonation: SessionImpersonation | null;
};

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
  if (!user?.passwordHash || user.deactivatedAt !== null) {
    await hash(password);
    return null;
  }
  return (await verify(user.passwordHash, password)) ? user : null;
}

export async function createSession(
  db: Pick<Database, "insert">,
  userId: string,
) {
  const token = randomBytes(32).toString("base64url");
  const expiresAt = new Date(Date.now() + sessionLifetimeMs);
  const [created] = await db
    .insert(sessions)
    .values({ userId, tokenHash: hashToken(token), expiresAt })
    .returning({ id: sessions.id });
  return { id: created!.id, token, expiresAt };
}

export async function createImpersonationSession(
  db: Pick<Database, "insert">,
  input: {
    originalSessionId: string;
    impersonatorId: string;
    targetUserId: string;
  },
) {
  const token = randomBytes(32).toString("base64url");
  const expiresAt = new Date(Date.now() + impersonationLifetimeMs);
  const [created] = await db
    .insert(sessions)
    .values({
      userId: input.targetUserId,
      tokenHash: hashToken(token),
      impersonatorId: input.impersonatorId,
      originalSessionId: input.originalSessionId,
      expiresAt,
    })
    .returning({ id: sessions.id });
  return { id: created!.id, token, expiresAt };
}

export async function getSessionContext(
  db: Pick<Database, "select">,
  token: string | undefined,
  options: { forShare?: boolean } = {},
): Promise<SessionContext | null> {
  if (!token) return null;
  const now = new Date();
  const query = db
    .select({
      sessionId: sessions.id,
      impersonatorId: sessions.impersonatorId,
      originalSessionId: sessions.originalSessionId,
      expiresAt: sessions.expiresAt,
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
        gt(sessions.expiresAt, now),
        isNull(users.deactivatedAt),
      ),
    )
    .limit(1);
  const [result] = await (options.forShare ? query.for("share") : query);
  if (!result) return null;

  const user: SessionUser = {
    id: result.id,
    email: result.email,
    name: result.name,
    isAdministrator: result.isAdministrator,
    themePreference: result.themePreference,
    themeConfig: normalizeThemeConfig(result.themeConfig),
    avatarUrl: result.avatarUrl ?? null,
  };

  if (result.impersonatorId || result.originalSessionId) {
    if (
      !result.impersonatorId ||
      !result.originalSessionId ||
      user.isAdministrator
    ) {
      return null;
    }
    const originalQuery = db
      .select({
        sessionId: sessions.id,
        id: users.id,
        email: users.email,
        name: users.name,
        isAdministrator: users.isAdministrator,
      })
      .from(sessions)
      .innerJoin(users, eq(users.id, sessions.userId))
      .where(
        and(
          eq(sessions.id, result.originalSessionId),
          eq(sessions.userId, result.impersonatorId),
          isNull(sessions.impersonatorId),
          gt(sessions.expiresAt, now),
          isNull(users.deactivatedAt),
        ),
      )
      .limit(1);
    const [original] = await (options.forShare
      ? originalQuery.for("share")
      : originalQuery);
    if (!original || !original.isAdministrator) return null;

    return {
      sessionId: result.sessionId,
      user,
      impersonation: {
        impersonator: {
          id: original.id,
          email: original.email,
          name: original.name,
        },
        originalSessionId: original.sessionId,
        expiresAt: result.expiresAt,
      },
    };
  }

  return { sessionId: result.sessionId, user, impersonation: null };
}

export async function getSessionUser(db: Database, token: string | undefined) {
  const context = await getSessionContext(db, token);
  return context?.user ?? null;
}

type AccessOptions = {
  forUpdate?: boolean | "no key";
  forShare?: boolean;
  includeOrganization?: boolean;
};

export async function loadWorkspaceAccess(
  executor: SqlExecutor,
  userId: string,
  workspaceId: string,
  options: AccessOptions = {},
) {
  const access = await loadWorkspaceMembership(
    executor,
    userId,
    workspaceId,
    options,
  );
  return access && (await verifyRepositoryAccess(executor, userId, workspaceId))
    ? access
    : null;
}

export async function loadWorkspaceMembership(
  executor: SqlExecutor,
  userId: string,
  workspaceId: string,
  options: AccessOptions = {},
) {
  const lock =
    options.forUpdate === "no key"
      ? sql` for no key update`
      : options.forUpdate
        ? sql` for update`
        : options.forShare
          ? sql` for share`
          : sql``;
  const organization = options.includeOrganization
    ? sql`(select m.role from workspace_owners o join organization_memberships m on m.organization_id=o.organization_id
       where o.workspace_id=${workspaces.id} and m.user_id=${userId}${lock})`
    : sql`null`;
  const workspace = await executor.execute<{
    capabilities: Capability[];
    organizationRole: OrganizationRole | null;
    archivedAt: Date | null;
  }>(sql`
    select ${workspaces.capabilities} as capabilities, ${workspaces.archivedAt} as "archivedAt",
      ${organization} as "organizationRole"
    from ${workspaces}
    where ${workspaces.id} = ${workspaceId}
      and ${workspaceAvailable(workspaces.id)}
      and exists (select 1 from ${users} where ${users.id}=${userId} and not ${users.suspended}${options.forUpdate || options.forShare ? sql` for share` : sql``})
    limit 1${lock}
  `);
  if (!workspace.rows[0]) return null;
  const membership = await executor.execute<{
    roles: WorkspaceRole[];
    aiValidationEnabled: boolean;
  }>(sql`
    select to_json(${workspaceMemberships.roles}) as roles, ${workspaceMemberships.aiValidationEnabled} as "aiValidationEnabled" from ${workspaceMemberships}
    where ${workspaceMemberships.workspaceId} = ${workspaceId} and ${workspaceMemberships.userId} = ${userId}
    limit 1${lock}
  `);
  const organizationRole = workspace.rows[0].organizationRole;
  return membership.rows[0] || organizationRole
    ? {
        roles: membership.rows[0]?.roles ?? ["viewer" as const],
        inheritedOnly: !membership.rows[0],
        aiValidationEnabled: membership.rows[0]?.aiValidationEnabled ?? false,
        organizationRole,
        capabilities: workspace.rows[0].capabilities,
        archived: workspace.rows[0].archivedAt !== null,
      }
    : null;
}

export async function revokeSession(
  db: Pick<Database, "select" | "delete">,
  token: string | undefined,
) {
  if (!token) return;
  const tokenHash = hashToken(token);
  const [session] = await db
    .select({
      id: sessions.id,
      originalSessionId: sessions.originalSessionId,
    })
    .from(sessions)
    .where(eq(sessions.tokenHash, tokenHash))
    .limit(1);
  if (!session) return;
  const ids = session.originalSessionId
    ? [session.id, session.originalSessionId]
    : [session.id];
  await db.delete(sessions).where(inArray(sessions.id, ids));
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
