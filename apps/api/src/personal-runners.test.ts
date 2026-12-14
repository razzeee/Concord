import { generateKeyPairSync, sign } from "node:crypto";
import { once } from "node:events";
import WebSocket from "ws";
import { bootstrapAdministrator } from "@concord/auth";
import { createDatabase, migrateDatabase } from "@concord/database";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { createApp } from "./app.js";
import { canDispatchToPersonalRunner } from "./personal-runners.js";

const databaseUrl = process.env.TEST_DATABASE_URL;
describe.skipIf(!databaseUrl)("Personal runner pairing", () => {
  const database = createDatabase(databaseUrl ?? "postgres://localhost/unused");
  const origin = "https://concord.example.org";
  const options = {
    databaseUrl: databaseUrl!,
    webOrigin: origin,
    cookieSecure: true,
    repositoryEncryptionKey: Buffer.alloc(32, 7).toString("base64"),
  };
  let app: Awaited<ReturnType<typeof createApp>>;
  let cookie: string;
  function post(url: string, payload: object, session = "") {
    return app.inject({
      method: "POST",
      url,
      headers: { origin, cookie: session },
      payload,
    });
  }
  beforeAll(async () => {
    await migrateDatabase(databaseUrl!);
    await database.pool.query("truncate users restart identity cascade");
    const email = "owner@example.com",
      password = "acceptance-password";
    await bootstrapAdministrator(database.db, email, password);
    app = await createApp(options);
    cookie = String(
      (await post("/api/auth/login", { email, password })).headers[
        "set-cookie"
      ],
    ).split(";")[0]!;
  });
  afterAll(async () => {
    await app.close();
    await database.pool.end();
  });
  async function pair() {
    const { privateKey, publicKey } = generateKeyPairSync("ed25519");
    const name = "Laptop";
    const key = publicKey.export({ format: "jwk" }).x!;
    const signature = sign(
      null,
      Buffer.from(JSON.stringify(["pair", name, key])),
      privateKey,
    ).toString("base64url");
    const result = await post("/api/runner-devices/pair", {
      name,
      key,
      signature,
    });
    expect(result.statusCode).toBe(200);
    return { ...result.json<{ id: string; code: string }>(), privateKey };
  }
  const confirm = (code: string) =>
    post("/api/account/runners", { code }, cookie);
  const list = async () =>
    (
      await app.inject({ url: "/api/account/runners", headers: { cookie } })
    ).json();
  test("only a signed-in owner can confirm a matching, unexpired code once", async () => {
    const { id, code } = await pair();
    expect((await post("/api/account/runners", { code })).statusCode).toBe(401);
    expect((await confirm(code.split("").reverse().join(""))).statusCode).toBe(
      404,
    );
    expect(await list()).toEqual([]);
    expect(
      (await Promise.all([confirm(code), confirm(code)]))
        .map((r) => r.statusCode)
        .sort(),
    ).toEqual([204, 404]);
    expect(await list()).toEqual([{ id, name: "Laptop", state: "offline" }]);
    const expired = await pair();
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(Date.now() + 301000);
      expect((await confirm(expired.code)).statusCode).toBe(404);
    } finally {
      vi.useRealTimers();
    }
  });
  test("reconnect replaces the old lease and revocation survives restart", async () => {
    const { id, code, privateKey } = await pair();
    let timestamp = Date.now();
    function pulse(
      connectionId: string | null = null,
      key = privateKey,
      transport = "https",
    ) {
      const at = ++timestamp;
      const signature = sign(
        null,
        Buffer.from(JSON.stringify([transport, id, connectionId, at])),
        key,
      ).toString("base64url");
      return { id, connectionId, at, signature };
    }
    const send = (body: object) => post("/api/runner-devices/connect", body);
    const pending = pulse();
    expect((await send(pending)).json()).toEqual({ state: "pending" });
    await confirm(code);
    expect((await send(pending)).statusCode).toBe(403);
    const owner = (
      await app.inject({ url: "/api/session", headers: { cookie } })
    ).json().user.id;
    const other = {
      email: "second@example.com",
      password: "acceptance-password",
    };
    await post("/api/admin/users", { ...other, name: "Guest" }, cookie);
    const guest = String(
      (await post("/api/auth/login", other)).headers["set-cookie"],
    ).split(";")[0]!;
    const revoke = (session: string) =>
      app.inject({
        method: "DELETE",
        url: `/api/account/runners/${id}`,
        headers: { origin, cookie: session },
      });
    expect((await revoke(guest)).statusCode).toBe(404);
    expect(
      (
        await app.inject({
          url: "/api/account/runners",
          headers: { cookie: guest },
        })
      ).json(),
    ).toEqual([]);
    expect(
      (await send(pulse(null, generateKeyPairSync("ed25519").privateKey)))
        .statusCode,
    ).toBe(403);
    const initial = pulse();
    const first = (await send(initial)).json().connectionId;
    expect(
      await canDispatchToPersonalRunner(database.db, owner, id, first),
    ).toBe(true);
    expect((await send(initial)).statusCode).toBe(403);
    const current = (await send(pulse())).json().connectionId;
    expect(
      await canDispatchToPersonalRunner(database.db, owner, id, first),
    ).toBe(false);
    expect((await send(pulse(first))).statusCode).toBe(403);
    expect(await list()).toContainEqual({ id, name: "Laptop", state: "https" });
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(Date.now() + 31000);
      expect(await list()).toContainEqual({
        id,
        name: "Laptop",
        state: "offline",
      });
      expect(
        await canDispatchToPersonalRunner(database.db, owner, id, current),
      ).toBe(false);
    } finally {
      vi.useRealTimers();
    }
    expect(
      await canDispatchToPersonalRunner(database.db, owner, id, current),
    ).toBe(true);
    expect((await revoke(cookie)).statusCode).toBe(204);
    expect(
      await canDispatchToPersonalRunner(database.db, owner, id, current),
    ).toBe(false);
    expect((await send(pulse(current))).statusCode).toBe(403);
    await app.close();
    app = await createApp(options);
    expect((await send(pulse())).statusCode).toBe(403);
    expect(await list()).toContainEqual({
      id,
      name: "Laptop",
      state: "revoked",
    });
  });
  test("outbound sockets close on replacement and owner revocation", async () => {
    const { id, code, privateKey } = await pair();
    await confirm(code);
    let url = await app.listen({ host: "127.0.0.1", port: 0 });
    let at = 0;
    async function connect() {
      const socket = new WebSocket(
        url.replace("http:", "ws:") + "/api/runner-devices/socket",
      );
      await once(socket, "open");
      at = Math.max(Date.now(), at + 1);
      const signature = sign(
        null,
        Buffer.from(JSON.stringify(["websocket", id, null, at])),
        privateKey,
      ).toString("base64url");
      socket.send(JSON.stringify({ id, connectionId: null, at, signature }));
      const [data] = await once(socket, "message");
      expect(JSON.parse(String(data)).state).toBe("connected");
      return socket;
    }
    const first = await connect();
    const replaced = once(first, "close");
    const current = await connect();
    await replaced;
    expect(await list()).toContainEqual({
      id,
      name: "Laptop",
      state: "websocket",
    });
    const lost = once(current, "close");
    await app.close();
    await lost;
    app = await createApp(options);
    expect(await list()).toContainEqual({
      id,
      name: "Laptop",
      state: "offline",
    });
    url = await app.listen({ host: "127.0.0.1", port: 0 });
    const blocked = await connect();
    const lock = await database.pool.connect();
    try {
      await lock.query("begin");
      await lock.query(
        "select id from personal_runners where id = $1 for update",
        [id],
      );
      const closed = once(blocked, "close");
      await app.close();
      await closed;
    } finally {
      await lock.query("rollback");
      lock.release();
    }
    app = await createApp(options);
    url = await app.listen({ host: "127.0.0.1", port: 0 });
    const restored = await connect();
    const revoked = once(restored, "close");
    await app.inject({
      method: "DELETE",
      url: `/api/account/runners/${id}`,
      headers: { origin, cookie },
    });
    await revoked;
  });
});
