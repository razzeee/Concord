import { createHash, randomBytes } from "node:crypto";
import { createTransport } from "nodemailer";
import { recordAudit } from "@concord/audit";
import { readPolicy, requireSignup } from "./registration.js";
import { isLastOrganizationOwner } from "./organization-owners.js";
import { revokeWorkspaceAccess } from "./revoke-workspace-access.js";
import {
  createImpersonationSession,
  getSessionContext,
  getSessionUser,
  hashPassword,
  revokeUserSessions,
  sessionCookieName,
} from "@concord/auth";
import {
  adminOidcProviderSchema,
  adminUserOidcIdentitySchema,
  adminUserSchema,
  adminUsersResponseSchema,
  changeSuspensionSchema,
  createAdminUserSchema,
  inviteUserSchema,
  invitationOverviewSchema,
  invitationPolicySchema,
  acceptInvitationSchema,
  idSchema,
  linkOidcIdentitySchema,
  normalizeThemeConfig,
  requestSignupSchema,
  registrationPolicySchema,
  reportDecisionSchema,
  saveRegistrationPolicySchema,
  saveAdminOidcProviderSchema,
  sessionSchema,
  startImpersonationSchema,
  unlinkOidcIdentitySchema,
  updateAdminUserSchema,
} from "@concord/contracts";
import {
  abuseReports,
  organizations,
  workspaces,
  workspaceOwners,
  publicStoryRevisions,
  publicStoryVisible,
  oidcIdentities,
  accountInvitations,
  invitationPolicy,
  oidcProviders,
  registrationPolicy,
  signupPolicy,
  signupVerifications,
  users,
  type createDatabase,
} from "@concord/database";
import { encryptRepositoryCredential } from "@concord/git";
import { decideSystemAction } from "@concord/policy";
import { and, asc, desc, eq, isNull, sql } from "drizzle-orm";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { isOidcHttpsReady, oidcCallbackUrl, type OidcOptions } from "./oidc.js";

type Database = ReturnType<typeof createDatabase>["db"];

class AdminHttpError extends Error {
  constructor(
    public statusCode: number,
    public errorCode: string,
    message: string,
  ) {
    super(message);
  }
}

function isUniqueViolation(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  if ("code" in error && error.code === "23505") return true;
  if (
    "cause" in error &&
    error.cause &&
    typeof error.cause === "object" &&
    "code" in error.cause
  ) {
    return error.cause.code === "23505";
  }
  return false;
}

function parseUserId(params: unknown): string {
  const userId = (params as { userId?: string }).userId ?? "";
  if (!idSchema.safeParse(userId).success) {
    throw new AdminHttpError(400, "invalid_user_id", "User ID is invalid");
  }
  return userId;
}

export async function readInvitationPolicy(executor: Pick<Database, "select">) {
  const [policy] = await executor
    .select({
      paused: invitationPolicy.paused,
      revision: invitationPolicy.revision,
    })
    .from(invitationPolicy)
    .where(eq(invitationPolicy.singleton, 1))
    .for("share");
  if (!policy)
    throw new AdminHttpError(
      503,
      "invitations_unavailable",
      "Concord could not read the invitation setting.",
    );
  return policy;
}

