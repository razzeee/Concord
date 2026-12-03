import { createHash, generateKeyPairSync, randomUUID, sign } from "node:crypto";
import { bootstrapAdministrator, sessionCookieName } from "@concord/auth";
import { createDatabase, migrateDatabase, oidcIdentities, oidcLoginAttempts, users } from "@concord/database";
import { createForgejoProvider } from "@concord/git";
import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import { createApp } from "./app.js";
import { readOidcOptions } from "./oidc.js";

const issuer = "https://id.example.test/tenant";
const oidc = { issuer, clientId: "concord", clientSecret: "test-secret" };
const options = { cookieSecure: true, webOrigin: "https://concord.example.test", logger: false,
  repositoryEncryptionKey: "unused", forgejoProviderFactory: createForgejoProvider };
const callback = "/api/auth/oidc/callback";

test("OIDC is optional and rejects incomplete or insecure configuration", async () => {
  expect(readOidcOptions({})).toBeUndefined();
  expect(() => readOidcOptions({ OIDC_CLIENT_SECRET: "secret" })).toThrow(/set together/);
  const env = { OIDC_ISSUER: issuer, OIDC_CLIENT_ID: oidc.clientId, OIDC_CLIENT_SECRET: oidc.clientSecret };
  expect(readOidcOptions(env)).toEqual(oidc);
  expect(() => readOidcOptions({ ...env, OIDC_ISSUER: "http://id.example.test" })).toThrow(/HTTPS/);
  const databaseUrl = "postgres://unused@localhost/unused";
  await expect(createApp({ ...options, databaseUrl, cookieSecure: false, oidc })).rejects.toThrow(/secure cookies/);
  const app = await createApp({ ...options, databaseUrl });
  try {
    expect((await app.inject("/api/auth/options")).json()).toEqual({ oidcEnabled: false });
    expect((await app.inject("/api/auth/oidc/start")).headers.location).toBe("/login?oidc=failed");
  } finally { await app.close(); }
});

test("callback query parameters do not reach the API logs or the login page", async () => {
  const logs: string[] = [];
  const app = await createApp({ ...options, databaseUrl: "postgres://unused@localhost/unused",
    logger: { stream: { write: line => { logs.push(line); } } } });
  try {
    const response = await app.inject("/%61pi/auth/oidc/callback?code=private-code&state=private-state");
    expect(response.headers.location).toBe("/login?oidc=failed");
    expect(response.headers["referrer-policy"]).toBe("no-referrer");
    expect(logs.join("")).toContain(callback);
    expect(logs.join("")).not.toMatch(/private-code|private-state/);
  } finally { await app.close(); }
});

