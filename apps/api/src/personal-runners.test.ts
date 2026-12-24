import { generateKeyPairSync, sign } from "node:crypto";
import { once } from "node:events";
import WebSocket from "ws";
import { bootstrapAdministrator } from "@werkli/auth";
import {
  createDatabase,
  migrateDatabase,
  workspaceAgentProfiles,
  workspaceSchedules,
  workspaceScheduleRuns,
  interactiveThreads,
} from "@werkli/database";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { createApp } from "./app.js";
import { hasPersonalRunnerLease } from "./personal-runners.js";
import { reserve as reserveCapacity } from "./runner-capacity.js";

const databaseUrl = process.env.TEST_DATABASE_URL;
describe.skipIf(!databaseUrl)("Personal runner pairing", () => {
  const database = createDatabase(databaseUrl ?? "postgres://localhost/unused");
  const origin = "https://werkli.example.org";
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
  const limits = {
    cpu: 2,
    memoryMiB: 1024,
    diskMiB: 2048,
    concurrency: 2,
    startUtc: 0,
    endUtc: 24,
    paused: false,
  };
  const configure = (
    id: string,
    input: object,
    session = cookie,
    revision = 0,
  ) =>
    post(
      `/api/account/runners/${id}/limits`,
      { limits: input, revision },
      session,
    );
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
    expect(await list()).toMatchObject([
      { id, name: "Laptop", state: "offline" },
    ]);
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
    await post(
      "/api/admin/users",
      { ...other, name: "Guest", handle: "guest" },
      cookie,
    );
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
    expect((await configure(id, limits, guest)).statusCode).toBe(404);
    for (const invalid of [
      { cpu: 0 },
      { memoryMiB: -1 },
      { diskMiB: 0.5 },
      { concurrency: 0 },
      { startUtc: 24 },
      { startUtc: 8, endUtc: 8 },
    ]) {
      expect((await configure(id, { ...limits, ...invalid })).statusCode).toBe(
        400,
      );
    }
    expect((await configure(id, limits)).statusCode).toBe(204);
    expect((await configure(id, { ...limits, paused: true })).statusCode).toBe(
      409,
    );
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
    expect(await hasPersonalRunnerLease(database.db, owner, id, first)).toBe(
      true,
    );
    expect((await send(initial)).statusCode).toBe(403);
    const current = (await send(pulse())).json().connectionId;
    expect(await hasPersonalRunnerLease(database.db, owner, id, first)).toBe(
      false,
    );
    expect((await send(pulse(first))).statusCode).toBe(403);
    expect(await list()).toContainEqual(
      expect.objectContaining({
        id,
        name: "Laptop",
        state: "https",
        capacity: expect.objectContaining({ limits, revision: 1 }),
      }),
    );
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(Date.now() + 31000);
      expect(await list()).toContainEqual({
        id,
        name: "Laptop",
        state: "offline",
        capacity: expect.objectContaining({ limits, revision: 1 }),
      });
      expect(
        await hasPersonalRunnerLease(database.db, owner, id, current),
      ).toBe(false);
    } finally {
      vi.useRealTimers();
    }
    expect(await hasPersonalRunnerLease(database.db, owner, id, current)).toBe(
      true,
    );
    expect((await revoke(cookie)).statusCode).toBe(204);
    expect(await hasPersonalRunnerLease(database.db, owner, id, current)).toBe(
      false,
    );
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
  test("workspace membership alone cannot select a Personal runner", async () => {
    const { id, code, privateKey } = await pair();
    await confirm(code);
    async function reconnect(
      deviceId: string,
      key: typeof privateKey,
      worktree: boolean,
    ) {
      const time = Date.now();
      const signed = sign(
        null,
        Buffer.from(
          JSON.stringify([
            "https",
            deviceId,
            null,
            time,
            ...(worktree ? ["worktree"] : []),
          ]),
        ),
        key,
      ).toString("base64url");
      const response = await post("/api/runner-devices/connect", {
        id: deviceId,
        connectionId: null,
        at: time,
        signature: signed,
        ...(worktree ? { worktree: true } : {}),
      });
      expect(response.statusCode).toBe(200);
    }
    await reconnect(id, privateKey, true);
    const member = {
      email: "engineer@example.com",
      password: "acceptance-password",
    };
    await post(
      "/api/admin/users",
      { ...member, name: "Engineer", handle: "engineer" },
      cookie,
    );
    const guest = String(
      (await post("/api/auth/login", member)).headers["set-cookie"],
    ).split(";")[0]!;
    const workspace = (
      await post(
        "/api/workspaces",
        {
          name: "Pilot",
          slug: `pilot-${crypto.randomUUID()}`,
          capabilities: ["core"],
        },
        cookie,
      )
    ).json();
    const base = `/api/workspaces/${workspace.id}`;
    expect(
      (
        await post(
          `${base}/members`,
          { email: member.email, roles: ["engineer"] },
          cookie,
        )
      ).statusCode,
    ).toBeLessThan(300);
    const url = `${base}/personal-runners`;
    const choices = async (session = guest) =>
      (await app.inject({ url, headers: { cookie: session } })).json();
    expect(await choices()).toMatchObject({ available: [], preferred: null });
    const select = () => post(`${url}/preference`, { runnerId: id }, guest);
    expect((await select()).statusCode).toBe(403);
    const grant = (session: string, email: string | null) =>
      post(`${url}/grants`, { runnerId: id, email }, session);
    expect((await grant(guest, null)).statusCode).toBe(404);
    expect((await grant(cookie, member.email)).statusCode).toBe(204);
    expect(await choices(cookie)).toMatchObject({
      available: [],
      grants: [{ memberName: "Engineer" }],
    });
    expect(await choices(cookie)).not.toHaveProperty("grants.0.email");
    expect(await choices()).toMatchObject({
      available: [{ id, name: "Laptop", online: true }],
    });
    expect((await select()).statusCode).toBe(204);
    expect(await choices()).toMatchObject({ preferred: id, blocked: null });
    const requestCopy = async () => {
      const request = await post(`${url}/worktrees`, { runnerId: id }, guest);
      expect(request.statusCode).toBe(200);
      return request.json().threadId;
    };
    const prepare = (threadId: string, key = privateKey) =>
      post("/api/runner-devices/worktrees", {
        id,
        threadId,
        signature: sign(
          null,
          Buffer.from(JSON.stringify(["worktree", id, threadId])),
          key,
        ).toString("base64url"),
      });
    const threadId = await requestCopy();
    expect(
      (await prepare(threadId, generateKeyPairSync("ed25519").privateKey))
        .statusCode,
    ).toBe(403);
    expect((await prepare(threadId)).statusCode).toBe(204);
    expect((await prepare(threadId)).statusCode).toBe(403);
    const pending = await requestCopy();
    expect((await configure(id, { ...limits, paused: true })).statusCode).toBe(
      204,
    );
    await reconnect(id, privateKey, true);
    expect((await choices()).blocked).toBe("paused");
    expect((await prepare(pending)).statusCode).toBe(409);
    expect((await configure(id, limits, cookie, 1)).statusCode).toBe(204);
    expect((await choices()).blocked).toBeNull();
    const grantId = (await choices(cookie)).grants[0].id;
    const remove = (session: string) =>
      app.inject({
        method: "DELETE",
        url: `${url}/grants/${grantId}`,
        headers: { origin, cookie: session },
      });
    expect((await remove(guest)).statusCode).toBe(404);
    expect((await remove(cookie)).statusCode).toBe(204);
    expect((await prepare(pending)).statusCode).toBe(403);
    expect(await choices()).toMatchObject({
      available: [],
      preferred: id,
      blocked: "access",
    });
    expect((await select()).statusCode).toBe(403);
    expect((await grant(cookie, null)).statusCode).toBe(204);
    expect((await prepare(pending)).statusCode).toBe(403);
    expect((await select()).statusCode).toBe(204);
    expect(await choices(cookie)).toMatchObject({ available: [{ id }] });
    const alternate = await pair();
    await confirm(alternate.code);
    await reconnect(alternate.id, alternate.privateKey, true);
    expect(
      (
        await post(
          `${url}/grants`,
          { runnerId: alternate.id, email: null },
          cookie,
        )
      ).statusCode,
    ).toBe(204);
    const queued = await requestCopy();
    await reconnect(id, privateKey, false);
    expect(await choices()).toMatchObject({
      preferred: id,
      blocked: "capability",
    });
    expect((await prepare(queued)).statusCode).toBe(403);
    expect(
      (await post(`${url}/worktrees`, { runnerId: alternate.id }, guest))
        .statusCode,
    ).toBe(403);
    await app.inject({
      method: "DELETE",
      url: `/api/account/runners/${id}`,
      headers: { origin, cookie },
    });
    expect(await choices()).toMatchObject({
      available: [{ id: alternate.id, online: true }],
      preferred: id,
      blocked: "access",
    });
    expect(
      (await post(`${url}/preference`, { runnerId: null }, guest)).statusCode,
    ).toBe(204);
    expect(await choices()).toMatchObject({ preferred: null, blocked: null });
  });
  test("an Organization runner stays under organization control after its registrant leaves", async () => {
    const { id, code, privateKey } = await pair();
    const { id: organizationId } = (
      await post("/api/organizations", { name: "Studio" }, cookie)
    ).json();
    const admin = {
      email: "registrant@example.com",
      password: "acceptance-password",
    };
    await post(
      "/api/admin/users",
      { ...admin, name: "Registrant", handle: "registrant" },
      cookie,
    );
    const session = String(
      (await post("/api/auth/login", admin)).headers["set-cookie"],
    ).split(";")[0]!;
    const register = () =>
      post("/api/account/runners", { code, organizationId }, session);
    expect((await register()).statusCode).toBe(404);
    const membership = async (
      role: string | null,
      expectedRole: string | null,
    ) => {
      const response = await app.inject({
        method: "PUT",
        url: `/api/organizations/${organizationId}/members`,
        headers: { cookie, origin },
        payload: { email: admin.email, role, expectedRole },
      });
      expect(response.statusCode).toBeLessThan(300);
    };
    await membership("admin", null);
    expect((await register()).statusCode).toBe(204);
    await membership(null, "admin");
    expect((await configure(id, limits, session)).statusCode).toBe(404);
    expect(
      (
        await app.inject({
          url: "/api/account/runners",
          headers: { cookie: session },
        })
      ).json(),
    ).toEqual([]);
    const at = Date.now();
    const signature = sign(
      null,
      Buffer.from(JSON.stringify(["https", id, null, at, "worktree"])),
      privateKey,
    ).toString("base64url");
    expect(
      (
        await post("/api/runner-devices/connect", {
          id,
          connectionId: null,
          at,
          signature,
          worktree: true,
        })
      ).json().state,
    ).toBe("connected");
    expect(await list()).toContainEqual({
      id,
      name: "Laptop",
      state: "https",
      capacity: expect.any(Object),
      organization: { id: organizationId, name: "Studio", workspaces: [] },
    });
    expect(
      (
        await app.inject({
          method: "DELETE",
          url: `/api/account/runners/${id}`,
          headers: { cookie: session, origin },
        })
      ).statusCode,
    ).toBe(404);
    expect(
      (
        await app.inject({
          method: "DELETE",
          url: `/api/account/runners/${id}`,
          headers: { cookie, origin },
        })
      ).statusCode,
    ).toBe(204);
  });
  test("Organization grants isolate dispatch and cancel only the revoked workspace's pending work", async () => {
    const { id, code, privateKey } = await pair();
    const { id: organizationId } = (
      await post("/api/organizations", { name: "Workshop" }, cookie)
    ).json();
    expect(
      (await post("/api/account/runners", { code, organizationId }, cookie))
        .statusCode,
    ).toBe(204);
    const at = Date.now();
    const signature = sign(
      null,
      Buffer.from(JSON.stringify(["https", id, null, at, "worktree"])),
      privateKey,
    ).toString("base64url");
    const connection = await post("/api/runner-devices/connect", {
      id,
      connectionId: null,
      at,
      signature,
      worktree: true,
    });
    const create = async (name: string, org?: string) =>
      (
        await post(
          "/api/workspaces",
          {
            name,
            slug: `pilot-${crypto.randomUUID()}`,
            capabilities: ["core"],
            organizationId: org,
          },
          cookie,
        )
      ).json().id as string;
    const first = await create("First", organizationId);
    const second = await create("Second", organizationId);
    const outside = await create("Outside");
    for (const workspace of [first, second]) {
      const assigned = await post(
        `/api/workspaces/${workspace}/members`,
        { email: "owner@example.com", roles: ["engineer"] },
        cookie,
      );
      expect(assigned.statusCode, assigned.body).toBeLessThan(300);
    }
    const change = (workspaceId: string, grantId: string | null = null) =>
      post(
        `/api/account/runners/${id}/workspaces`,
        { workspaceId, grantId },
        cookie,
      );
    const use = (workspaceId: string, action = "preference") =>
      post(
        `/api/workspaces/${workspaceId}/personal-runners/${action}`,
        { runnerId: id },
        cookie,
      );
    expect((await change(first)).statusCode).toBe(204);
    expect((await change(outside)).statusCode).toBe(404);
    expect((await use(first)).statusCode).toBe(204);
    expect((await use(second)).statusCode).toBe(403);
    expect((await change(second)).statusCode).toBe(204);
    expect((await use(second)).statusCode).toBe(204);
    const ticket = async (workspaceId: string) =>
      (await use(workspaceId, "worktrees")).json().threadId as string;
    const claim = (threadId: string) =>
      post("/api/runner-devices/worktrees", {
        id,
        threadId,
        signature: sign(
          null,
          Buffer.from(JSON.stringify(["worktree", id, threadId])),
          privateKey,
        ).toString("base64url"),
      });
    const saved = async () =>
      (await list()).find((r: { id: string }) => r.id === id).capacity;
    let revision = 0;
    const set = async (change: Partial<typeof limits>) => {
      expect(
        (await configure(id, { ...limits, ...change }, cookie, revision++))
          .statusCode,
      ).toBe(204);
    };
    const attempts = new Map<string, string>();
    const reserve = (threadId: string) => {
      const attemptId = crypto.randomUUID();
      attempts.set(threadId, attemptId);
      return post("/api/runner-devices/worktrees", {
        id,
        threadId,
        attemptId,
        signature: sign(
          null,
          Buffer.from(JSON.stringify(["reserve", id, threadId, attemptId])),
          privateKey,
        ).toString("base64url"),
      });
    };
    const finish = (
      threadId: string,
      success: boolean,
      attemptId = attempts.get(threadId),
    ) =>
      post("/api/runner-devices/worktrees/finish", {
        id,
        threadId,
        attemptId,
        success,
        signature: sign(
          null,
          Buffer.from(
            JSON.stringify(["finish", id, threadId, attemptId, success]),
          ),
          privateKey,
        ).toString("base64url"),
      });
    const cancelled = await ticket(first);
    expect(
      (await finish(cancelled, false, crypto.randomUUID())).statusCode,
    ).toBe(204);
    expect((await reserve(cancelled)).statusCode).toBe(403);
    const a = await ticket(first);
    const b = await ticket(second);
    for (const [change, reason] of [
      [{ memoryMiB: 1 }, "memory"],
      [{ diskMiB: 1 }, "disk"],
      [
        {
          startUtc: (new Date().getUTCHours() + 2) % 24,
          endUtc: (new Date().getUTCHours() + 3) % 24 || 24,
        },
        "hours",
      ],
    ] as const) {
      await set(change);
      expect((await reserve(a)).statusCode).toBe(409);
      expect((await saved()).blocked).toBe(reason);
    }
    await set({ cpu: 1 });
    const claims = await Promise.all([reserve(a), reserve(b)]);
    expect(claims.map((c) => c.statusCode).sort()).toEqual([204, 409]);
    const [running, waiting] = claims[0]!.statusCode === 204 ? [a, b] : [b, a];
    const winner = attempts.get(running)!;
    expect((await reserve(running)).statusCode).toBe(403);
    expect((await finish(running, false)).statusCode).toBe(204);
    expect(await saved()).toMatchObject({
      blocked: "cpu",
      active: ["worktree"],
    });
    await set({ concurrency: 1 });
    expect((await saved()).blocked).toBe("concurrency");
    await set({ paused: true });
    expect((await reserve(waiting)).statusCode).toBe(409);
    expect((await finish(running, true, winner)).statusCode).toBe(204);
    expect((await reserve(waiting)).statusCode).toBe(409);
    await set({});
    expect((await reserve(waiting)).statusCode).toBe(204);
    expect((await finish(waiting, false)).statusCode).toBe(204);
    expect((await finish(waiting, false)).statusCode).toBe(204);
    expect((await saved()).failures).toEqual([
      { kind: "worktree", at: expect.any(String) },
    ]);
    const parallel = [await ticket(first), await ticket(second)];
    expect(
      (await Promise.all(parallel.map(reserve))).map((r) => r.statusCode),
    ).toEqual([204, 204]);
    expect((await saved()).active).toEqual(["worktree", "worktree"]);
    for (const job of parallel)
      expect((await finish(job, true)).statusCode).toBe(204);
    const pending = await ticket(first);
    const other = await ticket(second);
    const createdByUserId = (
      await app.inject({ url: "/api/session", headers: { cookie } })
    ).json().user.id;
    const agentProfileId = crypto.randomUUID();
    await database.db.insert(workspaceAgentProfiles).values({
      id: agentProfileId,
      workspaceId: first,
      createdByUserId,
      name: "Reporter",
      scope: "workspace_bot",
      provider: "local",
      model: "local",
      encryptedCredential: "private-credential",
    });
    for (const status of ["running", "failed"] as const) {
      const scheduleId = crypto.randomUUID(),
        scheduleRunId = crypto.randomUUID(),
        threadId = crypto.randomUUID();
      await database.db.insert(workspaceSchedules).values({
        id: scheduleId,
        workspaceId: first,
        agentProfileId,
        name: `Report ${status}`,
        prompt: "private prompt",
        triggerKind: "once",
        timezone: "UTC",
        createdByUserId,
      });
      await database.db.insert(interactiveThreads).values({
        id: threadId,
        workspaceId: first,
        createdByUserId,
        agentProfileId,
        title: "Report",
        branch: threadId,
        worktreePath: "private",
        storagePath: "private",
        scheduleId,
        scheduleRunId,
        startedBySchedule: true,
        personalRunnerId: id,
        number: status === "running" ? 1 : 2,
      });
      await database.db.insert(workspaceScheduleRuns).values({
        id: scheduleRunId,
        workspaceId: first,
        scheduleId,
        threadId,
        status,
        triggerSource: "scheduled",
        scheduledFor: new Date(),
      });
    }
    const runner = (await list()).find((r: { id: string }) => r.id === id);
    expect(runner.organization.workspaces).toEqual([
      {
        id: first,
        name: "First",
        grantId: expect.any(String),
        schedules: ["Report running"],
      },
      {
        id: second,
        name: "Second",
        grantId: expect.any(String),
        schedules: [],
      },
    ]);
    expect(JSON.stringify(runner)).not.toContain("private");
    const grantId = runner.organization.workspaces.find(
      (w: { id: string }) => w.id === first,
    ).grantId;
    expect((await change(second, grantId)).statusCode).toBe(404);
    expect((await change(first, grantId)).statusCode).toBe(204);
    await expect(
      database.db.transaction((tx) =>
        reserveCapacity(tx, id, crypto.randomUUID(), {
          kind: "turn",
          connectionId: connection.json().connectionId,
          grantId,
        }),
      ),
    ).rejects.toMatchObject({ statusCode: 403 });
    expect((await use(first, "worktrees")).statusCode).toBe(403);
    expect((await claim(other)).statusCode).toBe(409);
    expect((await reserve(other)).statusCode).toBe(204);
    expect((await change(first)).statusCode).toBe(204);
    expect((await claim(pending)).statusCode).toBe(403);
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
      capacity: expect.any(Object),
    });
    const lost = once(current, "close");
    await app.close();
    await lost;
    app = await createApp(options);
    expect(await list()).toContainEqual({
      id,
      name: "Laptop",
      state: "offline",
      capacity: expect.any(Object),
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
