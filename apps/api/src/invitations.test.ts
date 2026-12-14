import { SMTPServer } from "smtp-server";
import {
  afterAll,
  beforeAll,
  beforeEach,
  expect,
  test,
  describe,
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
    const addr = smtp.server.address();
    if (!addr || typeof addr === "string") throw new Error("No SMTP listener");
    app = await createApp({
      databaseUrl: databaseUrl!,
      webOrigin: origin,
      cookieSecure: true,
      repositoryEncryptionKey: Buffer.alloc(32, 7).toString("base64"),
      rateLimitEnabled: false,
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
  });
  afterAll(async () => {
    await app?.close();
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
      sql`truncate users, registration_policy restart identity cascade`,
    );
    await bootstrapAdministrator(database.db, admin, password);
    cookie = await login(admin);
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
    expect((await invite(admin.toUpperCase())).statusCode).toBe(409);
    expect(mail).toHaveLength(0);
    const sent = await invite();
    expect(sent.statusCode).toBe(204);
    expect(mail).toHaveLength(1);
    expect(mail[0]).toContain(`To: ${email}`);
    expect(logs + sent.body).not.toContain(token());
  });
  function token() {
    const value = mail
      .at(-1)
      ?.replace(/=\r\n/g, "")
      .replaceAll("=3D", "=")
      .match(/https:\/\/concord\.example\.org\/login#invite=([\w-]{43})/)?.[1];
    if (!value) throw new Error("Missing invitation link");
    return value;
  }
  function accept(address = email) {
    return post("/api/auth/invitations/accept", {
      token: token(),
      name: "Guest",
      email: address,
      password,
    });
  }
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
