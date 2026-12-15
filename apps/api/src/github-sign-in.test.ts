import { createHash, randomUUID } from "node:crypto";
import {
  bootstrapAdministrator,
  hashToken,
  sessionCookieName,
} from "@concord/auth";
import {
  createDatabase,
  migrateDatabase,
  personalGitAccounts,
  sessions,
  users,
  githubSignInIdentities,
  githubSignInAttempts,
  oidcIdentities,
} from "@concord/database";
import { createGitForgeProvider } from "@concord/git";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { createApp } from "./app.js";
import { expireDuringWrite } from "./expire-callback.test-support.js";

test("disabled GitHub sign-in redacts callback secrets and offers no login", async () => {
  const logs: string[] = [];
  const app = await createApp({
    databaseUrl: "postgres://unused@localhost/unused",
    webOrigin: "http://localhost:5173",
    cookieSecure: false,
    logger: {
      stream: {
        write: (line) => {
          logs.push(line);
        },
      },
    },
    repositoryEncryptionKey: "unused",
    gitForgeProviderFactory: createGitForgeProvider,
  });
  try {
    expect((await app.inject("/api/auth/options")).json()).toEqual({
      oidcEnabled: false,
    });
    expect((await app.inject("/api/auth/github/start")).headers.location).toBe(
      "/login?github=failed",
    );
    const response = await app.inject(
      "/%61pi/auth/github/callback?code=private-code&state=private-state",
    );
    expect(response.headers.location).toBe("/login?github=failed");
    expect(response.headers["referrer-policy"]).toBe("no-referrer");
    expect(logs.join("")).not.toMatch(/private-code|private-state/);
  } finally {
    await app.close();
  }
});

