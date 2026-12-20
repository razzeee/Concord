import { randomUUID } from "node:crypto";
import { createSession, sessionCookieName } from "@werkli/auth";
import {
  createDatabase,
  migrateDatabase,
  users,
  workspaceMemberships,
  workspaces,
} from "@werkli/database";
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
import { discoverCatalog } from "./remote-catalog.js";

const databaseUrl = process.env.TEST_DATABASE_URL;

test("catalog discovery identifies the MCP client as Werkli", async () => {
  const send = vi.fn(async () => ({ tools: [] }));
  await discoverCatalog(
    {
      id: randomUUID(),
      endpoint: "https://example.test/mcp",
      operations: [],
      status: "disabled",
      checkedAt: null,
    },
    undefined,
    new Set(),
    async () => {},
    send,
  );
  expect(send).toHaveBeenCalledWith(
    "initialize",
    1,
    expect.objectContaining({
      clientInfo: { name: "Werkli", title: "Werkli", version: "1" },
    }),
  );
});

describe.skipIf(!databaseUrl)("Remote MCP catalog", () => {
  const database = createDatabase(
    databaseUrl ?? "postgres://unused@localhost/unused",
  );
  let app: Awaited<ReturnType<typeof createApp>>;
  let url: string;
  let cookie: string;
  let engineer: string;
  const endpoint = "https://1.1.1.1/private-path";
  const credential = "dedicated-read-token";
  const tool = {
    name: "docs",
    description: "<script>untrusted</script>",
    inputSchema: { type: "object" },
    outputSchema: { type: "object" },
    annotations: { readOnlyHint: true },
  };
  afterEach(() => {
    vi.unstubAllGlobals();
  });
  function peer(tools: unknown[], onInitialize?: () => Promise<void>) {
    const calls: Request[] = [];
    vi.stubGlobal("fetch", async (address: string, init: RequestInit) => {
      const request = new Request(address, init);
      calls.push(request.clone());
      const { id, method } = await request.json();
      if (method === "initialize") await onInitialize?.();
      if (method === "notifications/initialized")
        return new Response(null, { status: 202 });
      return Response.json(
        {
          jsonrpc: "2.0",
          id,
          result:
            method === "initialize"
              ? {
                  protocolVersion: "2025-06-18",
                  capabilities: { tools: {} },
                  serverInfo: { name: "controlled", version: "1" },
                }
              : { tools },
        },
        { headers: { "Mcp-Session-Id": "session" } },
      );
    });
    return calls;
  }
  async function create(payload: object = { endpoint, credential }) {
    const response = await app.inject({
      method: "POST",
      url,
      headers: { cookie },
      payload,
    });
    expect(response.statusCode).toBe(201);
    return response.json();
  }
  function change(
    id: string,
    version: number,
    action: string,
    extra: object = {},
  ) {
    return app.inject({
      method: "PATCH",
      url: `${url}/${id}`,
      headers: { cookie },
      payload: { version, action, ...extra },
    });
  }

  beforeAll(async () => {
    await migrateDatabase(databaseUrl!);
    const [workspace] = await database.db
      .insert(workspaces)
      .values({ name: "Catalog", slug: randomUUID() })
      .returning();
    url = `/api/workspaces/${workspace!.id}/remote-connections`;
    async function member(role: "admin" | "engineer") {
      const [user] = await database.db
        .insert(users)
        .values({
          name: role,
          email: `${randomUUID()}@example.test`,
          passwordHash: "unused",
        })
        .returning();
      await database.db.insert(workspaceMemberships).values({
        workspaceId: workspace!.id,
        userId: user!.id,
        roles: [role],
      });
      return `${sessionCookieName}=${(await createSession(database.db, user!.id)).token}`;
    }
    cookie = await member("admin");
    engineer = await member("engineer");
    app = await createApp({
      databaseUrl: databaseUrl!,
      webOrigin: "http://web.test",
      cookieSecure: false,
      repositoryEncryptionKey: Buffer.alloc(32, 7).toString("base64"),
      logger: false,
    });
  });
  afterAll(async () => {
    await app?.close();
    await database.pool.end();
  });

  test("only administrators can select, rotate or disable a workspace search provider", async () => {
    const endpoint = url.replace("remote-connections", "web-search");
    const read = () =>
      app.inject({ method: "GET", url: endpoint, headers: { cookie } });
    const save = (version: number, key: string | null, session = cookie) =>
      app.inject({
        method: "PUT",
        url: endpoint,
        headers: { cookie: session },
        payload: key
          ? { version, provider: "tavily", credential: key }
          : { version, provider: null },
      });
    expect((await read()).json()).toEqual({
      version: 0,
      provider: null,
      credentialRef: null,
      rotatedAt: null,
    });
    expect((await save(0, credential, engineer)).statusCode).toBe(403);
    const first = await save(0, credential);
    expect(first.json()).toMatchObject({
      version: 1,
      provider: "tavily",
      credentialRef: expect.any(String),
      rotatedAt: expect.any(String),
    });
    expect(first.body).not.toContain(credential);
    expect((await read()).json()).toEqual(first.json());
    expect((await save(0, null)).statusCode).toBe(409);
    expect((await save(1, "replacement")).json().credentialRef).not.toBe(
      first.json().credentialRef,
    );
    expect((await save(2, null)).json()).toMatchObject({
      version: 3,
      provider: null,
      credentialRef: null,
    });
  });

  test("only administrators can save a disabled connection and see its reference", async () => {
    const payload = { endpoint, credential };
    expect(
      (
        await app.inject({
          method: "POST",
          url,
          headers: { cookie: engineer },
          payload,
        })
      ).statusCode,
    ).toBe(403);
    const saved = await app.inject({
      method: "POST",
      url,
      headers: { cookie },
      payload,
    });
    expect(saved.statusCode).toBe(201);
    expect(saved.json()).toMatchObject({
      origin: "https://1.1.1.1",
      status: "disabled",
      checkedAt: null,
      version: 1,
      credentialRef: expect.any(String),
      operations: [],
      affectedProfiles: [],
    });
    const list = await app.inject({ url, headers: { cookie } });
    expect(list.json()).toContainEqual(saved.json());
    expect(list.body).not.toContain(credential);
    expect(list.body).not.toContain("private-path");
    expect(
      (await app.inject({ url, headers: { cookie: engineer } })).statusCode,
    ).toBe(403);
  });
  test("Werkli access tokens cannot be used as remote credentials", async () => {
    for (const prefix of [
      "werkli_pat_",
      "werkli_mcp_",
      "concord_pat_",
      "concord_mcp_",
    ]) {
      const credential = `${prefix}${"a".repeat(48)}`;
      const result = await app.inject({
        method: "POST",
        url,
        headers: { cookie },
        payload: { endpoint, credential },
      });
      expect(result.statusCode).toBe(400);
      expect(result.body).not.toContain(credential);
    }
  });
  test("testing sends only MCP discovery requests, never trusts hints or exposes the session", async () => {
    const calls = peer([tool]);
    const { id } = await create();
    expect(calls).toHaveLength(0);
    const result = await change(id, 1, "test");
    expect(result.statusCode).toBe(200);
    expect(result.json()).toMatchObject({
      version: 2,
      status: "disabled",
      checkedAt: expect.any(String),
      operations: [
        {
          identity: `mcp:${id}:docs`,
          approved: false,
          description: tool.description,
          inputSchema: tool.inputSchema,
          outputSchema: tool.outputSchema,
        },
      ],
    });
    expect(result.body).not.toContain("readOnlyHint");
    expect(
      await Promise.all(
        calls.map(async (request) => (await request.json()).method),
      ),
    ).toEqual(["initialize", "notifications/initialized", "tools/list"]);
    for (const request of calls) {
      expect(request.url).toBe(endpoint);
      expect(request.headers.get("authorization")).toBe(`Bearer ${credential}`);
      expect(request.headers.has("cookie")).toBe(false);
      expect(request.redirect).toBe("error");
    }
    expect(calls[2]?.headers.get("mcp-session-id")).toBe("session");
    expect((await change(id, 1, "test")).statusCode).toBe(409);
    expect(calls).toHaveLength(3);
  });
  test("review binds the selected reads to access, description and both contracts across checks", async () => {
    const tools = ["keep", "removed", "description", "input", "output"].map(
      (name) => ({ ...tool, name }),
    );
    peer(tools);
    const { id } = await create();
    const checked = await change(id, 1, "test");
    const operations = checked
      .json()
      .operations.map((op: { identity: string }) => op.identity);
    expect((await change(id, 2, "review", { operations })).statusCode).toBe(
      400,
    );
    expect(
      (
        await change(id, 2, "review", {
          operations,
          access: "public",
          confirmReadOnly: true,
        })
      ).statusCode,
    ).toBe(400);
    const review = { operations, access: "read-only", confirmReadOnly: true };
    const accepted = await change(id, 2, "review", review);
    expect(accepted.statusCode).toBe(200);
    expect(
      accepted
        .json()
        .operations.filter((op: { approved: boolean }) => op.approved),
    ).toHaveLength(5);
    const changed = {
      type: "object",
      properties: { query: { type: "string" } },
    };
    peer([
      tools[0],
      { ...tools[2], description: "Different" },
      { ...tools[3], inputSchema: changed },
      { ...tools[4], outputSchema: changed },
      { ...tool, name: "new" },
    ]);
    const retested = await change(id, 3, "test");
    expect(retested.json()).toMatchObject({
      status: "changed",
      operations: [
        { name: "keep", approved: true },
        { name: "description", approved: false },
        { name: "input", approved: false },
        { name: "output", approved: false },
        { name: "new", approved: false },
      ],
    });
    expect((await change(id, 4, "review", review)).statusCode).toBe(400);
    expect(
      (
        await change(id, 4, "review", {
          ...review,
          operations: [operations[0]],
        })
      ).json().status,
    ).toBe("disabled");
  });
  test("invalid, ambiguous or secret-bearing metadata withdraws the catalog", async () => {
    const { id } = await create();
    let version = 1;
    for (const tools of [
      [tool, tool],
      [{ ...tool, name: "get_story_browser_checks" }],
      [{ ...tool, name: "request_command" }],
      [{ ...tool, description: credential }],
      [
        {
          ...tool,
          inputSchema: {
            type: "object",
            properties: { key: { default: credential } },
          },
        },
      ],
    ]) {
      peer(tools);
      const result = await change(id, version++, "test");
      expect(result.json()).toMatchObject({
        status: "unreachable",
        operations: [],
      });
      expect(result.body).not.toContain(credential);
    }
  });
  test("a concurrent rotation stops discovery before the next request", async () => {
    const { id } = await create();
    const calls = peer([tool], async () => {
      const rotated = await change(id, 1, "rotate", { credential: null });
      expect(rotated.statusCode).toBe(200);
    });
    expect((await change(id, 1, "test")).statusCode).toBe(409);
    expect(calls).toHaveLength(1);
    const list = await app.inject({ url, headers: { cookie } });
    expect(list.json()).toContainEqual(
      expect.objectContaining({
        id,
        version: 2,
        checkedAt: null,
        credentialRef: null,
        operations: [],
      }),
    );
  });
  test("rotation invalidates reviews and stale edits, and disconnect deletes the credential", async () => {
    const { id, credentialRef } = await create();
    peer([tool]);
    await change(id, 1, "test");
    const replacement = "second-dedicated-token";
    const rotated = await change(id, 2, "rotate", { credential: replacement });
    expect(rotated.json()).toMatchObject({
      status: "disabled",
      operations: [],
      checkedAt: null,
      rotatedAt: expect.any(String),
      version: 3,
    });
    expect(rotated.json().credentialRef).not.toBe(credentialRef);
    expect(rotated.body).not.toContain(replacement);
    const calls = peer([tool]);
    await change(id, 3, "test");
    expect(calls[0]?.headers.get("authorization")).toBe(
      `Bearer ${replacement}`,
    );
    expect((await change(id, 3, "remove")).statusCode).toBe(409);
    expect((await change(id, 4, "remove")).statusCode).toBe(200);
    expect((await change(id, 5, "test")).statusCode).toBe(404);
  });
  test("public checks never forward authorization, follow redirects or reach private hosts", async () => {
    const calls = peer([tool]);
    for (const address of [
      "http://example.test",
      "https://user:password@example.test",
      "https://example.test/?secret=1",
    ]) {
      expect(
        (
          await app.inject({
            method: "POST",
            url,
            headers: { cookie },
            payload: { endpoint: address },
          })
        ).statusCode,
      ).toBe(400);
    }
    for (const host of [
      "127.0.0.1",
      "169.254.169.254",
      "10.0.0.1",
      "[::1]",
      "[::ffff:192.168.0.1]",
    ]) {
      const { id } = await create({ endpoint: `https://${host}` });
      expect((await change(id, 1, "test")).json().status).toBe("unreachable");
    }
    expect(calls).toHaveLength(0);
    const { id } = await create({ endpoint });
    const checked = await change(id, 1, "test");
    expect(calls[0]?.headers.has("authorization")).toBe(false);
    expect(
      (
        await change(id, 2, "review", {
          access: "public",
          confirmReadOnly: true,
          operations: [checked.json().operations[0].identity],
        })
      ).statusCode,
    ).toBe(200);
    const responses = [
      Response.redirect("https://127.0.0.1"),
      new Response(null, { status: 401 }),
      new Response("x".repeat(150000)),
    ];
    const requests = vi.fn(async () => responses.shift());
    vi.stubGlobal("fetch", requests);
    for (const [index, status] of [
      "unreachable",
      "unauthenticated",
      "unreachable",
    ].entries()) {
      expect((await change(id, index + 3, "test")).json()).toMatchObject({
        status,
        operations: [],
      });
    }
    expect(requests).toHaveBeenCalledTimes(3);
  });
});
