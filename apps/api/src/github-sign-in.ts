import { createHash, randomBytes } from "node:crypto";
import { recordAudit } from "@concord/audit";
import { getSessionContext, hashToken, sessionCookieName } from "@concord/auth";
import { confirmGithubSchema, unlinkGithubSchema } from "@concord/contracts";
import {
  githubSignInAttempts as attempts,
  githubSignInIdentities as identities,
  users,
  sessions,
  oidcIdentities,
  type createDatabase,
} from "@concord/database";
import { and, eq, gt, inArray, lte, or } from "drizzle-orm";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { isOidcHttpsReady } from "./oidc.js";

type Database = ReturnType<typeof createDatabase>["db"];
export type GithubSignIn = { clientId: string; clientSecret: string };
const cookie = "__Host-concord_github";
const attributes = {
  httpOnly: true,
  secure: true,
  sameSite: "lax",
  path: "/",
} as const;
const callback = "/api/auth/github/callback";
const failed = "/login?github=failed";
const lifetime = 600;

export function readGithubSignIn(env: NodeJS.ProcessEnv) {
  const clientId = env.GITHUB_SIGN_IN_CLIENT_ID?.trim();
  const clientSecret = env.GITHUB_SIGN_IN_CLIENT_SECRET?.trim();
  if (!clientId && !clientSecret) return;
  if (!clientId || !clientSecret)
    throw new Error("Set both GitHub sign-in credentials");
  return { clientId, clientSecret };
}

async function githubSubject(
  provider: GithubSignIn,
  redirect_uri: string,
  code: string,
  code_verifier: string,
) {
  const token = await fetch("https://github.com/login/oauth/access_token", {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(10000),
    headers: { Accept: "application/json" },
    body: new URLSearchParams({
      client_id: provider.clientId,
      client_secret: provider.clientSecret,
      redirect_uri,
      code,
      code_verifier,
    }),
  });
  if (!token.ok) return;
  const { access_token } = z
    .object({ access_token: z.string().min(1), scope: z.literal("read:user") })
    .parse(await token.json());
  const profile = await fetch("https://api.github.com/user", {
    redirect: "error",
    signal: AbortSignal.timeout(10000),
    headers: {
      Authorization: `Bearer ${access_token}`,
      Accept: "application/vnd.github+json",
    },
  });
  if (!profile.ok) return;
  return String(
    z.object({ id: z.int().positive() }).parse(await profile.json()).id,
  );
}

export async function cancelGithubSignIn(
  db: Database,
  request: FastifyRequest,
  reply: FastifyReply,
) {
  const verifier = request.cookies[cookie];
  if (!verifier) return;
  await db.delete(attempts).where(eq(attempts.cookieHash, hashToken(verifier)));
  reply.clearCookie(cookie, attributes);
}

