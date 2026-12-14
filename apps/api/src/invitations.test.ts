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
import { bootstrapAdministrator } from "@concord/auth";
import { createDatabase, migrateDatabase } from "@concord/database";
import { sql } from "drizzle-orm";
import { createApp } from "./app.js";

const databaseUrl = process.env.TEST_DATABASE_URL;
describe.skipIf(!databaseUrl)("Account invitations", () => {
  const database = createDatabase(databaseUrl ?? "postgres://localhost/unused");
  const origin = "https://concord.example.org";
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
  test("temporary limits isolate sign-in, invitation mail, mailbox verification and administrator password recovery", async () => {
    await mode("invitation-only");
    await invite();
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
        expect((await invite(admin)).statusCode).toBe(204);
        expect((await accept("other@example.org")).statusCode).toBe(400);
        expect((await reset()).statusCode).toBe(200);
      }
      expect((await invite()).statusCode).toBe(429);
      expect(mail).toHaveLength(1);
      expect((await accept()).statusCode).toBe(429);
      expect((await reset()).statusCode).toBe(429);
      vi.setSystemTime(Date.now() + 16 * 60000);
      expect((await fail(email)).statusCode).toBe(401);
      expect((await fail(email)).statusCode).toBe(401);
      expect((await reset()).statusCode).toBe(200);
      expect((await invite()).statusCode).toBe(204);
      expect((await accept()).statusCode).toBe(204);
    } finally {
      vi.useRealTimers();
    }
  });
  function invite(address = email, session = cookie) {
    return post("/api/admin/invitations", { email: address }, session);
  }
  async function mode(mode: string, revision = 0) {
    const response = await app.inject({
      method: "PUT",
      url: "/api/admin/auth/registration",
      headers: { origin, cookie },
      payload: { mode, revision },
    });
    expect(response.statusCode).toBe(200);
  }
  test("only an administrator in invitation mode can mail a private link to an unregistered address", async () => {
    expect((await invite()).statusCode).toBe(403);
    await mode("invitation-only");
    expect((await invite(email, "")).statusCode).toBe(401);
    const known = await invite(admin.toUpperCase());
    expect(mail).toHaveLength(0);
    const sent = await invite();
    expect(sent.statusCode).toBe(204);
    expect([known.statusCode, known.body]).toEqual([
      sent.statusCode,
      sent.body,
    ]);
    expect(mail).toHaveLength(1);
    expect(mail[0]).toContain(`To: ${email}`);
    expect(logs + sent.body).not.toContain(token());
  });
  async function signupOptions() {
    return (await app.inject({ url: "/api/auth/signup" })).json();
  }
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
  function verify(address = email) {
    return post("/api/auth/signup/verify", {
      token: token("verify"),
      email: address,
      name: "Guest",
      password,
    });
  }
  test("public signup requires a single-use mailbox link and grants no access", async () => {
    expect(await signupOptions()).toEqual({ version: null });
    await mode("public");
    const { version } = await signupOptions();
    expect(version).toBeTruthy();
    expect((await signup(version, admin)).statusCode).toBe(204);
    expect(mail[0]).not.toContain("#verify");
    expect((await signup(version)).statusCode).toBe(204);
    expect(mail).toHaveLength(2);
    expect(
      (await post("/api/auth/login", { email, password })).statusCode,
    ).toBe(401);
    expect((await verify(admin)).statusCode).toBe(400);
    expect((await accept(email, token("verify"))).statusCode).toBe(400);
    const results = await Promise.all([verify(), verify()]);
    expect(results.map((r) => r.statusCode).sort()).toEqual([204, 400]);
    expect(results.every((r) => !r.headers["set-cookie"])).toBe(true);
    const headers = { cookie: await login(email) };
    expect(
      (await app.inject({ url: "/api/session", headers })).json().user
        .isAdministrator,
    ).toBe(false);
    expect(
      (await app.inject({ url: "/api/workspaces", headers })).json(),
    ).toEqual([]);
    expect(logs).not.toContain(token("verify"));
  });
  function token(kind = "invite") {
    const value = mail
      .at(-1)
      ?.replace(/=\r\n/g, "")
      .replaceAll("=3D", "=")
      .split(`https://concord.example.org/login#${kind}=`)[1]
      ?.match(/^[\w-]{43}/)?.[0];
    if (!value) throw new Error("Missing invitation link");
    return value;
  }
  test("stopping public signup invalidates forms, deliveries and in-flight verification independently of invitations", async () => {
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
    const invites = (await pending()).json();
    expect((await pause(true, invites.revision)).statusCode).toBe(204);
    expect((await signup(version)).statusCode).toBe(204);
    expect((await pause(false, invites.revision + 1)).statusCode).toBe(204);
    const denied = await pauseDuringWrite(
      verify,
      () => stop(true, revision),
      sql`lock table signup_verifications in share mode`,
    );
    expect(denied.statusCode).toBe(403);
    expect(denied.headers["set-cookie"]).toBeUndefined();
    expect(await signupOptions()).toEqual({ version: null });
    expect((await signup(version)).statusCode).toBe(403);
    expect((await stop(false, revision)).statusCode).toBe(409);
    expect((await stop(false, revision + 1)).statusCode).toBe(204);
    expect((await verify()).statusCode).toBe(403);
    expect((await signup(version)).statusCode).toBe(403);
    duringDelivery = async () => {
      await mode("invitation-only", 1);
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
    expect((await invite()).statusCode).toBe(204);
    expect((await accept()).statusCode).toBe(204);
    expect((await stop(false, revision + 3)).statusCode).toBe(204);
  });
  function accept(address = email, secret = token()) {
    return post("/api/auth/invitations/accept", {
      token: secret,
      name: "Guest",
      email: address,
      password,
    });
  }
  function pending(session = cookie) {
    return app.inject({
      url: "/api/admin/invitations",
      headers: { cookie: session },
    });
  }
  test("administrators can revoke a single link without disclosing or invalidating another", async () => {
    await mode("invitation-only");
    await invite();
    const first = token();
    const list = await pending();
    expect(list.statusCode).toBe(200);
    expect(list.json().pending).toMatchObject([{ email }]);
    const { id } = list.json().pending[0];
    await invite();
    const revoke = (session: string) =>
      app.inject({
        method: "DELETE",
        url: `/api/admin/invitations/${id}`,
        headers: { origin, cookie: session },
      });
    expect((await revoke("")).statusCode).toBe(401);
    expect((await revoke(cookie)).statusCode).toBe(204);
    expect((await pending()).json().pending).toHaveLength(1);
    const denied = await accept(email, first);
    expect(denied.statusCode).toBe(400);
    expect(denied.headers["set-cookie"]).toBeUndefined();
    expect((await accept()).statusCode).toBe(204);
    const guest = await login(email);
    expect((await pending(guest)).statusCode).toBe(403);
    expect((await revoke(guest)).statusCode).toBe(403);
    expect(logs + list.body).not.toContain(first);
    expect(logs).not.toContain(token());
  });
  function pause(paused: boolean, revision: number, session = cookie) {
    return app.inject({
      method: "PUT",
      url: "/api/admin/invitations/policy",
      headers: { origin, cookie: session },
      payload: { paused, revision },
    });
  }
  async function pauseDuringWrite(
    send: () => ReturnType<typeof post>,
    stop: () => ReturnType<typeof pause>,
    lock = sql`lock table account_invitations in share mode`,
  ) {
    const started = await database.db.transaction(async (tx) => {
      await tx.execute(lock);
      const request = send().then((result) => result);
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
  test("a stop can commit while a delivered invitation waits to be stored", async () => {
    await mode("invitation-only");
    const { revision } = (await pending()).json();
    expect(
      (await pauseDuringWrite(invite, () => pause(true, revision))).statusCode,
    ).toBe(403);
    expect((await pause(false, revision + 1)).statusCode).toBe(204);
    expect((await accept()).statusCode).toBe(400);
    expect((await pending()).json().pending).toHaveLength(0);
  });
  test("a pause interrupts delivery and redemption but leaves sign-in and individual revocations intact", async () => {
    await mode("invitation-only");
    await invite();
    const first = token();
    const { pending: links, revision } = (await pending()).json();
    expect((await pause(true, revision, "")).statusCode).toBe(401);
    await app.inject({
      method: "DELETE",
      url: `/api/admin/invitations/${links[0].id}`,
      headers: { origin, cookie },
    });
    await invite();
    const denied = await pauseDuringWrite(accept, () => pause(true, revision));
    expect(denied.statusCode).toBe(403);
    expect(denied.headers["set-cookie"]).toBeUndefined();
    await app.close();
    await startApp();
    expect(
      (await post("/api/auth/login", { email, password })).statusCode,
    ).toBe(401);
    expect((await invite()).statusCode).toBe(403);
    expect((await accept()).statusCode).toBe(403);
    expect(mail).toHaveLength(2);
    cookie = await login(admin);
    expect((await pending()).json().paused).toBe(true);
    expect((await pause(false, revision)).statusCode).toBe(409);
    expect((await pause(false, revision + 1)).statusCode).toBe(204);
    expect((await accept(email, first)).statusCode).toBe(400);
    duringDelivery = async () => {
      await pause(true, revision + 2);
      await pause(false, revision + 3);
    };
    expect((await invite()).statusCode).toBe(403);
    expect((await accept()).statusCode).toBe(400);
    duringDelivery = undefined;
    expect((await invite()).statusCode).toBe(204);
    expect((await accept()).statusCode).toBe(204);
    expect(
      (await pause(true, revision + 4, await login(email))).statusCode,
    ).toBe(403);
  });
  test("the mailbox link creates one unprivileged account even when redeemed concurrently", async () => {
    await mode("invitation-only");
    await invite();
    expect((await accept("other@example.org")).statusCode).toBe(400);
    await mode("closed", 1);
    expect((await accept()).statusCode).toBe(403);
    await mode("invitation-only", 2);
    const results = await Promise.all([accept(), accept(email.toUpperCase())]);
    expect(results.map((r) => r.statusCode).sort()).toEqual([204, 400]);
    expect((await accept()).statusCode).toBe(400);
    const headers = { cookie: await login(email) };
    expect(
      (await app.inject({ url: "/api/session", headers })).json(),
    ).toMatchObject({ user: { email, isAdministrator: false } });
    expect(
      (await app.inject({ url: "/api/workspaces", headers })).json(),
    ).toEqual([]);
    expect(
      (await invite("another@example.org", headers.cookie)).statusCode,
    ).toBe(403);
    expect(mail).toHaveLength(1);
    expect(logs).not.toContain(token());
  });
  test("a failed delivery and an invitation aged seven days cannot create accounts", async () => {
    await mode("invitation-only");
    rejectMail = true;
    const failed = await invite();
    rejectMail = false;
    expect(failed.statusCode).toBe(503);
    expect(logs + failed.body).not.toContain(token());
    expect((await accept()).statusCode).toBe(400);
    expect((await invite()).statusCode).toBe(204);
    await database.db.execute(
      sql`update account_invitations set created_at=clock_timestamp()-interval '168 hours'`,
    );
    expect((await accept()).statusCode).toBe(400);
    const accounts = await app.inject({
      url: "/api/admin/users",
      headers: { cookie },
    });
    expect(accounts.json().users).toHaveLength(1);
  });
  test("ending the administrator session during delivery leaves the link unusable", async () => {
    await mode("invitation-only");
    duringDelivery = async () => {
      await app.inject({
        method: "POST",
        url: "/api/auth/logout",
        headers: { origin, cookie },
      });
    };
    expect((await invite()).statusCode).toBe(401);
    expect((await accept()).statusCode).toBe(400);
  });
});
