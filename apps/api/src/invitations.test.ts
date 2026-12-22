import { SMTPServer } from "smtp-server";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
  describe,
  vi,
} from "vitest";
import { bootstrapAdministrator } from "@werkli/auth";
import { createDatabase, migrateDatabase } from "@werkli/database";
import { sql } from "drizzle-orm";
import { createApp } from "./app.js";

const databaseUrl = process.env.TEST_DATABASE_URL;
describe.skipIf(!databaseUrl)("Registration and workspace invitations", () => {
  const database = createDatabase(databaseUrl ?? "postgres://localhost/unused");
  const origin = "https://werkli.example.org";
  const email = "guest@example.org";
  const password = "private-password";
  const admin = "admin@example.org";
  let cookie: string;
  let app: Awaited<ReturnType<typeof createApp>>;
  let logs = "";
  const mail: string[] = [];
  let rejectMail = false;
  let duringDelivery: (() => Promise<void>) | undefined;
  const smtp = new SMTPServer({
    disabledCommands: ["AUTH", "STARTTLS"],
    onData(stream, _session, done) {
      let body = "";
      stream.on("data", (chunk) => {
        body += chunk;
      });
      stream.on("end", async () => {
        mail.push(body);
        await duringDelivery?.();
        done(rejectMail ? new Error("Delivery rejected") : undefined);
      });
    },
  });
  beforeAll(async () => {
    await migrateDatabase(databaseUrl!);
    await new Promise<void>((resolve) => smtp.listen(0, "127.0.0.1", resolve));
  });
  async function startApp(registrationMode?: string) {
    const addr = smtp.server.address();
    if (!addr || typeof addr === "string") throw new Error("No SMTP listener");
    app = await createApp({
      databaseUrl: databaseUrl!,
      webOrigin: origin,
      registrationMode,
      cookieSecure: true,
      repositoryEncryptionKey: Buffer.alloc(32, 7).toString("base64"),
      smtpUrl: `smtp://127.0.0.1:${addr.port}`,
      smtpFrom: "sender@example.org",
      logger: {
        stream: {
          write(line: string) {
            logs += line;
          },
        },
      },
    });
  }
  beforeEach(() => startApp());
  afterEach(async () => {
    await app?.close();
  });
  afterAll(async () => {
    smtp.close();
    await database.db.execute(sql`truncate registration_policy`);
    await database.pool.end();
  });
  function post(url: string, payload: object, session = "") {
    return app.inject({
      method: "POST",
      url,
      headers: { origin, cookie: session },
      payload,
    });
  }
  async function login(address: string) {
    const result = await post("/api/auth/login", { email: address, password });
    expect(result.statusCode).toBe(200);
    return String(result.headers["set-cookie"]).split(";")[0]!;
  }
  beforeEach(async () => {
    mail.length = 0;
    logs = "";
    duringDelivery = undefined;
    await database.db.execute(
      sql`truncate users, registration_policy, login_attempts restart identity cascade`,
    );
    await database.db.execute(sql`update invitation_policy set paused = false`);
    await bootstrapAdministrator(database.db, admin, password);
    cookie = await login(admin);
  });
  test("temporary limits isolate sign-in, signup mail, mailbox verification and administrator password recovery", async () => {
    await mode("public");
    const { version } = await signupOptions();
    const accounts = (
      await app.inject({ url: "/api/admin/users", headers: { cookie } })
    ).json();
    const reset = () =>
      app.inject({
        method: "PATCH",
        url: `/api/admin/users/${accounts.users[0].id}`,
        headers: { origin, cookie },
        payload: { password: "new-private-password" },
      });
    const fail = (address: string) =>
      post("/api/auth/login", { email: address, password: "wrong-password" });
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(Date.now() + 61000);
      for (let i = 0; i < 5; i++) {
        for (const address of [email, admin]) {
          const result = await fail(address);
          expect(result.statusCode).toBe(401);
          expect(result.json().error).toMatchObject({
            code: "invalid_credentials",
            message: "Email or password is incorrect",
          });
        }
      }
      expect((await fail(admin)).statusCode).toBe(429);
      expect((await fail(email)).statusCode).toBe(429);
      for (let i = 0; i < 10; i++) {
        expect((await signup(version)).statusCode).toBe(204);
        expect((await verify("other@example.org")).statusCode).toBe(400);
        expect((await reset()).statusCode).toBe(200);
      }
      expect((await signup(version)).statusCode).toBe(429);
      expect(mail).toHaveLength(10);
      expect((await verify()).statusCode).toBe(429);
      expect((await reset()).statusCode).toBe(429);
      vi.setSystemTime(Date.now() + 16 * 60000);
      expect((await fail(email)).statusCode).toBe(401);
      expect((await fail(email)).statusCode).toBe(401);
      expect((await reset()).statusCode).toBe(200);
      expect((await signup(version)).statusCode).toBe(204);
      expect((await verify()).statusCode).toBe(204);
    } finally {
      vi.useRealTimers();
    }
  });
  async function mode(mode: "closed" | "public", revision = 0) {
    const response = await app.inject({
      method: "PUT",
      url: "/api/admin/auth/registration",
      headers: { origin, cookie },
      payload: { mode, revision },
    });
    expect(response.statusCode).toBe(200);
  }
  async function signupOptions() {
    return (await app.inject({ url: "/api/auth/signup" })).json();
  }
  test("account invitation routes are unavailable even with public signup enabled", async () => {
    await mode("public");
    const url = "/api/admin/invitations";
    expect((await post(url, { email }, cookie)).statusCode).toBe(404);
    const revoke = await app.inject({
      method: "DELETE",
      url: `${url}/${crypto.randomUUID()}`,
      headers: { origin, cookie },
    });
    expect(revoke.statusCode).toBe(404);
    expect(mail).toHaveLength(0);
    expect((await signup((await signupOptions()).version)).statusCode).toBe(
      204,
    );
    const accept = await post("/api/auth/invitations/accept", {
      token: token(),
      email,
      name: "Guest",
      password,
    });
    expect(accept.statusCode).toBe(404);
    expect(accept.headers["set-cookie"]).toBeUndefined();
    expect((await verify()).statusCode).toBe(204);
  });
  test("closed registration allows workspace invitations only for active accounts without sending mail", async () => {
    expect(await signupOptions()).toEqual({ version: null });
    const workspace = await post(
      "/api/workspaces",
      {
        name: "Garden",
        slug: "garden",
        capabilities: ["core", "product"],
      },
      cookie,
    );
    const url = `/api/workspaces/${workspace.json().id}/invitations`;
    const invite = () => post(url, { email, roles: ["product_owner"] }, cookie);
    expect((await invite()).statusCode).toBe(204);
    const account = await post(
      "/api/admin/users",
      { email, name: "Guest", password, handle: "guest" },
      cookie,
    );
    expect(account.statusCode).toBe(201);
    const setDeactivated = (deactivated: boolean) =>
      app.inject({
        method: "PATCH",
        url: `/api/admin/users/${account.json().id}`,
        headers: { origin, cookie },
        payload: { deactivated },
      });
    expect((await setDeactivated(true)).statusCode).toBe(200);
    expect((await invite()).statusCode).toBe(204);
    expect((await setDeactivated(false)).statusCode).toBe(200);
    const guest = await login(email);
    const list = async () =>
      (
        await app.inject({
          url: "/api/workspace-invitations",
          headers: { cookie: guest },
        })
      ).json();
    expect(await list()).toEqual([]);
    expect((await invite()).statusCode).toBe(204);
    const [invitation] = await list();
    expect(
      (await post(`${url}/${invitation.id}/accept`, {}, guest)).statusCode,
    ).toBe(204);
    expect(mail).toHaveLength(0);
  });
  test("only administrators can read and update the workspace invitation policy", async () => {
    await mode("public");
    expect((await signup((await signupOptions()).version)).statusCode).toBe(
      204,
    );
    expect((await verify()).statusCode).toBe(204);
    const guest = await login(email);
    const policy = await invitationPolicy();
    expect(policy.statusCode).toBe(200);
    const { revision } = policy.json();
    expect(policy.json()).toEqual({ paused: false, revision });
    expect((await invitationPolicy("")).statusCode).toBe(401);
    expect((await invitationPolicy(guest)).statusCode).toBe(403);
    expect((await pause(true, revision, "")).statusCode).toBe(401);
    expect((await pause(true, revision, guest)).statusCode).toBe(403);
    expect((await pause(true, revision)).statusCode).toBe(204);
    expect((await invitationPolicy()).json()).toEqual({
      paused: true,
      revision: revision + 1,
    });
    expect((await pause(false, revision)).statusCode).toBe(409);
    expect((await pause(false, revision + 1)).statusCode).toBe(204);
  });
  test("failed signup delivery leaves the verification link unusable", async () => {
    await mode("public");
    rejectMail = true;
    try {
      const failed = await signup((await signupOptions()).version);
      expect(failed.statusCode).toBe(503);
      expect(logs + failed.body).not.toContain(token());
      expect((await verify()).statusCode).toBe(400);
    } finally {
      rejectMail = false;
    }
  });
  test("deployment shutdown invalidates pending requests even after reopening", async () => {
    await mode("public");
    const { version } = await signupOptions();
    expect((await signup(version)).statusCode).toBe(204);
    await app.close();
    await startApp("closed");
    expect(await signupOptions()).toEqual({ version: null });
    expect((await verify()).statusCode).toBe(403);
    await app.close();
    await startApp();
    expect((await signup(version)).statusCode).toBe(403);
    expect((await verify()).statusCode).toBe(403);
    expect((await signup((await signupOptions()).version)).statusCode).toBe(
      204,
    );
    await database.db.execute(
      sql`update signup_verifications set expires_at = now()`,
    );
    expect((await verify()).statusCode).toBe(400);
  });
  function signup(version: string, address = email) {
    return post("/api/auth/signup/request", { email: address, version });
  }
  function verify(address = email, handle = "guest_1") {
    return post("/api/auth/signup/verify", {
      handle,
      token: token(),
      email: address,
      name: "Guest",
      password,
    });
  }
  test("concurrent registrations leave one account and let the other retry", async () => {
    await mode("public");
    const { version } = await signupOptions();
    const requests = [];
    for (const address of [email, "second@example.org"]) {
      expect((await signup(version, address)).statusCode).toBe(204);
      requests.push({
        email: address,
        name: "Guest",
        password,
        token: token(),
        handle: "shared",
      });
    }
    const url = "/api/auth/signup/verify";
    const results = await Promise.all(
      requests.map((input) => post(url, input)),
    );
    expect(results.map((response) => response.statusCode).sort()).toEqual([
      204, 409,
    ]);
    const loser =
      requests[results.findIndex((response) => response.statusCode === 409)]!;
    expect(
      (await post("/api/auth/login", { email: loser.email, password }))
        .statusCode,
    ).toBe(401);
    expect(
      (await post(url, { ...loser, handle: "alternative" })).statusCode,
    ).toBe(204);
  });
  test("a lost handle claim leaves the verification link and email available for retry", async () => {
    await mode("public");
    const { version } = await signupOptions();
    expect((await signup(version)).statusCode).toBe(204);
    const suggestion = (await app.inject("/api/auth/handle")).json();
    expect(suggestion).toEqual({
      domain: "werkli.example.org",
      handle: expect.stringMatching(/^[a-z0-9_]{1,30}$/),
    });
    for (const invalid of ["", "UPPER", "a-b", "a".repeat(31)])
      expect((await verify(email, invalid)).statusCode).toBe(400);
    const competitor = await post(
      "/api/admin/users",
      {
        email: "other@example.org",
        name: "Other",
        password,
        handle: suggestion.handle,
      },
      cookie,
    );
    expect(competitor.statusCode).toBe(201);
    const lost = await verify(email, suggestion.handle);
    expect(lost.statusCode).toBe(409);
    expect(lost.json().error.code).toBe("reserved_handle");
    expect(
      (await post("/api/auth/login", { email, password })).statusCode,
    ).toBe(401);
    expect((await verify(email, "a".repeat(30))).statusCode).toBe(204);
  });
  test("public signup requires a single-use mailbox link and grants no access", async () => {
    expect(await signupOptions()).toEqual({ version: null });
    await mode("public");
    const { version } = await signupOptions();
    expect(version).toBeTruthy();
    expect((await signup(version, admin)).statusCode).toBe(204);
    const reminder = latestMessage();
    expect(reminder).not.toContain("#verify");
    expect(reminder).toContain(`href="${origin}/login"`);
    expect(reminder.split("Content-Type: text/html")[0]).toContain(
      `${origin}/login`,
    );
    expect((await signup(version)).statusCode).toBe(204);
    expect(mail).toHaveLength(2);
    const verification = latestMessage();
    const link = `${origin}/login#verify=${token()}`;
    expect(verification).toContain(`href="${link}"`);
    expect(verification.split("Content-Type: text/html")[0]).toContain(link);
    expect(
      (await post("/api/auth/login", { email, password })).statusCode,
    ).toBe(401);
    expect((await verify(admin)).statusCode).toBe(400);
    const results = await Promise.all([verify(), verify()]);
    expect(results.map((r) => r.statusCode).sort()).toEqual([204, 400]);
    expect(results.every((r) => !r.headers["set-cookie"])).toBe(true);
    const headers = { cookie: await login(email) };
    expect(
      (await app.inject({ url: "/api/account/federation", headers })).json(),
    ).toMatchObject({
      handle: "guest_1",
      domain: "werkli.example.org",
      enabled: false,
      operatorEnabled: false,
      workspaces: [],
    });
    expect(
      (await app.inject({ url: "/api/session", headers })).json().user
        .isAdministrator,
    ).toBe(false);
    expect(
      (await app.inject({ url: "/api/workspaces", headers })).json(),
    ).toEqual([]);
    expect(logs).not.toContain(token());
  });
  function latestMessage() {
    return mail.at(-1)!.replace(/=\r\n/g, "").replaceAll("=3D", "=");
  }
  function token() {
    const value = latestMessage()
      .split(`${origin}/login#verify=`)[1]
      ?.match(/^[\w-]{43}/)?.[0];
    if (!value) throw new Error("Missing verification link");
    return value;
  }
  test("stopping public signup invalidates forms, deliveries and in-flight verification independently of workspace invitations", async () => {
    await mode("public");
    const { version } = await signupOptions();
    const url = "/api/admin/auth/signup";
    const { revision } = (
      await app.inject({ url, headers: { cookie } })
    ).json();
    const stop = (paused: boolean, revision: number, session = cookie) =>
      app.inject({
        method: "PUT",
        url,
        headers: { origin, cookie: session },
        payload: { paused, revision },
      });
    expect((await stop(true, revision, "")).statusCode).toBe(401);
    const invites = (await invitationPolicy()).json();
    expect((await pause(true, invites.revision)).statusCode).toBe(204);
    expect((await signup(version)).statusCode).toBe(204);
    expect((await pause(false, invites.revision + 1)).statusCode).toBe(204);
    const denied = await pauseDuringVerification(() => stop(true, revision));
    expect(denied.statusCode).toBe(403);
    expect(denied.headers["set-cookie"]).toBeUndefined();
    expect(await signupOptions()).toEqual({ version: null });
    expect((await signup(version)).statusCode).toBe(403);
    expect((await stop(false, revision)).statusCode).toBe(409);
    expect((await stop(false, revision + 1)).statusCode).toBe(204);
    expect((await verify()).statusCode).toBe(403);
    expect((await signup(version)).statusCode).toBe(403);
    duringDelivery = async () => {
      await mode("closed", 1);
      await mode("public", 2);
    };
    expect((await signup((await signupOptions()).version)).statusCode).toBe(
      403,
    );
    expect((await verify()).statusCode).toBe(400);
    duringDelivery = undefined;
    await app.close();
    await startApp();
    expect(
      (await post("/api/auth/login", { email, password })).statusCode,
    ).toBe(401);
    cookie = await login(admin);
    expect((await stop(true, revision + 2)).statusCode).toBe(204);
    expect((await invitationPolicy()).json().paused).toBe(false);
    expect((await stop(false, revision + 3)).statusCode).toBe(204);
  });
  function invitationPolicy(session = cookie) {
    return app.inject({
      url: "/api/admin/invitations",
      headers: { cookie: session },
    });
  }
  function pause(paused: boolean, revision: number, session = cookie) {
    return app.inject({
      method: "PUT",
      url: "/api/admin/invitations/policy",
      headers: { origin, cookie: session },
      payload: { paused, revision },
    });
  }
  async function pauseDuringVerification(stop: () => ReturnType<typeof pause>) {
    const started = await database.db.transaction(async (tx) => {
      await tx.execute(sql`lock table signup_verifications in share mode`);
      const request = verify().then((result) => result);
      await vi.waitFor(
        async () => {
          const blocked = await tx.execute(
            sql`select 1 from pg_stat_activity where pg_backend_pid() = any(pg_blocking_pids(pid))`,
          );
          expect(blocked.rows.length).toBeGreaterThan(0);
        },
        { timeout: 3000 },
      );
      let status: number | undefined;
      void stop().then((response) => {
        status = response.statusCode;
      });
      await vi.waitFor(() => expect(status).toBe(204), { timeout: 3000 });
      return { request };
    });
    return started.request;
  }
});