export function registerAdminRoutes(
  app: FastifyInstance,
  db: Database,
  options: {
    registrationMode?: string | undefined;
    smtpUrl?: string | undefined;
    smtpFrom?: string | undefined;
    oidc?: OidcOptions | undefined;
    webOrigin: string;
    cookieSecure: boolean;
    repositoryEncryptionKey: string;
  },
  moderation: {
    withdraw: (
      tx: Parameters<Parameters<Database["transaction"]>[0]>[0],
      workspaceId: string,
      actorId: string,
      requestId: string,
    ) => Promise<void>;
    stop: (workspaceIds: string[], actorId: string) => Promise<void>;
  },
) {
  const callbackUrl = oidcCallbackUrl(options.webOrigin);
  const httpsReady = isOidcHttpsReady(options);

  async function requireAdministrator(
    request: FastifyRequest,
    reply: FastifyReply,
  ) {
    const user = await getSessionUser(db, request.cookies[sessionCookieName]);
    if (!user) {
      await reply.code(401).send({
        error: {
          code: "unauthorized",
          message: "Sign in to continue",
          requestId: request.id,
        },
      });
      return null;
    }
    const decision = decideSystemAction(user.isAdministrator, "system.operate");
    if (decision.outcome !== "allow") {
      throw new AdminHttpError(
        403,
        decision.reason,
        "Administrator access is required",
      );
    }
    return user;
  }

  function formatOidcProvider(
    row: typeof oidcProviders.$inferSelect | undefined,
  ) {
    if (options.oidc) {
      return adminOidcProviderSchema.parse({
        source: "environment",
        enabled: true,
        issuer: options.oidc.issuer,
        clientId: options.oidc.clientId,
        clientSecretConfigured: true,
        autoProvisionUsers: false,
        allowedEmailDomains: [],
        callbackUrl,
        httpsReady,
        updatedAt: null,
      });
    }
    if (!row) {
      return adminOidcProviderSchema.parse({
        source: "none",
        enabled: false,
        issuer: null,
        clientId: null,
        clientSecretConfigured: false,
        autoProvisionUsers: true,
        allowedEmailDomains: [],
        callbackUrl,
        httpsReady,
        updatedAt: null,
      });
    }
    return adminOidcProviderSchema.parse({
      source: "database",
      enabled: row.enabled,
      issuer: row.issuer,
      clientId: row.clientId,
      clientSecretConfigured: Boolean(row.clientSecretEncrypted),
      autoProvisionUsers: row.autoProvisionUsers,
      allowedEmailDomains: row.allowedEmailDomains,
      callbackUrl,
      httpsReady,
      updatedAt: row.updatedAt.toISOString(),
    });
  }

  app.get("/api/admin/auth/registration", async (request, reply) => {
    if (!(await requireAdministrator(request, reply))) return;
    return readPolicy(db, options.registrationMode);
  });

  app.get("/api/admin/auth/signup", async (request, reply) => {
    if (!(await requireAdministrator(request, reply))) return;
    const [policy] = await db
      .select({ paused: signupPolicy.paused, revision: signupPolicy.revision })
      .from(signupPolicy)
      .where(eq(signupPolicy.singleton, 1));
    if (!policy)
      throw new AdminHttpError(
        503,
        "signup_unavailable",
        "Concord could not read the signup setting.",
      );
    return policy;
  });

  app.put("/api/admin/auth/signup", async (request, reply) => {
    const actor = await requireAdministrator(request, reply);
    if (!actor) return;
    const { paused, revision } = invitationPolicySchema.parse(request.body);
    await db.transaction(async (tx) => {
      const [saved] = await tx
        .update(signupPolicy)
        .set({ paused, revision: revision + 1 })
        .where(eq(signupPolicy.revision, revision))
        .returning();
      if (!saved)
        throw new AdminHttpError(
          409,
          "signup_policy_changed",
          "Signup changed. Check the current setting and try again.",
        );
      await recordAudit(tx, {
        workspaceId: null,
        actorId: actor.id,
        action: paused ? "admin.signup_paused" : "admin.signup_resumed",
        targetType: "signup_policy",
        targetId: "singleton",
        requestId: request.id,
        outcome: "succeeded",
        metadata: { revision: revision + 1 },
      });
    });
    return reply.code(204).send();
  });

  app.post("/api/auth/signup/request", async (request, reply) => {
    const { email, version } = requestSignupSchema.parse(request.body);
    await requireSignup(db, options.registrationMode, version);
    if (
      !options.smtpUrl ||
      !/^smtps?:\/\//.test(options.smtpUrl) ||
      !options.smtpFrom
    )
      throw new AdminHttpError(
        503,
        "smtp_unavailable",
        "Email verification is unavailable. Contact your administrator.",
      );
    const token = randomBytes(32).toString("base64url");
    const link = new URL(`/login#verify=${token}`, options.webOrigin);
    const [existing] = await db
      .select({ id: users.id })
      .from(users)
      .where(sql`lower(${users.email}) = ${email}`);
    try {
      await createTransport(options.smtpUrl).sendMail({
        from: options.smtpFrom,
        to: email,
        subject: "Your Concord account",
        text: existing
          ? `You already have an account at ${link.host}. Sign in at ${link.origin}/login.`
          : `Verify your email address and create your Concord account at ${link.host}.\n\n${link.href}\n\nThis link expires in 30 minutes. If you did not request it, ignore this message.`,
      });
    } catch {
      throw new AdminHttpError(
        503,
        "delivery_failed",
        "Concord could not send the email. Try again later.",
      );
    }
    if (!existing)
      await db.transaction(async (tx) => {
        await tx
          .delete(signupVerifications)
          .where(sql`${signupVerifications.expiresAt} <= clock_timestamp()`);
        await tx.insert(signupVerifications).values({
          email,
          version,
          tokenHash: createHash("sha256").update(token).digest("hex"),
          expiresAt: sql`clock_timestamp() + interval '30 minutes'`,
        });
        await requireSignup(tx, options.registrationMode, version);
      });
    return reply.code(204).send();
  });

  app.post("/api/auth/signup/verify", async (request, reply) => {
    const { email, name, password, token } = acceptInvitationSchema.parse(
      request.body,
    );
    const invalid = new AdminHttpError(
      400,
      "invalid_verification",
      "Check your email address or request a new link.",
    );
    const matches = and(
      eq(signupVerifications.email, email),
      eq(
        signupVerifications.tokenHash,
        createHash("sha256").update(token).digest("hex"),
      ),
      sql`${signupVerifications.expiresAt} > clock_timestamp()`,
    );
    const [pending] = await db
      .select()
      .from(signupVerifications)
      .where(matches);
    if (!pending) throw invalid;
    await requireSignup(db, options.registrationMode, pending.version);
    const passwordHash = await hashPassword(password);
    await db.transaction(async (tx) => {
      const [claimed] = await tx
        .delete(signupVerifications)
        .where(matches)
        .returning();
      if (!claimed) throw invalid;
      const [user] = await tx
        .insert(users)
        .values({ email, name, passwordHash })
        .onConflictDoNothing()
        .returning({ id: users.id });
      if (!user) throw invalid;
      await recordAudit(tx, {
        workspaceId: null,
        actorId: user.id,
        action: "account.signup_verified",
        targetType: "user",
        targetId: user.id,
        requestId: request.id,
        outcome: "succeeded",
        metadata: {},
      });
      await requireSignup(tx, options.registrationMode, claimed.version);
    });
    return reply.code(204).send();
  });

  async function requireInvitations(
    executor: Pick<Database, "select">,
    expected?: string,
  ) {
    const registration = await readPolicy(executor, options.registrationMode);
    if (registration.mode === "closed") {
      throw new AdminHttpError(
        403,
        "registration_closed",
        "Registration is closed.",
      );
    }
    const policy = await readInvitationPolicy(executor);
    const version = `${registration.revision}:${policy.revision}`;
    if (policy.paused || (expected !== undefined && expected !== version))
      throw new AdminHttpError(
        403,
        "invitations_paused",
        "Invitations stopped. Check the current setting and try again.",
      );
    return version;
  }

  app.put("/api/admin/invitations/policy", async (request, reply) => {
    const actor = await requireAdministrator(request, reply);
    if (!actor) return;
    const { paused, revision } = invitationPolicySchema.parse(request.body);
    await db.transaction(async (tx) => {
      const [saved] = await tx
        .update(invitationPolicy)
        .set({ paused, revision: revision + 1 })
        .where(eq(invitationPolicy.revision, revision))
        .returning();
      if (!saved)
        throw new AdminHttpError(
          409,
          "invitation_policy_changed",
          "Invitations changed. Check the current setting and try again.",
        );
      await recordAudit(tx, {
        workspaceId: null,
        actorId: actor.id,
        action: paused
          ? "admin.invitations_paused"
          : "admin.invitations_resumed",
        targetType: "invitation_policy",
        targetId: "singleton",
        requestId: request.id,
        outcome: "succeeded",
        metadata: { revision: revision + 1 },
      });
    });
    return reply.code(204).send();
  });

  const unexpired = sql`${accountInvitations.createdAt} > clock_timestamp() - interval '168 hours'`;
  app.get("/api/admin/invitations", async (request, reply) => {
    if (!(await requireAdministrator(request, reply))) return;
    const { id, email, createdAt } = accountInvitations;
    const pending = await db
      .select({ id, email, createdAt })
      .from(accountInvitations)
      .where(unexpired)
      .orderBy(asc(createdAt));
    return invitationOverviewSchema.parse({
      ...(await readInvitationPolicy(db)),
      pending: pending.map((row) => ({
        ...row,
        createdAt: row.createdAt.toISOString(),
      })),
    });
  });

  app.delete("/api/admin/invitations/:invitationId", async (request, reply) => {
    const actor = await requireAdministrator(request, reply);
    if (!actor) return;
    const id = idSchema.parse(
      (request.params as { invitationId: string }).invitationId,
    );
    await db.transaction(async (tx) => {
      const [removed] = await tx
        .delete(accountInvitations)
        .where(eq(accountInvitations.id, id))
        .returning({ id: accountInvitations.id });
      if (!removed) return;
      await recordAudit(tx, {
        workspaceId: null,
        actorId: actor.id,
        action: "admin.invitation_revoked",
        targetType: "account_invitation",
        targetId: id,
        requestId: request.id,
        outcome: "succeeded",
        metadata: {},
      });
    });
    return reply.code(204).send();
  });

  app.post("/api/admin/invitations", async (request, reply) => {
    const actor = await requireAdministrator(request, reply);
    if (!actor) return;
    const { email } = inviteUserSchema.parse(request.body);
    const version = await requireInvitations(db);
    const token = randomBytes(32).toString("base64url");
    const link = new URL(`/login#invite=${token}`, options.webOrigin);
    if (
      !options.smtpUrl ||
      !/^smtps?:\/\//.test(options.smtpUrl) ||
      !options.smtpFrom
    ) {
      throw new AdminHttpError(
        503,
        "smtp_unavailable",
        "Configure SMTP before sending invitations.",
      );
    }
    const [existing] = await db
      .select({ id: users.id })
      .from(users)
      .where(sql`lower(${users.email}) = ${email}`);
    if (existing) return reply.code(204).send();
    try {
      await createTransport(options.smtpUrl).sendMail({
        from: options.smtpFrom,
        to: email,
        subject: "Your invitation to Concord",
        text: `Create your Concord account at ${link.host}. This invitation gives you no workspace or repository access.\n\n${link.href}\n\nOnly use this link yourself. It expires in seven days.`,
      });
    } catch {
      throw new AdminHttpError(
        503,
        "delivery_failed",
        "Concord could not send the invitation. Check SMTP and try again.",
      );
    }
    if (!(await requireAdministrator(request, reply))) return;
    await db.transaction(async (tx) => {
      const [invitation] = await tx
        .insert(accountInvitations)
        .values({
          email,
          invitedBy: actor.id,
          tokenHash: createHash("sha256").update(token).digest("hex"),
        })
        .returning({ id: accountInvitations.id });
      await recordAudit(tx, {
        workspaceId: null,
        actorId: actor.id,
        action: "admin.invitation_sent",
        targetType: "account_invitation",
        targetId: invitation!.id,
        requestId: request.id,
        outcome: "succeeded",
        metadata: {},
      });
      await requireInvitations(tx, version);
    });
    return reply.code(204).send();
  });

  app.post("/api/auth/invitations/accept", async (request, reply) => {
    const { email, name, token, password } = acceptInvitationSchema.parse(
      request.body,
    );
    const invalid = new AdminHttpError(
      400,
      "invalid_invitation",
      "Check the invited email address or ask for a new invitation.",
    );
    const matches = and(
      eq(accountInvitations.email, email),
      eq(
        accountInvitations.tokenHash,
        createHash("sha256").update(token).digest("hex"),
      ),
      unexpired,
    );
    const [pending] = await db
      .select({ id: accountInvitations.id })
      .from(accountInvitations)
      .where(matches);
    if (!pending) throw invalid;
    const version = await requireInvitations(db);
    const passwordHash = await hashPassword(password);
    await db.transaction(async (tx) => {
      const [claimed] = await tx
        .delete(accountInvitations)
        .where(matches)
        .returning({ id: accountInvitations.id });
      if (!claimed) throw invalid;
      const [user] = await tx
        .insert(users)
        .values({ email, name, passwordHash })
        .onConflictDoNothing()
        .returning({ id: users.id });
      if (!user) throw invalid;
      await recordAudit(tx, {
        workspaceId: null,
        actorId: user.id,
        action: "account.invitation_accepted",
        targetType: "account_invitation",
        targetId: claimed.id,
        requestId: request.id,
        outcome: "succeeded",
        metadata: {},
      });
      await requireInvitations(tx, version);
    });
    return reply.code(204).send();
  });

  app.put("/api/admin/auth/registration", async (request, reply) => {
    const actor = await requireAdministrator(request, reply);
    if (!actor) return;
    if (options.registrationMode !== undefined) {
      throw new AdminHttpError(
        409,
        "registration_managed_by_environment",
        "The deployment sets the registration mode.",
      );
    }
    const { mode, revision } = saveRegistrationPolicySchema.parse(request.body);
    return db.transaction(async (tx) => {
      const next = { mode, revision: revision + 1 };
      const [saved] =
        revision === 0
          ? await tx
              .insert(registrationPolicy)
              .values(next)
              .onConflictDoNothing()
              .returning()
          : await tx
              .update(registrationPolicy)
              .set(next)
              .where(eq(registrationPolicy.revision, revision))
              .returning();
      if (!saved) {
        throw new AdminHttpError(
          409,
          "registration_policy_changed",
          "Registration changed. Check the current setting and try again.",
        );
      }
      await recordAudit(tx, {
        workspaceId: null,
        actorId: actor.id,
        action: "admin.registration_policy_saved",
        targetType: "registration_policy",
        targetId: "singleton",
        requestId: request.id,
        outcome: "succeeded",
        metadata: next,
      });
      return registrationPolicySchema.parse({ ...next, source: "database" });
    });
  });

  app.get("/api/admin/auth/oidc", async (request, reply) => {
    const actor = await requireAdministrator(request, reply);
    if (!actor) return;
    if (options.oidc) return formatOidcProvider(undefined);
    const [saved] = await db
      .select()
      .from(oidcProviders)
      .where(eq(oidcProviders.singleton, 1))
      .limit(1);
    return formatOidcProvider(saved);
  });

  app.put("/api/admin/auth/oidc", async (request, reply) => {
    const actor = await requireAdministrator(request, reply);
    if (!actor) return;
    if (options.oidc) {
      throw new AdminHttpError(
        409,
        "oidc_managed_by_environment",
        "OIDC is currently configured via environment variables. Remove OIDC_* variables and restart the API to manage it here.",
      );
    }
    const input = saveAdminOidcProviderSchema.parse(request.body);
    if (input.enabled && !httpsReady) {
      throw new AdminHttpError(
        409,
        "oidc_requires_https",
        "OIDC sign-in requires an HTTPS WEB_ORIGIN and COOKIE_SECURE=true. Save with OIDC disabled until HTTPS is configured.",
      );
    }
    const saved = await db.transaction(async (tx) => {
      const [existing] = await tx
        .select()
        .from(oidcProviders)
        .where(eq(oidcProviders.singleton, 1))
        .limit(1);
      if (!existing && !input.clientSecret) {
        throw new AdminHttpError(
          400,
          "client_secret_required",
          "Client secret is required when setting up OIDC",
        );
      }
      const clientSecretEncrypted = input.clientSecret
        ? encryptRepositoryCredential(
            { token: input.clientSecret },
            options.repositoryEncryptionKey,
          )
        : existing!.clientSecretEncrypted;
      const now = new Date();
      const [row] = await tx
        .insert(oidcProviders)
        .values({
          singleton: 1,
          enabled: input.enabled,
          issuer: input.issuer,
          clientId: input.clientId,
          clientSecretEncrypted,
          autoProvisionUsers: input.autoProvisionUsers,
          allowedEmailDomains: input.allowedEmailDomains,
          createdAt: now,
          updatedAt: now,
        })
        .onConflictDoUpdate({
          target: oidcProviders.singleton,
          set: {
            enabled: input.enabled,
            issuer: input.issuer,
            clientId: input.clientId,
            clientSecretEncrypted,
            autoProvisionUsers: input.autoProvisionUsers,
            allowedEmailDomains: input.allowedEmailDomains,
            updatedAt: now,
          },
        })
        .returning();
      await recordAudit(tx, {
        workspaceId: null,
        actorId: actor.id,
        action: "admin.oidc_provider_saved",
        targetType: "oidc_provider",
        targetId: "singleton",
        requestId: request.id,
        outcome: "succeeded",
        metadata: {
          enabled: row!.enabled,
          issuer: row!.issuer,
          clientId: row!.clientId,
          autoProvisionUsers: row!.autoProvisionUsers,
          allowedEmailDomains: row!.allowedEmailDomains,
          rotatedSecret: Boolean(input.clientSecret),
        },
      });
      return row!;
    });
    return formatOidcProvider(saved);
  });

  app.delete("/api/admin/auth/oidc", async (request, reply) => {
    const actor = await requireAdministrator(request, reply);
    if (!actor) return;
    if (options.oidc) {
      throw new AdminHttpError(
        409,
        "oidc_managed_by_environment",
        "OIDC is currently configured via environment variables.",
      );
    }
    await db.transaction(async (tx) => {
      const [removed] = await tx
        .delete(oidcProviders)
        .where(eq(oidcProviders.singleton, 1))
        .returning({ issuer: oidcProviders.issuer });
      if (removed) {
        await recordAudit(tx, {
          workspaceId: null,
          actorId: actor.id,
          action: "admin.oidc_provider_deleted",
          targetType: "oidc_provider",
          targetId: "singleton",
          requestId: request.id,
          outcome: "succeeded",
          metadata: { issuer: removed.issuer },
        });
      }
    });
    return reply.code(204).send();
  });

  app.get("/api/admin/suspensions", async (request, reply) => {
    if (!(await requireAdministrator(request, reply))) return;
    reply.header("Cache-Control", "private, no-store");
    const result = await db.execute(sql`
      select 'organization' as scope,id,name,suspended,null::uuid as "organizationId" from organizations
      union all
      select 'workspace',w.id,w.name,w.suspended,o.organization_id from workspaces w
      left join workspace_owners o on o.workspace_id=w.id
      where not exists (select from workspace_deletions where workspace_id=w.id)
      order by name,id`);
    return result.rows;
  });

  app.post("/api/admin/suspensions", async (request, reply) => {
    const actor = await requireAdministrator(request, reply);
    if (!actor) return;
    const { scope, id, suspended, reason } = changeSuspensionSchema.parse(
      request.body,
    );
    const affected = await db.transaction(async (tx) => {
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtext('admin-users'))`,
      );
      const session = await getSessionContext(
        tx,
        request.cookies[sessionCookieName],
        { forShare: true },
      );
      if (
        !session?.user.isAdministrator ||
        session.impersonation ||
        session.user.id !== actor.id
      )
        throw new AdminHttpError(
          403,
          "role_forbidden",
          "Administrator access is required",
        );
      const table = scope === "organization" ? organizations : workspaces;
      const [changed] = await tx
        .update(table)
        .set({ suspended })
        .where(
          and(
            eq(table.id, id),
            eq(table.suspended, !suspended),
            scope === "workspace"
              ? sql`not exists (select from workspace_deletions where workspace_id=${table.id})`
              : undefined,
          ),
        )
        .returning({ id: table.id });
      if (!changed)
        throw new AdminHttpError(
          409,
          "scope_changed",
          "Check the current suspension status",
        );
      const ids =
        scope === "workspace"
          ? [id]
          : (
              await tx
                .select({ id: workspaces.id })
                .from(workspaces)
                .innerJoin(
                  workspaceOwners,
                  eq(workspaceOwners.workspaceId, workspaces.id),
                )
                .where(eq(workspaceOwners.organizationId, id))
                .orderBy(workspaces.id)
                .for("update")
            ).map((row) => row.id);
      if (suspended) {
        for (const workspaceId of ids) {
          await revokeWorkspaceAccess(
            tx,
            workspaceId,
            null,
            actor.id,
            "suspension",
          );
          await moderation.withdraw(tx, workspaceId, actor.id, request.id);
        }
      }
      await recordAudit(tx, {
        workspaceId: null,
        actorId: actor.id,
        action: `admin.${scope}_${suspended ? "suspended" : "restored"}`,
        targetType: scope,
        targetId: id,
        requestId: request.id,
        outcome: "succeeded",
        metadata: { reason, workspaceCount: ids.length },
      });
      return ids;
    });
    if (suspended) await moderation.stop(affected, actor.id);
    return reply.code(204).send();
  });

  app.get("/api/admin/reports", async (request, reply) => {
    if (!(await requireAdministrator(request, reply))) return;
    reply.header("Cache-Control", "private, no-store");
    const reports = await db
      .select({ report: abuseReports, storyId: publicStoryRevisions.storyId })
      .from(abuseReports)
      .leftJoin(
        publicStoryRevisions,
        and(
          eq(publicStoryRevisions.id, abuseReports.revision),
          publicStoryVisible(),
        ),
      )
      .orderBy(
        desc(isNull(abuseReports.decision)),
        desc(abuseReports.createdAt),
      );
    return reports.map(({ report, storyId }) => ({
      ...report,
      createdAt: report.createdAt.toISOString(),
      publicUrl: storyId
        ? `/api/public/stories/${storyId}?revision=${report.revision}`
        : null,
    }));
  });

  app.post("/api/admin/reports/:reportId/decision", async (request, reply) => {
    const actor = await requireAdministrator(request, reply);
    if (!actor) return;
    const reportId = idSchema.parse(
      (request.params as { reportId: string }).reportId,
    );
    const decision = reportDecisionSchema.parse(request.body);
    const [closed] = await db
      .update(abuseReports)
      .set({
        decision: {
          ...decision,
          actorId: actor.id,
          decidedAt: new Date().toISOString(),
        },
      })
      .where(and(eq(abuseReports.id, reportId), isNull(abuseReports.decision)))
      .returning({ id: abuseReports.id });
    return reply.code(closed ? 204 : 409).send();
  });

  app.get("/api/admin/users", async (request, reply) => {
    const actor = await requireAdministrator(request, reply);
    if (!actor) return;
    const [userRows, identityRows, savedProviderRows] = await Promise.all([
      db
        .select({
          id: users.id,
          email: users.email,
          name: users.name,
          avatarDataUrl: users.avatarDataUrl,
          isAdministrator: users.isAdministrator,
          deactivatedAt: users.deactivatedAt,
          suspended: users.suspended,
          createdAt: users.createdAt,
        })
        .from(users)
        .where(isNull(users.deletedAt))
        .orderBy(asc(users.name), asc(users.email)),
      db
        .select({
          userId: oidcIdentities.userId,
          issuer: oidcIdentities.issuer,
          subject: oidcIdentities.subject,
        })
        .from(oidcIdentities)
        .orderBy(asc(oidcIdentities.issuer), asc(oidcIdentities.subject)),
      options.oidc
        ? Promise.resolve([])
        : db
            .select({ issuer: oidcProviders.issuer })
            .from(oidcProviders)
            .where(eq(oidcProviders.singleton, 1))
            .limit(1),
    ]);
    const identitiesByUser = new Map<
      string,
      { issuer: string; subject: string }[]
    >();
    for (const row of identityRows) {
      const list = identitiesByUser.get(row.userId) ?? [];
      list.push({ issuer: row.issuer, subject: row.subject });
      identitiesByUser.set(row.userId, list);
    }
    const configuredOidcIssuer =
      options.oidc?.issuer ?? savedProviderRows[0]?.issuer ?? null;
    return adminUsersResponseSchema.parse({
      users: userRows.map((row) => ({
        id: row.id,
        email: row.email,
        name: row.name,
        avatarUrl: row.avatarDataUrl ?? null,
        isAdministrator: row.isAdministrator,
        deactivatedAt: row.deactivatedAt?.toISOString() ?? null,
        suspended: row.suspended,
        createdAt: row.createdAt.toISOString(),
        oidcIdentities: identitiesByUser.get(row.id) ?? [],
      })),
      configuredOidcIssuer,
    });
  });

  app.post("/api/admin/users", async (request, reply) => {
    const actor = await requireAdministrator(request, reply);
    if (!actor) return;
    const input = createAdminUserSchema.parse(request.body);
    const passwordHash = await hashPassword(input.password);
    try {
      const created = await db.transaction(async (tx) => {
        const [inserted] = await tx
          .insert(users)
          .values({
            name: input.name,
            email: input.email,
            passwordHash,
            isAdministrator: input.isAdministrator,
          })
          .returning({
            id: users.id,
            email: users.email,
            name: users.name,
            isAdministrator: users.isAdministrator,
            createdAt: users.createdAt,
          });
        await recordAudit(tx, {
          workspaceId: null,
          actorId: actor.id,
          action: "admin.user_created",
          targetType: "user",
          targetId: inserted!.id,
          requestId: request.id,
          outcome: "succeeded",
          metadata: {
            email: inserted!.email,
            isAdministrator: inserted!.isAdministrator,
          },
        });
        return inserted!;
      });
      return reply.code(201).send(
        adminUserSchema.parse({
          id: created.id,
          email: created.email,
          name: created.name,
          avatarUrl: null,
          isAdministrator: created.isAdministrator,
          deactivatedAt: null,
          createdAt: created.createdAt.toISOString(),
          oidcIdentities: [],
        }),
      );
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new AdminHttpError(
          409,
          "email_already_exists",
          "A local account with that email address already exists",
        );
      }
      throw error;
    }
  });

  app.patch("/api/admin/users/:userId", async (request, reply) => {
    const actor = await requireAdministrator(request, reply);
    if (!actor) return;
    const userId = parseUserId(request.params);
    const input = updateAdminUserSchema.parse(request.body);
    const passwordHash =
      input.password !== undefined
        ? await hashPassword(input.password)
        : undefined;
    let updated;
    try {
      updated = await db.transaction(async (tx) => {
        await tx.execute(
          sql`select pg_advisory_xact_lock(hashtext('admin-users'))`,
        );
        const [currentActor] = await tx
          .select({
            isAdministrator: users.isAdministrator,
            deactivatedAt: users.deactivatedAt,
          })
          .from(users)
          .where(eq(users.id, actor.id))
          .limit(1);
        if (
          !currentActor?.isAdministrator ||
          currentActor.deactivatedAt !== null
        )
          throw new AdminHttpError(
            403,
            "role_forbidden",
            "Administrator access is required",
          );
        const [target] = await tx
          .select({
            id: users.id,
            email: users.email,
            name: users.name,
            avatarDataUrl: users.avatarDataUrl,
            isAdministrator: users.isAdministrator,
            deactivatedAt: users.deactivatedAt,
            suspended: users.suspended,
            createdAt: users.createdAt,
          })
          .from(users)
          .where(and(eq(users.id, userId), isNull(users.deletedAt)))
          .limit(1);
        if (!target)
          throw new AdminHttpError(404, "user_not_found", "User was not found");
        const suspension = input.suspension;
        if (
          (target.suspended && input.deactivated !== undefined) ||
          (suspension &&
            (suspension.suspended
              ? target.deactivatedAt !== null
              : !target.suspended))
        ) {
          throw new AdminHttpError(
            409,
            "account_state_changed",
            "Refresh the user list and check the account status",
          );
        }
        const deactivate = suspension?.suspended ?? input.deactivated;
        if (deactivate === true && userId === actor.id) {
          throw new AdminHttpError(
            409,
            "cannot_deactivate_self",
            "You cannot deactivate your own account",
          );
        }
        const removingActiveAdmin =
          target.isAdministrator &&
          target.deactivatedAt === null &&
          (input.isAdministrator === false || deactivate === true);
        if (removingActiveAdmin) {
          const admins = await tx.execute<{ count: string }>(
            sql`select count(*)::text as count from ${users} where ${users.isAdministrator} = true and ${users.deactivatedAt} is null`,
          );
          if (Number(admins.rows[0]?.count) <= 1) {
            throw new AdminHttpError(
              409,
              "last_administrator",
              "Concord must retain at least one active administrator",
            );
          }
        }
        const deactivating =
          deactivate === true && target.deactivatedAt === null;
        const reactivating =
          deactivate === false && target.deactivatedAt !== null;
        const nextName = input.name ?? target.name;
        const nextEmail = input.email ?? target.email;
        const nextIsAdministrator =
          input.isAdministrator ?? target.isAdministrator;
        const nextDeactivatedAt = deactivating
          ? new Date()
          : reactivating
            ? null
            : target.deactivatedAt;
        const updates: Partial<typeof users.$inferInsert> = {};
        if (suspension) updates.suspended = suspension.suspended;
        if (input.name !== undefined && input.name !== target.name) {
          updates.name = input.name;
        }
        if (input.email !== undefined && input.email !== target.email) {
          updates.email = input.email;
        }
        if (
          input.isAdministrator !== undefined &&
          input.isAdministrator !== target.isAdministrator
        ) {
          updates.isAdministrator = input.isAdministrator;
        }
        if (deactivating) {
          if (await isLastOrganizationOwner(tx, userId))
            throw new AdminHttpError(
              409,
              "last_organization_owner",
              "Assign another active Owner before deactivating this account",
            );
          updates.deactivatedAt = nextDeactivatedAt;
        } else if (reactivating) {
          updates.deactivatedAt = null;
        }
        if (passwordHash !== undefined) {
          updates.passwordHash = passwordHash;
        }
        if (Object.keys(updates).length > 0) {
          await tx.update(users).set(updates).where(eq(users.id, userId));
        }
        const auditUser = (action: string, metadata: Record<string, unknown>) =>
          recordAudit(tx, {
            workspaceId: null,
            actorId: actor.id,
            action,
            targetType: "user",
            targetId: userId,
            requestId: request.id,
            outcome: "succeeded",
            metadata,
          });
        if (updates.name !== undefined || updates.email !== undefined) {
          await auditUser("admin.user_updated", {
            oldEmail: target.email,
            newEmail: nextEmail,
            oldName: target.name,
            newName: nextName,
          });
        }
        if (deactivating)
          await tx.execute(
            sql`delete from workspace_invitations where invited_by=${userId} or user_id=${userId}`,
          );
        else if (updates.email !== undefined)
          await tx.execute(
            sql`delete from workspace_invitations where user_id=${userId}`,
          );
        if (deactivating || suspension) await revokeUserSessions(tx, userId);
        if (suspension) {
          if (suspension.suspended)
            await revokeWorkspaceAccess(tx, null, userId, actor.id);
          await auditUser(
            suspension.suspended
              ? "admin.user_suspended"
              : "admin.user_restored",
            { reason: suspension.reason },
          );
        } else if (deactivating) {
          await auditUser("admin.user_deactivated", { email: nextEmail });
        } else if (reactivating) {
          await auditUser("admin.user_reactivated", { email: nextEmail });
        }
        if (passwordHash !== undefined) {
          if (!deactivating) {
            await revokeUserSessions(
              tx,
              userId,
              userId === actor.id
                ? request.cookies[sessionCookieName]
                : undefined,
            );
          }
          await auditUser("admin.user_password_reset", { email: nextEmail });
        }
        if (updates.isAdministrator !== undefined) {
          await auditUser("admin.user_role_changed", {
            email: nextEmail,
            oldIsAdministrator: target.isAdministrator,
            newIsAdministrator: updates.isAdministrator,
          });
        }
        const identities = await tx
          .select({
            issuer: oidcIdentities.issuer,
            subject: oidcIdentities.subject,
          })
          .from(oidcIdentities)
          .where(eq(oidcIdentities.userId, userId))
          .orderBy(asc(oidcIdentities.issuer), asc(oidcIdentities.subject));
        return {
          id: target.id,
          email: nextEmail,
          name: nextName,
          avatarUrl: target.avatarDataUrl ?? null,
          isAdministrator: nextIsAdministrator,
          deactivatedAt: nextDeactivatedAt?.toISOString() ?? null,
          suspended: suspension?.suspended ?? target.suspended,
          createdAt: target.createdAt.toISOString(),
          oidcIdentities: identities,
        };
      });
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new AdminHttpError(
          409,
          "email_already_exists",
          "A local account with that email address already exists",
        );
      }
      throw error;
    }
    return adminUserSchema.parse(updated);
  });

  app.post(
    "/api/admin/users/:userId/oidc-identities",
    async (request, reply) => {
      const actor = await requireAdministrator(request, reply);
      if (!actor) return;
      const userId = parseUserId(request.params);
      const input = linkOidcIdentitySchema.parse(request.body);
      try {
        await db.transaction(async (tx) => {
          const [target] = await tx
            .select({ id: users.id, email: users.email })
            .from(users)
            .where(eq(users.id, userId))
            .limit(1);
          if (!target)
            throw new AdminHttpError(
              404,
              "user_not_found",
              "User was not found",
            );
          await tx.insert(oidcIdentities).values({
            issuer: input.issuer,
            subject: input.subject,
            userId,
          });
          await recordAudit(tx, {
            workspaceId: null,
            actorId: actor.id,
            action: "admin.user_oidc_linked",
            targetType: "user",
            targetId: userId,
            requestId: request.id,
            outcome: "succeeded",
            metadata: {
              email: target.email,
              issuer: input.issuer,
              subject: input.subject,
            },
          });
        });
      } catch (error) {
        if (isUniqueViolation(error)) {
          const [existing] = await db
            .select({ userId: oidcIdentities.userId })
            .from(oidcIdentities)
            .where(
              and(
                eq(oidcIdentities.issuer, input.issuer),
                eq(oidcIdentities.subject, input.subject),
              ),
            )
            .limit(1);
          throw new AdminHttpError(
            409,
            "oidc_identity_already_linked",
            existing?.userId === userId
              ? "This OIDC identity is already linked to this user"
              : "This OIDC identity is already linked to another user",
          );
        }
        throw error;
      }
      return reply.code(201).send(
        adminUserOidcIdentitySchema.parse({
          issuer: input.issuer,
          subject: input.subject,
        }),
      );
    },
  );

  app.post(
    "/api/admin/users/:userId/oidc-identities/unlink",
    async (request, reply) => {
      const actor = await requireAdministrator(request, reply);
      if (!actor) return;
      const userId = parseUserId(request.params);
      const input = unlinkOidcIdentitySchema.parse(request.body);
      await db.transaction(async (tx) => {
        const [target] = await tx
          .select({ id: users.id, email: users.email })
          .from(users)
          .where(eq(users.id, userId))
          .limit(1);
        if (!target)
          throw new AdminHttpError(404, "user_not_found", "User was not found");
        const [removed] = await tx
          .delete(oidcIdentities)
          .where(
            and(
              eq(oidcIdentities.userId, userId),
              eq(oidcIdentities.issuer, input.issuer),
              eq(oidcIdentities.subject, input.subject),
            ),
          )
          .returning({
            issuer: oidcIdentities.issuer,
            subject: oidcIdentities.subject,
          });
        if (!removed)
          throw new AdminHttpError(
            404,
            "oidc_identity_not_found",
            "OIDC identity link was not found for this user",
          );
        await recordAudit(tx, {
          workspaceId: null,
          actorId: actor.id,
          action: "admin.user_oidc_unlinked",
          targetType: "user",
          targetId: userId,
          requestId: request.id,
          outcome: "succeeded",
          metadata: {
            email: target.email,
            issuer: input.issuer,
            subject: input.subject,
          },
        });
      });
      return reply.code(204).send();
    },
  );

  app.post("/api/admin/users/:userId/impersonate", async (request, reply) => {
    const actor = await requireAdministrator(request, reply);
    if (!actor) return;
    const userId = parseUserId(request.params);
    const input = startImpersonationSchema.parse(request.body ?? {});
    if (userId === actor.id) {
      throw new AdminHttpError(
        400,
        "cannot_impersonate_self",
        "You cannot impersonate your own account",
      );
    }

    const sessionContext = await getSessionContext(
      db,
      request.cookies[sessionCookieName],
    );
    if (!sessionContext || sessionContext.impersonation) {
      throw new AdminHttpError(
        403,
        "impersonation_forbidden",
        "Cannot start impersonation from this session",
      );
    }

    const result = await db.transaction(async (tx) => {
      const [target] = await tx
        .select({
          id: users.id,
          email: users.email,
          name: users.name,
          isAdministrator: users.isAdministrator,
          deactivatedAt: users.deactivatedAt,
          themePreference: users.themePreference,
          themeConfig: users.themeConfig,
          avatarUrl: users.avatarDataUrl,
        })
        .from(users)
        .where(eq(users.id, userId))
        .limit(1)
        .for("share");
      if (!target) {
        throw new AdminHttpError(404, "user_not_found", "User was not found");
      }
      if (target.deactivatedAt !== null) {
        throw new AdminHttpError(
          403,
          "user_deactivated",
          "Deactivated users cannot be impersonated",
        );
      }
      if (target.isAdministrator) {
        throw new AdminHttpError(
          403,
          "cannot_impersonate_administrator",
          "Administrators cannot be impersonated",
        );
      }

      const impersonationSession = await createImpersonationSession(tx, {
        originalSessionId: sessionContext.sessionId,
        impersonatorId: actor.id,
        targetUserId: target.id,
      });

      await recordAudit(tx, {
        workspaceId: null,
        actorId: actor.id,
        impersonatorId: actor.id,
        action: "admin.impersonation_started",
        targetType: "user",
        targetId: target.id,
        requestId: request.id,
        outcome: "succeeded",
        metadata: {
          targetEmail: target.email,
          targetName: target.name,
          ...(input.reason ? { reason: input.reason } : {}),
        },
      });

      return { target, impersonationSession };
    });

    reply.setCookie(sessionCookieName, result.impersonationSession.token, {
      httpOnly: true,
      secure: options.cookieSecure,
      sameSite: "lax",
      path: "/",
      expires: result.impersonationSession.expiresAt,
    });

    return sessionSchema.parse({
      user: {
        id: result.target.id,
        email: result.target.email,
        name: result.target.name,
        isAdministrator: result.target.isAdministrator,
        themePreference: result.target.themePreference,
        themeConfig: normalizeThemeConfig(result.target.themeConfig),
        avatarUrl: result.target.avatarUrl ?? null,
      },
      impersonation: {
        impersonator: {
          id: actor.id,
          email: actor.email,
          name: actor.name,
        },
        expiresAt: result.impersonationSession.expiresAt.toISOString(),
      },
    });
  });
}
