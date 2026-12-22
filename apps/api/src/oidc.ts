import { randomBytes } from "node:crypto";
import { recordAudit } from "@werkli/audit";
import { claimHandle, hashToken } from "@werkli/auth";
import {
  normalizedEmailSchema,
  completeOidcSignupSchema,
  oidcIssuerSchema,
  oidcStartSchema,
  type OperatorLinks,
} from "@werkli/contracts";
import { requireSignup, signupVersion } from "./registration.js";
import {
  oidcIdentities,
  oidcLoginAttempts,
  oidcProviders,
  users,
  type createDatabase,
} from "@werkli/database";
import { decryptRepositoryCredential } from "@werkli/git";
import { and, eq, gt, lte, or, sql } from "drizzle-orm";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import * as client from "openid-client";

type Database = ReturnType<typeof createDatabase>["db"];
export type OidcOptions = {
  issuer: string;
  clientId: string;
  clientSecret: string;
};
type ActiveOidcProvider = OidcOptions & {
  autoProvisionUsers: boolean;
  allowedEmailDomains: string[];
};

const callbackPath = "/api/auth/oidc/callback";
const attemptCookie = "__Host-werkli_oidc";
const cookieOptions = {
  httpOnly: true,
  secure: true,
  sameSite: "lax",
  path: "/",
} as const;
const lifetimeSeconds = 600;
const failureLocation = "/login?oidc=failed";

export function isOidcHttpsReady(options: {
  webOrigin: string;
  cookieSecure: boolean;
}): boolean {
  if (!options.cookieSecure || !options.webOrigin.startsWith("https://"))
    return false;
  const parsed = URL.parse(options.webOrigin);
  return Boolean(parsed && parsed.origin === options.webOrigin);
}

export function oidcCallbackUrl(webOrigin: string): string {
  return new URL(callbackPath, webOrigin).href;
}

export function readOidcOptions(
  env: NodeJS.ProcessEnv,
): OidcOptions | undefined {
  const {
    OIDC_ISSUER: issuer,
    OIDC_CLIENT_ID: clientId,
    OIDC_CLIENT_SECRET: clientSecret,
  } = env;
  if (!issuer && !clientId && !clientSecret) return undefined;
  if (!issuer || !clientId?.trim() || !clientSecret?.trim()) {
    throw new Error(
      "OIDC_ISSUER, OIDC_CLIENT_ID and OIDC_CLIENT_SECRET must be set together",
    );
  }
  if (!oidcIssuerSchema.safeParse(issuer).success) {
    throw new Error("OIDC_ISSUER must be an HTTPS issuer URL");
  }
  return { issuer, clientId, clientSecret };
}

export function readOperatorLinks(
  env: NodeJS.ProcessEnv,
): OperatorLinks | undefined {
  const links: OperatorLinks = {};
  const settings = {
    privacy: env.WERKLI_PRIVACY_URL,
    terms: env.WERKLI_TERMS_URL,
    acceptableUse: env.WERKLI_ACCEPTABLE_USE_URL,
    abuse: env.WERKLI_ABUSE_URL,
    imprint: env.WERKLI_IMPRINT_URL,
  };
  for (const key of Object.keys(settings) as (keyof OperatorLinks)[]) {
    const value = settings[key]?.trim();
    if (!value) continue;
    const url = URL.parse(value);
    if (!url || url.username || url.password) continue;
    if (
      /^https?:\/\//i.test(value) ||
      (key === "abuse" &&
        url.protocol === "mailto:" &&
        normalizedEmailSchema.safeParse(value.slice(7)).success)
    ) {
      links[key] = url.href;
    }
  }
  return Object.keys(links).length ? links : undefined;
}

