import { createHash, generateKeyPairSync, randomUUID, sign } from "node:crypto";
import { bootstrapAdministrator, sessionCookieName } from "@werkli/auth";
import {
  createDatabase,
  migrateDatabase,
  oidcIdentities,
  oidcLoginAttempts,
  oidcProviders,
  users,
} from "@werkli/database";
import { createGitForgeProvider } from "@werkli/git";
import { eq, sql } from "drizzle-orm";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  test,
  vi,
} from "vitest";
import { createApp } from "./app.js";
import { expireDuringWrite } from "./expire-callback.test-support.js";
import { readOidcOptions, readOperatorLinks } from "./oidc.js";

const issuer = "https://id.example.test/tenant";
const oidc = { issuer, clientId: "concord", clientSecret: "test-secret" };
const options = {
  cookieSecure: true,
  webOrigin: "https://werkli.example.test",
  logger: false,
  repositoryEncryptionKey: "unused",
  gitForgeProviderFactory: createGitForgeProvider,
};
const callback = "/api/auth/oidc/callback";

test("anonymous login options expose only usable operator links", async () => {
  const app = await createApp({
    ...options,
    cookieSecure: false,
    databaseUrl: "postgres://unused@localhost/unused",
    operatorLinks: readOperatorLinks({
      WERKLI_PRIVACY_URL: "https://example.test/privacy",
      WERKLI_TERMS_URL: "javascript:alert(1)",
      WERKLI_ACCEPTABLE_USE_URL: "http://intranet.test/use",
      WERKLI_ABUSE_URL: "mailto:abuse@example.test",
      WERKLI_IMPRINT_URL: "https://admin:secret@example.test",
    }),
  });
  try {
    expect((await app.inject("/api/auth/options")).json()).toEqual({
      oidcEnabled: false,
      operatorLinks: {
        privacy: "https://example.test/privacy",
        acceptableUse: "http://intranet.test/use",
        abuse: "mailto:abuse@example.test",
      },
    });
    expect(readOperatorLinks({ WERKLI_ABUSE_URL: " " })).toBeUndefined();
  } finally {
    await app.close();
  }
});

test("OIDC is optional and rejects incomplete or insecure configuration", async () => {
  expect(readOidcOptions({})).toBeUndefined();
  expect(() => readOidcOptions({ OIDC_CLIENT_SECRET: "secret" })).toThrow(
    /set together/,
  );
  const env = {
    OIDC_ISSUER: issuer,
    OIDC_CLIENT_ID: oidc.clientId,
    OIDC_CLIENT_SECRET: oidc.clientSecret,
  };
  expect(readOidcOptions(env)).toEqual(oidc);
  expect(() =>
    readOidcOptions({ ...env, OIDC_ISSUER: "http://id.example.test" }),
  ).toThrow(/HTTPS/);
  const databaseUrl = "postgres://unused@localhost/unused";
  await expect(
    createApp({ ...options, databaseUrl, cookieSecure: false, oidc }),
  ).rejects.toThrow(/secure cookies/);
  const app = await createApp({ ...options, databaseUrl });
  try {
    expect((await app.inject("/api/auth/options")).json()).toEqual({
      oidcEnabled: false,
    });
    expect((await app.inject("/api/auth/oidc/start")).headers.location).toBe(
      "/login?oidc=failed",
    );
  } finally {
    await app.close();
  }
});

test("callback query parameters do not reach the API logs or the login page", async () => {
  const logs: string[] = [];
  const app = await createApp({
    ...options,
    databaseUrl: "postgres://unused@localhost/unused",
    logger: {
      stream: {
        write: (line) => {
          logs.push(line);
        },
      },
    },
  });
  try {
    const response = await app.inject(
      "/%61pi/auth/oidc/callback?code=private-code&state=private-state",
    );
    expect(response.headers.location).toBe("/login?oidc=failed");
    expect(response.headers["referrer-policy"]).toBe("no-referrer");
    expect(logs.join("")).toContain(callback);
    expect(logs.join("")).not.toMatch(/private-code|private-state/);
  } finally {
    await app.close();
  }
});

