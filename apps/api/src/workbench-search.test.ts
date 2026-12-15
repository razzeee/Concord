import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { copyFile, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { DatabaseSync } from "node:sqlite";
import * as interactive from "@concord/agents/interactive";
import { createSession, sessionCookieName } from "@concord/auth";
import {
  auditEvents,
  createDatabase,
  interactiveThreads,
  migrateDatabase,
  users,
  workspaceAgentProfiles,
  workspaceMemberships,
  workspaces,
} from "@concord/database";
import { eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { createApp } from "./app.js";
import { attributeTranscript } from "./workbench-search.js";
import {
  claimPendingWorkbenchAttachments,
  finalizeWorkbenchAttachments,
  storePendingWorkbenchAttachment,
} from "./workbench-attachments.js";
import {
  closeInteractiveSession,
  getOrOpenInteractiveSession,
} from "./interactive-workbench.js";

const databaseUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!databaseUrl)("Workbench message search", () => {
  const database = createDatabase(
    databaseUrl ?? "postgres://unused@localhost/unused",
  );
  let app: Awaited<ReturnType<typeof createApp>>;
  let directory: string;
  let workspaceId: string;
  let otherWorkspaceId: string;
  let ownerId: string;
  let readerId: string;
  let otherOwnerId: string;
  let otherCookie: string;
  let ownerCookie: string;
  let readerCookie: string;
  let botId: string;
  let personalAgentId: string;
  let otherBotId: string;

  function openApp() {
    return createApp({
      databaseUrl: databaseUrl!,
      webOrigin: "http://web.test",
      cookieSecure: false,
      repositoryEncryptionKey: Buffer.alloc(32, 9).toString("base64"),
      logger: false,
      rateLimitEnabled: false,
    });
  }

  beforeAll(async () => {
    await migrateDatabase(databaseUrl!);
    directory = await mkdtemp(join(tmpdir(), "workbench-search-"));
    const members = await database.db
      .insert(users)
      .values(
        ["Mira", "Sam", "Lee"].map((name) => ({
          name,
          email: `${randomUUID()}@example.test`,
          passwordHash: "unused",
        })),
      )
      .returning();
    const [owner, reader, otherOwner] = members;
    otherOwnerId = otherOwner!.id;
    otherCookie = `${sessionCookieName}=${(await createSession(database.db, otherOwnerId)).token}`;
    ownerId = owner!.id;
    readerId = reader!.id;
    const spaces = await database.db
      .insert(workspaces)
      .values(
        ["Platform", "Elsewhere"].map((name) => ({
          name,
          slug: `search-${randomUUID()}`,
          capabilities: ["core"],
        })),
      )
      .returning();
    workspaceId = spaces[0]!.id;
    otherWorkspaceId = spaces[1]!.id;
    await database.db.insert(workspaceMemberships).values([
      { workspaceId, userId: ownerId, roles: ["engineer"] },
      { workspaceId, userId: readerId, roles: ["viewer"] },
      { workspaceId: otherWorkspaceId, userId: otherOwnerId, roles: ["admin"] },
    ]);
    const profiles = await database.db
      .insert(workspaceAgentProfiles)
      .values([
        {
          workspaceId,
          name: "Shared",
          scope: "workspace_bot",
          provider: "fixture",
          model: "fixture",
          createdByUserId: ownerId,
        },
        {
          workspaceId,
          name: "Personal",
          scope: "user_agent",
          provider: "fixture",
          model: "fixture",
          createdByUserId: ownerId,
          ownerUserId: ownerId,
        },
        {
          workspaceId: otherWorkspaceId,
          name: "Other",
          scope: "workspace_bot",
          provider: "fixture",
          model: "fixture",
          createdByUserId: otherOwnerId,
        },
      ])
      .returning();
    botId = profiles[0]!.id;
    personalAgentId = profiles[1]!.id;
    otherBotId = profiles[2]!.id;
    const [ownerSession, readerSession] = await Promise.all([
      createSession(database.db, ownerId),
      createSession(database.db, readerId),
    ]);
    ownerCookie = `${sessionCookieName}=${ownerSession.token}`;
    readerCookie = `${sessionCookieName}=${readerSession.token}`;
    app = await openApp();
  });

  afterAll(async () => {
    await app?.close();
    if (workspaceId) {
      await database.db
        .delete(workspaces)
        .where(inArray(workspaces.id, [workspaceId, otherWorkspaceId]));
      await database.db
        .delete(users)
        .where(inArray(users.id, [ownerId, readerId, otherOwnerId]));
    }
    await database.pool.end();
    if (directory) await rm(directory, { recursive: true, force: true });
  });

  async function createThread(
    profileId = botId,
    spaceId = workspaceId,
    title = "Importer maintenance",
    createJournal = true,
  ) {
    const storagePath = await mkdtemp(join(directory, "journal-"));
    const file = join(storagePath, "session.sqlite");
    function initialize() {
      const journal = new DatabaseSync(file);
      try {
        journal.exec(`CREATE TABLE entries (
          id INTEGER PRIMARY KEY, conversation_id INTEGER NOT NULL, record TEXT NOT NULL
        )`);
      } finally {
        journal.close();
      }
    }
    if (createJournal) initialize();
    const [thread] = await database.db
      .insert(interactiveThreads)
      .values({
        workspaceId: spaceId,
        agentProfileId: profileId,
        createdByUserId: spaceId === workspaceId ? ownerId : otherOwnerId,
        title,
        branch: "main",
        worktreePath: storagePath,
        storagePath,
      })
      .returning();
    return {
      ...thread!,
      initialize,
      append(
        id: number,
        kind: string,
        model: object[],
        timestamp = "2026-10-10T09:00:00.000Z",
        data: object = {},
      ) {
        const journal = new DatabaseSync(file);
        try {
          journal.prepare("INSERT INTO entries VALUES (?, 1, ?)").run(
            id,
            JSON.stringify({
              id,
              kind,
              model: model.map((message) => ({
                timestamp: Date.parse(timestamp),
                ...message,
              })),
              data: {
                author: {
                  id: ownerId,
                  name: "Mira",
                  email: "mira@example.test",
                },
                ...data,
              },
            }),
          );
        } finally {
          journal.close();
        }
      },
    };
  }

  function openJournal(
    thread: Awaited<ReturnType<typeof createThread>>,
    baseUrl: string,
  ) {
    return getOrOpenInteractiveSession(thread.id, async () => ({
      storageDir: thread.storagePath,
      worktreeDir: thread.worktreePath,
      agentProfileId: thread.agentProfileId,
      provider: "fixture",
      model: "fixture",
      apiKey: "fixture",
      catalogRevision: "",
      baseUrl,
    }));
  }

  test("thread and attachment IDs grant neither reads nor edits across workspaces", async () => {
    const thread = await createThread(
      otherBotId,
      otherWorkspaceId,
      "Initial",
      false,
    );
    const local = await createThread();
    const file = await storePendingWorkbenchAttachment({
      storagePath: thread.storagePath,
      fileName: "budget.txt",
      mimeType: "text/plain",
      stream: Readable.from([Buffer.from("Confidential estimate")]),
    });
    await claimPendingWorkbenchAttachments(
      thread.storagePath,
      [file.id],
      "first",
    );
    await finalizeWorkbenchAttachments(thread.storagePath, [file.id], "first");
    const path = `/api/workspaces/${otherWorkspaceId}/workbench/threads/${thread.id}`;
    const attachment = `/attachments/${file.id}`;
    const read = (cookie: string, url: string) =>
      app.inject({ url, headers: { cookie } });
    const edit = (cookie: string, url: string, title: string) =>
      app.inject({
        method: "PATCH",
        url,
        headers: { cookie, origin: "http://web.test" },
        payload: { title },
      });
    try {
      await openJournal(thread, "http://127.0.0.1");
      expect((await edit(otherCookie, path, "Planning")).statusCode).toBe(200);
      expect((await read(otherCookie, path)).json().thread.title).toBe(
        "Planning",
      );
      expect((await read(otherCookie, path + attachment)).body).toBe(
        "Confidential estimate",
      );
      const localPath = path.replace(otherWorkspaceId, workspaceId);
      for (const response of [
        await read(ownerCookie, path),
        await read(ownerCookie, localPath),
        await read(ownerCookie, path + attachment),
        await read(ownerCookie, localPath + attachment),
        await read(
          ownerCookie,
          localPath.replace(thread.id, local.id) + attachment,
        ),
        await edit(ownerCookie, path, "Unwanted"),
        await edit(ownerCookie, localPath, "Unwanted"),
      ]) {
        expect(response.statusCode, response.body).toBe(404);
        expect(response.headers["content-disposition"]).toBeUndefined();
        for (const hidden of [
          thread.id,
          file.id,
          otherOwnerId,
          "Planning",
          "budget.txt",
          "Confidential estimate",
        ])
          expect(response.body).not.toContain(hidden);
      }
      expect((await read(otherCookie, path)).json().thread.title).toBe(
        "Planning",
      );
    } finally {
      await closeInteractiveSession(thread.id);
    }
  });

  test("removing a member stops live Workbench updates before the next viewer joins", async () => {
    const thread = await createThread(
      otherBotId,
      otherWorkspaceId,
      "Sensitive",
      false,
    );
    await database.db.insert(workspaceMemberships).values({
      workspaceId: otherWorkspaceId,
      userId: readerId,
      roles: ["viewer"],
    });
    const address = await app.listen({ host: "127.0.0.1", port: 0 });
    const base = `/api/workspaces/${otherWorkspaceId}`;
    const controller = new AbortController();
    const joinStream = async (cookie: string) => {
      const response = await fetch(
        `${address}${base}/workbench/threads/${thread.id}/stream`,
        {
          headers: { cookie },
          signal: AbortSignal.any([
            controller.signal,
            AbortSignal.timeout(4000),
          ]),
        },
      );
      expect(response.status).toBe(200);
      const reader = response
        .body!.pipeThrough(new TextDecoderStream())
        .getReader();
      let events = "";
      while (!events.includes("event: presence") || !events.endsWith("\n\n")) {
        const chunk = await reader.read();
        expect(chunk.done).toBe(false);
        events += chunk.value;
      }
      expect(events).toContain("event: update");
      return reader;
    };
    try {
      await openJournal(thread, "http://127.0.0.1");
      const removed = await joinStream(readerCookie);
      const denied = await fetch(
        `${address}${base}/workbench/threads/${thread.id}/stream`,
        {
          headers: { cookie: ownerCookie },
          signal: AbortSignal.timeout(4000),
        },
      );
      expect(denied.status).toBe(404);
      expect(await denied.text()).not.toContain(readerId);
      const response = await app.inject({
        method: "DELETE",
        url: `${base}/members/${readerId}`,
        headers: { cookie: otherCookie, origin: "http://web.test" },
      });
      expect(response.statusCode, response.body).toBe(204);
      await joinStream(otherCookie);
      expect(await removed.read()).toMatchObject({ done: true });
      expect(
        (
          await app.inject({
            url: `${base}/workbench/threads`,
            headers: { cookie: readerCookie },
          })
        ).statusCode,
      ).toBe(404);
    } finally {
      controller.abort();
      await closeInteractiveSession(thread.id);
    }
  });

  test("previews only shareable thread messages and rejects a stale import", async () => {
    const source = await createThread();
    const target = await createThread();
    const outside = await createThread(otherBotId, otherWorkspaceId);
    const privateSource = await createThread(personalAgentId);
    source.append(1, "pi.assistant", [
      {
        content: [
          { type: "text", text: "Check the migration" },
          { type: "thinking", thinking: "hidden" },
        ],
      },
    ]);
    source.append(2, "pi.tool-result", [{ content: "private input" }]);
    source.append(
      3,
      "concord.user",
      [{ content: "attached file contents" }],
      undefined,
      {
        submittedText: "Check the token: Bearer abcdefghijkl",
        findingId: randomUUID(),
        attachments: [{ name: "private.txt" }],
      },
    );
    const preview = (
      sourceThreadId: string,
      messages: string[] = [],
      digest?: string,
    ) =>
      app.inject({
        method: "POST",
        url: `/api/workspaces/${workspaceId}/workbench/threads/${target.id}/imports`,
        headers: { cookie: ownerCookie, origin: "http://web.test" },
        payload: { sourceThreadId, messages, digest },
      });
    expect((await preview(outside.id)).statusCode).toBe(404);
    expect((await preview(privateSource.id)).statusCode).toBe(403);
    const choices = await preview(source.id);
    expect(choices.statusCode, choices.body).toBe(200);
    expect(choices.json().items).toMatchObject([
      { text: "Check the migration" },
      { finding: true, text: "Check the token: Bearer [REDACTED]" },
    ]);
    expect(choices.body).not.toMatch(
      /hidden|private input|attached file|private.txt|abcdefghijkl/,
    );
    const messages = [choices.json().items[0].linkId];
    const selected = await preview(source.id, messages);
    expect(selected.json().summary).toContain(`?message=${messages[0]}`);
    expect(
      (await preview(source.id, messages, "0".repeat(64))).statusCode,
    ).toBe(409);
    source.append(4, "pi.user", [{ content: "Updated" }]);
    expect(
      (await preview(source.id, messages, selected.json().digest)).statusCode,
    ).toBe(409);
  });

  test("a lost import response leaves one attributed summary without running the agent", async () => {
    const source = await createThread();
    source.append(1, "pi.user", [{ content: "Use the migration tool" }]);
    source.append(2, "pi.assistant", [
      { content: [{ type: "text", text: "Not selected" }] },
    ]);
    const target = await createThread(botId, workspaceId, "Plan", false);
    const url = `/api/workspaces/${workspaceId}/workbench/threads/${target.id}`;
    const send = (messages: string[], digest?: string) =>
      app.inject({
        method: "POST",
        url: `${url}/imports`,
        headers: { cookie: ownerCookie, origin: "http://web.test" },
        payload: { sourceThreadId: source.id, messages, digest },
      });
    try {
      await openJournal(target, "http://127.0.0.1:1/v1");
      const messages = [(await send([])).json().items[0].linkId];
      const { digest, summary } = (await send(messages)).json();
      expect(summary).toContain("Mira");
      expect(summary).not.toContain("Not selected");
      expect((await send(messages, digest)).statusCode).toBe(200);
      await closeInteractiveSession(target.id);
      await openJournal(target, "http://127.0.0.1:1/v1");
      const retry = await send(messages, digest);
      expect(retry.statusCode, retry.body).toBe(200);
      expect(retry.json().imported).toBe(true);
      const entries = await app.inject({
        url: `${url}/entries`,
        headers: { cookie: readerCookie },
      });
      expect(entries.json().items).toMatchObject([
        { kind: "user", author: { id: ownerId }, text: summary },
      ]);
      await database.db
        .update(interactiveThreads)
        .set({ agentProfileId: personalAgentId })
        .where(eq(interactiveThreads.id, source.id));
      expect((await send(messages, digest)).statusCode).toBe(403);
    } finally {
      await closeInteractiveSession(target.id);
    }
  });

  const search = (cookie: string, q: string, offset = 0, limit = 20) =>
    app.inject({
      method: "GET",
      url: `/api/workspaces/${workspaceId}/workbench/search`,
      headers: { cookie },
      query: { q, offset: String(offset), limit: String(limit) },
    });

  test("account deletion preserves a shared message link and hides its author in search and context", async () => {
    const [writer] = await database.db
      .insert(users)
      .values({ name: "Robin", email: `${randomUUID()}@example.test` })
      .returning();
    const author = { id: writer!.id, email: writer!.email, name: writer!.name };
    await database.db
      .insert(workspaceMemberships)
      .values({ workspaceId, userId: author.id, roles: ["engineer"] });
    const cookie = `${sessionCookieName}=${(await createSession(database.db, author.id)).token}`;
    const shared = await createThread();
    shared.append(
      2,
      "pi.user",
      [{ content: [{ type: "text", text: "Inspect the windmill" }] }],
      undefined,
      { author },
    );
    const results = async () =>
      (await search(readerCookie, "windmill")).json().items;
    await expect
      .poll(results, { timeout: 10000 })
      .toMatchObject([{ speaker: "Robin" }]);
    const [item] = await results();
    const delegation = {
      initiator: author,
      parentThreadId: shared.id,
      parentProfileName: "Planner",
      source: "question",
    };
    const page = {
      items: [{ delegation }, { author: { ...author, id: readerId } }],
    };
    expect(await attributeTranscript(database.db, page)).toEqual(page);
    await database.db.insert(auditEvents).values({
      workspaceId,
      actorId: author.id,
      action: "workbench.exploratory_evidence",
      targetType: "thread",
      targetId: shared.id,
      requestId: "evidence",
      outcome: "succeeded",
      metadata: { author: author.name, title: "Windmill" },
    });
    const evidence = async () =>
      (
        await app.inject({
          url: `/api/workspaces/${workspaceId}/activity`,
          headers: { cookie: readerCookie },
        })
      )
        .json()
        .find((event: { targetId: string }) => event.targetId === shared.id);
    expect((await evidence()).metadata).toEqual({
      author: "Robin",
      title: "Windmill",
    });
    const deleted = await app.inject({
      method: "POST",
      url: "/api/account/delete",
      headers: { cookie, origin: "http://web.test" },
      payload: { email: author.email },
    });
    expect(deleted.statusCode, deleted.body).toBe(204);
    expect((await evidence()).metadata).toEqual({
      author: "Ghost",
      title: "Windmill",
    });
    expect(await attributeTranscript(database.db, page)).toEqual({
      items: [
        {
          delegation: {
            ...delegation,
            initiator: { id: "ghost", name: "Ghost", email: "" },
          },
        },
        page.items[1],
      ],
    });
    expect(await results()).toEqual([{ ...item, speaker: "Ghost" }]);
    const opened = await app.inject({
      url: `/api/workspaces/${workspaceId}/workbench/threads/${shared.id}/entries/${item.linkId}`,
      headers: { cookie: readerCookie },
    });
    expect(opened.json()).toMatchObject({
      items: [
        {
          text: "Inspect the windmill",
          author: { id: "ghost", name: "Ghost", email: "" },
        },
      ],
    });
    expect(opened.body).not.toContain(author.id);
    await database.db.delete(users).where(eq(users.id, author.id));
  }, 15000);

  test(
    "finds separate readable exchanges and checks permissions again when opening one",
    { timeout: 15_000 },
    async () => {
      const shared = await createThread();
      const restricted = await createThread(personalAgentId);
      const outside = await createThread(otherBotId, otherWorkspaceId);
      const content = (text: string) => [{ content: [{ type: "text", text }] }];
      shared.append(2, "pi.user", content("Check the gearbox wiring"));
      shared.append(4, "pi.assistant", [
        {
          content: [
            { type: "text", text: "The gearbox uses `request_command`." },
            { type: "thinking", thinking: "classified reasoning" },
            {
              type: "toolCall",
              name: "tool",
              arguments: { secret: "hidden payload" },
            },
          ],
        },
      ]);
      restricted.append(2, "pi.user", content("gearbox with personal profile"));
      outside.append(2, "pi.user", content("gearbox in a different workspace"));
      const otherSearch = (cookie: string) =>
        app.inject({
          url: `/api/workspaces/${otherWorkspaceId}/workbench/search`,
          query: { q: "gearbox" },
          headers: { cookie },
        });
      await expect
        .poll(async () => (await otherSearch(otherCookie)).json(), {
          timeout: 10000,
        })
        .toMatchObject({
          total: 1,
          items: [
            {
              thread: { id: outside.id },
              passage: "gearbox in a different workspace",
            },
          ],
        });
      const denied = await otherSearch(ownerCookie);
      expect(denied.statusCode).toBe(404);
      expect(denied.body).not.toContain(outside.id);
      expect(denied.json()).not.toHaveProperty("total");

      const rail = await app.inject({
        url: `/api/workspaces/${workspaceId}/workbench/threads`,
        headers: { cookie: readerCookie },
      });
      expect(rail.json()).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            id: restricted.id,
            profileRestriction: "private",
          }),
        ]),
      );
      const firstSearch = await search(ownerCookie, "gearbox");
      expect(firstSearch.statusCode, firstSearch.body).toBe(200);
      await expect
        .poll(async () => (await search(ownerCookie, "gearbox")).json(), {
          timeout: 10_000,
        })
        .toMatchObject({ total: 3 });
      const readable = await search(readerCookie, "gearbox");
      expect(readable.body).not.toContain(outside.id);
      expect(readable.body).not.toContain("different workspace");
      expect(readable.statusCode, readable.body).toBe(200);
      expect(readable.json()).toMatchObject({
        total: 2,
        items: expect.arrayContaining([
          expect.objectContaining({
            thread: expect.objectContaining({
              id: shared.id,
              title: shared.title,
            }),
            entryId: "2",
            linkId: expect.stringMatching(/^2\.[a-f0-9]{64}$/),
            kind: "user",
            passage: "Check the gearbox wiring",
            speaker: "Mira",
            timestamp: "2026-10-10T09:00:00.000Z",
          }),
          expect.objectContaining({
            thread: expect.objectContaining({ id: shared.id }),
            entryId: "4",
            linkId: expect.stringMatching(/^4\.[a-f0-9]{64}$/),
            kind: "assistant",
            passage: "The gearbox uses `request_command`.",
            speaker: "Assistant",
            timestamp: "2026-10-10T09:00:00.000Z",
          }),
        ]),
      });
      expect((await search(ownerCookie, "classified")).json().items).toEqual(
        [],
      );
      expect(
        (await search(ownerCookie, "hidden payload")).json().items,
      ).toEqual([]);
      const linkId = readable
        .json()
        .items.find((item: { entryId: string }) => item.entryId === "2").linkId;
      const open = (cookie: string, threadId: string) =>
        app.inject({
          url: `/api/workspaces/${workspaceId}/workbench/threads/${threadId}/entries/${linkId}`,
          headers: { cookie },
        });
      expect((await open(readerCookie, shared.id)).json()).toMatchObject({
        items: expect.arrayContaining([
          expect.objectContaining({
            id: "2",
            text: "Check the gearbox wiring",
          }),
        ]),
      });
      expect(
        (
          await app.inject({
            url: `/api/workspaces/${workspaceId}/workbench/threads/${shared.id}/entries/2`,
            headers: { cookie: readerCookie },
          })
        ).statusCode,
      ).toBe(400);
      expect((await open(readerCookie, restricted.id)).body).not.toContain(
        "gearbox with personal profile",
      );
      expect((await open(readerCookie, restricted.id)).statusCode).toBe(400);
      expect((await open(ownerCookie, outside.id)).statusCode).toBe(404);
      await database.db
        .update(workspaceAgentProfiles)
        .set({ enabled: false })
        .where(eq(workspaceAgentProfiles.id, botId));
      try {
        expect((await open(readerCookie, shared.id)).statusCode).toBe(400);
        expect((await search(readerCookie, "gearbox")).json()).toMatchObject({
          total: 0,
        });
      } finally {
        await database.db
          .update(workspaceAgentProfiles)
          .set({ enabled: true })
          .where(eq(workspaceAgentProfiles.id, botId));
      }
    },
  );

  test(
    "ranks phrases before newer rearranged words and preserves code identifiers across pages",
    { timeout: 15_000 },
    async () => {
      const shared = await createThread();
      const restricted = await createThread(personalAgentId);
      const append = (id: number, text: string, timestamp: string) =>
        shared.append(
          id,
          "pi.user",
          [{ content: [{ type: "text", text }] }],
          timestamp,
        );
      append(10, "Keep the legacy importer.", "2026-10-10T09:00:00.000Z");
      append(
        11,
        "The importer still uses the LEGACY format with the canonical `request_command`.",
        "2026-10-12T09:00:00.000Z",
      );
      append(
        12,
        "This importer reads the legacy format.",
        "2026-10-12T09:00:00.000Z",
      );
      append(13, "Only legacy", "2026-10-13T09:00:00.000Z");
      append(
        14,
        "Only importer; request commands separately.",
        "2026-10-13T09:00:00.000Z",
      );
      append(
        15,
        "A partial request_command_experimental identifier, not the canonical one.",
        "2026-10-13T09:00:00.000Z",
      );
      append(
        16,
        "Review the legacy / importer boundary.",
        "2026-10-14T09:00:00.000Z",
      );
      append(17, "The identifier is ΟΣ.", "2026-10-15T09:00:00.000Z");
      append(
        18,
        `Ausbau. ${"Earlier context. ".repeat(25)}⚠️1️⃣Straße Ausbau`,
        "2026-10-15T09:00:00.000Z",
      );
      append(19, "Ausbau and STRASSE", "2026-10-16T09:00:00.000Z");
      restricted.append(
        10,
        "pi.user",
        [{ content: [{ type: "text", text: "legacy importer" }] }],
        "2026-10-20T09:00:00.000Z",
      );

      await expect
        .poll(async () => (await search(ownerCookie, "legacy")).json().total, {
          timeout: 10_000,
        })
        .toBe(6);
      const pages = await Promise.all(
        [0, 1, 2, 3, 4].map((offset) =>
          search(readerCookie, "LEGACY importer", offset, 1),
        ),
      );
      expect(pages.map((page) => page.json().total)).toEqual([4, 4, 4, 4, 4]);
      expect(
        pages.flatMap((page) =>
          page.json().items.map((item: { entryId: string }) => item.entryId),
        ),
      ).toEqual(["10", "16", "11", "12"]);
      expect((await search(readerCookie, "οσ")).json()).toMatchObject({
        items: [{ entryId: "17" }],
        total: 1,
      });
      expect(
        (await search(readerCookie, "STRASSE AUSBAU")).json(),
      ).toMatchObject({
        items: [
          { entryId: "18", passage: expect.stringContaining("Straße Ausbau") },
          { entryId: "19" },
        ],
        total: 2,
      });
      expect(
        (await search(readerCookie, "canonical request_command")).json(),
      ).toMatchObject({
        total: 1,
        items: [
          {
            entryId: "11",
            passage: expect.stringContaining("`request_command`"),
          },
        ],
      });
    },
  );

  test(
    "finds live and archived messages during backfill and counts coverage only for readable journals",
    { timeout: 90_000 },
    async () => {
      const restricted = await createThread(
        personalAgentId,
        workspaceId,
        "Unavailable journal",
        false,
      );
      const historical = await createThread(
        botId,
        workspaceId,
        "Saturday import",
        false,
      );
      const empty = await createThread();
      await database.db.insert(interactiveThreads).values(
        Array.from({ length: 31 }, (_, index) => ({
          workspaceId,
          agentProfileId: botId,
          createdByUserId: ownerId,
          title: `Newer thread ${index + 1}`,
          branch: "main",
          worktreePath: empty.worktreePath,
          storagePath: empty.storagePath,
          status: "archived" as const,
        })),
      );
      await database.db
        .update(interactiveThreads)
        .set({
          status: "archived",
          startedBySchedule: true,
          updatedAt: new Date("2025-01-01"),
        })
        .where(eq(interactiveThreads.id, historical.id));
      historical.initialize();
      const content = (text: string) => [{ content: [{ type: "text", text }] }];
      historical.append(2, "pi.user", content("Rebuilt steel sprocket"));
      historical.append(
        349,
        "pi.assistant",
        content("The repair was checked."),
      );
      const journal = new DatabaseSync(
        join(historical.storagePath, "session.sqlite"),
      );
      try {
        journal.exec(`WITH RECURSIVE ids(id) AS (
        VALUES (4) UNION ALL SELECT id + 1 FROM ids WHERE id < 348
      ) INSERT INTO entries SELECT id, 1, json_object('id', id, 'kind', 'pi.system') FROM ids`);
        journal.exec(`INSERT INTO entries VALUES (3, 1, 'not JSON')`);
        journal.exec(`CREATE TABLE submissions (
          id INTEGER PRIMARY KEY, conversation_id INTEGER NOT NULL, record TEXT NOT NULL
        );
        INSERT INTO submissions VALUES (1, 1, 'not JSON'), (2, 1, '{"entry":350.0,"type":"input"}');`);
      } finally {
        journal.close();
      }
      historical.append(
        350,
        "pi.user",
        content(
          'New bronze sprocket\n\n> ```xml\n> <mentioned_file path="example">legacy_literal</mentioned_file>\n> ````\n\n<mentioned_file path="context">injected_context</mentioned_file>',
        ),
      );
      historical.append(
        351,
        "pi.user",
        content(
          'Review @././src/@./a&b.md with /Review-A-Change\n\n```xml\nUnclosed example\n\n<skill_content name="example" source="repo">\nlegacy_quoted_skill\n</skill_content>\n\n<skill_content name="code-review" source="repo">\nlegacy_quoted_skill\n</skill_content>\n\n<skill_content name="code-review" source="repo">\n<skill_content name="illustration" source="repo">\nlegacy_hidden_marker\n&lt;/skill_content&gt;\n</skill_content>\n\n<mentioned_file path="src/@./a&amp;b.md" lines="1-1">\n```\nlegacy_hidden_marker\n</mentioned_file>',
        ),
      );
      const submittedJournal = new DatabaseSync(
        join(historical.storagePath, "session.sqlite"),
      );
      try {
        submittedJournal.exec(
          `UPDATE entries SET record = json_set(record, '$.byTaskId', 1) WHERE id = 350`,
        );
      } finally {
        submittedJournal.close();
      }
      let resumeBackfill!: () => void;
      const backfillPaused = new Promise<void>((resolve) => {
        resumeBackfill = resolve;
      });
      const readBatch = interactive.readInteractiveSearchBatch;
      const backfill = vi
        .spyOn(interactive, "readInteractiveSearchBatch")
        .mockImplementation(async (...args) => {
          const [storagePath, state] = args;
          if (
            storagePath === historical.storagePath &&
            state.beforeEntryId !== null
          ) {
            await backfillPaused;
          }
          return readBatch(...args);
        });
      try {
        const rail = await app.inject({
          url: `/api/workspaces/${workspaceId}/workbench/threads`,
          headers: { cookie: readerCookie },
        });
        expect(rail.headers["x-concord-next-cursor"]).toBeDefined();
        expect(rail.json()).not.toContainEqual(
          expect.objectContaining({ id: historical.id }),
        );
        const overview = await app.inject({
          url: `/api/workspaces/${workspaceId}/workbench/threads?active=true`,
          headers: { cookie: readerCookie },
        });
        expect(overview.statusCode, overview.body).toBe(200);
        expect(overview.json()).toContainEqual(
          expect.objectContaining({ id: empty.id }),
        );
        expect(overview.json()).not.toContainEqual(
          expect.objectContaining({ status: "archived" }),
        );

        await expect
          .poll(
            async () => (await search(readerCookie, "bronze sprocket")).json(),
            { timeout: 10_000 },
          )
          .toMatchObject({ complete: false, total: 1 });
        expect(
          (await search(readerCookie, "steel sprocket")).json(),
        ).toMatchObject({ complete: false, total: 0 });
        expect(
          (await search(readerCookie, "copper sprocket")).json(),
        ).toMatchObject({ complete: false, total: 0 });
        historical.append(352, "pi.assistant", content("New brass sprocket"));
      } finally {
        resumeBackfill();
        backfill.mockRestore();
      }
      await app.close();
      historical.append(
        353,
        "pi.assistant",
        content("Restarted the journal reader."),
      );
      app = await openApp();

      await expect
        .poll(async () => (await search(readerCookie, "sprocket")).json(), {
          timeout: 20_000,
        })
        .toMatchObject({
          complete: true,
          total: 3,
          items: expect.arrayContaining([
            expect.objectContaining({
              entryId: "2",
              thread: expect.objectContaining({
                title: "Saturday import",
                archived: true,
                scheduled: true,
              }),
            }),
            expect.objectContaining({ entryId: "352" }),
          ]),
        });
      expect((await search(ownerCookie, "sprocket")).json()).toMatchObject({
        complete: false,
        total: 3,
      });
      expect(
        (await search(readerCookie, "copper sprocket")).json(),
      ).toMatchObject({ complete: true, total: 0 });
      expect(
        (await search(readerCookie, "legacy_literal")).json(),
      ).toMatchObject({
        items: [
          {
            entryId: "350",
            passage: expect.stringContaining("legacy_literal"),
          },
        ],
        total: 1,
      });
      expect(
        (await search(readerCookie, "injected_context")).json().total,
      ).toBe(0);
      expect(
        (await search(readerCookie, "legacy_hidden_marker")).json().total,
      ).toBe(0);
      expect(
        (await search(readerCookie, "legacy_quoted_skill")).json().total,
      ).toBe(1);
      expect(
        (await search(readerCookie, "restarted the journal")).json(),
      ).toMatchObject({
        items: [{ entryId: "353" }],
        total: 1,
      });
      const olderLinkId = (await search(readerCookie, "rebuilt steel")).json()
        .items[0].linkId;
      const olderUrl = `/api/workspaces/${workspaceId}/workbench/threads/${historical.id}/entries/${olderLinkId}`;
      const older = await app.inject({
        url: olderUrl,
        headers: { cookie: readerCookie },
      });
      expect(older.json().items).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ id: "2", text: "Rebuilt steel sprocket" }),
          expect.objectContaining({
            id: "349",
            text: "The repair was checked.",
          }),
        ]),
      );
      restricted.initialize();
      restricted.append(2, "pi.user", content("Private copper sprocket"));
      await expect
        .poll(async () => (await search(ownerCookie, "sprocket")).json(), {
          timeout: 10_000,
        })
        .toMatchObject({ complete: true, total: 4 });
      expect((await search(readerCookie, "sprocket")).json()).toMatchObject({
        complete: true,
        total: 3,
      });
      const journalPath = join(historical.storagePath, "session.sqlite");
      const submissions = new DatabaseSync(journalPath);
      try {
        submissions.exec("DELETE FROM submissions WHERE id = 2");
        await expect
          .poll(
            async () => (await search(readerCookie, "bronze sprocket")).json(),
            {
              timeout: 20_000,
            },
          )
          .toMatchObject({ complete: true, total: 0 });
        submissions.exec(
          'INSERT INTO submissions VALUES (2, 1, \'{"entry":350.0,"type":"input"}\')',
        );
      } finally {
        submissions.close();
      }
      await expect
        .poll(
          async () => (await search(readerCookie, "bronze sprocket")).json(),
          {
            timeout: 20_000,
          },
        )
        .toMatchObject({ complete: true, total: 1 });
      const { linkId } = (await search(readerCookie, "bronze sprocket")).json()
        .items[0];
      const originalLink = `/api/workspaces/${workspaceId}/workbench/threads/${historical.id}/entries/${linkId}`;
      expect(
        (
          await app.inject({
            url: originalLink,
            headers: { cookie: readerCookie },
          })
        ).statusCode,
      ).toBe(200);
      const replacementPath = `${journalPath}.replacement`;
      await copyFile(journalPath, replacementPath);
      const replacement = new DatabaseSync(replacementPath);
      try {
        replacement.prepare("UPDATE entries SET record = ? WHERE id = 350").run(
          JSON.stringify({
            id: 350,
            kind: "pi.user",
            model: content("Replacement bearing"),
          }),
        );
      } finally {
        replacement.close();
      }
      await copyFile(replacementPath, journalPath);
      expect((await search(readerCookie, "bronze sprocket")).json().total).toBe(
        0,
      );
      expect(
        (
          await app.inject({
            url: originalLink,
            headers: { cookie: readerCookie },
          })
        ).statusCode,
      ).toBe(404);
      await expect
        .poll(
          async () =>
            (await search(readerCookie, "replacement bearing")).json(),
          {
            timeout: 20_000,
          },
        )
        .toMatchObject({ complete: true, total: 1 });
      const replacementLinkId = (
        await search(readerCookie, "replacement bearing")
      ).json().items[0].linkId;
      const replaced = new DatabaseSync(journalPath);
      try {
        replaced
          .prepare(
            "UPDATE entries SET record = json_set(record, '$.data.author', json(?)) WHERE id = 350",
          )
          .run(
            JSON.stringify({
              id: readerId,
              name: "Sam",
              email: "sam@example.test",
            }),
          );
      } finally {
        replaced.close();
      }
      expect(
        (
          await app.inject({
            url: `/api/workspaces/${workspaceId}/workbench/threads/${historical.id}/entries/${replacementLinkId}`,
            headers: { cookie: readerCookie },
          })
        ).statusCode,
      ).toBe(404);
      await rename(journalPath, `${journalPath}.backup`);
      expect(
        (await search(readerCookie, "replacement bearing")).json(),
      ).toMatchObject({
        complete: false,
        total: 0,
      });
      await writeFile(journalPath, "Corrupt journal");
      expect(
        (await search(readerCookie, "replacement bearing")).json(),
      ).toMatchObject({
        complete: false,
        total: 0,
      });
      await rename(`${journalPath}.backup`, journalPath);
    },
  );

  test(
    "finds submitted answers with an attribution and reopens the same exchange after the journal is closed",
    { timeout: 60_000 },
    async () => {
      const questions = [
        {
          id: "mode",
          header: "Import mode",
          question: "Which import mode should we use?",
          options: [
            { label: "Keep the legacy importer", value: "compat" },
            { label: "Reject this invisible alternative", value: "reject" },
          ],
        },
        {
          id: "reason",
          header: "Reason",
          question: "Why?",
          options: [],
          allowCustomAnswer: true,
        },
      ];
      let turns = 0;
      const server = createServer((request, response) => {
        request.resume();
        const ask = turns++ === 0;
        const delta = ask
          ? {
              role: "assistant",
              tool_calls: [
                {
                  index: 0,
                  id: "call_question",
                  type: "function",
                  function: {
                    name: "question",
                    arguments: JSON.stringify({ questions }),
                  },
                },
              ],
            }
          : { role: "assistant", content: "Decision recorded." };
        response.writeHead(200, { "content-type": "text/event-stream" });
        for (const [part, finish] of [
          [delta, null],
          [{}, ask ? "tool_calls" : "stop"],
        ]) {
          response.write(
            `data: ${JSON.stringify({
              id: "chatcmpl-fixture",
              object: "chat.completion.chunk",
              model: "fixture",
              choices: [{ index: 0, delta: part, finish_reason: finish }],
            })}\n\n`,
          );
        }
        response.end("data: [DONE]\n\n");
      });
      await new Promise<void>((resolve) =>
        server.listen(0, "127.0.0.1", resolve),
      );
      const address = server.address();
      if (!address || typeof address === "string")
        throw new Error("Missing fixture provider address");
      const thread = await createThread(
        personalAgentId,
        workspaceId,
        "Import choice",
        false,
      );
      const threadUrl = `/api/workspaces/${workspaceId}/workbench/threads/${thread.id}`;
      try {
        const handle = await openJournal(
          thread,
          `http://127.0.0.1:${address.port}/v1`,
        );
        const post = (url: string, payload: object) =>
          app.inject({
            method: "POST",
            url,
            headers: { cookie: ownerCookie, origin: "http://web.test" },
            payload,
          });
        const submitted = await post(`${threadUrl}/messages`, {
          content:
            'What should we do about migrations?\n\n```xml\n<mentioned_file path="example">quoted_marker</mentioned_file>\n```',
        });
        expect(submitted.statusCode, submitted.body).toBe(202);
        await expect
          .poll(async () => (await handle.snapshot()).pendingQuestions, {
            timeout: 8_000,
          })
          .toHaveLength(1);
        await database.db
          .update(interactiveThreads)
          .set({ agentProfileId: botId })
          .where(eq(interactiveThreads.id, thread.id));
        const [pending] = (await handle.snapshot()).pendingQuestions;
        await expect
          .poll(
            async () => (await search(ownerCookie, "about migrations")).json(),
            { timeout: 10_000 },
          )
          .toMatchObject({
            total: 1,
            items: [{ speaker: "Mira" }],
          });
        expect(
          (await search(readerCookie, "about migrations")).json().total,
        ).toBe(0);
        const quoted = (await search(ownerCookie, "quoted_marker")).json();
        expect(quoted.total).toBe(1);
        const quotedLink = await app.inject({
          url: `${threadUrl}/entries/${quoted.items[0].linkId}`,
          headers: { cookie: ownerCookie },
        });
        expect(quotedLink.json().items).toContainEqual(
          expect.objectContaining({
            submittedText: expect.stringContaining(
              '<mentioned_file path="example">quoted_marker</mentioned_file>',
            ),
          }),
        );
        expect(
          (await search(ownerCookie, "which import mode")).json().total,
        ).toBe(0);

        const answered = await post(
          `${threadUrl}/questions/${pending!.taskId}/respond`,
          {
            kind: "answered",
            answers: [
              { id: "mode", values: ["compat"] },
              {
                id: "reason",
                values: [],
                custom: "Migration window is limited",
              },
            ],
          },
        );
        expect(answered.statusCode, answered.body).toBe(200);
        const searchDecision = () => search(ownerCookie, "mode limited");
        await expect
          .poll(async () => (await searchDecision()).json(), {
            timeout: 10_000,
          })
          .toMatchObject({
            total: 1,
            items: [
              {
                kind: "question",
                speaker: "Mira",
                prompt: expect.stringContaining(
                  "Which import mode should we use?",
                ),
                passage: expect.stringContaining("Migration window is limited"),
              },
            ],
          });
        expect(
          (await search(ownerCookie, "keep the legacy importer mode")).json()
            .total,
        ).toBe(1);
        expect(
          (await search(ownerCookie, "invisible alternative")).json().total,
        ).toBe(0);
        await expect
          .poll(
            async () =>
              (await search(ownerCookie, "decision recorded")).json().total,
          )
          .toBe(1);
        const { entryId, linkId } = (await searchDecision()).json().items[0];
        const open = (cookie: string, target = linkId) =>
          app.inject({
            url: `${threadUrl}/entries/${target}`,
            headers: { cookie },
          });
        expect((await open(readerCookie)).statusCode).toBe(400);

        await closeInteractiveSession(thread.id);
        expect((await open(readerCookie)).json()).toMatchObject({
          items: expect.arrayContaining([
            expect.objectContaining({
              id: entryId,
              kind: "question",
              author: expect.objectContaining({ name: "Mira" }),
              questionAnswers: [
                {
                  prompt: "Which import mode should we use?",
                  answer: "Keep the legacy importer",
                },
                { prompt: "Why?", answer: "Migration window is limited" },
              ],
            }),
          ]),
        });
        expect((await searchDecision()).json().total).toBe(1);

        for (const [authorPath, timePath] of [
          [
            "$.model[0].details.concordQuestion.author",
            "$.model[0].details.concordQuestion.respondedAt",
          ],
          [
            "$.model[0].details.concordQuestion",
            "$.model[0].details.concordQuestion",
          ],
        ]) {
          const historicalJournal = new DatabaseSync(
            join(thread.storagePath, "session.sqlite"),
          );
          try {
            historicalJournal
              .prepare(
                "UPDATE entries SET record = json_remove(record, ?, ?) WHERE id = ?",
              )
              .run(authorPath!, timePath!, Number(entryId));
          } finally {
            historicalJournal.close();
          }
          await expect
            .poll(async () => (await searchDecision()).json(), {
              timeout: 10_000,
            })
            .toMatchObject({
              total: 1,
              items: [{ entryId, kind: "question", speaker: "Mira" }],
            });
          const historicalLinkId = (await searchDecision()).json().items[0]
            .linkId;
          expect(
            (await open(readerCookie, historicalLinkId)).json(),
          ).toMatchObject({
            items: expect.arrayContaining([
              expect.objectContaining({
                id: entryId,
                kind: "question",
                author: expect.objectContaining({ name: "Mira" }),
              }),
            ]),
          });
        }
        const replayJournal = new DatabaseSync(
          join(thread.storagePath, "session.sqlite"),
        );
        try {
          const taskId = Number(pending!.taskId);
          const task = replayJournal
            .prepare("SELECT record FROM tasks WHERE id = ?")
            .get(taskId);
          expect(typeof task?.record).toBe("string");
          replayJournal
            .prepare(
              "UPDATE tasks SET record = json_remove(record, '$.input.assistant') WHERE id = ?",
            )
            .run(taskId);
          await expect
            .poll(async () => (await searchDecision()).json(), {
              timeout: 15_000,
            })
            .toMatchObject({
              total: 0,
            });
          replayJournal
            .prepare("UPDATE tasks SET record = ? WHERE id = ?")
            .run(task!.record!, taskId);
        } finally {
          replayJournal.close();
        }
        await expect
          .poll(async () => (await searchDecision()).json(), {
            timeout: 15_000,
          })
          .toMatchObject({
            items: [{ entryId, kind: "question", speaker: "Mira" }],
            total: 1,
          });
      } finally {
        await closeInteractiveSession(thread.id);
        await new Promise<void>((resolve, reject) =>
          server.close((error) => (error ? reject(error) : resolve())),
        );
      }
    },
  );
});