export function registerOidcRoutes(
  app: FastifyInstance,
  db: Database,
  options: {
    oidc?: OidcOptions | undefined;
    githubSignIn?: object | undefined;
    operatorLinks?: OperatorLinks | undefined;
    registrationMode?: string | undefined;
    webOrigin: string;
    cookieSecure: boolean;
    repositoryEncryptionKey: string;
  },
  signIn: (
    request: FastifyRequest,
    reply: FastifyReply,
    userId: string,
    attempt: { expiresAt: Date },
    verifyLink: (tx: Pick<Database, "select">) => Promise<void>,
  ) => Promise<void>,
) {
  const { oidc } = options;
  if (oidc && !isOidcHttpsReady(options)) {
    throw new Error("OIDC requires an HTTPS WEB_ORIGIN and secure cookies");
  }
  const callbackUrl = new URL(callbackPath, options.webOrigin);
  let cachedConfigKey: string | undefined;
  let configuration: Promise<client.Configuration> | undefined;

  async function resolveActiveProvider(
    tx?: Pick<Database, "select">,
  ): Promise<ActiveOidcProvider | null> {
    if (oidc) {
      return { ...oidc, autoProvisionUsers: false, allowedEmailDomains: [] };
    }
    if (!isOidcHttpsReady(options)) return null;
    try {
      const query = (tx ?? db)
        .select()
        .from(oidcProviders)
        .where(eq(oidcProviders.singleton, 1))
        .limit(1);
      const [row] = await (tx ? query.for("share") : query);
      if (!row || !row.enabled) return null;
      const { token: clientSecret } = decryptRepositoryCredential(
        row.clientSecretEncrypted,
        options.repositoryEncryptionKey,
      );
      return {
        issuer: row.issuer,
        clientId: row.clientId,
        clientSecret,
        autoProvisionUsers: row.autoProvisionUsers,
        allowedEmailDomains: row.allowedEmailDomains,
      };
    } catch {
      return null;
    }
  }

  async function lockProvider(
    tx: Pick<Database, "select">,
    provider: OidcOptions,
  ) {
    const current = await resolveActiveProvider(tx);
    if (
      !current ||
      current.issuer !== provider.issuer ||
      current.clientId !== provider.clientId ||
      current.clientSecret !== provider.clientSecret
    )
      throw new Error("OIDC provider changed");
    return current;
  }

  function discover(provider: OidcOptions) {
    const key = `${provider.issuer}::${provider.clientId}::${hashToken(provider.clientSecret)}`;
    if (cachedConfigKey !== key) {
      cachedConfigKey = key;
      configuration = undefined;
    }
    configuration ??= client
      .discovery(
        new URL(provider.issuer),
        provider.clientId,
        provider.clientSecret,
        client.ClientSecretBasic(provider.clientSecret),
        { execute: [client.enableNonRepudiationChecks], timeout: 10 },
      )
      .then((config) => {
        if (config.serverMetadata().issuer !== provider.issuer)
          throw new Error("OIDC discovery returned a different issuer");
        return config;
      })
      .catch((error) => {
        configuration = undefined;
        throw error;
      });
    return configuration;
  }

  function providerId({ issuer, clientId, clientSecret }: OidcOptions) {
    return hashToken(JSON.stringify([issuer, clientId, clientSecret]));
  }

  function allowsDomain(provider: ActiveOidcProvider, email: string) {
    return (
      !provider.allowedEmailDomains.length ||
      provider.allowedEmailDomains.includes(email.split("@")[1]!)
    );
  }

  async function prepareRegistration(
    reply: FastifyReply,
    provider: ActiveOidcProvider,
    subject: string,
    claims: Record<string, unknown>,
    attempt: typeof oidcLoginAttempts.$inferSelect,
  ) {
    if (claims.email_verified !== true || typeof claims.email !== "string")
      return null;
    const parsedEmail = normalizedEmailSchema.safeParse(claims.email);
    if (!parsedEmail.success) return null;
    const email = parsedEmail.data;
    if (!allowsDomain(provider, email)) return null;
    const rawName =
      typeof claims.name === "string" && claims.name.trim()
        ? claims.name.trim()
        : typeof claims.preferred_username === "string" &&
            claims.preferred_username.trim()
          ? claims.preferred_username.trim()
          : (email.split("@")[0] ?? email);
    const displayName = rawName.slice(0, 120);

    const cookie = randomBytes(32).toString("base64url");
    const ready = await db.transaction(async (tx) => {
      const current = await lockProvider(tx, provider);
      if (!current.autoProvisionUsers || !allowsDomain(current, email))
        return false;
      if (attempt.signupVersion)
        await requireSignup(
          tx,
          options.registrationMode,
          attempt.signupVersion,
        );

      const [existingUser] = await tx
        .select({ id: users.id })
        .from(users)
        .where(eq(sql`lower(${users.email})`, email))
        .limit(1);
      if (existingUser) return false;
      await tx.insert(oidcLoginAttempts).values({
        ...attempt,
        cookieHash: hashToken(cookie),
        verifier: "",
        nonce: "",
        state: "",
        registration: {
          provider: providerId(current),
          subject,
          email,
          name: displayName,
        },
      });
      return true;
    });
    if (ready)
      reply.setCookie(attemptCookie, cookie, {
        ...cookieOptions,
        maxAge: lifetimeSeconds,
      });
    return ready;
  }

  app.post("/api/auth/signup/oidc", async (request, reply) => {
    reply.header("Cache-Control", "no-store");
    const { handle } = completeOidcSignupSchema.parse(request.body);
    const cookie = request.cookies[attemptCookie];
    const invalid = Object.assign(
      new Error("Start single sign-on again to create your account."),
      { statusCode: 400, errorCode: "invalid_registration" },
    );
    if (!cookie || request.headers.origin !== options.webOrigin) throw invalid;
    const created = await db.transaction(async (tx) => {
      const [attempt] = await tx
        .delete(oidcLoginAttempts)
        .where(
          and(
            eq(oidcLoginAttempts.cookieHash, hashToken(cookie)),
            gt(oidcLoginAttempts.expiresAt, new Date()),
          ),
        )
        .returning();
      if (!attempt?.registration) throw invalid;
      const { provider, subject, email, name } = attempt.registration;
      const active = await resolveActiveProvider(tx);
      if (
        !active?.autoProvisionUsers ||
        providerId(active) !== provider ||
        !allowsDomain(active, email)
      )
        throw invalid;
      const { issuer } = active;
      const signup = attempt.signupVersion;
      const [created] = await tx
        .insert(users)
        .values({
          name,
          email,
          passwordHash: null,
          isAdministrator: false,
        })
        .onConflictDoNothing()
        .returning({ id: users.id });
      if (!created) throw invalid;
      const userId = created.id;
      await claimHandle(tx, userId, options.webOrigin, handle);
      const [linked] = await tx
        .insert(oidcIdentities)
        .values({ issuer, subject, userId })
        .onConflictDoNothing()
        .returning();
      if (!linked) throw invalid;
      await recordAudit(tx, {
        workspaceId: null,
        actorId: userId,
        action: "oidc.user_provisioned",
        targetType: "user",
        targetId: userId,
        requestId: request.id,
        outcome: "succeeded",
        metadata: { issuer, subject, email },
      });
      if (signup) await requireSignup(tx, options.registrationMode, signup);
      if (attempt.expiresAt <= new Date()) throw invalid;
      return { userId, active, subject, attempt };
    });
    reply.clearCookie(attemptCookie, cookieOptions);
    const signedIn = !created.attempt.signupVersion;
    if (signedIn)
      await signInLinked(
        request,
        reply,
        created.userId,
        created.active,
        created.subject,
        created.attempt,
      );
    return { signedIn };
  });

  app.get("/api/auth/options", async () => ({
    oidcEnabled: Boolean(await resolveActiveProvider()),
    githubEnabled: options.githubSignIn ? true : undefined,
    operatorLinks: options.operatorLinks,
  }));
  app.get("/api/auth/signup", async (_request, reply) => {
    reply.header("Cache-Control", "no-store");
    const version = await signupVersion(db, options.registrationMode);
    if (!version) return { version: null };
    return {
      version,
      oidc: Boolean((await resolveActiveProvider())?.autoProvisionUsers),
    };
  });
  const navigation = {
    exposeHeadRoute: false,
    config: { rateLimit: { max: 30 } },
  };
  app.get("/api/auth/oidc/start", navigation, async (request, reply) => {
    reply.header("Cache-Control", "no-store");
    const active = await resolveActiveProvider();
    if (!active) return reply.redirect(failureLocation);
    try {
      const { signup } = oidcStartSchema.parse(request.query);
      if (signup) {
        if (!active.autoProvisionUsers) return reply.redirect(failureLocation);
        await requireSignup(db, options.registrationMode, signup);
      }
      const config = await discover(active);
      const verifier = client.randomPKCECodeVerifier();
      const nonce = client.randomNonce();
      const state = client.randomState();
      const redirect = client.buildAuthorizationUrl(config, {
        response_type: "code",
        scope: active.autoProvisionUsers ? "openid profile email" : "openid",
        redirect_uri: callbackUrl.href,
        state,
        nonce,
        code_challenge_method: "S256",
        code_challenge: await client.calculatePKCECodeChallenge(verifier),
      });
      const cookie = randomBytes(32).toString("base64url");
      const previous = request.cookies[attemptCookie];
      await db.transaction(async (tx) => {
        await tx
          .delete(oidcLoginAttempts)
          .where(
            or(
              lte(oidcLoginAttempts.expiresAt, new Date()),
              previous
                ? eq(oidcLoginAttempts.cookieHash, hashToken(previous))
                : undefined,
            ),
          );
        await tx.insert(oidcLoginAttempts).values({
          cookieHash: hashToken(cookie),
          signupVersion: signup ?? null,
          verifier,
          nonce,
          state,
          expiresAt: new Date(Date.now() + lifetimeSeconds * 1000),
        });
      });
      reply.setCookie(attemptCookie, cookie, {
        ...cookieOptions,
        maxAge: lifetimeSeconds,
      });
      return reply.redirect(redirect.href);
    } catch {
      request.log.warn("Could not start OIDC sign-in");
      return reply.redirect(failureLocation);
    }
  });

  app.get(callbackPath, navigation, async (request, reply) => {
    reply
      .header("Cache-Control", "no-store")
      .header("Referrer-Policy", "no-referrer");
    reply.clearCookie(attemptCookie, cookieOptions);
    const cookie = request.cookies[attemptCookie];
    const active = await resolveActiveProvider();
    if (!active || !cookie) return reply.redirect(failureLocation);
    try {
      const [attempt] = await db
        .delete(oidcLoginAttempts)
        .where(
          and(
            eq(oidcLoginAttempts.cookieHash, hashToken(cookie)),
            gt(oidcLoginAttempts.expiresAt, new Date()),
          ),
        )
        .returning();
      if (!attempt || attempt.registration)
        return reply.redirect(failureLocation);
      const url = new URL(callbackUrl);
      url.search = new URL(request.url, callbackUrl).search;
      const tokens = await client.authorizationCodeGrant(
        await discover(active),
        url,
        {
          expectedState: attempt.state,
          expectedNonce: attempt.nonce,
          pkceCodeVerifier: attempt.verifier,
          idTokenExpected: true,
        },
      );
      const claims = tokens.claims();
      if (
        !claims ||
        claims.iss !== active.issuer ||
        attempt.expiresAt <= new Date()
      )
        return reply.redirect(failureLocation);
      const [identity] = await db
        .select({
          userId: oidcIdentities.userId,
          deactivatedAt: users.deactivatedAt,
        })
        .from(oidcIdentities)
        .innerJoin(users, eq(users.id, oidcIdentities.userId))
        .where(
          and(
            eq(oidcIdentities.issuer, claims.iss),
            eq(oidcIdentities.subject, claims.sub),
          ),
        );
      if (identity?.deactivatedAt || (identity && attempt.signupVersion))
        return reply.redirect(failureLocation);
      if (!identity && active.autoProvisionUsers) {
        const ready = await prepareRegistration(
          reply,
          active,
          claims.sub,
          claims as Record<string, unknown>,
          attempt,
        );
        return reply.redirect(ready ? "/login?oidc=handle" : failureLocation);
      }
      if (!identity) return reply.redirect(failureLocation);
      await signInLinked(
        request,
        reply,
        identity.userId,
        active,
        claims.sub,
        attempt,
      );
      return reply.redirect("/");
    } catch {
      request.log.warn("Could not complete OIDC sign-in");
      return reply.redirect(failureLocation);
    }
  });
  async function signInLinked(
    request: FastifyRequest,
    reply: FastifyReply,
    linkedUserId: string,
    active: ActiveOidcProvider,
    subject: string,
    attempt: { expiresAt: Date },
  ) {
    await signIn(request, reply, linkedUserId, attempt, async (tx) => {
      await lockProvider(tx, active);
      const [linked] = await tx
        .select({ userId: oidcIdentities.userId })
        .from(oidcIdentities)
        .where(
          and(
            eq(oidcIdentities.issuer, active.issuer),
            eq(oidcIdentities.subject, subject),
            eq(oidcIdentities.userId, linkedUserId),
          ),
        )
        .for("share");
      if (!linked) throw new Error("OIDC identity changed");
    });
  }
  return async () => (await resolveActiveProvider())?.issuer;
}

export async function cancelOidcLogin(
  db: Database,
  request: FastifyRequest,
  reply: FastifyReply,
) {
  const cookie = request.cookies[attemptCookie];
  if (cookie) {
    await db
      .delete(oidcLoginAttempts)
      .where(eq(oidcLoginAttempts.cookieHash, hashToken(cookie)));
    reply.clearCookie(attemptCookie, cookieOptions);
  }
}