describe.skipIf(!process.env.TEST_DATABASE_URL)(
  "OIDC authorization code sign-in",
  () => {
    const database = createDatabase(
      process.env.TEST_DATABASE_URL ?? "postgres://unused@localhost/unused",
    );
    const { publicKey, privateKey } = generateKeyPairSync("rsa", {
      modulusLength: 2048,
    });
    const subject = randomUUID();
    const email = `oidc-${subject}@example.test`;
    const password = "local-account-password";
    let app: Awaited<ReturnType<typeof createApp>>;
    let userId: string;

    beforeAll(async () => {
      await migrateDatabase(process.env.TEST_DATABASE_URL!);
      app = await createApp({
        ...options,
        databaseUrl: process.env.TEST_DATABASE_URL!,
        rateLimitEnabled: false,
        oidc,
      });
      await bootstrapAdministrator(database.db, email, password);
      const [user] = await database.db
        .update(users)
        .set({ isAdministrator: false })
        .where(eq(users.email, email))
        .returning();
      userId = user!.id;
      await database.db.insert(oidcIdentities).values([
        { issuer, subject, userId },
        {
          issuer: "https://other.example.test",
          subject: `other-${subject}`,
          userId,
        },
      ]);
    });
    afterEach(() => vi.restoreAllMocks());
    afterAll(async () => {
      await app?.close();
      await database.db.delete(users).where(eq(users.email, email));
      await database.pool.end();
    });

    async function start(
      overrides: Record<string, unknown> = {},
      badSignature = false,
    ) {
      let nonce = "";
      let challenge = "";
      let tokenRequests = 0;
      vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
        switch (String(input)) {
          case `${issuer}/.well-known/openid-configuration`:
            return Response.json({
              issuer,
              authorization_endpoint: `${issuer}/authorize`,
              token_endpoint: `${issuer}/token`,
              jwks_uri: `${issuer}/keys`,
              id_token_signing_alg_values_supported: ["RS256"],
            });
          case `${issuer}/keys`:
            return Response.json({
              keys: [
                {
                  ...publicKey.export({ format: "jwk" }),
                  alg: "RS256",
                  kid: "key",
                },
              ],
            });
          case `${issuer}/token`: {
            tokenRequests++;
            const fields = new URLSearchParams(String(init?.body));
            expect(fields.get("redirect_uri")).toBe(
              options.webOrigin + callback,
            );
            expect(fields.get("code")).toBe("test-code");
            expect(
              createHash("sha256")
                .update(fields.get("code_verifier")!)
                .digest("base64url"),
            ).toBe(challenge);
            const basic = new Headers(init?.headers).get("authorization")!;
            expect(basic.startsWith("Basic ")).toBe(true);
            expect(
              decodeURIComponent(
                Buffer.from(basic.slice(6), "base64").toString(),
              ),
            ).toBe("concord:test-secret");
            const now = Math.floor(Date.now() / 1000);
            const claims = {
              iss: issuer,
              sub: subject,
              aud: oidc.clientId,
              nonce,
              exp: now + 300,
              iat: now,
              email,
              email_verified: true,
              roles: ["admin"],
              ...overrides,
            };
            const encode = (value: object) =>
              Buffer.from(JSON.stringify(value)).toString("base64url");
            const jwt = `${encode({ alg: "RS256", kid: "key" })}.${encode(claims)}`;
            const signature = sign(
              "RSA-SHA256",
              Buffer.from(badSignature ? "different" : jwt),
              privateKey,
            ).toString("base64url");
            return Response.json({
              id_token: `${jwt}.${signature}`,
              access_token: "unused",
              token_type: "Bearer",
            });
          }
          default:
            throw new Error("Unexpected provider endpoint");
        }
      });
      const result = await app.inject("/api/auth/oidc/start");
      const url = new URL(result.headers.location!);
      expect(url.origin + url.pathname).toBe(`${issuer}/authorize`);
      const params = url.searchParams;
      expect(params.get("scope")).toBe("openid");
      expect(params.get("code_challenge_method")).toBe("S256");
      expect(params.get("redirect_uri")).toBe(options.webOrigin + callback);
      nonce = params.get("nonce")!;
      challenge = params.get("code_challenge")!;
      const cookie = result.cookies[0]!;
      expect(cookie).toMatchObject({
        httpOnly: true,
        secure: true,
        sameSite: "Lax",
        maxAge: 600,
      });
      const path = `${callback}?code=test-code&state=${params.get("state")}`;
      return {
        path,
        cookies: { [cookie.name]: cookie.value },
        tokenRequests: () => tokenRequests,
      };
    }

    test("discovery fails closed without blocking local password sign-in", async () => {
      vi.spyOn(globalThis, "fetch").mockResolvedValue(
        Response.json({ issuer: "https://other.example.test" }),
      );
      const result = await app.inject("/api/auth/oidc/start");
      expect(result.headers.location).toBe("/login?oidc=failed");
      expect(result.cookies).toHaveLength(0);
      const login = await app.inject({
        method: "POST",
        url: "/api/auth/login",
        payload: { email, password },
      });
      expect(login.statusCode).toBe(200);
    });

    test("a linked identity rotates the local session and signs out through the existing endpoint", async () => {
      const login = await app.inject({
        method: "POST",
        url: "/api/auth/login",
        payload: { email, password },
      });
      expect(login.statusCode).toBe(200);
      const old = login.cookies.find(
        (cookie) => cookie.name === sessionCookieName,
      )!.value;
      expect((await app.inject("/api/auth/options")).json()).toEqual({
        oidcEnabled: true,
      });
      const attempt = await start();
      const result = await app.inject({
        url: attempt.path,
        cookies: { ...attempt.cookies, [sessionCookieName]: old },
      });
      expect(result.headers.location).toBe("/");
      const session = result.cookies.find(
        (cookie) => cookie.name === sessionCookieName,
      )!;
      expect(session).toMatchObject({
        httpOnly: true,
        secure: true,
        sameSite: "Lax",
      });
      const cookies = { [sessionCookieName]: session.value };
      expect(
        (await app.inject({ url: "/api/session", cookies })).json(),
      ).toMatchObject({ user: { id: userId, isAdministrator: false } });
      expect(
        (
          await app.inject({
            url: "/api/session",
            cookies: { [sessionCookieName]: old },
          })
        ).statusCode,
      ).toBe(401);
      expect(
        (await app.inject({ method: "POST", url: "/api/auth/logout", cookies }))
          .statusCode,
      ).toBe(204);
      expect(
        (await app.inject({ url: "/api/session", cookies })).statusCode,
      ).toBe(401);
      expect(
        (await app.inject({ url: attempt.path, cookies: attempt.cookies }))
          .headers.location,
      ).toBe("/login?oidc=failed");
      expect(attempt.tokenRequests()).toBe(1);
    });

    test.each([
      ["wrong nonce", { nonce: "other" }],
      ["wrong issuer", { iss: "https://other.example.test" }],
      ["wrong audience", { aud: "another-client" }],
      ["expired ID token", { exp: 1 }],
      ["unlinked subject with matching verified email", { sub: "unlinked" }],
      ["subject linked only at another issuer", { sub: `other-${subject}` }],
      ["invalid signature", {}],
    ] as const)("rejects %s", async (reason, overrides) => {
      const attempt = await start(overrides, reason === "invalid signature");
      const response = await app.inject({
        url: attempt.path,
        cookies: attempt.cookies,
      });
      expect(response.headers.location).toBe("/login?oidc=failed");
      expect(
        response.cookies.some((cookie) => cookie.name === sessionCookieName),
      ).toBe(false);
      expect(attempt.tokenRequests()).toBe(1);
    });

    test("rejects missing browser binding, mismatched state, and expired attempts before token exchange", async () => {
      const attempt = await start();
      expect((await app.inject(attempt.path)).headers.location).toBe(
        "/login?oidc=failed",
      );
      expect(
        (
          await app.inject({
            url: `${callback}?code=test-code&state=wrong`,
            cookies: attempt.cookies,
          })
        ).headers.location,
      ).toBe("/login?oidc=failed");
      expect(attempt.tokenRequests()).toBe(0);
      const expired = await start();
      const hash = createHash("sha256")
        .update(Object.values(expired.cookies)[0]!)
        .digest("hex");
      await database.db
        .update(oidcLoginAttempts)
        .set({ expiresAt: new Date(0) })
        .where(eq(oidcLoginAttempts.cookieHash, hash));
      expect(
        (await app.inject({ url: expired.path, cookies: expired.cookies }))
          .headers.location,
      ).toBe("/login?oidc=failed");
      expect(expired.tokenRequests()).toBe(0);
    });
  },
);

