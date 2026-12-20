import { createHash } from "node:crypto";
import { and, eq, isNull } from "drizzle-orm";
import { loadWorkspaceAccess } from "@werkli/auth";
import type {
  WorkspaceAccessTokenScope,
  WorkspaceAction,
} from "@werkli/contracts";
import { createDatabase, users, workspaceAccessTokens } from "@werkli/database";
import { decideWorkspaceAction } from "@werkli/policy";

type Database = ReturnType<typeof createDatabase>["db"];

export const WORKSPACE_ACCESS_TOKEN_PREFIX = "werkli_pat_";

export function isWorkspaceAccessTokenBearer(
  authorizationHeader: string | undefined,
): boolean {
  return (
    typeof authorizationHeader === "string" &&
    (authorizationHeader.startsWith(
      `Bearer ${WORKSPACE_ACCESS_TOKEN_PREFIX}`,
    ) ||
      authorizationHeader.startsWith("Bearer concord_pat_"))
  );
}

export type WorkspaceAccessTokenAuthResult =
  | {
      ok: true;
      user: {
        id: string;
        email: string;
        name: string;
        isAdministrator: boolean;
        themePreference: "system" | "light" | "dark";
        themeConfig: unknown;
        avatarUrl: string | null;
      };
      workspaceId: string;
      access: NonNullable<Awaited<ReturnType<typeof loadWorkspaceAccess>>>;
      token: {
        id: string;
        scopes: WorkspaceAccessTokenScope[];
      };
    }
  | {
      ok: false;
      status: 401 | 403 | 404;
      code: string;
      message: string;
    };

export async function authenticateWorkspaceAccessToken(
  db: Database,
  input: {
    workspaceId: string;
    authorizationHeader: string | undefined;
    requiredScope: WorkspaceAccessTokenScope;
    requiredAction: WorkspaceAction;
  },
): Promise<WorkspaceAccessTokenAuthResult> {
  if (
    typeof input.authorizationHeader !== "string" ||
    !isWorkspaceAccessTokenBearer(input.authorizationHeader)
  ) {
    return {
      ok: false,
      status: 401,
      code: "unauthorized",
      message: "Sign in to continue",
    };
  }

  const raw = input.authorizationHeader.slice("Bearer ".length).trim();
  const tokenHash = createHash("sha256").update(raw).digest("hex");

  const [row] = await db
    .select({
      token: workspaceAccessTokens,
      user: users,
    })
    .from(workspaceAccessTokens)
    .innerJoin(users, eq(workspaceAccessTokens.userId, users.id))
    .where(
      and(
        eq(workspaceAccessTokens.tokenHash, tokenHash),
        eq(workspaceAccessTokens.workspaceId, input.workspaceId),
        isNull(workspaceAccessTokens.revokedAt),
        isNull(users.deactivatedAt),
      ),
    )
    .limit(1);

  if (!row) {
    return {
      ok: false,
      status: 401,
      code: "unauthorized",
      message: "Invalid or revoked workspace access token",
    };
  }

  if (row.token.expiresAt && row.token.expiresAt.getTime() <= Date.now()) {
    return {
      ok: false,
      status: 401,
      code: "token_expired",
      message: "Workspace access token has expired",
    };
  }

  if (!row.token.scopes.includes(input.requiredScope)) {
    return {
      ok: false,
      status: 403,
      code: "insufficient_scope",
      message: `Workspace access token requires the ${input.requiredScope} scope`,
    };
  }

  const access = await loadWorkspaceAccess(db, row.user.id, input.workspaceId);
  if (!access) {
    return {
      ok: false,
      status: 404,
      code: "not_found",
      message: "Workspace was not found",
    };
  }

  if (access.archived) {
    return {
      ok: false,
      status: 403,
      code: "workspace_archived",
      message:
        "This workspace is archived. Restore it before using access tokens.",
    };
  }

  const decision = decideWorkspaceAction(
    access.roles,
    access.capabilities,
    input.requiredAction,
    access.archived,
  );
  if (decision.outcome !== "allow") {
    return {
      ok: false,
      status: 403,
      code: decision.reason,
      message:
        decision.reason === "capability_disabled"
          ? "This workspace capability is disabled"
          : "Your current workspace role does not allow this action",
    };
  }

  await db
    .update(workspaceAccessTokens)
    .set({ lastUsedAt: new Date() })
    .where(eq(workspaceAccessTokens.id, row.token.id));

  return {
    ok: true,
    user: {
      ...row.user,
      avatarUrl: row.user.avatarDataUrl ?? null,
    },
    workspaceId: input.workspaceId,
    access,
    token: {
      id: row.token.id,
      scopes: row.token.scopes,
    },
  };
}