export function registerGithubSignIn(
  app: FastifyInstance,
  db: Database,
  options: {
    githubSignIn?: GithubSignIn | undefined;
    webOrigin: string;
    cookieSecure: boolean;
  },
  signIn: (
    request: FastifyRequest,
    reply: FastifyReply,
    userId: string,
    attempt: { expiresAt: Date },
    verifyLink: (tx: Pick<Database, "select">) => Promise<void>,
  ) => Promise<void>,
  activeOidcIssuer: () => Promise<string | undefined>,
) {
  const provider = options.githubSignIn;
  if (provider && !isOidcHttpsReady(options))
    throw new Error(
      "GitHub sign-in requires an HTTPS WEB_ORIGIN and secure cookies",
    );
  const redirect = new URL(callback, options.webOrigin).href;
  const navigation = {
    exposeHeadRoute: false,
    config: { rateLimit: { max: 30 } },
  };
  async function begin(
    request: FastifyRequest,
    reply: FastifyReply,
    clientId: string,
    sessionId: string | null,
  ) {
    const verifier = randomBytes(32).toString("base64url");
    const state = randomBytes(32).toString("base64url");
    const url = new URL("https://github.com/login/oauth/authorize");
    url.search = new URLSearchParams({
      client_id: clientId,
      redirect_uri: redirect,
      scope: "read:user",
      state,
      prompt: "select_account",
      code_challenge_method: "S256",
      code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    }).toString();
    const previous = request.cookies[cookie];
    await db.transaction(async (tx) => {
      await tx
        .delete(attempts)
        .where(
          or(
            lte(attempts.expiresAt, new Date()),
            previous ? eq(attempts.cookieHash, hashToken(previous)) : undefined,
          ),
        );
      await tx.insert(attempts).values({
        cookieHash: hashToken(verifier),
        stateHash: hashToken(`${clientId}:${state}`),
        sessionId,
        expiresAt: new Date(Date.now() + lifetime * 1000),
      });
    });
    reply
      .header("Cache-Control", "no-store")
      .setCookie(cookie, verifier, { ...attributes, maxAge: lifetime });
    return url.href;
  }
  app.get("/api/auth/github/start", navigation, async (request, reply) => {
    if (
      !provider ||
      (await getSessionContext(db, request.cookies[sessionCookieName]))
    )
      return reply.redirect(failed);
    return reply.redirect(await begin(request, reply, provider.clientId, null));
  });
  app.post("/api/account/github/link", async (request, reply) => {
    const context = await getSessionContext(
      db,
      request.cookies[sessionCookieName],
    );
    if (!context) return reply.code(401).send();
    if (!provider) return reply.code(404).send();
    confirmGithubSchema.parse(request.body);
    const [existing] = await db
      .select()
      .from(identities)
      .where(eq(identities.userId, context.user.id));
    if (existing)
      return reply.code(409).send({
        error: {
          code: "github_linked",
          message: "Unlink the current GitHub account first.",
          requestId: request.id,
        },
      });
    return {
      url: await begin(request, reply, provider.clientId, context.sessionId),
    };
  });
  app.post("/api/account/github/unlink", async (request, reply) => {
    const { subject } = unlinkGithubSchema.parse(request.body);
    const issuer = await activeOidcIssuer();
    const result = await db.transaction(async (tx) => {
      const context = await getSessionContext(
        tx,
        request.cookies[sessionCookieName],
        { forShare: true },
      );
      if (!context) return "unauthorized";
      const userId = context.user.id;
      const [account] = await tx
        .select({ password: users.passwordHash })
        .from(users)
        .where(eq(users.id, userId));
      if (!account?.password) {
        const [alternative] = issuer
          ? await tx
              .select()
              .from(oidcIdentities)
              .where(
                and(
                  eq(oidcIdentities.userId, userId),
                  eq(oidcIdentities.issuer, issuer),
                ),
              )
              .for("share")
          : [];
        if (!alternative) return "last_sign_in";
      }
      const [removed] = await tx
        .delete(identities)
        .where(
          and(eq(identities.userId, userId), eq(identities.subject, subject)),
        )
        .returning();
      if (!removed) return "github_changed";
      await tx
        .delete(attempts)
        .where(
          inArray(
            attempts.sessionId,
            tx
              .select({ id: sessions.id })
              .from(sessions)
              .where(eq(sessions.userId, userId)),
          ),
        );
      await recordAudit(tx, {
        workspaceId: null,
        actorId: userId,
        action: "github_sign_in.unlinked",
        targetType: "user",
        targetId: userId,
        requestId: request.id,
        outcome: "succeeded",
        metadata: {},
      });
      return "removed";
    });
    if (result === "removed") return reply.code(204).send();
    if (result === "unauthorized") return reply.code(401).send();
    return reply.code(409).send({
      error: {
        code: result,
        message:
          result === "last_sign_in"
            ? "Set up another sign-in method before unlinking GitHub."
            : "The GitHub link changed. Refresh account settings.",
        requestId: request.id,
      },
    });
  });
  app.get(callback, navigation, async (request, reply) => {
    reply
      .header("Cache-Control", "no-store")
      .header("Referrer-Policy", "no-referrer")
      .clearCookie(cookie, attributes);
    const verifier = request.cookies[cookie];
    if (!provider || !verifier) return reply.redirect(failed);
    let failure = failed;
    try {
      const [attempt] = await db
        .delete(attempts)
        .where(
          and(
            eq(attempts.cookieHash, hashToken(verifier)),
            gt(attempts.expiresAt, new Date()),
          ),
        )
        .returning();
      if (!attempt) return reply.redirect(failure);
      if (attempt.sessionId) failure = "/?github=failed";
      const { state, code } = z
        .object({ state: z.string(), code: z.string().min(1) })
        .strict()
        .parse(request.query);
      if (hashToken(`${provider.clientId}:${state}`) !== attempt.stateHash)
        return reply.redirect(failure);
      const token = request.cookies[sessionCookieName];
      const context = await getSessionContext(db, token);
      if ((context?.sessionId ?? null) !== attempt.sessionId)
        return reply.redirect(failure);
      const subject = await githubSubject(provider, redirect, code, verifier);
      if (!subject || attempt.expiresAt <= new Date())
        return reply.redirect(failure);
      if (attempt.sessionId) {
        await db.transaction(async (tx) => {
          const current = await getSessionContext(tx, token, {
            forShare: true,
          });
          if (!current || current.sessionId !== attempt.sessionId)
            throw new Error("Session changed");
          const userId = current.user.id;
          await tx.insert(identities).values({ userId, subject });
          await recordAudit(tx, {
            workspaceId: null,
            actorId: userId,
            action: "github_sign_in.linked",
            targetType: "user",
            targetId: userId,
            requestId: request.id,
            outcome: "succeeded",
            metadata: {},
          });
          if (attempt.expiresAt <= new Date())
            throw new Error("GitHub link attempt expired");
        });
        return reply.redirect("/?github=linked");
      }
      const [identity] = await db
        .select()
        .from(identities)
        .where(eq(identities.subject, subject));
      if (!identity) return reply.redirect(failure);
      await signIn(request, reply, identity.userId, attempt, async (tx) => {
        const [linked] = await tx
          .select()
          .from(identities)
          .where(
            and(
              eq(identities.userId, identity.userId),
              eq(identities.subject, subject),
            ),
          )
          .for("share");
        if (!linked) throw new Error("GitHub identity changed");
      });
      return reply.redirect("/");
    } catch {
      return reply.redirect(failure);
    }
  });
}