describe.skipIf(!process.env.TEST_DATABASE_URL).each(["closed", "public"])(
  "DB-configured OIDC provider with JIT auto-provisioning and %s registration",
  (registrationMode) => {
    const database = createDatabase(
      process.env.TEST_DATABASE_URL ?? "postgres://unused@localhost/unused",
    );
    const { publicKey, privateKey } = generateKeyPairSync("rsa", {
      modulusLength: 2048,
    });
    const jitIssuer = "https://jit-id.example.test";
    const adminEmail = `jit-admin-${randomUUID()}@example.test`;
    const jitUserEmail = `jit-new-${randomUUID()}@acme.test`;
    const jitDeniedEmail = `jit-denied-${randomUUID()}@other.test`;
    const adminPassword = "admin-account-password";
    let app: Awaited<ReturnType<typeof createApp>>;
    let adminCookie: string;

    beforeAll(async () => {
      await migrateDatabase(process.env.TEST_DATABASE_URL!);
      await database.db.delete(oidcProviders);
      app = await createApp({
        ...options,
        registrationMode,
        repositoryEncryptionKey: Buffer.alloc(32, 9).toString("base64"),
        databaseUrl: process.env.TEST_DATABASE_URL!,
        rateLimitEnabled: false,
      });
      await bootstrapAdministrator(database.db, adminEmail, adminPassword);
      const login = await app.inject({
        method: "POST",
        url: "/api/auth/login",
        headers: { origin: options.webOrigin },
        payload: { email: adminEmail, password: adminPassword },
      });
      expect(login.statusCode).toBe(200);
      const cookie = login.cookies.find((c) => c.name === sessionCookieName)!;
      adminCookie = `${cookie.name}=${cookie.value}`;
    });

    afterEach(() => vi.restoreAllMocks());
    afterAll(async () => {
      await app?.close();
      await database.db.delete(oidcProviders);
      await database.db.delete(users).where(eq(users.email, adminEmail));
      await database.db.delete(users).where(eq(users.email, jitUserEmail));
      await database.db.delete(users).where(eq(users.email, jitDeniedEmail));
      await database.pool.end();
    });

    const handle = `jit_${randomUUID().slice(0, 8)}`;
    async function runOidcFlow(
      claimsOverride: Record<string, unknown>,
      flow?: { version?: string; duringExchange?: () => Promise<void> },
    ) {
      let nonce = "";
      let challenge = "";
      vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
        switch (String(input)) {
          case `${jitIssuer}/.well-known/openid-configuration`:
            return Response.json({
              issuer: jitIssuer,
              authorization_endpoint: `${jitIssuer}/authorize`,
              token_endpoint: `${jitIssuer}/token`,
              jwks_uri: `${jitIssuer}/keys`,
              id_token_signing_alg_values_supported: ["RS256"],
            });
          case `${jitIssuer}/keys`:
            return Response.json({
              keys: [
                {
                  ...publicKey.export({ format: "jwk" }),
                  kid: "jit-key",
                  use: "sig",
                  alg: "RS256",
                },
              ],
            });
          case `${jitIssuer}/token`: {
            await flow?.duringExchange?.();
            const body = new URLSearchParams(String(init?.body));
            expect(
              createHash("sha256")
                .update(body.get("code_verifier")!)
                .digest("base64url"),
            ).toBe(challenge);
            const now = Math.floor(Date.now() / 1000);
            const claims = {
              iss: jitIssuer,
              sub: `sub-${randomUUID()}`,
              aud: "concord-jit",
              nonce,
              exp: now + 300,
              iat: now,
              email: jitUserEmail,
              email_verified: true,
              name: "JIT User",
              ...claimsOverride,
            };
            const unsigned = [
              Buffer.from(
                JSON.stringify({ alg: "RS256", kid: "jit-key", typ: "JWT" }),
              ).toString("base64url"),
              Buffer.from(JSON.stringify(claims)).toString("base64url"),
            ].join(".");
            const signature = sign(
              "RSA-SHA256",
              Buffer.from(unsigned),
              privateKey,
            ).toString("base64url");
            return Response.json({
              access_token: "unused",
              token_type: "Bearer",
              id_token: `${unsigned}.${signature}`,
            });
          }
          default:
            throw new Error(`Unexpected fetch ${String(input)}`);
        }
      });
      const started = await app.inject(
        flow?.version
          ? `/api/auth/oidc/start?signup=${encodeURIComponent(flow.version)}`
          : "/api/auth/oidc/start",
      );
      expect(started.statusCode).toBe(302);
      const url = new URL(started.headers.location as string);
      expect(url.searchParams.get("scope")).toBe("openid profile email");
      nonce = url.searchParams.get("nonce")!;
      challenge = url.searchParams.get("code_challenge")!;
      const cookie = started.cookies[0]!;
      const result = await app.inject({
        url: `${callback}?code=jit-code&state=${url.searchParams.get("state")}`,
        cookies: { [cookie.name]: cookie.value },
      });
      if (result.headers.location !== "/login?oidc=handle") return result;
      const pending = result.cookies.find(
        (c) => c.name === cookie.name && c.value,
      )!;
      expect(result.cookies.some((c) => c.name === sessionCookieName)).toBe(
        false,
      );
      const finish = (choice: string) =>
        app.inject({
          method: "POST",
          url: "/api/auth/signup/oidc",
          headers: { origin: options.webOrigin },
          cookies: { [cookie.name]: pending.value },
          payload: { handle: choice },
        });
      if (claimsOverride.sub) {
        const adminIdentity = await app.inject({
          url: "/api/account/federation",
          headers: { cookie: adminCookie },
        });
        expect((await finish(adminIdentity.json().handle)).statusCode).toBe(
          409,
        );
      }
      const completed = await finish(handle);
      if (completed.statusCode === 200)
        expect((await finish(handle)).statusCode).toBe(400);
      return completed;
    }

    function saveProvider(
      settings = {
        autoProvisionUsers: true,
        allowedEmailDomains: ["acme.test"],
      },
    ) {
      return app.inject({
        method: "PUT",
        url: "/api/admin/auth/oidc",
        headers: { cookie: adminCookie, origin: options.webOrigin },
        payload: {
          enabled: true,
          issuer: jitIssuer,
          clientId: "concord-jit",
          clientSecret: "super-secret-client-secret",
          ...settings,
        },
      });
    }

    test.each([
      { autoProvisionUsers: false, allowedEmailDomains: ["acme.test"] },
      { autoProvisionUsers: true, allowedEmailDomains: ["other.test"] },
    ])("rechecks provisioning after the token exchange: %o", async (policy) => {
      const email = `changing-${randomUUID()}@acme.test`;
      const headers = { cookie: adminCookie, origin: options.webOrigin };
      const url = "/api/admin/auth/oidc";
      const initial = await saveProvider();
      expect(initial.statusCode).toBe(200);
      try {
        let updated: number | undefined;
        const { version } = (await app.inject("/api/auth/signup")).json();
        const result = await runOidcFlow(
          { email },
          {
            version,
            duringExchange: async () => {
              updated = (await saveProvider(policy)).statusCode;
            },
          },
        );
        expect(updated).toBe(200);
        expect(result.headers.location).toBe("/login?oidc=failed");
        expect(result.cookies.some((c) => c.name === sessionCookieName)).toBe(
          false,
        );
        const accounts = await database.db
          .select({ id: users.id })
          .from(users)
          .where(eq(users.email, email));
        expect(accounts).toEqual([]);
      } finally {
        await app.inject({ method: "DELETE", url, headers });
        await database.db.delete(users).where(eq(users.email, email));
      }
    });

    test("rolls back signup if the OIDC attempt expires while saving the identity", async () => {
      expect((await saveProvider()).statusCode).toBe(200);
      try {
        const { version } = (await app.inject("/api/auth/signup")).json();
        const result = await expireDuringWrite(
          database.db,
          sql`oidc_identities`,
          () => runOidcFlow({}, { version }),
        );
        expect(result.statusCode).toBe(400);
        expect(
          await database.db
            .select({ id: users.id })
            .from(users)
            .where(eq(users.email, jitUserEmail)),
        ).toEqual([]);
      } finally {
        await database.db.delete(oidcProviders);
      }
    });

    test("rejects attempts that expire during token exchange before provisioning or sign-in", async () => {
      expect((await saveProvider()).statusCode).toBe(200);
      vi.useFakeTimers({ toFake: ["Date"] });
      try {
        const { version } = (await app.inject("/api/auth/signup")).json();
        const expired = await runOidcFlow(
          {},
          {
            version,
            duringExchange: async () => {
              vi.setSystemTime(Date.now() + 600_000);
            },
          },
        );
        expect(expired.headers.location).toBe("/login?oidc=failed");
        expect(expired.cookies.some((c) => c.name === sessionCookieName)).toBe(
          false,
        );
        expect(
          await database.db
            .select({ id: users.id })
            .from(users)
            .where(eq(users.email, jitUserEmail)),
        ).toEqual([]);
      } finally {
        vi.useRealTimers();
        await database.db.delete(oidcProviders);
      }
    });

    test("saves provider config, auto-provisions verified allowed users, rejects unverified/disallowed, and removes config", async () => {
      expect((await app.inject("/api/auth/options")).json()).toEqual({
        oidcEnabled: false,
      });

      const saved = await saveProvider();
      expect(saved.statusCode, saved.body).toBe(200);
      expect(saved.json()).toMatchObject({
        source: "database",
        enabled: true,
        issuer: jitIssuer,
        clientId: "concord-jit",
        clientSecretConfigured: true,
        autoProvisionUsers: true,
        allowedEmailDomains: ["acme.test"],
      });
      expect(saved.body).not.toContain("super-secret-client-secret");
      expect((await app.inject("/api/auth/options")).json()).toEqual({
        oidcEnabled: true,
      });

      const unverified = await runOidcFlow({ email_verified: false });
      expect(unverified.headers.location).toBe("/login?oidc=failed");

      const wrongDomain = await runOidcFlow({
        email: jitDeniedEmail,
        email_verified: true,
      });
      expect(wrongDomain.headers.location).toBe("/login?oidc=failed");

      const existingLocal = await runOidcFlow({
        email: adminEmail,
        email_verified: true,
      });
      expect(existingLocal.headers.location).toBe("/login?oidc=failed");

      const subjectId = `jit-sub-${randomUUID()}`;
      if (registrationMode === "public") {
        const { version } = (await app.inject("/api/auth/signup")).json();
        const url = "/api/admin/auth/signup";
        const headers = { cookie: adminCookie, origin: options.webOrigin };
        const { revision } = (await app.inject({ url, headers })).json();
        const set = async (paused: boolean, revision: number) => {
          expect(
            (
              await app.inject({
                method: "PUT",
                url,
                headers,
                payload: { paused, revision },
              })
            ).statusCode,
          ).toBe(204);
        };
        const stopped = await runOidcFlow(
          { sub: subjectId },
          {
            version,
            duringExchange: async () => {
              await set(true, revision);
              await set(false, revision + 1);
            },
          },
        );
        expect(stopped.headers.location).toBe("/login?oidc=failed");
        expect(stopped.cookies.some((c) => c.name === sessionCookieName)).toBe(
          false,
        );
        expect(
          (await app.inject({ url: "/api/admin/users", headers })).json().users,
        ).not.toContainEqual(expect.objectContaining({ email: jitUserEmail }));
        const current = (await app.inject("/api/auth/signup")).json();
        const created = await runOidcFlow({ sub: subjectId }, current);
        expect(created.json()).toEqual({ signedIn: false });
      }
      const provisioned = await runOidcFlow({
        sub: subjectId,
        email: jitUserEmail,
        email_verified: true,
        name: "JIT User",
      });
      if (registrationMode === "public")
        expect(provisioned.headers.location).toBe("/");
      else expect(provisioned.json()).toEqual({ signedIn: true });
      const sessionCookie = provisioned.cookies.find(
        (c) => c.name === sessionCookieName,
      )!;
      const session = await app.inject({
        url: "/api/session",
        cookies: { [sessionCookie.name]: sessionCookie.value },
      });
      expect(session.statusCode).toBe(200);
      expect(session.json()).toMatchObject({
        user: { email: jitUserEmail, name: "JIT User", isAdministrator: false },
      });
      const workspacesRes = await app.inject({
        url: "/api/workspaces",
        cookies: { [sessionCookie.name]: sessionCookie.value },
      });
      expect(workspacesRes.json()).toEqual([]);
      expect(
        (
          await app.inject({
            url: "/api/account/federation",
            cookies: { [sessionCookie.name]: sessionCookie.value },
          })
        ).json(),
      ).toMatchObject({ handle, enabled: false });

      let deleted: number | undefined;
      const interrupted = await runOidcFlow(
        { sub: subjectId },
        {
          duringExchange: async () => {
            const response = await app.inject({
              method: "DELETE",
              url: "/api/admin/auth/oidc",
              headers: { cookie: adminCookie, origin: options.webOrigin },
            });
            deleted = response.statusCode;
          },
        },
      );
      expect(deleted).toBe(204);
      expect(interrupted.headers.location).toBe("/login?oidc=failed");
      expect(
        interrupted.cookies.some((c) => c.name === sessionCookieName),
      ).toBe(false);
      expect((await app.inject("/api/auth/options")).json()).toEqual({
        oidcEnabled: false,
      });
    });
  },
);
