import { randomBytes } from "node:crypto";
import { hashToken } from "@concord/auth";
import { oidcIdentities, oidcLoginAttempts, type createDatabase } from "@concord/database";
import { and, eq, gt, lte, or } from "drizzle-orm";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import * as client from "openid-client";

type Database = ReturnType<typeof createDatabase>["db"];
export type OidcOptions = { issuer: string; clientId: string; clientSecret: string };
const callbackPath = "/api/auth/oidc/callback";
const attemptCookie = "__Host-concord_oidc";
const cookieOptions = { httpOnly: true, secure: true, sameSite: "lax", path: "/" } as const;
const lifetimeSeconds = 600;
const failureLocation = "/login?oidc=failed";

export function readOidcOptions(env: NodeJS.ProcessEnv): OidcOptions | undefined {
  const { OIDC_ISSUER: issuer, OIDC_CLIENT_ID: clientId, OIDC_CLIENT_SECRET: clientSecret } = env;
  if (!issuer && !clientId && !clientSecret) return undefined;
  if (!issuer || !clientId?.trim() || !clientSecret?.trim()) {
    throw new Error("OIDC_ISSUER, OIDC_CLIENT_ID and OIDC_CLIENT_SECRET must be set together");
  }
  const url = URL.parse(issuer);
  if (!url || url.protocol !== "https:" || url.username || url.password || url.search || url.hash || issuer.includes("/.well-known/")) {
    throw new Error("OIDC_ISSUER must be an HTTPS issuer URL");
  }
  return { issuer, clientId, clientSecret };
}

export function registerOidcRoutes(app: FastifyInstance, db: Database,
  options: { oidc?: OidcOptions; webOrigin: string; cookieSecure: boolean },
  signIn: (request: FastifyRequest, reply: FastifyReply, userId: string) => Promise<void>,
) {
  const { oidc } = options;
  if (oidc && (!options.cookieSecure || !options.webOrigin.startsWith("https://") || new URL(options.webOrigin).origin !== options.webOrigin)) {
    throw new Error("OIDC requires an HTTPS WEB_ORIGIN and secure cookies");
  }
  const callbackUrl = new URL(callbackPath, options.webOrigin);
  let configuration: Promise<client.Configuration> | undefined;
  function discover(provider: OidcOptions) {
    configuration ??= client.discovery(new URL(provider.issuer), provider.clientId, provider.clientSecret,
      client.ClientSecretBasic(provider.clientSecret), { execute: [client.enableNonRepudiationChecks], timeout: 10 })
      .then(config => {
        if (config.serverMetadata().issuer !== provider.issuer) throw new Error("OIDC discovery returned a different issuer");
        return config;
      }).catch(error => { configuration = undefined; throw error; });
    return configuration;
  }

  app.get("/api/auth/options", async () => ({ oidcEnabled: Boolean(oidc) }));
  const navigation = { exposeHeadRoute: false, config: { rateLimit: { max: 30 } } };
  app.get("/api/auth/oidc/start", navigation, async (request, reply) => {
    reply.header("Cache-Control", "no-store");
    if (!oidc) return reply.redirect(failureLocation);
    try {
      const config = await discover(oidc);
      const verifier = client.randomPKCECodeVerifier();
      const nonce = client.randomNonce();
      const state = client.randomState();
      const redirect = client.buildAuthorizationUrl(config, {
        response_type: "code", scope: "openid", redirect_uri: callbackUrl.href, state, nonce,
        code_challenge_method: "S256", code_challenge: await client.calculatePKCECodeChallenge(verifier),
      });
      const cookie = randomBytes(32).toString("base64url");
      const previous = request.cookies[attemptCookie];
      await db.transaction(async tx => {
        await tx.delete(oidcLoginAttempts).where(or(lte(oidcLoginAttempts.expiresAt, new Date()),
          previous ? eq(oidcLoginAttempts.cookieHash, hashToken(previous)) : undefined));
        await tx.insert(oidcLoginAttempts).values({ cookieHash: hashToken(cookie), verifier, nonce, state,
          expiresAt: new Date(Date.now() + lifetimeSeconds * 1000) });
      });
      reply.setCookie(attemptCookie, cookie, { ...cookieOptions, maxAge: lifetimeSeconds });
      return reply.redirect(redirect.href);
    } catch {
      request.log.warn("Could not start OIDC sign-in");
      return reply.redirect(failureLocation);
    }
  });

  app.get(callbackPath, navigation, async (request, reply) => {
    reply.header("Cache-Control", "no-store").header("Referrer-Policy", "no-referrer");
    reply.clearCookie(attemptCookie, cookieOptions);
    const cookie = request.cookies[attemptCookie];
    if (!oidc || !cookie) return reply.redirect(failureLocation);
    try {
      const [attempt] = await db.delete(oidcLoginAttempts).where(and(eq(oidcLoginAttempts.cookieHash, hashToken(cookie)),
        gt(oidcLoginAttempts.expiresAt, new Date()))).returning();
      if (!attempt) return reply.redirect(failureLocation);
      const url = new URL(callbackUrl);
      url.search = new URL(request.url, callbackUrl).search;
      const tokens = await client.authorizationCodeGrant(await discover(oidc), url, {
        expectedState: attempt.state, expectedNonce: attempt.nonce, pkceCodeVerifier: attempt.verifier, idTokenExpected: true,
      });
      const claims = tokens.claims();
      if (!claims || claims.iss !== oidc.issuer) return reply.redirect(failureLocation);
      const [identity] = await db.select({ userId: oidcIdentities.userId }).from(oidcIdentities)
        .where(and(eq(oidcIdentities.issuer, claims.iss), eq(oidcIdentities.subject, claims.sub)));
      if (!identity) return reply.redirect(failureLocation);
      await signIn(request, reply, identity.userId);
      return reply.redirect("/");
    } catch {
      request.log.warn("Could not complete OIDC sign-in");
      return reply.redirect(failureLocation);
    }
  });
}

export async function cancelOidcLogin(db: Database, request: FastifyRequest, reply: FastifyReply) {
  const cookie = request.cookies[attemptCookie];
  if (cookie) {
    await db.delete(oidcLoginAttempts).where(eq(oidcLoginAttempts.cookieHash, hashToken(cookie)));
    reply.clearCookie(attemptCookie, cookieOptions);
  }
}