describe.skipIf(!process.env.TEST_DATABASE_URL)("OIDC authorization code sign-in", () => {
  const database = createDatabase(process.env.TEST_DATABASE_URL ?? "postgres://unused@localhost/unused");
  const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const subject = randomUUID();
  const email = `oidc-${subject}@example.test`;
  const password = "local-account-password";
  let app: Awaited<ReturnType<typeof createApp>>;
  let userId: string;

  beforeAll(async () => {
    await migrateDatabase(process.env.TEST_DATABASE_URL!);
    app = await createApp({ ...options, databaseUrl: process.env.TEST_DATABASE_URL!, rateLimitEnabled: false, oidc });
    await bootstrapAdministrator(database.db, email, password);
    const [user] = await database.db.update(users).set({ isAdministrator: false }).where(eq(users.email, email)).returning();
    userId = user!.id;
    await database.db.insert(oidcIdentities).values([
      { issuer, subject, userId },
      { issuer: "https://other.example.test", subject: `other-${subject}`, userId },
    ]);
  });
  afterEach(() => vi.restoreAllMocks());
  afterAll(async () => {
    await app?.close();
    await database.db.delete(users).where(eq(users.email, email));
    await database.pool.end();
  });

  async function start(overrides: Record<string, unknown> = {}, badSignature = false) {
    let nonce = "";
    let challenge = "";
    let tokenRequests = 0;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      switch (String(input)) {
        case `${issuer}/.well-known/openid-configuration`:
          return Response.json({ issuer, authorization_endpoint: `${issuer}/authorize`, token_endpoint: `${issuer}/token`,
            jwks_uri: `${issuer}/keys`, id_token_signing_alg_values_supported: ["RS256"] });
        case `${issuer}/keys`:
          return Response.json({ keys: [{ ...publicKey.export({ format: "jwk" }), alg: "RS256", kid: "key" }] });
        case `${issuer}/token`: {
          tokenRequests++;
          const fields = new URLSearchParams(String(init?.body));
          expect(fields.get("redirect_uri")).toBe(options.webOrigin + callback);
          expect(fields.get("code")).toBe("test-code");
          expect(createHash("sha256").update(fields.get("code_verifier")!).digest("base64url")).toBe(challenge);
          const basic = new Headers(init?.headers).get("authorization")!;
          expect(basic.startsWith("Basic ")).toBe(true);
          expect(decodeURIComponent(Buffer.from(basic.slice(6), "base64").toString())).toBe("concord:test-secret");
          const now = Math.floor(Date.now() / 1000);
          const claims = { iss: issuer, sub: subject, aud: oidc.clientId, nonce, exp: now + 300, iat: now,
            email, email_verified: true, roles: ["admin"], ...overrides };
          const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
          const jwt = `${encode({ alg: "RS256", kid: "key" })}.${encode(claims)}`;
          const signature = sign("RSA-SHA256", Buffer.from(badSignature ? "different" : jwt), privateKey).toString("base64url");
          return Response.json({ id_token: `${jwt}.${signature}`, access_token: "unused", token_type: "Bearer" });
        }
        default: throw new Error("Unexpected provider endpoint");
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
    expect(cookie).toMatchObject({ httpOnly: true, secure: true, sameSite: "Lax", maxAge: 600 });
    const path = `${callback}?code=test-code&state=${params.get("state")}`;
    return { path, cookies: { [cookie.name]: cookie.value }, tokenRequests: () => tokenRequests };
  }

  test("discovery fails closed without blocking local password sign-in", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ issuer: "https://other.example.test" }));
    const result = await app.inject("/api/auth/oidc/start");
    expect(result.headers.location).toBe("/login?oidc=failed");
    expect(result.cookies).toHaveLength(0);
    const login = await app.inject({ method: "POST", url: "/api/auth/login", payload: { email, password } });
    expect(login.statusCode).toBe(200);
  });

  test("a linked identity rotates the local session and signs out through the existing endpoint", async () => {
    const login = await app.inject({ method: "POST", url: "/api/auth/login", payload: { email, password } });
    expect(login.statusCode).toBe(200);
    const old = login.cookies.find(cookie => cookie.name === sessionCookieName)!.value;
    expect((await app.inject("/api/auth/options")).json()).toEqual({ oidcEnabled: true });
    const attempt = await start();
    const result = await app.inject({ url: attempt.path, cookies: { ...attempt.cookies, [sessionCookieName]: old } });
    expect(result.headers.location).toBe("/");
    const session = result.cookies.find(cookie => cookie.name === sessionCookieName)!;
    expect(session).toMatchObject({ httpOnly: true, secure: true, sameSite: "Lax" });
    const cookies = { [sessionCookieName]: session.value };
    expect((await app.inject({ url: "/api/session", cookies })).json()).toMatchObject({ user: { id: userId, isAdministrator: false } });
    expect((await app.inject({ url: "/api/session", cookies: { [sessionCookieName]: old } })).statusCode).toBe(401);
    expect((await app.inject({ method: "POST", url: "/api/auth/logout", cookies })).statusCode).toBe(204);
    expect((await app.inject({ url: "/api/session", cookies })).statusCode).toBe(401);
    expect((await app.inject({ url: attempt.path, cookies: attempt.cookies })).headers.location).toBe("/login?oidc=failed");
    expect(attempt.tokenRequests()).toBe(1);
  });

  test.each([
    ["wrong nonce", { nonce: "other" }], ["wrong issuer", { iss: "https://other.example.test" }],
    ["wrong audience", { aud: "another-client" }], ["expired ID token", { exp: 1 }],
    ["unlinked subject with matching verified email", { sub: "unlinked" }],
    ["subject linked only at another issuer", { sub: `other-${subject}` }], ["invalid signature", {}],
  ] as const)("rejects %s", async (reason, overrides) => {
    const attempt = await start(overrides, reason === "invalid signature");
    const response = await app.inject({ url: attempt.path, cookies: attempt.cookies });
    expect(response.headers.location).toBe("/login?oidc=failed");
    expect(response.cookies.some(cookie => cookie.name === sessionCookieName)).toBe(false);
    expect(attempt.tokenRequests()).toBe(1);
  });

  test("rejects missing browser binding, mismatched state, and expired attempts before token exchange", async () => {
    const attempt = await start();
    expect((await app.inject(attempt.path)).headers.location).toBe("/login?oidc=failed");
    expect((await app.inject({ url: `${callback}?code=test-code&state=wrong`, cookies: attempt.cookies })).headers.location).toBe("/login?oidc=failed");
    expect(attempt.tokenRequests()).toBe(0);
    const expired = await start();
    const hash = createHash("sha256").update(Object.values(expired.cookies)[0]!).digest("hex");
    await database.db.update(oidcLoginAttempts).set({ expiresAt: new Date(0) }).where(eq(oidcLoginAttempts.cookieHash, hash));
    expect((await app.inject({ url: expired.path, cookies: expired.cookies })).headers.location).toBe("/login?oidc=failed");
    expect(expired.tokenRequests()).toBe(0);
  });
});