describe.skipIf(!process.env.TEST_DATABASE_URL)("GitHub sign-in", () => {
  const databaseUrl = process.env.TEST_DATABASE_URL!;
  const database = createDatabase(
    databaseUrl ?? "postgres://unused@localhost/unused",
  );
  const email = `github-${randomUUID()}@example.test`;
  const password = "local-account-password";
  const subject = Math.floor(Math.random() * 1e9) + 1;
  const link = "/api/account/github/link";
  const start = "/api/auth/github/start";
  const callback = "/api/auth/github/callback";
  const issuer = "https://issuer.example.test";
  let app: Awaited<ReturnType<typeof createApp>>;
  let session: string;
  let userId: string;
  let challenge: string;
  const provider = vi.fn(async (url: string, init: RequestInit) => {
    if (url === "https://github.com/login/oauth/access_token") {
      const body = new URLSearchParams(String(init.body));
      expect(
        createHash("sha256")
          .update(body.get("code_verifier")!)
          .digest("base64url"),
      ).toBe(challenge);
      return Response.json({ access_token: "fixture", scope: "read:user" });
    }
    expect(url).toBe("https://api.github.com/user");
    expect(new Headers(init.headers).get("authorization")).toBe(
      "Bearer fixture",
    );
    return Response.json({ id: subject, login: "robin", email });
  });
  beforeAll(async () => {
    await migrateDatabase(databaseUrl);
    app = await createApp({
      databaseUrl,
      webOrigin: "https://concord.example.test",
      cookieSecure: true,
      logger: false,
      repositoryEncryptionKey: "unused",
      gitForgeProviderFactory: createGitForgeProvider,
      githubSignIn: { clientId: "test", clientSecret: "fixture" },
      oidc: { issuer, clientId: "oidc", clientSecret: "fixture" },
    });
    await bootstrapAdministrator(database.db, email, password);
    const login = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      payload: { email, password },
    });
    session = login.cookies.find((c) => c.name === sessionCookieName)!.value;
    userId = login.json().user.id;
    vi.stubGlobal("fetch", provider);
  });
  afterAll(async () => {
    vi.unstubAllGlobals();
    await app?.close();
    await database.db.delete(users).where(eq(users.email, email));
    await database.pool.end();
  });
  async function begin(linking = false) {
    const response = linking
      ? await app.inject({
          method: "POST",
          url: link,
          cookies: { [sessionCookieName]: session },
          payload: { confirm: true },
        })
      : await app.inject(start);
    expect(response.statusCode).toBe(linking ? 200 : 302);
    const authorization = new URL(
      linking ? response.json().url : response.headers.location!,
    );
    expect(authorization.origin).toBe("https://github.com");
    expect(authorization.searchParams.get("scope")).toBe("read:user");
    challenge = authorization.searchParams.get("code_challenge")!;
    const cookie = response.cookies.find(
      (c) => c.name === "__Host-concord_github",
    )!;
    return {
      url: `${callback}?code=fixture&state=${authorization.searchParams.get("state")}`,
      cookies: {
        "__Host-concord_github": cookie.value,
        ...(linking ? { [sessionCookieName]: session } : {}),
      },
    };
  }
  test("only a confirmed link signs in, without granting Git access", async () => {
    expect((await app.inject("/api/auth/signup")).json().version).toBeNull();
    expect((await app.inject("/api/auth/options")).json()).toEqual({
      oidcEnabled: true,
      githubEnabled: true,
    });
    const unknown = await app.inject(await begin());
    expect(unknown.headers.location).toBe("/login?github=failed");
    expect(unknown.cookies.some((c) => c.name === sessionCookieName)).toBe(
      false,
    );
    expect((await app.inject(await begin(true))).headers.location).toBe(
      "/?github=linked",
    );
    expect(
      (
        await app.inject({
          method: "POST",
          url: link,
          cookies: { [sessionCookieName]: session },
          payload: { confirm: true },
        })
      ).statusCode,
    ).toBe(409);
    const login = await app.inject(await begin());
    const token = login.cookies.find(
      (c) => c.name === sessionCookieName,
    )!.value;
    expect(
      (
        await app.inject({
          url: "/api/session",
          cookies: { [sessionCookieName]: token },
        })
      ).json().user.id,
    ).toBe(userId);
    expect(
      await database.db
        .select()
        .from(personalGitAccounts)
        .where(eq(personalGitAccounts.userId, userId)),
    ).toEqual([]);
    await database.db
      .delete(githubSignInIdentities)
      .where(eq(githubSignInIdentities.userId, userId));
  });
  test.each([true, false])(
    "rejects an expired GitHub write (linking: %s)",
    async (linking) => {
      const sessionIds = () =>
        database.db
          .select({ id: sessions.id })
          .from(sessions)
          .where(eq(sessions.userId, userId))
          .orderBy(sessions.id);
      const before = await sessionIds();
      if (!linking)
        await database.db
          .insert(githubSignInIdentities)
          .values({ subject: String(subject), userId });
      try {
        const attempt = await begin(linking);
        const response = await expireDuringWrite(
          database.db,
          linking ? sql`github_sign_in_identities` : sql`sessions`,
          async () => app.inject(attempt),
        );
        expect(response.headers.location).toBe(
          linking ? "/?github=failed" : "/login?github=failed",
        );
        expect(response.cookies.some((c) => c.name === sessionCookieName)).toBe(
          false,
        );
        const identities = await database.db
          .select()
          .from(githubSignInIdentities)
          .where(eq(githubSignInIdentities.userId, userId));
        expect(identities).toHaveLength(linking ? 0 : 1);
        expect(await sessionIds()).toEqual(before);
      } finally {
        await database.db
          .delete(githubSignInIdentities)
          .where(eq(githubSignInIdentities.userId, userId));
      }
    },
  );
  test("rejects broader GitHub scopes without using the token", async () => {
    provider
      .mockClear()
      .mockResolvedValueOnce(
        Response.json({ access_token: "fixture", scope: "read:user,repo" }),
      );
    expect((await app.inject(await begin(true))).headers.location).toBe(
      "/?github=failed",
    );
    expect(provider).toHaveBeenCalledTimes(1);
  });
  test("rejects unconfirmed linking and stale, replayed or mismatched callbacks before exchange", async () => {
    expect(
      (
        await app.inject({
          method: "POST",
          url: link,
          payload: { confirm: true },
        })
      ).statusCode,
    ).toBe(401);
    expect(
      (
        await app.inject({
          method: "POST",
          url: link,
          cookies: { [sessionCookieName]: session },
          payload: { confirm: false },
        })
      ).statusCode,
    ).toBe(400);
    const stale = await begin(true);
    await database.db
      .update(githubSignInAttempts)
      .set({ expiresAt: new Date(0) })
      .where(
        eq(
          githubSignInAttempts.cookieHash,
          hashToken(stale.cookies["__Host-concord_github"]!),
        ),
      );
    provider.mockClear();
    expect((await app.inject(stale)).headers.location).toBe(
      "/login?github=failed",
    );
    const mismatch = await begin(true);
    const wrongState = await begin();
    expect(
      (
        await app.inject({
          ...mismatch,
          cookies: { ...mismatch.cookies, [sessionCookieName]: "other" },
        })
      ).headers.location,
    ).toBe("/?github=failed");
    expect((await app.inject(mismatch)).headers.location).toBe(
      "/login?github=failed",
    );
    expect(
      (await app.inject({ ...wrongState, url: wrongState.url + "changed" }))
        .headers.location,
    ).toBe("/login?github=failed");
    expect(provider).not.toHaveBeenCalled();
  });
  test("unlink requires confirmation and another usable sign-in method", async () => {
    const url = "/api/account/github/unlink";
    const cookies = { [sessionCookieName]: session };
    const payload = { confirm: true, subject: String(subject) };
    expect(
      (await app.inject({ method: "POST", url, payload })).statusCode,
    ).toBe(401);
    expect(
      (
        await app.inject({
          method: "POST",
          url,
          cookies,
          payload: { ...payload, confirm: false },
        })
      ).statusCode,
    ).toBe(400);
    const [account] = await database.db
      .select()
      .from(users)
      .where(eq(users.id, userId));
    await database.db
      .insert(githubSignInIdentities)
      .values({ subject: String(subject), userId });
    await database.db
      .update(users)
      .set({ passwordHash: null })
      .where(eq(users.id, userId));
    const unlink = () => app.inject({ method: "POST", url, cookies, payload });
    try {
      await database.db.insert(oidcIdentities).values({
        userId,
        subject: userId,
        issuer: "https://inactive.example.test",
      });
      expect((await unlink()).statusCode).toBe(409);
      expect(
        (await app.inject({ url: "/api/account/identities", cookies })).json()
          .github.subject,
      ).toBe(String(subject));
      await database.db
        .insert(oidcIdentities)
        .values({ userId, subject: userId, issuer });
      expect((await unlink()).statusCode).toBe(204);
    } finally {
      await database.db
        .update(users)
        .set({ passwordHash: account!.passwordHash })
        .where(eq(users.id, userId));
    }
    await database.db
      .delete(oidcIdentities)
      .where(eq(oidcIdentities.userId, userId));
    expect((await app.inject(await begin(true))).headers.location).toBe(
      "/?github=linked",
    );
    expect((await unlink()).statusCode).toBe(204);
    expect((await app.inject(await begin())).headers.location).toBe(
      "/login?github=failed",
    );
  });
});
