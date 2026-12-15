import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from "vitest";
import { eq, sql } from "drizzle-orm";
import { bootstrapAdministrator } from "@concord/auth";
import {
  auditEvents,
  createDatabase,
  jobOutbox,
  migrateDatabase,
  penpotConnections,
  penpotSnapshots,
  penpotSources,
  penpotWebhookDeliveries,
  userPenpotAccounts,
  users,
  workspaceMemberships,
  workspaces,
} from "@concord/database";
import { decryptRepositoryCredential } from "@concord/git";
import { Writable } from "node:stream";
import { createApp } from "./app.js";

const url = process.env.TEST_DATABASE_URL;
describe.skipIf(!url)("Penpot API", () => {
  const database = createDatabase(url ?? "postgres://unused@localhost/unused");
  const encryptionKey = Buffer.alloc(32, 8).toString("base64");
  const testConnection = vi.fn(async () => ({
    id: "11111111-1111-4111-8111-111111111111",
    name: "Designer",
  }));
  let app: Awaited<ReturnType<typeof createApp>>;
  let cookie: string;
  let workspaceId: string;
  let userId: string;
  beforeAll(async () => {
    await migrateDatabase(url!);
    app = await createApp({
      databaseUrl: url!,
      webOrigin: "http://web.test",
      publicApiUrl: "https://api.test",
      cookieSecure: false,
      repositoryEncryptionKey: encryptionKey,
      gitForgeProviderFactory: () => {
        throw new Error("unused");
      },
      penpotProviderFactory: () => ({
        testConnection,
        readFile: async () => {
          throw new Error("unused");
        },
        listSnapshots: async () => [],
        readSnapshot: async () => {
          throw new Error("unused");
        },
      }),
      logger: false,
    });
  });
  beforeEach(async () => {
    await database.db.execute(
      sql`truncate workspaces, users, job_outbox, audit_events restart identity cascade`,
    );
    await bootstrapAdministrator(
      database.db,
      "penpot@test.example",
      "acceptance-password",
    );
    const login = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      payload: {
        email: "penpot@test.example",
        password: "acceptance-password",
      },
    });
    cookie = String(login.headers["set-cookie"]).split(";", 1)[0]!;
    userId = (await database.db.select().from(users))[0]!.id;
    workspaceId = (
      await database.db
        .insert(workspaces)
        .values({
          name: "Design",
          slug: "design",
          capabilities: ["core", "design"],
        })
        .returning()
    )[0]!.id;
    await database.db
      .insert(workspaceMemberships)
      .values({ workspaceId, userId, roles: ["admin"] });
    testConnection.mockClear();
  });
  afterAll(async () => {
    await app?.close();
    await database.pool.end();
  });

  test("a token verified after account deletion cannot recreate a counterpart", async () => {
    await bootstrapAdministrator(
      database.db,
      "other@test.example",
      "acceptance-password",
    );
    let deletionStatus = 0;
    testConnection.mockImplementationOnce(async () => {
      const response = await app.inject({
        method: "POST",
        url: "/api/account/delete",
        headers: { cookie, origin: "http://web.test" },
        payload: { email: "penpot@test.example" },
      });
      deletionStatus = response.statusCode;
      return { id: "11111111-1111-4111-8111-111111111111", name: "Designer" };
    });
    const response = await app.inject({
      method: "PUT",
      url: "/api/account/penpot",
      headers: { cookie },
      payload: { baseUrl: "https://penpot.test", token: "secret-pat" },
    });
    expect(deletionStatus).toBe(204);
    expect(response.statusCode).toBe(401);
    expect(await database.db.select().from(userPenpotAccounts)).toEqual([]);
  });

  test.each([
    "not-a-url",
    "https://penpot.test?",
    "https://penpot.test#",
    "https://user:secret@penpot.test",
    "file:///etc/passwd",
  ])(
    "rejects invalid instance URLs before contacting a provider: %s",
    async (baseUrl) => {
      const response = await app.inject({
        method: "PUT",
        url: `/api/workspaces/${workspaceId}/penpot`,
        headers: { cookie },
        payload: { baseUrl, token: "secret-pat" },
      });
      expect(response.statusCode).toBe(400);
      expect(testConnection).not.toHaveBeenCalled();
      expect(await database.db.select().from(penpotConnections)).toHaveLength(
        0,
      );
    },
  );

  test("an admin can verify and save a Penpot token without exposing it in the connection response", async () => {
    const path = `/api/workspaces/${workspaceId}/penpot`;
    const payload = { baseUrl: "https://penpot.test", token: "secret-pat" };
    expect(
      (await app.inject({ method: "POST", url: `${path}/test`, payload }))
        .statusCode,
    ).toBe(401);
    await database.db
      .update(workspaceMemberships)
      .set({ roles: ["designer"] })
      .where(eq(workspaceMemberships.userId, userId));
    expect(
      (
        await app.inject({
          method: "PUT",
          url: path,
          headers: { cookie },
          payload,
        })
      ).statusCode,
    ).toBe(403);
    expect(testConnection).not.toHaveBeenCalled();
    await database.db
      .update(workspaceMemberships)
      .set({ roles: ["admin"] })
      .where(eq(workspaceMemberships.userId, userId));
    expect(
      (
        await app.inject({
          method: "POST",
          url: `${path}/test`,
          headers: { cookie },
          payload,
        })
      ).json(),
    ).toEqual({
      account: { id: "11111111-1111-4111-8111-111111111111", name: "Designer" },
    });
    const saved = await app.inject({
      method: "PUT",
      url: path,
      headers: { cookie },
      payload,
    });
    expect(saved.statusCode).toBe(200);
    const [connection] = await database.db.select().from(penpotConnections);
    expect(connection!.apiTokenEncrypted).not.toContain("secret-pat");
    expect(
      decryptRepositoryCredential(connection!.apiTokenEncrypted, encryptionKey)
        .token,
    ).toBe("secret-pat");
    const expected = {
      connection: {
        id: connection!.id,
        baseUrl: payload.baseUrl,
        account: {
          id: "11111111-1111-4111-8111-111111111111",
          name: "Designer",
        },
        status: "current",
        errorCode: null,
        credentialConfigured: true,
      },
    };
    expect(saved.json()).toEqual(expected);
    expect(
      (
        await app.inject({ method: "GET", url: path, headers: { cookie } })
      ).json(),
    ).toEqual(expected);
  });

  test("canonical instance identity survives credential/account changes but changes with the instance URL", async () => {
    const path = `/api/workspaces/${workspaceId}/penpot`;
    expect(
      (
        await app.inject({
          method: "PUT",
          url: path,
          headers: { cookie },
          payload: {
            baseUrl: "https://PENPOT.test:443/design/../",
            token: "first",
          },
        })
      ).json().connection.baseUrl,
    ).toBe("https://penpot.test");
    testConnection.mockResolvedValueOnce({
      id: "44444444-4444-4444-8444-444444444444",
      name: "Other account",
    });
    await app.inject({
      method: "PUT",
      url: path,
      headers: { cookie },
      payload: { baseUrl: "https://penpot.test/", token: "second" },
    });
    expect(
      (await database.db.select().from(penpotConnections))[0],
    ).toMatchObject({ generation: 2, sourceGeneration: 1 });
    await app.inject({
      method: "PUT",
      url: path,
      headers: { cookie },
      payload: { baseUrl: "https://other-penpot.test", token: "third" },
    });
    expect(
      (await database.db.select().from(penpotConnections))[0],
    ).toMatchObject({ generation: 3, sourceGeneration: 2 });
    expect(
      (
        await app.inject({ method: "GET", url: path, headers: { cookie } })
      ).json().connection,
    ).not.toHaveProperty("sourceGeneration");
  });

  test("returns the linked account when the workspace Penpot team is ambiguous, and joins on retry after a file is added", async () => {
    const path = `/api/workspaces/${workspaceId}/penpot`;
    const baseUrl = "https://penpot.test";
    const email = "penpot@test.example";
    const teamId = crypto.randomUUID();
    let joined = false;
    const rpc = vi.fn<typeof fetch>(async (url, options) => {
      const method = String(url).split("/").pop();
      const authorization = new Headers(options?.headers).get("authorization");
      if (method === "prepare-register-profile")
        return Response.json({ token: "registration" });
      if (method === "register-profile") return Response.json({});
      if (method === "login-with-password")
        return Response.json({
          id: crypto.randomUUID(),
          email,
          fullname: "Designer",
        });
      if (method === "create-access-token")
        return Response.json({ token: "member-pat" });
      if (method === "get-profile") return Response.json({ email });
      if (method === "get-teams") {
        return Response.json(
          authorization === "Token owner-pat"
            ? [{ id: teamId }, { id: crypto.randomUUID() }]
            : joined
              ? [{ id: teamId }]
              : [],
        );
      }
      if (method === "get-team") return Response.json({ id: teamId });
      if (method === "create-team-invitations") {
        expect(authorization).toBe("Token owner-pat");
        expect(JSON.parse(String(options?.body))).toEqual({
          teamId,
          emails: [email],
          role: "admin",
        });
        joined = true;
        return Response.json({});
      }
      throw new Error(`Unexpected RPC: ${method}`);
    });
    const provision = () =>
      app.inject({
        method: "POST",
        url: `/api/account/penpot/provision?workspaceId=${workspaceId}`,
        headers: { cookie },
        payload: { baseUrl },
      });

    expect(
      (
        await app.inject({
          method: "PUT",
          url: path,
          headers: { cookie },
          payload: { baseUrl, token: "owner-pat" },
        })
      ).statusCode,
    ).toBe(200);
    vi.stubGlobal("fetch", rpc);
    try {
      const deferred = await provision();
      expect(deferred.statusCode, deferred.body).toBe(200);
      expect(deferred.json()).toMatchObject({
        account: { status: "active", penpotEmail: email },
        teamAccess: false,
        credentials: { email, password: expect.any(String), baseUrl },
      });
      expect(joined).toBe(false);

      const read = await app.inject({
        method: "GET",
        url: `/api/account/penpot?workspaceId=${workspaceId}`,
        headers: { cookie },
      });
      expect(read.json().account).toMatchObject({
        status: "active",
        penpotEmail: email,
      });

      expect(
        (
          await app.inject({
            method: "POST",
            url: `${path}/sources`,
            headers: { cookie },
            payload: { fileId: crypto.randomUUID() },
          })
        ).statusCode,
      ).toBe(202);
      const retried = await provision();
      expect(retried.statusCode, retried.body).toBe(200);
      expect(retried.json().teamAccess).toBe(true);
      expect(retried.json().credentials).toEqual(deferred.json().credentials);
      expect(joined).toBe(true);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  test("source retries and authenticated webhook hints commit atomically and deduplicate payloads", async () => {
    const path = `/api/workspaces/${workspaceId}/penpot`;
    await app.inject({
      method: "PUT",
      url: path,
      headers: { cookie },
      payload: { baseUrl: "https://penpot.test", token: "secret-pat" },
    });
    const fileId = "22222222-2222-4222-8222-222222222222";
    const added = await app.inject({
      method: "POST",
      url: `${path}/sources`,
      headers: { cookie },
      payload: { fileId },
    });
    expect(added.statusCode).toBe(202);
    expect(added.json().source).toMatchObject({
      fileId,
      status: "stale",
      currentSnapshotId: null,
    });
    expect(await database.db.select().from(jobOutbox)).toHaveLength(1);
    const rotated = await app.inject({
      method: "POST",
      url: `${path}/webhook`,
      headers: { cookie },
    });
    expect(rotated.statusCode).toBe(200);
    const callback = new URL(rotated.json().url).pathname;
    expect(
      (await app.inject({ method: "HEAD", url: callback })).statusCode,
    ).toBe(204);
    expect(
      (await app.inject({ method: "HEAD", url: `${callback}wrong` }))
        .statusCode,
    ).toBe(401);
    const payload = { name: "update-file", props: { id: fileId } };
    expect(
      (await app.inject({ method: "POST", url: callback, payload })).statusCode,
    ).toBe(204);
    expect(
      (await app.inject({ method: "POST", url: callback, payload })).statusCode,
    ).toBe(204);
    expect(
      await database.db.select().from(penpotWebhookDeliveries),
    ).toHaveLength(1);
    expect(await database.db.select().from(jobOutbox)).toHaveLength(2);
    const [source] = await database.db.select().from(penpotSources);
    expect(source!.generation).toBe(2);
    expect(
      (
        await app.inject({
          method: "GET",
          url: `${path}/sources`,
          headers: { cookie },
        })
      ).json(),
    ).toEqual({ sources: [added.json().source] });
    const next = await app.inject({
      method: "POST",
      url: `${path}/webhook`,
      headers: { cookie },
    });
    expect(next.json().url).not.toBe(rotated.json().url);
    expect(
      (await app.inject({ method: "POST", url: callback, payload })).statusCode,
    ).toBe(401);
    expect(
      JSON.stringify(await database.db.select().from(auditEvents)),
    ).not.toContain(callback.split("/").at(-1));
    await app.inject({
      method: "PUT",
      url: path,
      headers: { cookie },
      payload: { baseUrl: "https://penpot.test", token: "replacement-pat" },
    });
    expect(
      (
        await app.inject({
          method: "HEAD",
          url: new URL(next.json().url).pathname,
        })
      ).statusCode,
    ).toBe(401);
    const replacementCallback = new URL(
      (
        await app.inject({
          method: "POST",
          url: `${path}/webhook`,
          headers: { cookie },
        })
      ).json().url,
    ).pathname;
    expect(
      (await app.inject({ method: "POST", url: replacementCallback, payload }))
        .statusCode,
    ).toBe(204);
    expect(
      await database.db.select().from(penpotWebhookDeliveries),
    ).toHaveLength(2);
    expect(
      (await database.db.select().from(penpotConnections))[0]!.generation,
    ).toBe(2);
    await database.db
      .update(workspaces)
      .set({ suspended: true })
      .where(eq(workspaces.id, workspaceId));
    expect(
      (
        await app.inject({
          method: "POST",
          url: replacementCallback,
          payload: { ...payload, change: 3 },
        })
      ).statusCode,
    ).toBe(401);
    expect(
      await database.db.select().from(penpotWebhookDeliveries),
    ).toHaveLength(2);
  });

  test("callback credentials are absent from request and parser-error logs", async () => {
    let logs = "";
    const logged = await createApp({
      databaseUrl: url!,
      webOrigin: "http://web.test",
      cookieSecure: false,
      repositoryEncryptionKey: encryptionKey,
      gitForgeProviderFactory: () => {
        throw new Error("unused");
      },
      logger: {
        stream: new Writable({
          write(chunk, _encoding, callback) {
            logs += chunk.toString();
            callback();
          },
        }),
      },
    });
    try {
      const secret = "do-not-log-this-callback-bearer";
      const path = `/api/webhooks/penpot/11111111-1111-4111-8111-111111111111/${secret}`;
      logged.get("/logging-failure", { schema: { hide: true } }, async () => {
        throw Object.assign(new Error(`upstream request ${path} failed`), {
          req: { raw: { url: path } },
          request: { url: path },
        });
      });
      await logged.inject({ method: "GET", url: "/logging-failure" });
      await logged.inject({ method: "HEAD", url: path });
      await logged.inject({
        method: "POST",
        url: path,
        headers: { "content-type": "application/json" },
        payload: "{",
      });
      await logged.inject({ method: "GET", url: `${path}/extra` });
      await logged.inject({
        method: "HEAD",
        url: path.replace("penpot", "pen%70ot"),
      });
      expect(logs).toContain("incoming request");
      expect(logs).toContain("request completed");
      expect(logs).not.toContain(secret);
    } finally {
      await logged.close();
    }
  });

  test("source reads require workspace membership and design capability; writes remain owner-only", async () => {
    const path = `/api/workspaces/${workspaceId}/penpot`;
    await app.inject({
      method: "PUT",
      url: path,
      headers: { cookie },
      payload: { baseUrl: "https://penpot.test", token: "secret-pat" },
    });
    const added = await app.inject({
      method: "POST",
      url: `${path}/sources`,
      headers: { cookie },
      payload: { fileId: "22222222-2222-4222-8222-222222222222" },
    });
    const sourceId = added.json().source.id;
    await database.db
      .update(workspaceMemberships)
      .set({ roles: ["viewer"] })
      .where(eq(workspaceMemberships.userId, userId));
    expect(
      (
        await app.inject({
          method: "GET",
          url: `${path}/sources`,
          headers: { cookie },
        })
      ).statusCode,
    ).toBe(200);
    for (const suffix of [
      "/test",
      "/sources",
      `/sources/${sourceId}/synchronize`,
      "/webhook",
    ]) {
      expect(
        (
          await app.inject({
            method: "POST",
            url: `${path}${suffix}`,
            headers: { cookie },
            payload: {},
          })
        ).statusCode,
      ).toBe(403);
    }
    const other = (
      await database.db
        .insert(workspaces)
        .values({
          name: "Other",
          slug: "other",
          capabilities: ["core", "design"],
        })
        .returning()
    )[0]!;
    await database.db
      .insert(workspaceMemberships)
      .values({ workspaceId: other.id, userId, roles: ["admin"] });
    expect(
      (
        await app.inject({
          method: "GET",
          url: `/api/workspaces/${other.id}/penpot/sources/${sourceId}/snapshots`,
          headers: { cookie },
        })
      ).statusCode,
    ).toBe(404);
    await database.db
      .update(workspaces)
      .set({ capabilities: ["core"] })
      .where(eq(workspaces.id, workspaceId));
    expect(
      (
        await app.inject({
          method: "GET",
          url: `${path}/sources`,
          headers: { cookie },
        })
      ).statusCode,
    ).toBe(403);
    await database.db
      .delete(workspaceMemberships)
      .where(eq(workspaceMemberships.workspaceId, workspaceId));
    expect(
      (await app.inject({ method: "GET", url: path, headers: { cookie } }))
        .statusCode,
    ).toBe(404);
  });

  test("offline polling expires current status without deleting retained snapshot evidence", async () => {
    const path = `/api/workspaces/${workspaceId}/penpot`;
    await app.inject({
      method: "PUT",
      url: path,
      headers: { cookie },
      payload: { baseUrl: "https://penpot.test", token: "secret-pat" },
    });
    const added = await app.inject({
      method: "POST",
      url: `${path}/sources`,
      headers: { cookie },
      payload: { fileId: "22222222-2222-4222-8222-222222222222" },
    });
    const sourceId = added.json().source.id;
    const [snapshot] = await database.db
      .insert(penpotSnapshots)
      .values({
        sourceId,
        sourceGeneration: 1,
        sourceRevision: "4:1",
        checksum: "a".repeat(64),
        sourceUrl: "https://penpot.test/#/workspace",
        sourceModifiedAt: new Date(),
        objects: [],
        documentKey: "private-object-key",
        documentChecksum: "b".repeat(64),
        documentBytes: 1024,
      })
      .returning();
    await database.db
      .update(penpotSources)
      .set({
        currentSnapshotId: snapshot!.id,
        status: "current",
        synchronizedAt: new Date(Date.now() - 301_000),
      })
      .where(eq(penpotSources.id, sourceId));
    expect(
      (
        await app.inject({
          method: "GET",
          url: `${path}/sources`,
          headers: { cookie },
        })
      ).json().sources[0],
    ).toMatchObject({ status: "stale", currentSnapshotId: snapshot!.id });
    const retained = await app.inject({
      method: "GET",
      url: `${path}/sources/${sourceId}/snapshots`,
      headers: { cookie },
    });
    expect(retained.json().snapshots).toHaveLength(1);
    expect(retained.body).not.toContain("private-object-key");
    expect(retained.json().snapshots[0]).toMatchObject({
      id: snapshot!.id,
      sourceRevision: "4:1",
      checksum: "a".repeat(64),
      objects: [],
      externalSnapshotId: null,
    });
  });

  test("an outbox insert failure rolls back raw webhook receipt, invalidation, and audit together", async () => {
    const path = `/api/workspaces/${workspaceId}/penpot`;
    await app.inject({
      method: "PUT",
      url: path,
      headers: { cookie },
      payload: { baseUrl: "https://penpot.test", token: "secret-pat" },
    });
    const fileId = "22222222-2222-4222-8222-222222222222";
    await app.inject({
      method: "POST",
      url: `${path}/sources`,
      headers: { cookie },
      payload: { fileId },
    });
    const callback = new URL(
      (
        await app.inject({
          method: "POST",
          url: `${path}/webhook`,
          headers: { cookie },
        })
      ).json().url,
    ).pathname;
    await database.db.execute(
      sql`create or replace function fail_penpot_outbox() returns trigger language plpgsql as $$ begin if NEW.queue = 'penpot-webhook' then raise exception 'injected outbox failure'; end if; return NEW; end $$`,
    );
    await database.db.execute(
      sql`create trigger fail_penpot_outbox before insert on job_outbox for each row execute function fail_penpot_outbox()`,
    );
    try {
      expect(
        (
          await app.inject({
            method: "POST",
            url: callback,
            payload: { name: "update-file", props: { id: fileId } },
          })
        ).statusCode,
      ).toBe(500);
      expect(
        await database.db.select().from(penpotWebhookDeliveries),
      ).toHaveLength(0);
      expect(
        (await database.db.select().from(penpotSources))[0]!.generation,
      ).toBe(1);
      expect(
        await database.db
          .select()
          .from(auditEvents)
          .where(eq(auditEvents.action, "penpot.webhook_received")),
      ).toHaveLength(0);
    } finally {
      await database.db.execute(
        sql`drop trigger fail_penpot_outbox on job_outbox`,
      );
      await database.db.execute(sql`drop function fail_penpot_outbox()`);
    }
    expect(
      (
        await app.inject({
          method: "POST",
          url: callback,
          payload: { name: "update-file", props: { id: fileId } },
        })
      ).statusCode,
    ).toBe(204);
    expect(
      await database.db.select().from(penpotWebhookDeliveries),
    ).toHaveLength(1);
  });

  test("provider failures are sanitized and never replace a saved credential", async () => {
    const path = `/api/workspaces/${workspaceId}/penpot`;
    await app.inject({
      method: "PUT",
      url: path,
      headers: { cookie },
      payload: { baseUrl: "https://penpot.test", token: "saved-pat" },
    });
    testConnection.mockRejectedValueOnce(
      Object.assign(new Error("Authorization: Token replacement-secret"), {
        code: "penpot_rate_limited",
      }),
    );
    const failed = await app.inject({
      method: "PUT",
      url: path,
      headers: { cookie },
      payload: { baseUrl: "https://penpot.test", token: "replacement-secret" },
    });
    expect(failed.statusCode).toBe(429);
    expect(failed.json()).toMatchObject({
      error: {
        code: "penpot_rate_limited",
        message: "Penpot could not complete the request",
      },
    });
    expect(failed.body).not.toContain("replacement-secret");
    const [connection] = await database.db.select().from(penpotConnections);
    expect(connection!.generation).toBe(1);
    expect(
      decryptRepositoryCredential(connection!.apiTokenEncrypted, encryptionKey)
        .token,
    ).toBe("saved-pat");
  });
});
