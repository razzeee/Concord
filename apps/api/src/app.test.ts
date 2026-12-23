import { crc32 } from "node:zlib";
import { execFileSync, fork } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import sharp from "sharp";
import { differs, oracleProperty, pass } from "@tanstack/oracles";
import fc from "fast-check";
import type {
  RepositoryBatchPublisher,
  RepositorySnapshotReader,
} from "@werkli/git";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  onTestFinished,
  test,
  vi,
} from "vitest";
import {
  createHash,
  createHmac,
  generateKeyPairSync,
  sign,
  verify,
} from "node:crypto";
import {
  deliverWorkspaceAcceptance,
  deliverStory,
  deliverStoryReply,
  deliverReplyRemoval,
  deliverStoryRemoval,
} from "@werkli/auth/federation";
import { decideWorkspaceAction } from "@werkli/policy";
import { closeInteractiveSession } from "./interactive-workbench.js";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { and, asc, eq, inArray, sql, type SQL } from "drizzle-orm";
import {
  activateRepositoryAccess,
  bootstrapAdministrator,
  hashPassword,
  withRepositoryVerification,
} from "@werkli/auth";
import {
  DEFAULT_THEME_CONFIG,
  commandLimits,
  commandRequestSchema,
  type ContextDraft,
  type ContextDraftPreview,
  type DraftArtifactInput,
} from "@werkli/contracts";
import { recordCommandRequest } from "@werkli/commands";
import { prepareCommandExecution } from "@werkli/commands/execution";
import { recordCommandSourceDelivery } from "@werkli/commands/source-preparation";
import { commandBodyDigest } from "@werkli/commands/protocol";
import { createWorkspaceContextLookup } from "./workbench-context.js";
import {
  commandJobSchema,
  gapCollectionSchema,
  type GapScanSelection,
} from "@werkli/contracts";
import {
  auditEvents,
  sameReviewedHandles,
  backfillWorkspaceOwners,
  analysisSessionAttempts,
  analysisSessionEvents,
  analysisSessionFindings,
  analysisSessionSources,
  analysisSessions,
  applicationIndexRuns,
  createDatabase,
  contextDrafts,
  contextIndexRuns,
  contextReviews,
  federationConsents,
  federationHandles,
  gapScans,
  gitForgeConnections,
  gitForgeWebhookDeliveries,
  jobOutbox,
  indexedContextArtifacts,
  indexedContextLinks,
  indexedContextRelationships,
  indexedApplicationFiles,
  indexedApplicationSymbols,
  interactiveThreads,
  workbenchForgeRequests,
  migrateDatabase,
  penpotConnections,
  penpotSources,
  penpotSnapshots,
  repositoryConnections,
  legacyRepositorySources,
  repositoryAccessSources,
  repositoryRevisions,
  sessionEvents,
  sessions,
  users,
  workspaceMemberships,
  workspaceOwners,
  workspaceAgentProfiles,
  workspaceProvisioning,
  workspaces,
} from "@werkli/database";
import {
  decryptRepositoryCredential,
  encryptRepositoryCredential,
  ForgejoError,
  type ForgejoProvider,
  type ForgejoRepository,
} from "@werkli/git";
import { createApp } from "./app.js";
import { sameHandles } from "./delivery-review.js";
import { updateStoryMarkdown } from "@werkli/context";

const databaseUrl = process.env.TEST_DATABASE_URL;
const integration = databaseUrl ? describe : describe.skip;

function gapScanWorker(timeout: number) {
  const child = fork(new URL("../test/gap-scan-worker.mjs", import.meta.url), {
    cwd: new URL("../", import.meta.url),
    execArgv: ["--import", "tsx"],
  });
  const stopped = new AbortController();
  const exit = once(child, "exit");
  child.once("exit", () => stopped.abort());
  onTestFinished(async () => {
    if (child.connected) child.disconnect();
    expect(await exit).toEqual([0, null]);
  });
  return async (id: string, repositories?: ForgejoRepository[]) => {
    const signal = AbortSignal.any([
      stopped.signal,
      AbortSignal.timeout(timeout),
    ]);
    const reply = once(child, "message", { signal });
    child.send({ id, repositories });
    try {
      const [completed] = await reply;
      expect(completed).toBe(id);
    } finally {
      if (signal.aborted) child.kill();
    }
  };
}

integration("walking-skeleton API", () => {
  const origin = "http://localhost:4180";
  const password = "acceptance-password";
  const database = createDatabase(
    databaseUrl ?? "postgres://unused:unused@127.0.0.1:1/unused",
  );
  const pinnedRevision = "a".repeat(40);
  const fakeExecutionProvenance = {
    agent: "werkli-analysis-agent",
    adapter: "deterministic-fake",
    model: "deterministic-v1",
    provider: "werkli",
  };
  let repositoryFiles: { path: string; content: string }[] = [];
  let attachmentReader: RepositorySnapshotReader | undefined;
  let head = pinnedRevision;
  let publishStory: RepositoryBatchPublisher;
  let duringDraftPreview: (() => Promise<void>) | undefined;
  let forgejoAccount = { id: 42, username: "acceptance" };
  let forgejoRepositories: ForgejoRepository[] = [];
  let personalRepositories: ForgejoRepository[] | undefined;
  let personalUnavailable = false;
  let forgejoFailure: Error | undefined;
  let forgejoWebhookFailure: Error | undefined;
  let duringForgejoWebhook: (() => Promise<void>) | undefined;
  let forgejoWebhookCalls: {
    fullName: string;
    callbackUrl: string;
    secret: string;
  }[] = [];
  let app: Awaited<ReturnType<typeof createApp>>;

  beforeAll(async () => {
    await migrateDatabase(databaseUrl!);
    app = await startApi();
  });
  function startApi() {
    return createApp({
      databaseUrl: databaseUrl!,
      runnerVerificationToken: "verification-test-token-123456789012345",
      webOrigin: origin,
      publicApiUrl: "https://api.example.test/base/",
      rateLimitEnabled: false,
      cookieSecure: false,
      repositoryEncryptionKey: Buffer.alloc(32, 7).toString("base64"),
      skillResolver: async () => ({
        revision: head,
        sourceTimestamp: new Date().toISOString(),
      }),
      skillPublisher: (input) => publishStory(input),
      repositorySnapshotReader: async (input) =>
        input.attachmentPaths && attachmentReader
          ? attachmentReader(input)
          : {
              revision: input.revision,
              files: repositoryFiles,
            },
      repositoryDraftPreviewer: async () => {
        await duringDraftPreview?.();
        return { diff: "exact preview" };
      },
      gitForgeProviderFactory: (
        _provider,
        _baseUrl,
        _token,
      ): ForgejoProvider => ({
        testConnection: async () => {
          if (forgejoFailure) throw forgejoFailure;
          if (personalUnavailable && _token.startsWith("personal-"))
            throw new Error("Personal account unavailable");
          return _token.startsWith("personal-")
            ? { id: Number(_token.slice(9)), username: "reader" }
            : forgejoAccount;
        },
        listRepositories: async () => {
          if (forgejoFailure) throw forgejoFailure;
          if (_token.startsWith("personal-") && personalRepositories)
            return personalRepositories;
          return forgejoRepositories;
        },
        ensureWorkspaceRepository: async () => {
          throw new Error("not used by API tests");
        },
        ensureRepositoryWebhook: async (input) => {
          if (forgejoWebhookFailure) throw forgejoWebhookFailure;
          forgejoWebhookCalls.push(input);
          await duringForgejoWebhook?.();
          return { id: 77 };
        },
        ensurePullRequest: async () => {
          throw new Error("not used by API tests");
        },
      }),
      logger: false,
    });
  }

  beforeEach(async () => {
    head = pinnedRevision;
    publishStory = async () => {
      throw new Error("Unexpected publication");
    };
    repositoryFiles = [];
    attachmentReader = undefined;
    duringDraftPreview = undefined;
    forgejoAccount = { id: 42, username: "acceptance" };
    forgejoRepositories = [];
    personalRepositories = undefined;
    personalUnavailable = false;
    forgejoFailure = undefined;
    forgejoWebhookFailure = undefined;
    duringForgejoWebhook = undefined;
    forgejoWebhookCalls = [];
    await database.db.execute(
      sql`truncate table analysis_session_findings, analysis_session_events, analysis_session_attempts, analysis_session_sources, analysis_sessions, indexed_application_symbols, indexed_application_files, application_index_runs, indexed_context_relationships, indexed_context_links, indexed_context_artifacts, context_index_runs, context_reviews, context_drafts, repository_revisions, repository_connections, git_forge_webhook_deliveries, workspace_provisioning, git_forge_connections, login_attempts, job_outbox, session_events, audit_events, workspace_memberships, workspaces, sessions, users restart identity cascade`,
    );
  });

  afterAll(async () => {
    await app?.close();
    await database.pool.end();
  });

  async function signIn(email = "admin@example.com") {
    await database.db.execute(sql`
      insert into users (email, name, password_hash, is_administrator)
      values (${email.toLowerCase()}, 'Administrator', ${await hashPassword(password)}, true)
      on conflict (lower(email)) do update set is_administrator = true`);
    const response = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      headers: { origin },
      payload: { email, password },
    });
    expect(response.statusCode).toBe(200);
    const setCookie = response.headers["set-cookie"];
    return (Array.isArray(setCookie) ? setCookie[0] : setCookie)!.split(
      ";",
      1,
    )[0]!;
  }

  test("keeps diff preferences and seen files private to the account and comparison", async () => {
    const headers = { origin, cookie: await signIn() };
    const other = { origin, cookie: await signIn("other@example.com") };
    const preferences = "/api/account/diff-preferences";
    const comparison = `/api/account/diff-seen/${"a".repeat(64)}`;
    const nextComparison = `/api/account/diff-seen/${"b".repeat(64)}`;
    const path = "src/index.ts";

    expect((await app.inject({ url: comparison })).statusCode).toBe(401);
    const patches = await Promise.all([
      app.inject({
        method: "PATCH",
        url: preferences,
        headers,
        payload: { layout: "split" },
      }),
      app.inject({
        method: "PATCH",
        url: preferences,
        headers,
        payload: { compact: true },
      }),
    ]);
    expect(patches.map((result) => result.statusCode)).toEqual([200, 200]);
    expect(
      (await app.inject({ url: preferences, headers })).json(),
    ).toMatchObject({
      layout: "split",
      compact: true,
    });
    expect(
      (await app.inject({ url: preferences, headers: other })).json(),
    ).toMatchObject({
      layout: "unified",
      compact: false,
    });

    const setSeen = (seen: boolean) =>
      app.inject({
        method: "PUT",
        url: comparison,
        headers,
        payload: { path, seen },
      });
    expect((await setSeen(true)).statusCode).toBe(200);
    expect((await setSeen(true)).statusCode).toBe(200);
    expect((await app.inject({ url: comparison, headers })).json()).toEqual([
      path,
    ]);
    expect((await app.inject({ url: nextComparison, headers })).json()).toEqual(
      [],
    );
    expect(
      (await app.inject({ url: comparison, headers: other })).json(),
    ).toEqual([]);
    expect((await setSeen(false)).statusCode).toBe(200);
    expect((await app.inject({ url: comparison, headers })).json()).toEqual([]);
  });

  test.each(["closed", "invitation-only", "public", "invalid"])(
    "deployment registration mode %s overrides stale administrator writes",
    async (registrationMode) => {
      const url = "/api/admin/auth/registration";
      const headers = { origin, cookie: await signIn() };
      const restarted = await createApp({
        databaseUrl: databaseUrl!,
        webOrigin: origin,
        cookieSecure: false,
        repositoryEncryptionKey: Buffer.alloc(32, 7).toString("base64"),
        registrationMode,
        logger: false,
      });
      try {
        expect((await restarted.inject({ url, headers })).json()).toMatchObject(
          {
            source: "environment",
            mode: registrationMode === "public" ? "public" : "closed",
          },
        );
        expect(
          (
            await restarted.inject({
              method: "PUT",
              url,
              headers,
              payload: { mode: "public", revision: 0 },
            })
          ).statusCode,
        ).toBe(409);
        expect((await app.inject({ url, headers })).json().revision).toBe(0);
        await expectNoSignup(restarted);
        const email = "provisioned@example.com";
        const created = await restarted.inject({
          method: "POST",
          url: "/api/admin/users",
          headers,
          payload: { name: "Member", email, password, handle: "member" },
        });
        expect(created.statusCode).toBe(201);
        const login = await restarted.inject({
          method: "POST",
          url: "/api/auth/login",
          headers: { origin },
          payload: { email, password },
        });
        expect(login.statusCode).toBe(200);
        const member = {
          origin,
          cookie: `${login.cookies[0]!.name}=${login.cookies[0]!.value}`,
        };
        expect((await app.inject({ url, headers: member })).statusCode).toBe(
          403,
        );
        expect(
          (
            await app.inject({
              method: "PUT",
              url,
              headers: member,
              payload: { mode: "public", revision: 0 },
            })
          ).statusCode,
        ).toBe(403);
      } finally {
        await restarted.close();
      }
    },
  );

  async function expectNoSignup(server = app) {
    for (const url of [
      "/api/auth/signup",
      "/api/auth/register",
      "/api/admin/users",
    ]) {
      const response = await server.inject({
        method: "POST",
        url,
        headers: { origin },
        payload: {
          name: "Visitor",
          email: "visitor@example.com",
          password,
          handle: "visitor",
        },
      });
      expect(response.statusCode).toBe(url === "/api/admin/users" ? 401 : 404);
      expect(response.headers["set-cookie"]).toBeUndefined();
    }
    expect(await database.db.select().from(users)).toHaveLength(1);
    expect(await database.db.select().from(sessions)).toHaveLength(1);
    expect(await database.db.select().from(jobOutbox)).toHaveLength(0);
  }

  test("unreadable registration policy fails closed without blocking sign-in", async () => {
    await database.db.execute(
      sql`alter table registration_policy rename to unavailable_policy`,
    );
    try {
      const headers = { origin, cookie: await signIn() };
      const response = await app.inject({
        url: "/api/admin/auth/registration",
        headers,
      });
      expect(response.json()).toMatchObject({
        source: "unavailable",
        mode: "closed",
      });
      await expectNoSignup();
    } finally {
      await database.db.execute(
        sql`alter table unavailable_policy rename to registration_policy`,
      );
    }
  });

  test("registration defaults to closed and rejects stale revisions", async ({
    onTestFinished,
  }) => {
    onTestFinished(async () => {
      await database.db.execute(sql`truncate registration_policy`);
    });
    const url = "/api/admin/auth/registration";
    const headers = { origin, cookie: await signIn() };
    const read = () => app.inject({ url, headers });
    expect((await read()).json()).toEqual({
      mode: "closed",
      revision: 0,
      source: "database",
    });
    await expectNoSignup();
    const save = (mode: string, revision: number) =>
      app.inject({ method: "PUT", url, headers, payload: { mode, revision } });
    expect((await save("invalid", 0)).statusCode).toBe(400);
    expect((await save("invitation-only", 0)).statusCode).toBe(400);
    expect((await save("public", 0)).json()).toMatchObject({
      mode: "public",
      revision: 1,
    });
    expect((await save("closed", 0)).statusCode).toBe(409);
    expect((await read()).json().mode).toBe("public");
    await expectNoSignup();
    expect((await save("closed", 1)).json().mode).toBe("closed");
    expect((await save("public", 1)).statusCode).toBe(409);
    expect((await read()).json().mode).toBe("closed");
  });

  test("bootstrap is idempotent and its administrator can sign in", async () => {
    expect(
      await bootstrapAdministrator(database.db, "Admin@example.com", password, {
        origin,
        handle: "admin",
      }),
    ).toBe(true);
    expect(
      await bootstrapAdministrator(database.db, "admin@example.com", password),
    ).toBe(false);
    expect(await database.db.select().from(users)).toMatchObject([
      { email: "admin@example.com", isAdministrator: true },
    ]);

    const response = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      headers: { origin },
      payload: { email: "admin@example.com", password },
    });
    expect(response.statusCode).toBe(200);
    expect(String(response.headers["set-cookie"])).toContain("HttpOnly");
    const cookie = `${response.cookies[0]!.name}=${response.cookies[0]!.value}`;
    expect(
      (
        await app.inject({
          url: "/api/account/federation",
          headers: { cookie },
        })
      ).json(),
    ).toMatchObject({
      handle: "admin",
      domain: new URL(origin).host,
      enabled: false,
    });
    expect(response.json()).toMatchObject({
      user: { themePreference: "system" },
    });
  });

  test("the account upgrade assigns permanent Handles without enabling federation", async () => {
    const [workspace] = await database.db
      .insert(workspaces)
      .values({ name: "Legacy", slug: "legacy" })
      .returning();
    const [owner] = await database.db
      .insert(users)
      .values({ name: "Owner", email: "owner@example.test" })
      .returning();
    await database.db.execute(sql`
      insert into federation_handles (handle, origin, enabled, signing_key_encrypted, workspace_id, user_id, personal_actor_id)
      values ('alex', ${origin}, true, 'workspace-key', ${workspace!.id}, null, null),
             ('alex1', ${origin}, false, '', null, null, gen_random_uuid()),
             ('alex2', ${origin}, false, 'paused-key', null, ${owner!.id}, gen_random_uuid())
    `);
    await database.db.insert(federationConsents).values({
      userId: owner!.id,
      workspaceId: workspace!.id,
    });
    const consents = await database.db.select().from(federationConsents);
    const identities = () =>
      database.db
        .select()
        .from(federationHandles)
        .orderBy(federationHandles.handle);
    const reserved = await identities();
    await database.db.insert(users).values({
      name: "Ghost",
      email: "removed@deleted.invalid",
      deactivatedAt: new Date(),
      deletedAt: new Date(),
    });
    const passwordHash = await hashPassword(password);
    await database.db.insert(users).values(
      [
        "Alex@z.test",
        "alex@a.test",
        "A.li-ce+7@example.test",
        "東京@example.test",
        "abcdefghijklmnopqrstuvwxyz123456@a.test",
        "abcdefghijklmnopqrstuvwxyz123456@b.test",
      ].map((email, index) => ({
        email,
        name: String(index),
        createdAt: new Date(2020, 0, index + 1),
        passwordHash,
      })),
    );
    const upgrade = async () => {
      const migration = await readFile(
        new URL(
          "../../../packages/database/drizzle/0100_personal_handles.sql",
          import.meta.url,
        ),
        "utf8",
      );
      await database.db.transaction(async (tx) => {
        await tx.execute(
          sql`select set_config('werkli.web_origin', ${origin}, true)`,
        );
        await tx.execute(sql.raw(migration));
      });
    };
    await upgrade();
    const assigned = await identities();
    expect(assigned).toEqual(expect.arrayContaining(reserved));
    for (const identity of assigned.filter(
      (row) => row.userId && row.userId !== owner!.id,
    )) {
      expect(identity).toMatchObject({
        origin,
        enabled: false,
        signingKeyEncrypted: "",
        personalActorId: expect.any(String),
      });
    }
    expect(
      await database.db
        .select({ handle: federationHandles.handle })
        .from(users)
        .innerJoin(federationHandles, eq(users.id, federationHandles.userId))
        .orderBy(users.name),
    ).toEqual([
      { handle: "alex3" },
      { handle: "alex4" },
      { handle: "a_li_ce_7" },
      { handle: "member" },
      { handle: "abcdefghijklmnopqrstuvwxyz1234" },
      { handle: "abcdefghijklmnopqrstuvwxyz1231" },
      { handle: "alex2" },
    ]);
    const email = "changed@example.test";
    await database.db.update(users).set({ email }).where(eq(users.name, "0"));
    await upgrade();
    expect(await identities()).toEqual(assigned);
    expect(await database.db.select().from(federationConsents)).toEqual(
      consents,
    );
    expect(await database.db.select().from(jobOutbox)).toEqual([]);
    const login = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      headers: { origin },
      payload: { email, password },
    });
    expect(login.statusCode).toBe(200);
    const cookie = `${login.cookies[0]!.name}=${login.cookies[0]!.value}`;
    const settings = await app.inject({
      url: "/api/account/federation",
      headers: { cookie },
    });
    expect(settings.json()).toMatchObject({
      handle: "alex3",
      domain: new URL(origin).host,
      enabled: false,
    });
  });

  test("a signed-in user persists only their own theme preference", async () => {
    const unauthorized = await app.inject({
      method: "PATCH",
      url: "/api/account/theme",
      headers: { origin },
      payload: { themePreference: "dark" },
    });
    expect(unauthorized.statusCode).toBe(401);

    const cookie = await signIn();
    const otherCookie = await signIn("other@example.com");
    await database.db
      .update(users)
      .set({ isAdministrator: false })
      .where(eq(users.email, "other@example.com"));
    const otherSession = (
      await app.inject({
        method: "GET",
        url: "/api/session",
        headers: { cookie: otherCookie },
      })
    ).json();
    expect(otherSession).toMatchObject({
      user: { themePreference: "system", isAdministrator: false },
    });
    expect(
      (await app.inject({ method: "GET", url: "/api/account/theme" }))
        .statusCode,
    ).toBe(401);
    const updated = await app.inject({
      method: "PATCH",
      url: "/api/account/theme",
      headers: { cookie, origin },
      payload: { themePreference: "dark" },
    });
    expect(updated.statusCode).toBe(200);
    expect(updated.json()).toEqual({
      themePreference: "dark",
      themeConfig: DEFAULT_THEME_CONFIG,
    });
    expect(
      (
        await app.inject({
          method: "GET",
          url: "/api/account/theme",
          headers: { cookie },
        })
      ).json(),
    ).toEqual({
      themePreference: "dark",
      themeConfig: DEFAULT_THEME_CONFIG,
    });
    expect(
      (
        await app.inject({
          method: "GET",
          url: "/api/session",
          headers: { cookie },
        })
      ).json(),
    ).toMatchObject({ user: { themePreference: "dark" } });
    expect(
      (
        await app.inject({
          method: "GET",
          url: "/api/account/theme",
          headers: { cookie: otherCookie },
        })
      ).json(),
    ).toEqual({
      themePreference: "system",
      themeConfig: DEFAULT_THEME_CONFIG,
    });

    const targeted = await app.inject({
      method: "PATCH",
      url: "/api/account/theme",
      headers: { cookie, origin },
      payload: { themePreference: "light", userId: otherSession.user.id },
    });
    expect(targeted.statusCode).toBe(400);
    expect(
      (
        await app.inject({
          method: "GET",
          url: "/api/account/theme",
          headers: { cookie: otherCookie },
        })
      ).json(),
    ).toEqual({
      themePreference: "system",
      themeConfig: DEFAULT_THEME_CONFIG,
    });
    expect(
      (
        await app.inject({
          method: "PATCH",
          url: "/api/account/theme",
          headers: { cookie, origin },
          payload: { themePreference: "sepia" },
        })
      ).statusCode,
    ).toBe(400);
    expect(
      (
        await app.inject({
          method: "PATCH",
          url: "/api/account/theme",
          headers: { cookie, origin: "https://attacker.example" },
          payload: { themePreference: "light" },
        })
      ).statusCode,
    ).toBe(403);
    for (const themePreference of ["light", "dark", "system"]) {
      const response = await app.inject({
        method: "PATCH",
        url: "/api/account/theme",
        headers: { cookie: otherCookie, origin },
        payload: { themePreference },
      });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({
        themePreference,
        themeConfig: DEFAULT_THEME_CONFIG,
      });
      expect(
        (
          await app.inject({
            method: "GET",
            url: "/api/session",
            headers: { cookie: otherCookie },
          })
        ).json(),
      ).toMatchObject({ user: { themePreference } });
    }
    await app.inject({
      method: "POST",
      url: "/api/auth/logout",
      headers: { cookie, origin },
    });
    expect(
      (
        await app.inject({
          method: "GET",
          url: "/api/account/theme",
          headers: { cookie },
        })
      ).statusCode,
    ).toBe(401);
    const freshCookie = await signIn();
    expect(
      (
        await app.inject({
          method: "GET",
          url: "/api/session",
          headers: { cookie: freshCookie },
        })
      ).json(),
    ).toMatchObject({ user: { themePreference: "dark" } });
  });

  test("persists themeConfig presets and custom themes and rejects invalid references", async () => {
    const cookie = await signIn();
    const pairUpdate = await app.inject({
      method: "PATCH",
      url: "/api/account/theme",
      headers: { cookie, origin },
      payload: {
        themeConfig: {
          lightThemeId: "solarized",
          darkThemeId: "tokyo-night",
          customThemes: [],
        },
      },
    });
    expect(pairUpdate.statusCode).toBe(200);
    expect(pairUpdate.json()).toEqual({
      themePreference: "system",
      themeConfig: {
        lightThemeId: "solarized",
        darkThemeId: "tokyo-night",
        customThemes: [],
      },
    });

    const invalidPolarity = await app.inject({
      method: "PATCH",
      url: "/api/account/theme",
      headers: { cookie, origin },
      payload: {
        themeConfig: {
          lightThemeId: "dracula",
          darkThemeId: "dracula",
          customThemes: [],
        },
      },
    });
    expect(invalidPolarity.statusCode).toBe(400);

    const unknownId = await app.inject({
      method: "PATCH",
      url: "/api/account/theme",
      headers: { cookie, origin },
      payload: {
        themeConfig: {
          lightThemeId: "default",
          darkThemeId: "does-not-exist",
          customThemes: [],
        },
      },
    });
    expect(unknownId.statusCode).toBe(400);

    const session = (
      await app.inject({
        method: "GET",
        url: "/api/session",
        headers: { cookie },
      })
    ).json();
    expect(session.user.themeConfig).toEqual({
      lightThemeId: "solarized",
      darkThemeId: "tokyo-night",
      customThemes: [],
    });
  });

  const organizations = (cookie: string) =>
    app.inject({
      method: "GET",
      url: "/api/organizations",
      headers: { cookie },
    });

  async function createOrganization(cookie: string) {
    const response = await app.inject({
      method: "POST",
      url: "/api/organizations",
      headers: { cookie, origin },
      payload: { name: "Acme" },
    });
    expect(response.statusCode).toBe(201);
    return response.json<{ id: string }>().id;
  }

  test("organization creation gives only the creator ownership", async () => {
    const cookie = await signIn();
    await database.db
      .update(users)
      .set({ name: "Organization Owner", isAdministrator: false });
    const id = await createOrganization(cookie);
    expect((await organizations(cookie)).json()).toMatchObject({
      organizations: [
        {
          id,
          name: "Acme",
          role: "owner",
          members: [
            {
              name: "Organization Owner",
              role: "owner",
            },
          ],
        },
      ],
    });
    expect((await organizations(cookie)).body).not.toContain(
      "admin@example.com",
    );
    expect(
      (await organizations(await signIn("outsider@example.com"))).json(),
    ).toMatchObject({ organizations: [] });
    await database.db
      .update(users)
      .set({ name: "admin@example.com" })
      .where(eq(users.email, "admin@example.com"));
    const shared = await organizations(cookie);
    expect(shared.json().organizations[0].members[0].name).toBe(
      "Workspace member",
    );
    expect(shared.body).not.toContain("admin@example.com");
  });

  const setRole = (
    cookie: string,
    id: string,
    email: string,
    role: string | null,
    expectedRole: string | null = null,
  ) =>
    app.inject({
      method: "PUT",
      url: `/api/organizations/${id}/members`,
      headers: { cookie, origin },
      payload: { email, role, expectedRole },
    });

  const deleteAccount = (cookie: string, email = "admin@example.com") =>
    app.inject({
      method: "POST",
      url: "/api/account/delete",
      headers: { cookie, origin },
      payload: { email },
    });

  test("account deletion requires another administrator, another Owner and disposal of personal workspaces", async () => {
    const cookie = await signIn();
    expect((await deleteAccount(cookie)).json().error.code).toBe(
      "last_administrator",
    );
    const other = "other@example.com";
    await signIn(other);
    const id = await createOrganization(cookie);
    expect((await deleteAccount(cookie)).json().error.code).toBe(
      "last_organization_owner",
    );
    await setRole(cookie, id, other, "owner");
    const headers = { cookie, origin };
    const workspace = await app.inject({
      method: "POST",
      url: "/api/workspaces",
      headers,
      payload: { name: "Garden", slug: "garden", capabilities: ["core"] },
    });
    expect((await deleteAccount(cookie)).json().error.code).toBe(
      "personal_workspace",
    );
    await app.inject({
      method: "DELETE",
      url: `/api/workspaces/${workspace.json().id}`,
      headers,
    });
    expect((await deleteAccount(cookie, other)).statusCode).toBe(409);
    expect((await deleteAccount(cookie)).statusCode).toBe(204);
    expect((await organizations(cookie)).statusCode).toBe(401);
  });

  test("account deletion keeps shared history as Ghost without opening it to outsiders or restoring access", async () => {
    const cookie = await signIn();
    const email = "author@example.com";
    const author = await signIn(email);
    const outsider = await signIn("outsider@example.com");
    const organizationId = await createOrganization(cookie);
    await setRole(cookie, organizationId, email, "admin");
    const headers = { cookie: author, origin };
    const created = await app.inject({
      method: "POST",
      url: "/api/workspaces",
      headers,
      payload: {
        organizationId,
        name: "Shared",
        slug: "shared",
        capabilities: ["core"],
      },
    });
    const workspaceId = created.json().id;
    const base = `/api/workspaces/${workspaceId}`;
    const read = (cookie: string) =>
      app.inject({ url: `${base}/activity`, headers: { cookie } });
    const event = async () =>
      (await read(cookie))
        .json()
        .find((row: { action: string }) => row.action === "workspace.created");
    const original = await event();
    const change = (payload: object) =>
      app.inject({
        method: "PATCH",
        url: `/api/admin/users/${original.actor.id}`,
        headers: { cookie, origin },
        payload,
      });
    expect((await read(outsider)).statusCode).toBe(404);
    for (const suspended of [true, false]) {
      expect(
        (await change({ suspension: { suspended, reason: "Account review" } }))
          .statusCode,
      ).toBe(200);
      expect(await event()).toEqual(original);
    }
    const first = await signIn(email);
    const second = await signIn(email);
    await app.inject({
      method: "POST",
      url: `${base}/members`,
      headers: { cookie, origin },
      payload: { email, roles: ["engineer"] },
    });
    const token = await app.inject({
      method: "POST",
      url: `${base}/access-tokens`,
      headers: { cookie: first, origin },
      payload: { name: "Reader", scopes: ["workbench:read"] },
    });
    expect(token.statusCode, token.body).toBe(201);
    const threads = () =>
      app.inject({
        url: `${base}/workbench/threads`,
        headers: { authorization: `Bearer ${token.json().secret}` },
      });
    expect((await threads()).statusCode).toBe(200);
    expect((await deleteAccount(first, email)).statusCode).toBe(204);
    expect((await threads()).statusCode).toBe(401);
    for (const session of [first, second])
      expect((await read(session)).statusCode).toBe(401);
    expect((await change({ deactivated: false })).statusCode).toBe(404);
    expect(await event()).toEqual({
      ...original,
      actor: { id: "ghost", name: "Ghost" },
    });
    expect((await read(outsider)).statusCode).toBe(404);
    expect((await read(await signIn(email))).statusCode).toBe(404);
  });

  test("account suspension requires a reason and fresh sign-in after restoration", async () => {
    const cookie = await signIn();
    const email = "reader@example.com";
    const login = () =>
      app.inject({
        method: "POST",
        url: "/api/auth/login",
        headers: { origin },
        payload: { email, password },
      });
    const created = await app.inject({
      method: "POST",
      url: "/api/admin/users",
      headers: { cookie, origin },
      payload: { email, password, name: "Casey", handle: "casey" },
    });
    const url = `/api/admin/users/${created.json().id}`;
    const change = (session: string, payload: object) =>
      app.inject({
        method: "PATCH",
        url,
        headers: { cookie: session, origin },
        payload,
      });
    const suspend = {
      suspension: { suspended: true, reason: "Repeated spam" },
    };
    const first = (await login()).cookies[0]!.value;
    const second = (await login()).cookies[0]!.value;
    const reader = `werkli_session=${first}`;
    expect((await change(reader, suspend)).statusCode).toBe(403);
    expect(
      (await change(cookie, { suspension: { suspended: true, reason: " " } }))
        .statusCode,
    ).toBe(400);
    const result = await change(cookie, suspend);
    expect(result.statusCode, result.body).toBe(200);
    expect(result.json()).toMatchObject({ name: "Casey", suspended: true });
    expect((await login()).statusCode).toBe(401);
    expect((await organizations(reader)).statusCode).toBe(401);
    expect((await change(cookie, { deactivated: false })).statusCode).toBe(409);
    expect(
      (
        await change(cookie, {
          suspension: { suspended: false, reason: "Appeal accepted" },
        })
      ).statusCode,
    ).toBe(200);
    for (const token of [first, second])
      expect((await organizations(`werkli_session=${token}`)).statusCode).toBe(
        401,
      );
    expect((await login()).json().user.name).toBe("Casey");
    const admin = await app.inject({
      url: "/api/session",
      headers: { cookie },
    });
    const audit = await database.db
      .select()
      .from(auditEvents)
      .where(eq(auditEvents.targetId, created.json().id))
      .orderBy(asc(auditEvents.id));
    const actions = audit.filter(
      (event) =>
        event.action === "admin.user_suspended" ||
        event.action === "admin.user_restored",
    );
    for (const event of actions)
      expect(event).toMatchObject({
        workspaceId: null,
        actorId: admin.json().user.id,
        createdAt: expect.any(Date),
        outcome: "succeeded",
      });
    expect(actions.map((event) => event.metadata)).toEqual([
      { reason: "Repeated spam" },
      { reason: "Appeal accepted" },
    ]);
    expect((await change(cookie, { deactivated: true })).statusCode).toBe(200);
    expect(
      (
        await change(cookie, {
          suspension: { suspended: false, reason: "Appeal accepted" },
        })
      ).statusCode,
    ).toBe(409);
    expect((await change(cookie, { deactivated: false })).statusCode).toBe(200);
  });

  test("suspension cancels queued work and restoration honors current grants without reviving tokens", async () => {
    const owner = await signIn();
    const email = "reader@example.com";
    const reader = await signIn(email);
    const organizationId = await createOrganization(owner);
    await setRole(owner, organizationId, email, "member");
    const headers = { cookie: owner, origin };
    const workspace = await app.inject({
      method: "POST",
      url: "/api/workspaces",
      headers,
      payload: {
        organizationId,
        name: "Shared",
        slug: "shared",
        capabilities: ["core"],
      },
    });
    const base = `/api/workspaces/${workspace.json().id}`;
    const grant = await app.inject({
      method: "POST",
      url: `${base}/members`,
      headers,
      payload: { email, roles: ["engineer"] },
    });
    const token = await app.inject({
      method: "POST",
      url: `${base}/access-tokens`,
      headers: { cookie: reader, origin },
      payload: { name: "Editor", scopes: ["workbench:read"] },
    });
    expect(token.statusCode).toBe(201);
    const queued = await app.inject({
      method: "POST",
      url: `${base}/analysis-sessions`,
      headers: { cookie: reader, origin },
      payload: {
        origin: { kind: "task", taskId: "access" },
        instruction: "Review project",
        capabilities: ["core"],
      },
    });
    expect(queued.statusCode).toBe(202);
    const change = (suspended: boolean) =>
      app.inject({
        method: "PATCH",
        url: `/api/admin/users/${grant.json().id}`,
        headers,
        payload: { suspension: { suspended, reason: "Account review" } },
      });
    expect((await change(true)).statusCode).toBe(200);
    expect(
      (
        await app.inject({
          method: "PUT",
          url: `/api/organizations/${organizationId}/members`,
          headers,
          payload: {
            email,
            role: null,
            expectedRole: "member",
            retainWorkspaceIds: [workspace.json().id],
          },
        })
      ).statusCode,
    ).toBe(200);
    expect((await change(false)).statusCode).toBe(200);
    const fresh = await signIn(email);
    expect((await organizations(fresh)).json().organizations).toEqual([]);
    expect(
      (
        await app.inject({
          url: `${base}/workbench/threads`,
          headers: { authorization: `Bearer ${token.json().secret}` },
        })
      ).statusCode,
    ).toBe(401);
    const job = await app.inject({
      url: `${base}/analysis-sessions/${queued.json().session.id}`,
      headers: { cookie: fresh },
    });
    expect(job.json().session.status).toBe("cancelled");
  });

  test("organization role changes protect active Owners even across concurrent demotion and account deactivation", async () => {
    const first = await signIn();
    const second = await signIn("second@example.com");
    const operator = await signIn("operator@example.com");
    const firstId = (
      await app.inject({ url: "/api/session", headers: { cookie: first } })
    ).json().user.id;
    const id = await createOrganization(first);
    expect(
      (await setRole(first, id, "second@example.com", "owner")).statusCode,
    ).toBe(200);
    const results = await Promise.all([
      setRole(first, id, "admin@example.com", "admin", "owner"),
      setRole(second, id, "second@example.com", "admin", "owner"),
    ]);
    expect(results.map((r) => r.statusCode).sort()).toEqual([200, 409]);
    const [{ members }] = (await organizations(second)).json().organizations;
    const owner = members.find((m: { role: string }) => m.role === "owner");
    const admin = owner.id === firstId ? second : first;
    expect(
      (
        await app.inject({
          method: "PATCH",
          url: `/api/admin/users/${owner.id}`,
          headers: { cookie: operator, origin },
          payload: {
            suspension: { suspended: true, reason: "Account review" },
          },
        })
      ).statusCode,
    ).toBe(409);
    expect(
      (
        await app.inject({
          method: "PUT",
          url: `/api/organizations/${id}/members`,
          headers: { cookie: admin, origin },
          payload: { userId: owner.id, role: null, expectedRole: "owner" },
        })
      ).statusCode,
    ).toBe(403);
    expect(
      (await setRole(admin, id, "operator@example.com", "owner")).statusCode,
    ).toBe(403);
    expect(
      (
        await app.inject({
          method: "PATCH",
          url: `/api/admin/users/${owner.id}`,
          headers: { cookie: operator, origin },
          payload: { deactivated: true },
        })
      ).statusCode,
    ).toBe(409);
    expect(
      (await organizations(admin)).json().organizations[0].members,
    ).toEqual(members);
    expect(
      await database.db
        .select()
        .from(auditEvents)
        .where(eq(auditEvents.action, "organization.role_changed")),
    ).toHaveLength(2);
  });

  test("organization workspaces give Members read access and Admins management without content roles", async () => {
    const owner = await signIn();
    const admin = await signIn("manager@example.com");
    const member = await signIn("reader@example.com");
    const outsider = await signIn("operator@example.com");
    const id = await createOrganization(owner);
    const create = (cookie: string) =>
      app.inject({
        method: "POST",
        url: "/api/workspaces",
        headers: { cookie, origin },
        payload: {
          organizationId: id,
          name: "Shared",
          slug: "shared",
          capabilities: ["core", "product"],
        },
      });
    expect((await create(outsider)).statusCode).toBe(404);
    expect(
      (await setRole(owner, id, "manager@example.com", "admin")).statusCode,
    ).toBe(200);
    expect(
      (await setRole(admin, id, "reader@example.com", "member")).statusCode,
    ).toBe(200);
    expect((await create(member)).statusCode).toBe(403);
    const created = await create(admin);
    expect(created.statusCode).toBe(201);
    const workspaceId = created.json().id;
    const remove = (cookie: string) =>
      app.inject({
        method: "DELETE",
        url: `/api/organizations/${id}`,
        headers: { cookie, origin },
      });
    expect((await remove(admin)).statusCode).toBe(403);
    expect((await remove(owner)).statusCode).toBe(409);
    await backfillWorkspaceOwners(database.db);
    expect(await database.db.select().from(workspaceOwners)).toEqual([
      { workspaceId, userId: null, organizationId: id },
    ]);
    const list = async (cookie: string) =>
      (
        await app.inject({
          method: "GET",
          url: "/api/workspaces",
          headers: { cookie },
        })
      ).json();
    expect(await list(outsider)).toEqual([]);
    expect(await list(member)).toMatchObject([
      {
        id: workspaceId,
        actions: ["workspace.view"],
        organizationRole: "member",
        inheritedOnly: true,
      },
    ]);
    const members = await app.inject({
      method: "GET",
      url: `/api/workspaces/${workspaceId}/members`,
      headers: { cookie: admin },
    });
    expect(members.json()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          organizationRole: "member",
          inheritedOnly: true,
          actions: ["workspace.view"],
        }),
        expect.objectContaining({
          organizationRole: "admin",
          inheritedOnly: true,
          actions: expect.arrayContaining(["members.manage"]),
        }),
      ]),
    );
    expect(members.body).not.toContain("reader@example.com");
    expect(members.body).not.toContain("manager@example.com");
    for (const cookie of [owner, admin, member]) {
      for (const path of [
        "repositories",
        "workbench/threads",
        "command-access-policy",
        "access-tokens",
      ])
        expect(
          (
            await app.inject({
              method: "GET",
              url: `/api/workspaces/${workspaceId}/${path}`,
              headers: { cookie },
            })
          ).statusCode,
        ).toBe(404);
    }
    expect((await list(owner))[0].actions.sort()).toEqual([
      "members.manage",
      "workspace.setup",
      "workspace.view",
    ]);
    const rename = (cookie: string) =>
      app.inject({
        method: "PATCH",
        url: `/api/workspaces/${workspaceId}`,
        headers: { cookie, origin },
        payload: { name: "Shared project" },
      });
    expect((await rename(member)).statusCode).toBe(403);
    expect((await rename(admin)).statusCode).toBe(200);
    expect(await list(member)).toMatchObject([{ name: "Shared project" }]);
    const activity = await app.inject({
      method: "GET",
      url: `/api/workspaces/${workspaceId}/activity`,
      headers: { cookie: member },
    });
    expect(activity.statusCode).toBe(200);
    expect(
      activity.json().map((entry: { action: string }) => entry.action),
    ).toEqual(["workspace.renamed", "workspace.created"]);
    expect(activity.body).not.toContain("@example.com");
    expect(
      (await setRole(owner, id, "manager@example.com", "member", "admin"))
        .statusCode,
    ).toBe(200);
    expect((await rename(admin)).statusCode).toBe(403);
    expect(
      (await setRole(owner, id, "manager@example.com", null, "member"))
        .statusCode,
    ).toBe(200);
    expect(await list(admin)).toEqual([]);
    const self = await app.inject({
      method: "POST",
      url: `/api/workspaces/${workspaceId}/members`,
      headers: { cookie: owner, origin },
      payload: { email: "admin@example.com", roles: ["admin"] },
    });
    expect(self.statusCode).toBe(201);
    expect(
      await database.db
        .select()
        .from(auditEvents)
        .where(eq(auditEvents.action, "workspace.member_added")),
    ).toMatchObject([
      {
        actorId: self.json().id,
        targetId: self.json().id,
        metadata: { selfGrant: true },
      },
    ]);
    expect(
      (
        await app.inject({
          method: "DELETE",
          url: `/api/workspaces/${workspaceId}/members/${self.json().id}`,
          headers: { cookie: owner, origin },
        })
      ).statusCode,
    ).toBe(204);
    expect((await list(owner))[0].inheritedOnly).toBe(true);
  });

  test("organization departure revokes sessions and tokens except explicitly retained direct access", async () => {
    const owner = await signIn();
    const email = "reader@example.com";
    const reader = await signIn(email);
    const id = await createOrganization(owner);
    await setRole(owner, id, email, "member");
    const create = async (slug: string) => {
      const workspace = await app.inject({
        method: "POST",
        url: "/api/workspaces",
        headers: { cookie: owner, origin },
        payload: {
          organizationId: id,
          name: slug,
          slug,
          capabilities: ["core"],
        },
      });
      expect(workspace.statusCode).toBe(201);
      return workspace.json().id as string;
    };
    const first = await create("first");
    const second = await create("second");
    const grant = (workspaceId: string) =>
      app.inject({
        method: "POST",
        url: `/api/workspaces/${workspaceId}/members`,
        headers: { cookie: owner, origin },
        payload: { email, roles: ["engineer"] },
      });
    expect((await grant(first)).statusCode).toBe(201);
    expect((await grant(second)).statusCode).toBe(201);
    const token = await app.inject({
      method: "POST",
      url: `/api/workspaces/${first}/access-tokens`,
      headers: { cookie: reader, origin },
      payload: { name: "Editor", scopes: ["workbench:read"] },
    });
    expect(token.statusCode).toBe(201);
    const queued = await app.inject({
      method: "POST",
      url: `/api/workspaces/${first}/analysis-sessions`,
      headers: { cookie: reader, origin },
      payload: {
        origin: { kind: "task", taskId: "access" },
        instruction: "Review project",
        capabilities: ["core"],
      },
    });
    expect(queued.statusCode, queued.body).toBe(202);
    const list = async () =>
      (
        await app.inject({
          method: "GET",
          url: "/api/workspaces",
          headers: { cookie: reader },
        })
      ).json();
    expect(await list()).toHaveLength(2);
    const remove = await app.inject({
      method: "PUT",
      url: `/api/organizations/${id}/members`,
      headers: { cookie: owner, origin },
      payload: {
        email,
        role: null,
        expectedRole: "member",
        retainWorkspaceIds: [second],
      },
    });
    expect(remove.statusCode).toBe(200);
    expect(await list()).toMatchObject([
      {
        id: second,
        roles: ["engineer"],
        organizationName: "Acme",
        inheritedOnly: false,
      },
    ]);
    expect((await organizations(reader)).json().organizations).toEqual([]);
    const threads = (headers: Record<string, string>) =>
      app.inject({
        method: "GET",
        url: `/api/workspaces/${first}/workbench/threads`,
        headers,
      });
    expect((await threads({ cookie: reader })).statusCode).toBe(404);
    expect((await grant(first)).statusCode).toBe(201);
    expect(
      (await threads({ authorization: `Bearer ${token.json().secret}` }))
        .statusCode,
    ).toBe(401);
    const job = await app.inject({
      method: "GET",
      url: `/api/workspaces/${first}/analysis-sessions/${queued.json().session.id}`,
      headers: { cookie: reader },
    });
    expect(job.json()).toMatchObject({
      session: {
        status: "cancelled",
        cancellation: { reason: "Workspace access changed" },
      },
    });
    await setRole(owner, id, email, "member");
    expect((await setRole(owner, id, email, null, "member")).statusCode).toBe(
      200,
    );
    expect(await list()).toEqual([]);
  });

  test("organization creation restrictions apply after restart without changing existing access", async () => {
    const cookie = await signIn();
    await database.db.update(users).set({ isAdministrator: false });
    const id = await createOrganization(cookie);
    const restarted = await createApp({
      databaseUrl: databaseUrl!,
      webOrigin: origin,
      logger: false,
      cookieSecure: false,
      creationPolicy: "administrators",
      repositoryEncryptionKey: Buffer.alloc(32, 7).toString("base64"),
    });
    try {
      const headers = { cookie, origin };
      expect(
        (
          await restarted.inject({
            method: "GET",
            url: "/api/organizations",
            headers,
          })
        ).json(),
      ).toMatchObject({
        canCreate: false,
        organizations: [{ id, role: "owner" }],
      });
      expect(
        (
          await restarted.inject({
            method: "POST",
            url: "/api/organizations",
            headers,
            payload: { name: "Other" },
          })
        ).statusCode,
      ).toBe(403);
      expect(
        (
          await restarted.inject({
            method: "POST",
            url: "/api/workspaces",
            headers,
            payload: { name: "Other", slug: "other", capabilities: ["core"] },
          })
        ).statusCode,
      ).toBe(403);
      expect(
        (
          await restarted.inject({
            method: "DELETE",
            url: `/api/organizations/${id}`,
            headers,
          })
        ).statusCode,
      ).toBe(200);
      expect((await organizations(cookie)).json().organizations).toEqual([]);
    } finally {
      await restarted.close();
    }
  });

  test("workspace creation commits its owner, audit, activity, and outbox together", async () => {
    const cookie = await signIn();
    const [creator] = await database.db
      .update(users)
      .set({ isAdministrator: false })
      .where(eq(users.email, "admin@example.com"))
      .returning();
    const response = await app.inject({
      method: "POST",
      url: "/api/workspaces",
      headers: { cookie, origin },
      payload: {
        name: "Acceptance",
        slug: "acceptance",
        capabilities: ["core"],
      },
    });
    expect(response.statusCode).toBe(201);
    expect(response.json()).toMatchObject({ contextPublicationMode: "direct" });
    const workspaceId = response.json<{ id: string }>().id;

    const listed = await app.inject({
      method: "GET",
      url: "/api/workspaces",
      headers: { cookie },
    });
    expect(listed.json()).toMatchObject([
      { id: workspaceId, contextPublicationMode: "direct" },
    ]);

    expect(
      await database.db
        .select()
        .from(workspaces)
        .where(eq(workspaces.id, workspaceId)),
    ).toHaveLength(1);
    expect(
      await database.db
        .select()
        .from(workspaceMemberships)
        .where(eq(workspaceMemberships.workspaceId, workspaceId)),
    ).toMatchObject([{ roles: ["admin"] }]);
    expect(
      await database.db
        .select()
        .from(auditEvents)
        .where(eq(auditEvents.workspaceId, workspaceId)),
    ).toMatchObject([{ action: "workspace.created", outcome: "succeeded" }]);
    expect(
      await database.db
        .select()
        .from(sessionEvents)
        .where(eq(sessionEvents.workspaceId, workspaceId)),
    ).toMatchObject([{ type: "workspace.created" }]);
    const outbox = await database.db.select().from(jobOutbox);
    expect(outbox).toHaveLength(1);
    expect(outbox[0]?.payload).toMatchObject({
      workspaceId,
      operationId: outbox[0]?.id,
    });
    expect(await database.db.select().from(workspaceOwners)).toEqual([
      { workspaceId, userId: creator!.id, organizationId: null },
    ]);

    const rename = (session: string) =>
      app.inject({
        method: "PATCH",
        url: `/api/workspaces/${workspaceId}`,
        headers: { cookie: session, origin },
        payload: { name: "Personal project" },
      });
    expect(
      (await rename(await signIn("outsider@example.com"))).statusCode,
    ).toBe(404);
    expect((await rename(cookie)).statusCode).toBe(200);
  });

  test("only the owner can delete and recover a workspace during its 30-day window", async () => {
    const cookie = await signIn();
    const outsider = await signIn("outsider@example.com");
    const headers = { cookie, origin };
    const created = await app.inject({
      method: "POST",
      url: "/api/workspaces",
      headers,
      payload: {
        name: "Acceptance",
        slug: "acceptance",
        capabilities: ["core"],
      },
    });
    const url = `/api/workspaces/${created.json().id}`;
    const change = (cookie: string, method: "DELETE" | "POST") =>
      app.inject({
        method,
        url: method === "DELETE" ? url : `${url}/recover`,
        headers: { cookie, origin },
      });
    const list = async () =>
      (await app.inject({ url: "/api/workspaces", headers })).json();
    expect((await change(outsider, "DELETE")).statusCode).toBe(404);
    const now = Date.now();
    const clock = vi.spyOn(Date, "now").mockReturnValue(now);
    try {
      const deadline = now + 30 * 86400000;
      const deleted = await change(cookie, "DELETE");
      expect(deleted.statusCode).toBe(200);
      expect(deleted.json().expiresAt).toBe(new Date(deadline).toISOString());
      expect(await list()).toEqual([]);
      expect(
        (await app.inject({ url: `${url}/members`, headers })).statusCode,
      ).toBe(404);
      expect((await change(outsider, "POST")).statusCode).toBe(404);
      clock.mockReturnValue(deadline - 1);
      expect((await change(cookie, "POST")).statusCode).toBe(200);
      clock.mockReturnValue(deadline + 86400000);
      expect(await list()).toMatchObject([
        { name: "Acceptance", archivedAt: null },
      ]);
    } finally {
      clock.mockRestore();
    }
  });

  test("organization suspension respects independent workspace restrictions and current grants", async () => {
    const cookie = await signIn();
    const headers = { cookie, origin };
    const email = "author@example.com";
    const author = { cookie: await signIn(email), origin };
    await database.db
      .update(users)
      .set({ isAdministrator: false })
      .where(eq(users.email, email));
    const organization = await createOrganization(cookie);
    const other = await createOrganization(cookie);
    for (const id of [organization, other])
      expect((await setRole(cookie, id, email, "admin")).statusCode).toBe(200);
    const create = (organizationId: string, slug: string) =>
      app.inject({
        method: "POST",
        url: "/api/workspaces",
        headers: author,
        payload: { name: slug, slug, organizationId, capabilities: ["core"] },
      });
    const first = (await create(organization, "first")).json().id;
    const second = (await create(organization, "second")).json().id;
    const unrelated = (await create(other, "unrelated")).json().id;
    const read = (id: string, as = author) =>
      app.inject({ url: `/api/workspaces/${id}/activity`, headers: as });
    const original = (await read(first)).json()[0];
    expect(original.actor.name).toBeTruthy();
    const url = "/api/admin/suspensions";
    const change = (
      scope: string,
      id: string,
      suspended: boolean,
      as = headers,
    ) =>
      app.inject({
        method: "POST",
        url,
        headers: as,
        payload: { scope, id, suspended, reason: "Abuse review" },
      });
    expect((await app.inject({ url, headers: author })).statusCode).toBe(403);
    expect(
      (await change("organization", organization, true, author)).statusCode,
    ).toBe(403);
    expect((await change("workspace", second, true)).statusCode).toBe(204);
    expect((await read(first)).statusCode).toBe(200);
    expect((await read(second)).statusCode).toBe(404);
    expect((await change("organization", organization, true)).statusCode).toBe(
      204,
    );
    const list = await app.inject({ url, headers });
    expect(list.statusCode, list.body).toBe(200);
    expect(list.json()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: organization, suspended: true }),
        expect.objectContaining({
          id: first,
          organizationId: organization,
          suspended: false,
        }),
        expect.objectContaining({
          id: second,
          organizationId: organization,
          suspended: true,
        }),
      ]),
    );
    expect(
      (
        await app.inject({
          method: "PATCH",
          url: `/api/workspaces/${first}`,
          headers: author,
          payload: { name: "Changed" },
        })
      ).statusCode,
    ).toBe(404);
    expect((await read(first)).statusCode).toBe(404);
    expect((await create(organization, "blocked")).statusCode).toBe(404);
    expect(
      (await setRole(cookie, organization, email, "owner", "admin")).statusCode,
    ).toBe(404);
    expect((await read(unrelated)).statusCode).toBe(200);
    expect((await create(other, "allowed")).statusCode).toBe(201);
    expect((await change("organization", organization, false)).statusCode).toBe(
      204,
    );
    expect((await read(second)).statusCode).toBe(404);
    expect((await read(first)).json()).toContainEqual(original);
    expect(
      (await setRole(cookie, organization, email, null, "admin")).statusCode,
    ).toBe(200);
    expect((await change("workspace", second, false)).statusCode).toBe(204);
    expect((await read(second)).statusCode).toBe(404);
    expect((await read(second, headers)).statusCode).toBe(200);
    expect((await read(unrelated)).statusCode).toBe(200);
  });

  test.each(["deletion", "suspension"])(
    "workspace %s stops queued work and recovery does not reactivate a member token",
    async (operation) => {
      const headers = { cookie: await signIn(), origin };
      const email = "manager@example.com";
      const member = { cookie: await signIn(email), origin };
      const organizationId = await createOrganization(headers.cookie);
      await setRole(headers.cookie, organizationId, email, "admin");
      const created = await app.inject({
        method: "POST",
        url: "/api/workspaces",
        headers,
        payload: {
          organizationId,
          name: "Garden",
          slug: "garden",
          capabilities: ["core"],
        },
      });
      const url = `/api/workspaces/${created.json().id}`;
      await app.inject({
        method: "POST",
        url: `${url}/members`,
        headers,
        payload: { email, roles: ["engineer"] },
      });
      const token = await app.inject({
        method: "POST",
        url: `${url}/access-tokens`,
        headers: member,
        payload: { name: "Editor", scopes: ["workbench:read"] },
      });
      expect(token.statusCode).toBe(201);
      const queued = await app.inject({
        method: "POST",
        url: `${url}/analysis-sessions`,
        headers: member,
        payload: {
          origin: { kind: "task", taskId: "access" },
          instruction: "Review project",
          capabilities: ["core"],
        },
      });
      expect(queued.statusCode).toBe(202);
      expect(
        (await app.inject({ method: "DELETE", url, headers: member }))
          .statusCode,
      ).toBe(404);
      const change = (suspended: boolean, reason = "Spam review") =>
        app.inject({
          method: "POST",
          url: "/api/admin/suspensions",
          headers,
          payload: {
            scope: "workspace",
            id: created.json().id,
            suspended,
            reason,
          },
        });
      if (operation === "suspension") {
        expect((await change(true, " ")).statusCode).toBe(400);
        expect((await change(true)).statusCode).toBe(204);
        expect(
          (await app.inject({ method: "DELETE", url, headers })).statusCode,
        ).toBe(404);
      } else {
        expect(
          (await app.inject({ method: "DELETE", url, headers })).statusCode,
        ).toBe(200);
      }
      expect(
        (await app.inject({ url: "/api/workspaces", headers: member })).json(),
      ).toEqual([]);
      if (operation === "suspension")
        expect((await change(false)).statusCode).toBe(204);
      else
        expect(
          (await app.inject({ method: "POST", url: `${url}/recover`, headers }))
            .statusCode,
        ).toBe(200);
      const job = await app.inject({
        url: `${url}/analysis-sessions/${queued.json().session.id}`,
        headers: member,
      });
      expect(job.json().session.status).toBe("cancelled");
      expect(
        (
          await app.inject({
            url: `${url}/workbench/threads`,
            headers: { authorization: `Bearer ${token.json().secret}` },
          })
        ).statusCode,
      ).toBe(401);
    },
  );

  test("expiry removes only explicitly deleted workspaces and replay blocks an older backup", async () => {
    const headers = { cookie: await signIn(), origin };
    const create = (slug: string) =>
      app.inject({
        method: "POST",
        url: "/api/workspaces",
        headers,
        payload: { name: slug, slug, capabilities: ["core"] },
      });
    const id = (await create("garden")).json().id;
    await create("idle");
    const url = `/api/workspaces/${id}`;
    const deleted = await app.inject({ method: "DELETE", url, headers });
    const deadline = deleted.json().expiresAt;
    const clock = vi.spyOn(Date, "now").mockReturnValue(Date.parse(deadline));
    try {
      expect(
        (await app.inject({ method: "POST", url: `${url}/recover`, headers }))
          .statusCode,
      ).toBe(404);
      expect(
        (await app.inject({ url: "/api/owned-workspaces", headers })).json(),
      ).toMatchObject([{ slug: "idle" }]);
    } finally {
      clock.mockRestore();
    }
    const sweep = () =>
      database.db.execute(sql`select purge_deleted_workspaces(${deadline})`);
    await sweep();
    expect((await create("garden")).statusCode).toBe(201);
    await database.db.execute(
      sql`insert into workspaces(id,name,slug,capabilities) values (${id},'Backup','backup',array['core'])`,
    );
    await database.db.execute(
      sql`insert into workspace_owners(workspace_id,user_id) select ${id},id from users where email='admin@example.com'`,
    );
    await sweep();
    expect(
      (await app.inject({ method: "POST", url: `${url}/recover`, headers }))
        .statusCode,
    ).toBe(404);
    expect(
      (await app.inject({ url: "/api/owned-workspaces", headers })).json(),
    ).toMatchObject([{ slug: "garden" }, { slug: "idle" }]);
  });

  test("legacy ownership preserves access and survives a repeated backfill", async () => {
    const admin = await signIn();
    const viewer = await signIn("viewer@example.com");
    const outsider = await signIn("outsider@example.com");
    const accountId = async (cookie: string) =>
      (
        await app.inject({
          method: "GET",
          url: "/api/session",
          headers: { cookie },
        })
      ).json<{ user: { id: string } }>().user.id;
    const userId = await accountId(admin);
    const [legacy] = await database.db
      .insert(workspaces)
      .values({ name: "Legacy", slug: "legacy" })
      .returning();
    const workspaceId = legacy!.id;
    await database.db.insert(workspaceMemberships).values([
      { workspaceId, userId, roles: ["admin", "engineer"] },
      { workspaceId, userId: await accountId(viewer), roles: ["viewer"] },
    ]);
    const list = async (cookie: string) =>
      (
        await app.inject({
          method: "GET",
          url: "/api/workspaces",
          headers: { cookie },
        })
      ).json();
    const access = () => Promise.all([admin, viewer, outsider].map(list));
    const before = await access();
    expect(before).toMatchObject([
      [{ id: workspaceId, slug: "legacy", roles: ["admin", "engineer"] }],
      [{ id: workspaceId, roles: ["viewer"] }],
      [],
    ]);
    await backfillWorkspaceOwners(database.db);
    await backfillWorkspaceOwners(database.db);
    expect(await database.db.select().from(workspaceOwners)).toEqual([
      { workspaceId, userId, organizationId: null },
    ]);
    expect(await access()).toEqual(before);
  });

  function legacyCreation(workspaceId: string, actorId: string | null) {
    return {
      workspaceId,
      actorId,
      action: "workspace.created",
      targetType: "workspace",
      targetId: workspaceId,
      requestId: "legacy",
      outcome: "succeeded",
    };
  }

  test("legacy ownership follows the recorded creator among multiple admins", async () => {
    await signIn();
    await signIn("second@example.com");
    const [other, creator] = await database.db.select().from(users);
    const [workspace] = await database.db
      .insert(workspaces)
      .values({ name: "Shared", slug: "shared" })
      .returning();
    const workspaceId = workspace!.id;
    await database.db.insert(workspaceMemberships).values([
      { workspaceId, userId: other!.id, roles: ["admin"] },
      { workspaceId, userId: creator!.id, roles: ["admin"] },
    ]);
    await database.db
      .insert(auditEvents)
      .values([
        legacyCreation(workspaceId, creator!.id),
        { ...legacyCreation(workspaceId, other!.id), outcome: "failed" },
      ]);
    await backfillWorkspaceOwners(database.db);
    expect(await database.db.select().from(workspaceOwners)).toEqual([
      { workspaceId, userId: creator!.id, organizationId: null },
    ]);
  });

  test("ambiguous legacy ownership reports workspace IDs and blocks the whole backfill", async () => {
    await signIn();
    await signIn("second@example.com");
    const [first, second] = await database.db.select().from(users);
    const [clear, shared, missing, changed, disputed, unknown] =
      await database.db
        .insert(workspaces)
        .values(
          ["clear", "shared", "missing", "changed", "disputed", "unknown"].map(
            (slug) => ({
              slug,
              name: slug,
            }),
          ),
        )
        .returning();
    await database.db.insert(workspaceMemberships).values([
      { workspaceId: clear!.id, userId: first!.id, roles: ["admin"] },
      { workspaceId: shared!.id, userId: first!.id, roles: ["admin"] },
      { workspaceId: shared!.id, userId: second!.id, roles: ["admin"] },
      { workspaceId: missing!.id, userId: second!.id, roles: ["viewer"] },
      { workspaceId: changed!.id, userId: second!.id, roles: ["admin"] },
      { workspaceId: disputed!.id, userId: first!.id, roles: ["admin"] },
      { workspaceId: disputed!.id, userId: second!.id, roles: ["admin"] },
      { workspaceId: unknown!.id, userId: first!.id, roles: ["admin"] },
    ]);
    await database.db
      .insert(auditEvents)
      .values([
        legacyCreation(changed!.id, first!.id),
        legacyCreation(disputed!.id, first!.id),
        legacyCreation(disputed!.id, second!.id),
        legacyCreation(unknown!.id, null),
      ]);
    const before = await database.db.select().from(workspaceMemberships);
    const blocked = [
      shared!.id,
      missing!.id,
      changed!.id,
      disputed!.id,
      unknown!.id,
    ].sort();
    await expect(backfillWorkspaceOwners(database.db)).rejects.toThrow(
      `Ambiguous workspace ownership: ${blocked.join(", ")}`,
    );
    expect(await database.db.select().from(workspaceOwners)).toEqual([]);
    expect(await database.db.select().from(workspaceMemberships)).toEqual(
      before,
    );
  });

  test("only owners enable Forgejo review for the synchronized context repository and can return to direct publication", async () => {
    const ownerCookie = await signIn();
    const created = await app.inject({
      method: "POST",
      url: "/api/workspaces",
      headers: { cookie: ownerCookie, origin },
      payload: {
        name: "Review policy",
        slug: "review-policy",
        capabilities: ["core"],
      },
    });
    const workspaceId = created.json<{ id: string }>().id;
    await signIn("viewer@example.com");
    const [viewer] = await database.db
      .select()
      .from(users)
      .where(eq(users.email, "viewer@example.com"));
    await database.db
      .insert(workspaceMemberships)
      .values({ workspaceId, userId: viewer!.id, roles: ["viewer"] });
    const viewerCookie = await signIn("viewer@example.com");

    const unavailable = await app.inject({
      method: "PATCH",
      url: `/api/workspaces/${workspaceId}`,
      headers: { cookie: ownerCookie, origin },
      payload: { contextPublicationMode: "forge_review" },
    });
    expect(unavailable.statusCode).toBe(409);
    expect(unavailable.json()).toMatchObject({
      error: { code: "forge_review_unavailable" },
    });
    expect(
      (
        await app.inject({
          method: "PATCH",
          url: `/api/workspaces/${workspaceId}`,
          headers: { cookie: viewerCookie, origin },
          payload: { contextPublicationMode: "direct" },
        })
      ).statusCode,
    ).toBe(403);

    const [forgejo] = await database.db
      .insert(gitForgeConnections)
      .values({
        workspaceId,
        baseUrl: "https://forge.example.test",
        apiTokenEncrypted: "encrypted-token",
        webhookSecretEncrypted: "encrypted-secret",
        accountId: 42,
        accountUsername: "acceptance",
        status: "current",
      })
      .returning();
    await database.db.insert(repositoryConnections).values({
      workspaceId,
      gitForgeConnectionId: forgejo!.id,
      externalRepositoryId: 101,
      fullName: "team/context",
      defaultBranch: "main",
      kind: "context",
      url: "https://forge.example.test/team/context.git",
      ref: "main",
      credentialEncrypted: "encrypted-token",
      status: "current",
      currentRevision: pinnedRevision,
      synchronizedAt: new Date(),
    });

    const enabled = await app.inject({
      method: "PATCH",
      url: `/api/workspaces/${workspaceId}`,
      headers: { cookie: ownerCookie, origin },
      payload: { contextPublicationMode: "forge_review" },
    });
    expect(enabled.statusCode, enabled.body).toBe(200);
    expect(enabled.json()).toMatchObject({
      id: workspaceId,
      roles: ["admin"],
      contextPublicationMode: "forge_review",
    });
    await database.db
      .update(repositoryConnections)
      .set({ status: "stale" })
      .where(eq(repositoryConnections.workspaceId, workspaceId));
    const direct = await app.inject({
      method: "PATCH",
      url: `/api/workspaces/${workspaceId}`,
      headers: { cookie: ownerCookie, origin },
      payload: { contextPublicationMode: "direct" },
    });
    expect(direct.statusCode, direct.body).toBe(200);
    expect(direct.json()).toMatchObject({ contextPublicationMode: "direct" });
    expect(
      await database.db
        .select()
        .from(auditEvents)
        .where(
          eq(auditEvents.action, "workspace.context_publication_mode_changed"),
        ),
    ).toMatchObject([
      {
        workspaceId,
        outcome: "succeeded",
        metadata: { oldMode: "direct", newMode: "forge_review" },
      },
      {
        workspaceId,
        outcome: "succeeded",
        metadata: { oldMode: "forge_review", newMode: "direct" },
      },
    ]);
  });

  test("owners can rename, toggle optional capabilities, and archive/restore workspaces", async () => {
    const ownerCookie = await signIn();
    const created = await app.inject({
      method: "POST",
      url: "/api/workspaces",
      headers: { cookie: ownerCookie, origin },
      payload: {
        name: "Lifecycle test",
        slug: "lifecycle-test",
        capabilities: ["core"],
      },
    });
    const workspaceId = created.json<{ id: string }>().id;
    await signIn("viewer@example.com");
    const [viewer] = await database.db
      .select()
      .from(users)
      .where(eq(users.email, "viewer@example.com"));
    await database.db
      .insert(workspaceMemberships)
      .values({ workspaceId, userId: viewer!.id, roles: ["viewer"] });
    const viewerCookie = await signIn("viewer@example.com");

    expect(
      (
        await app.inject({
          method: "PATCH",
          url: `/api/workspaces/${workspaceId}`,
          headers: { cookie: viewerCookie, origin },
          payload: { name: "Blocked" },
        })
      ).statusCode,
    ).toBe(403);

    expect(
      (
        await app.inject({
          method: "PATCH",
          url: `/api/workspaces/${workspaceId}`,
          headers: { cookie: ownerCookie, origin },
          payload: { capabilities: ["product"] },
        })
      ).statusCode,
    ).toBe(400);

    const renamed = await app.inject({
      method: "PATCH",
      url: `/api/workspaces/${workspaceId}`,
      headers: { cookie: ownerCookie, origin },
      payload: {
        name: "Renamed workspace",
        capabilities: ["core", "product", "design"],
      },
    });
    expect(renamed.statusCode, renamed.body).toBe(200);
    expect(renamed.json()).toMatchObject({
      name: "Renamed workspace",
      capabilities: ["core", "product", "design"],
      archivedAt: null,
    });
    expect(renamed.json<{ actions: string[] }>().actions).toEqual(
      expect.arrayContaining(["product.use", "design.use"]),
    );

    const disabled = await app.inject({
      method: "PATCH",
      url: `/api/workspaces/${workspaceId}`,
      headers: { cookie: ownerCookie, origin },
      payload: { capabilities: ["core", "product"] },
    });
    expect(disabled.statusCode, disabled.body).toBe(200);
    expect(disabled.json<{ actions: string[] }>().actions).not.toContain(
      "design.use",
    );

    const archived = await app.inject({
      method: "PATCH",
      url: `/api/workspaces/${workspaceId}`,
      headers: { cookie: ownerCookie, origin },
      payload: { archived: true },
    });
    expect(archived.statusCode, archived.body).toBe(200);
    expect(archived.json<{ archivedAt: string | null }>().archivedAt).toEqual(
      expect.any(String),
    );
    expect(archived.json<{ actions: string[] }>().actions).toEqual([
      "workspace.view",
      "workspace.setup",
    ]);

    const editWhileArchived = await app.inject({
      method: "PATCH",
      url: `/api/workspaces/${workspaceId}`,
      headers: { cookie: ownerCookie, origin },
      payload: { name: "Blocked while archived" },
    });
    expect(editWhileArchived.statusCode).toBe(409);
    expect(editWhileArchived.json()).toMatchObject({
      error: { code: "workspace_archived" },
    });

    const memberWhileArchived = await app.inject({
      method: "POST",
      url: `/api/workspaces/${workspaceId}/members`,
      headers: { cookie: ownerCookie, origin },
      payload: { email: "new@example.com", roles: ["viewer"] },
    });
    expect(memberWhileArchived.statusCode).toBe(403);
    expect(memberWhileArchived.json()).toMatchObject({
      error: { code: "workspace_archived" },
    });

    const policyWhileArchived = await app.inject({
      method: "PUT",
      url: `/api/workspaces/${workspaceId}/command-access-policy`,
      headers: { cookie: ownerCookie, origin },
      payload: { destinations: [], secretNames: [] },
    });
    expect(policyWhileArchived.statusCode).toBe(403);
    expect(policyWhileArchived.json()).toMatchObject({
      error: { code: "workspace_archived" },
    });

    const restored = await app.inject({
      method: "PATCH",
      url: `/api/workspaces/${workspaceId}`,
      headers: { cookie: ownerCookie, origin },
      payload: { archived: false },
    });
    expect(restored.statusCode, restored.body).toBe(200);
    expect(restored.json()).toMatchObject({ archivedAt: null });
    expect(restored.json<{ actions: string[] }>().actions).toEqual(
      expect.arrayContaining(["members.manage", "product.use"]),
    );
  });

  test("workspace creation rolls every record back when a late write fails", async () => {
    const cookie = await signIn();
    await database.db.execute(sql`
      create function reject_acceptance_outbox() returns trigger language plpgsql as $$
      begin raise exception 'forced outbox failure'; end $$;
    `);
    await database.db.execute(
      sql`create trigger reject_acceptance_outbox before insert on job_outbox for each row execute function reject_acceptance_outbox()`,
    );
    try {
      const response = await app.inject({
        method: "POST",
        url: "/api/workspaces",
        headers: { cookie, origin },
        payload: { name: "Rollback", slug: "rollback", capabilities: ["core"] },
      });
      expect(response.statusCode).toBe(500);
      expect(await database.db.select().from(workspaces)).toHaveLength(0);
      expect(
        await database.db.select().from(workspaceMemberships),
      ).toHaveLength(0);
      expect(await database.db.select().from(auditEvents)).toHaveLength(0);
      expect(await database.db.select().from(sessionEvents)).toHaveLength(0);
      expect(await database.db.select().from(jobOutbox)).toHaveLength(0);
    } finally {
      await database.db.execute(
        sql`drop trigger if exists reject_acceptance_outbox on job_outbox`,
      );
      await database.db.execute(
        sql`drop function if exists reject_acceptance_outbox()`,
      );
    }
  });

  test("workspace creation records provisioning eligibility before the worker runs", async () => {
    const cookie = await signIn();
    const enabledApp = await createApp({
      databaseUrl: databaseUrl!,
      webOrigin: origin,
      cookieSecure: false,
      repositoryEncryptionKey: Buffer.alloc(32, 7).toString("base64"),
      gitForgeProviderFactory: () => {
        throw new Error("creation must not contact Forgejo");
      },
      provisioningEnabled: true,
      logger: false,
    });
    try {
      const disabled = await app.inject({
        method: "POST",
        url: "/api/workspaces",
        headers: { cookie, origin },
        payload: { name: "Before", slug: "before", capabilities: ["core"] },
      });
      const enabled = await enabledApp.inject({
        method: "POST",
        url: "/api/workspaces",
        headers: { cookie, origin },
        payload: { name: "After", slug: "after", capabilities: ["core"] },
      });
      expect(disabled.statusCode).toBe(201);
      expect(enabled.statusCode).toBe(201);
      const jobs = await database.db.select().from(jobOutbox);
      const job = jobs.find(
        ({ payload }) => payload.workspaceId === enabled.json().id,
      )!;
      expect(
        await database.db.select().from(workspaceProvisioning),
      ).toMatchObject([
        {
          workspaceId: enabled.json().id,
          operationId: job.id,
          status: "provisioning",
          attempts: 0,
        },
      ]);
    } finally {
      await enabledApp.close();
    }
  });

  test.each(["git_forge_credential_revoked", "workspace_setup_denied"])(
    "only administrators redrive failed provisioning: %s",
    async (errorCode) => {
      const cookie = await signIn();
      const created = await app.inject({
        method: "POST",
        url: "/api/workspaces",
        headers: { cookie, origin },
        payload: { name: "Retry", slug: "retry", capabilities: ["core"] },
      });
      const workspaceId = created.json<{ id: string }>().id;
      const [initialJob] = await database.db
        .select()
        .from(jobOutbox)
        .where(eq(jobOutbox.queue, "workspace-created"));
      await database.db.insert(workspaceProvisioning).values({
        workspaceId,
        operationId: initialJob!.id,
        requestedByUserId: initialJob!.payload.requestedByUserId as string,
        status: "failed",
        attempts: 3,
        errorCode,
      });

      const retried = await app.inject({
        method: "POST",
        url: `/api/system/workspaces/${workspaceId}/provisioning/retry`,
        headers: { cookie, origin },
      });

      expect(retried.statusCode, retried.body).toBe(202);
      expect(retried.json()).toMatchObject({
        workspaceId,
        operationId: initialJob!.id,
        status: "provisioning",
      });
      const jobs = await database.db
        .select()
        .from(jobOutbox)
        .where(eq(jobOutbox.queue, "workspace-created"));
      expect(jobs).toHaveLength(2);
      expect(jobs[1]?.payload).toMatchObject({
        workspaceId,
        operationId: initialJob!.id,
        requestedByUserId: expect.any(String),
        action: "workspace.setup",
        systemOperation: true,
      });
      expect(JSON.stringify(jobs)).not.toContain(errorCode);
      expect(
        await database.db
          .select()
          .from(auditEvents)
          .where(
            eq(auditEvents.action, "workspace.provisioning_retry_requested"),
          ),
      ).toHaveLength(1);

      const [administrator] = await database.db
        .select()
        .from(users)
        .where(eq(users.email, "admin@example.com"));
      await database.db
        .update(users)
        .set({ isAdministrator: false })
        .where(eq(users.id, administrator!.id));
      await database.db
        .update(workspaceProvisioning)
        .set({ status: "failed" })
        .where(eq(workspaceProvisioning.workspaceId, workspaceId));
      const forbidden = await app.inject({
        method: "POST",
        url: `/api/system/workspaces/${workspaceId}/provisioning/retry`,
        headers: { cookie, origin },
      });
      expect(forbidden.statusCode).toBe(403);
    },
  );

  test("event streams reject unauthorized and invalid-origin requests", async () => {
    const cookie = await signIn();
    const unauthorized = await app.inject({
      method: "GET",
      url: `/api/workspaces/${crypto.randomUUID()}/events`,
    });
    expect(unauthorized.statusCode).toBe(401);

    const invalidOrigin = await app.inject({
      method: "GET",
      url: `/api/workspaces/${crypto.randomUUID()}/events`,
      headers: { cookie, origin: "https://invalid.example" },
    });
    expect(invalidOrigin.statusCode).toBe(403);
    expect(invalidOrigin.json()).toMatchObject({
      error: { code: "invalid_origin" },
    });
  });

  test("event streams replay only events after Last-Event-ID", async () => {
    const cookie = await signIn();
    const created = await app.inject({
      method: "POST",
      url: "/api/workspaces",
      headers: { cookie, origin },
      payload: { name: "Replay", slug: "replay", capabilities: ["core"] },
    });
    const workspaceId = created.json<{ id: string }>().id;
    const [first] = await database.db
      .select()
      .from(sessionEvents)
      .where(eq(sessionEvents.workspaceId, workspaceId));
    const [second] = await database.db
      .insert(sessionEvents)
      .values({ workspaceId, type: "workspace.ready", payload: {} })
      .returning();
    expect(first).toBeDefined();
    expect(second).toBeDefined();

    await app.listen({ host: "127.0.0.1", port: 0 });
    const address = app.server.address();
    if (!address || typeof address === "string")
      throw new Error("API test server did not bind a TCP port");
    const controller = new AbortController();
    const response = await fetch(
      `http://127.0.0.1:${address.port}/api/workspaces/${workspaceId}/events`,
      {
        headers: { cookie, origin, "Last-Event-ID": String(first!.id) },
        signal: controller.signal,
      },
    );
    const reader = response.body!.getReader();
    const chunk = new TextDecoder().decode((await reader.read()).value);
    controller.abort();
    expect(response.status).toBe(200);
    expect(chunk).toContain(`id: ${second!.id}`);
    expect(chunk).not.toContain(`id: ${first!.id}\n`);
  });

  test.each([
    ["approve", "reviewer"],
    ["deny", "reviewer"],
    ["approve", "requester"],
    ["deny", "requester"],
    ["cancel", "requester"],
  ])(
    "command %s by the %s enforces the session authorization and lifecycle",
    async (action, actor) => {
      const cookie = await signIn();
      const reviewerCookie = await signIn("reviewer@example.com");
      const outsiderCookie = await signIn("outsider@example.com");
      const workspaceId = (
        await app.inject({
          method: "POST",
          url: "/api/workspaces",
          headers: { cookie, origin },
          payload: {
            name: "Commands",
            slug: "commands",
            capabilities: ["core"],
          },
        })
      ).json<{ id: string }>().id;
      const [reviewer] = await database.db
        .select()
        .from(users)
        .where(eq(users.email, "reviewer@example.com"));
      await database.db
        .insert(workspaceMemberships)
        .values({ workspaceId, userId: reviewer!.id, roles: ["engineer"] });
      const created = await app.inject({
        method: "POST",
        url: `/api/workspaces/${workspaceId}/analysis-sessions`,
        headers: { cookie, origin },
        payload: {
          origin: { kind: "task", taskId: "issue-14" },
          instruction: "Analyze",
          capabilities: ["core"],
        },
      });
      const sessionId = created.json<{ session: { id: string } }>().session.id;
      await database.db
        .update(analysisSessions)
        .set({ status: "running" })
        .where(eq(analysisSessions.id, sessionId));
      const [attempt] = await database.db
        .update(analysisSessionAttempts)
        .set({ status: "running" })
        .where(eq(analysisSessionAttempts.analysisSessionId, sessionId))
        .returning();
      const command = await recordCommandRequest(
        database.db,
        commandRequestSchema.parse({
          version: "command-request-v1",
          workspaceId,
          analysisSessionId: sessionId,
          attemptId: attempt!.id,
          commandRequestId: crypto.randomUUID(),
          generation: 1,
          command: {
            executable: "node",
            arguments: ["-e", "console.log('reviewed')"],
            workingDirectory: ".",
          },
          sources: ["context", "code"].map((kind) => ({
            kind,
            availability: "unavailable",
            connectionId: null,
            sourceGeneration: null,
            snapshotId: null,
            revision: null,
          })),
          network: "none",
          secrets: [],
          limits: commandLimits,
          resultContractVersion: "command-result-v1",
        }),
        "agent-event-1",
      );
      const url = `/api/workspaces/${workspaceId}/analysis-sessions/${sessionId}/commands/${command.id}/${action}`;
      const detail = await app.inject({
        url: `/api/workspaces/${workspaceId}/analysis-sessions/${sessionId}`,
        headers: { cookie: reviewerCookie },
      });
      expect(detail.statusCode, detail.body).toBe(200);
      expect(detail.json()).toMatchObject({
        commands: [
          {
            id: command.id,
            status: "waiting_for_approval",
            request: { command: { executable: "node" } },
            decision: { policy: { outcome: "approval_required" } },
          },
        ],
      });
      expect(detail.body).not.toContain("signedBodyDigest");
      if (action === "cancel") {
        const response = await app.inject({
          method: "POST",
          url: `/api/workspaces/${workspaceId}/analysis-sessions/${sessionId}/cancel`,
          headers: { cookie, origin },
          payload: {},
        });
        expect(response.statusCode, response.body).toBe(200);
        expect(response.json()).toMatchObject({
          session: { status: "cancelled" },
        });
        const approval = await app.inject({
          method: "POST",
          url: url.replace(/cancel$/, "approve"),
          headers: { cookie: reviewerCookie, origin },
          payload: {},
        });
        expect(approval.statusCode).toBe(409);
        expect(approval.json()).toMatchObject({
          error: { code: "command_cancelled" },
        });
        return;
      }
      expect(
        (
          await app.inject({
            method: "POST",
            url,
            headers: { origin },
            payload: {},
          })
        ).statusCode,
      ).toBe(401);
      expect(
        (
          await app.inject({
            method: "POST",
            url,
            headers: { cookie: reviewerCookie, origin: "https://evil.example" },
            payload: {},
          })
        ).statusCode,
      ).toBe(403);
      expect(
        (
          await app.inject({
            method: "POST",
            url,
            headers: { cookie: reviewerCookie },
            payload: {},
          })
        ).statusCode,
      ).toBe(403);
      expect(
        (
          await app.inject({
            method: "POST",
            url,
            headers: { cookie: outsiderCookie, origin },
            payload: {},
          })
        ).statusCode,
      ).toBe(404);
      const reviewCookie = actor === "requester" ? cookie : reviewerCookie;
      const reviewerUserId =
        actor === "requester" ? command.requestedByUserId : reviewer!.id;
      expect(
        (
          await app.inject({
            method: "POST",
            url,
            headers: { cookie: reviewCookie, origin },
            payload: { commandDigest: command.digest },
          })
        ).statusCode,
      ).toBe(400);
      const response = await app.inject({
        method: "POST",
        url,
        headers: { cookie: reviewCookie, origin },
        payload: { note: "Reviewed exact argv" },
      });
      expect(response.statusCode, response.body).toBe(200);
      expect(response.json()).toMatchObject({
        review: {
          commandId: command.id,
          reviewerUserId,
          outcome: action === "approve" ? "approved" : "denied",
          note: "Reviewed exact argv",
        },
      });
      expect(
        (
          await app.inject({
            method: "POST",
            url,
            headers: { cookie: reviewerCookie, origin },
            payload: {},
          })
        ).statusCode,
      ).toBe(409);
      if (action === "approve") {
        const [operation] = await database.db
          .select()
          .from(jobOutbox)
          .where(eq(jobOutbox.queue, "command-execute"));
        const job = commandJobSchema.parse(operation!.payload);
        const body = await prepareCommandExecution(database.db, job);
        const verificationUrl = `/api/internal/command-policy-decisions/${job.policyDecisionId}/verify`;
        const payload = {
          operationId: job.operationId,
          signedBodyDigest: commandBodyDigest(JSON.stringify(body)),
        };
        expect(
          (
            await app.inject({
              method: "POST",
              url: verificationUrl,
              headers: { cookie, origin },
              payload,
            })
          ).statusCode,
        ).toBe(403);
        const headers = {
          authorization: "Bearer verification-test-token-123456789012345",
        };
        expect(
          (
            await app.inject({
              method: "POST",
              url: verificationUrl,
              headers,
              payload,
            })
          ).json(),
        ).toMatchObject({
          verified: true,
          verificationDigest: expect.any(String),
        });
        expect(
          (
            await app.inject({
              method: "POST",
              url: verificationUrl,
              headers,
              payload: { ...payload, signedBodyDigest: "a".repeat(64) },
            })
          ).json(),
        ).toEqual({ verified: false });
        const delivery = await recordCommandSourceDelivery(
          database.db,
          job,
          [],
        );
        const preparation = {
          requestOperationId: delivery!.requestOperationId,
          executionOperationId: job.operationId,
          policyDecisionId: job.policyDecisionId,
          commandDigest: delivery!.commandDigest,
          executionBodyDigest: delivery!.executionBodyDigest,
          descriptorDigest: delivery!.descriptorDigest,
          preparationBodyDigest: commandBodyDigest(JSON.stringify(delivery)),
        };
        const prepareUrl = verificationUrl.replace(
          /verify$/,
          "verify-preparation",
        );
        expect(
          (
            await app.inject({
              method: "POST",
              url: prepareUrl,
              headers,
              payload: preparation,
            })
          ).json(),
        ).toMatchObject({ verified: true });
        for (const rejectedHeaders of [
          { cookie, origin },
          { ...headers, cookie },
          { ...headers, origin },
        ])
          expect(
            (
              await app.inject({
                method: "POST",
                url: prepareUrl,
                headers: rejectedHeaders,
                payload: preparation,
              })
            ).json(),
          ).toEqual({ verified: false });
        expect(
          (
            await app.inject({
              method: "POST",
              url: prepareUrl,
              headers,
              payload: { ...preparation, descriptorDigest: "a".repeat(64) },
            })
          ).json(),
        ).toEqual({ verified: false });
      }
    },
  );

  test("starting an analysis session pins current indexes and creates one durable attempt", async () => {
    const cookie = await signIn();
    const workspaceId = (
      await app.inject({
        method: "POST",
        url: "/api/workspaces",
        headers: { cookie, origin },
        payload: {
          name: "Analysis",
          slug: "analysis",
          capabilities: ["core", "product"],
        },
      })
    ).json<{ id: string }>().id;
    const [user] = await database.db
      .select()
      .from(users)
      .where(eq(users.email, "admin@example.com"));
    const [contextConnection, codeConnection] = await database.db
      .insert(repositoryConnections)
      .values([
        {
          workspaceId,
          kind: "context",
          url: "https://git.example/context.git",
          ref: "main",
          status: "current",
          currentRevision: pinnedRevision,
        },
        {
          workspaceId,
          kind: "primary_application",
          url: "https://git.example/application.git",
          ref: "main",
          status: "current",
          currentRevision: pinnedRevision,
        },
      ])
      .returning();
    const [contextRun] = await database.db
      .insert(contextIndexRuns)
      .values({
        workspaceId,
        connectionId: contextConnection!.id,
        revision: pinnedRevision,
        jobId: "analysis-context-index",
        status: "completed",
        current: true,
        completedAt: new Date(),
      })
      .returning();
    const coverage = {
      totalFileCount: 0,
      indexedFileCount: 0,
      excludedFileCount: 0,
      exclusionCounts: {
        binary: 0,
        oversized: 0,
        generated: 0,
        ignored: 0,
        policyDenied: 0,
        symlink: 0,
      },
    };
    const [codeRun] = await database.db
      .insert(applicationIndexRuns)
      .values({
        workspaceId,
        connectionId: codeConnection!.id,
        revision: pinnedRevision,
        sourceUrl: codeConnection!.url!,
        sourceRef: codeConnection!.ref!,
        sourceGeneration: codeConnection!.sourceGeneration,
        jobId: "analysis-code-index",
        status: "completed",
        current: true,
        coverage,
        completedAt: new Date(),
      })
      .returning();

    const validate = (expectedContextRevision: string) =>
      app.inject({
        method: "POST",
        url: `/api/workspaces/${workspaceId}/analysis-sessions`,
        headers: { cookie, origin },
        payload: {
          origin: { kind: "artifact", artifactId: "feature-checkout" },
          expectedContextRevision,
          instruction: "Assess checkout readiness",
          capabilities: ["core", "product"],
        },
      });

    const stale = await validate("b".repeat(40));
    expect(stale.statusCode, stale.body).toBe(409);
    expect(stale.json().error.code).toBe("story_revision_changed");
    const response = await validate(pinnedRevision);
    expect(response.statusCode, response.body).toBe(202);
    expect(response.json()).toMatchObject({
      session: {
        workspaceId,
        requestedByUserId: user!.id,
        status: "queued",
        attemptCount: 1,
        stale: false,
        executionProvenance: fakeExecutionProvenance,
        sources: [
          {
            kind: "context",
            availability: "available",
            snapshotId: contextRun!.id,
            connectionId: contextConnection!.id,
            sourceGeneration: 1,
            revision: pinnedRevision,
          },
          {
            kind: "code",
            availability: "available",
            snapshotId: codeRun!.id,
            connectionId: codeConnection!.id,
            sourceGeneration: 1,
            revision: pinnedRevision,
          },
        ],
      },
    });
    const sessionId = response.json<{ session: { id: string } }>().session.id;
    expect(await database.db.select().from(analysisSessions)).toMatchObject([
      {
        id: sessionId,
        requestedByUserId: user!.id,
        attemptCount: 1,
        executionProvenance: fakeExecutionProvenance,
      },
    ]);
    expect(
      await database.db.select().from(analysisSessionSources),
    ).toHaveLength(2);
    expect(
      await database.db.select().from(analysisSessionAttempts),
    ).toMatchObject([
      { analysisSessionId: sessionId, attemptNumber: 1, status: "queued" },
    ]);
    expect(
      await database.db.select().from(analysisSessionEvents),
    ).toMatchObject([
      {
        analysisSessionId: sessionId,
        sequence: 1,
        type: "lifecycle",
        payload: {
          type: "lifecycle",
          status: "queued",
          message: "Analysis queued",
        },
      },
    ]);
    expect(
      await database.db.select().from(analysisSessionFindings),
    ).toHaveLength(0);
    const [job] = await database.db
      .select()
      .from(jobOutbox)
      .where(eq(jobOutbox.queue, "analysis-session"));
    expect(job!.payload).toEqual({
      workspaceId,
      analysisSessionId: sessionId,
      attemptId: expect.any(String),
      attemptNumber: 1,
      operationId: job!.id,
      requestedByUserId: user!.id,
      action: "engineering.use",
    });
    expect(JSON.stringify(job)).not.toContain("Assess checkout readiness");
    expect(
      await database.db
        .select()
        .from(auditEvents)
        .where(eq(auditEvents.action, "analysis_session.created")),
    ).toMatchObject([
      {
        workspaceId,
        actorId: user!.id,
        targetId: sessionId,
        outcome: "succeeded",
      },
    ]);
  });

  describe("shared story drafts", () => {
    let workspaceId: string;
    let editors: string[];
    beforeEach(async () => {
      editors = [await signIn(), await signIn("peer@example.com")];
      const workspace = await app.inject({
        method: "POST",
        url: "/api/workspaces",
        headers: { origin, cookie: editors[0] },
        payload: {
          name: "Checkout",
          slug: "checkout",
          capabilities: ["core", "product"],
        },
      });
      workspaceId = workspace.json().id;
      const [peer] = await database.db
        .select()
        .from(users)
        .where(eq(users.email, "peer@example.com"));
      await database.db.insert(workspaceMemberships).values({
        workspaceId,
        userId: peer!.id,
        roles: ["product_owner"],
      });
      await database.db.insert(repositoryConnections).values({
        workspaceId,
        kind: "context",
        url: "https://forge.example.test/team/context.git",
        ref: "main",
        status: "current",
        currentRevision: pinnedRevision,
      });
    });

    async function sharedDraft(
      markdown = storyBody(0),
      owners = ["po@example.com"],
    ) {
      const base = `/api/workspaces/${workspaceId}/drafts`;
      const id = `story-${crypto.randomUUID()}`;
      const created = await app.inject({
        method: "POST",
        url: base,
        headers: { origin, cookie: editors[0] },
        payload: {
          path: `context/product/stories/${id}.md`,
          baseRevision: pinnedRevision,
          artifact: {
            id,
            type: "story",
            title: "Checkout",
            status: "proposed",
            owners,
            capabilities: ["product"],
            relationships: [],
            markdown,
          },
        },
      });
      expect(created.statusCode, created.body).toBe(201);
      const draft = created.json<ContextDraft>();
      const url = `${base}/${draft.id}`;
      const headers = (editor: number) => ({ origin, cookie: editors[editor] });
      return {
        draft,
        read: async (editor: number) => {
          const response = await app.inject({ url, headers: headers(editor) });
          expect(response.statusCode, response.body).toBe(200);
          return response.json<ContextDraft>();
        },
        edit: (editor: number, expectedUpdatedAt: string, markdown: string) =>
          app.inject({
            method: "PATCH",
            url,
            headers: headers(editor),
            payload: {
              ...draft.artifact,
              expectedUpdatedAt,
              markdown,
            },
          }),
        preview: async (editor: number) => {
          const response = await app.inject({
            method: "POST",
            url: `${url}/preview`,
            headers: headers(editor),
          });
          expect(response.statusCode, response.body).toBe(200);
          const preview = response.json<ContextDraftPreview>();
          expect(preview.errors).toEqual([]);
          return preview;
        },
        submit: (editor: number, contentHash: string) =>
          app.inject({
            method: "POST",
            url: `${url}/publish`,
            headers: headers(editor),
            payload: { contentHash },
          }),
        jobs: () =>
          database.db
            .select()
            .from(jobOutbox)
            .where(
              and(
                eq(jobOutbox.queue, "context-draft-publish"),
                sql`${jobOutbox.payload} ->> 'draftId' = ${draft.id}`,
              ),
            ),
      };
    }

    function storyBody(version: number) {
      return `## Description\nCheckout version ${version}\n\n## Acceptance criteria\n- Payment succeeds\n`;
    }

    async function authoritativeRevision() {
      const [source] = await database.db
        .select()
        .from(repositoryConnections)
        .where(eq(repositoryConnections.workspaceId, workspaceId));
      return source?.currentRevision;
    }

    function blockedBy(pid: number) {
      return vi.waitFor(
        async () => {
          const result = await database.db.execute<{ pid: number }>(sql`
          select pid from pg_stat_activity where ${pid} = any(pg_blocking_pids(pid))`);
          expect(result.rows).toHaveLength(1);
          return result.rows[0]!.pid;
        },
        { timeout: 5000 },
      );
    }

    async function overlapRequests<T>(
      lockQuery: SQL,
      startFirst: () => Promise<T>,
      startSecond: () => Promise<T>,
    ) {
      const pending = await database.db.transaction(async (tx) => {
        const lock = await tx.execute<{ pid: number }>(lockQuery);
        const first = startFirst();
        const firstBackendPid = await blockedBy(lock.rows[0]!.pid);
        const second = startSecond();
        await blockedBy(firstBackendPid);
        return [first, second] as const;
      });
      return Promise.all(pending);
    }

    test("overlapping submissions of the same preview queue one publication", async () => {
      const { draft, preview, submit, jobs, read } = await sharedDraft();
      const { contentHash } = await preview(0);
      const responses = await overlapRequests(
        sql`select pg_backend_pid() as pid, pg_advisory_xact_lock(hashtext(${`draft:${draft.id}`}))`,
        () => submit(0, contentHash),
        () => submit(0, contentHash),
      );
      const operationId = (await read(1)).publicationOperationId;
      expect(operationId).toEqual(expect.any(String));
      for (const response of responses) {
        expect(response.statusCode, response.body).toBe(202);
        expect(response.json()).toMatchObject({
          id: draft.id,
          status: "publishing",
          publicationOperationId: operationId,
        });
      }
      expect(await jobs()).toMatchObject([
        { id: operationId, payload: { operationId } },
      ]);
      expect(await authoritativeRevision()).toBe(pinnedRevision);
    });

    test("publication rejects a preview invalidated by an in-flight save", async () => {
      const { draft, edit, preview, submit, jobs } = await sharedDraft();
      const { contentHash } = await preview(0);
      const [save, publication] = await overlapRequests(
        sql`select pg_backend_pid() as pid from ${contextDrafts} where id = ${draft.id} for update`,
        () => edit(1, draft.updatedAt, storyBody(1)),
        () => submit(0, contentHash),
      );
      expect(save.statusCode).toBe(200);
      expect(publication.statusCode).toBe(409);
      expect(publication.json().error.code).toBe("draft_changed");
      expect(await jobs()).toEqual([]);
    });

    const editorIndex = fc.integer({ min: 0, max: 1 });
    const publicationHistory = fc.array(
      fc.record({
        editor: editorIndex,
        changes: fc.array(
          fc.record({
            editor: editorIndex,
            action: fc.constantFrom("edit", "preview", "reload"),
          }),
          { maxLength: 5 },
        ),
        lose: fc.boolean(),
        retries: fc.integer({ min: 0, max: 2 }),
      }),
      { minLength: 1, maxLength: 2 },
    );
    type PublicationHistory =
      typeof publicationHistory extends fc.Arbitrary<infer T> ? T : never;
    function publicationSteps(rounds: PublicationHistory) {
      return rounds.flatMap(({ editor, changes, lose, retries }, i) => [
        ...(i ? [{ editor, action: "reload" as const }] : []),
        { editor, action: "preview" as const },
        ...changes,
        { editor, action: lose ? ("lose" as const) : ("submit" as const) },
        ...Array.from({ length: retries }, () => ({
          editor,
          action: "retry" as const,
        })),
      ]);
    }

    oracleProperty({
      id: "shared-draft-publication",
      law: {
        statement:
          "Only the latest preview can queue a publication. Retrying recovers one operation without advancing the authoritative revision.",
        authority:
          "Draft preview expiry and direct publication receipts in app.test.ts",
        limits:
          "Two editors and one saved story through queueing, before worker execution.",
      },
      histories: {
        arbitrary: publicationHistory,
        fixed: [
          {
            name: "Alice reviews Bob's edit and recovers a lost response",
            history: [
              {
                editor: 0,
                changes: [{ editor: 1, action: "edit" }],
                lose: false,
                retries: 0,
              },
              { editor: 0, changes: [], lose: true, retries: 1 },
            ],
          },
        ],
        fixedSeeds: [42],
        runs: 5,
      },
      async driver(rounds, observe) {
        const steps = publicationSteps(rounds);
        const { draft, read, edit, preview, submit, jobs } =
          await sharedDraft();
        const versions = editors.map(() => draft.updatedAt);
        const hashes = new Map<number, string>();
        let operation: string | null = null;
        for (const [i, { editor, action }] of steps.entries()) {
          if (operation && action !== "retry") break;
          let result: string = action;
          let reviewed: ContextDraftPreview | undefined;
          if (action === "preview") {
            reviewed = await preview(editor);
            hashes.set(editor, reviewed.contentHash);
          } else if (action === "edit") {
            const response = await edit(
              editor,
              versions[editor]!,
              storyBody(i + 1),
            );
            if (response.statusCode === 200) {
              versions[editor] = response.json<ContextDraft>().updatedAt;
            } else {
              expect(response.statusCode).toBe(409);
              result = response.json().error.code;
            }
          } else if (action !== "reload") {
            const response = await submit(editor, hashes.get(editor)!);
            if (response.statusCode === 202) {
              const accepted = response.json<ContextDraft>();
              operation ??= accepted.publicationOperationId;
              expect(operation).toEqual(expect.any(String));
              expect(accepted).toMatchObject({
                id: draft.id,
                status: "publishing",
                publicationOperationId: operation,
              });
              result = action === "lose" ? "lost" : "accepted";
            } else {
              expect(response.statusCode).toBe(409);
              result = response.json().error.code;
            }
          }
          const queued = await jobs();
          if (operation)
            expect(queued).toMatchObject([
              { id: operation, payload: { operationId: operation } },
            ]);
          const current = await read(editor);
          if (action === "reload") versions[editor] = current.updatedAt;
          if (reviewed) expect(reviewed.markdown).toBe(current.markdown);
          expect(current.publicationOperationId).toBe(operation);
          observe(`${action}:${result}`, {
            result,
            markdown: current.artifact.markdown,
            queued: queued.length,
            published: current.publishedRevision,
            revision: await authoritativeRevision(),
          });
        }
      },
      model(rounds) {
        const steps = publicationSteps(rounds);
        let latest = 0;
        const loaded = [0, 0];
        const previews = new Map<number, number>();
        let queued = 0;
        const expected = [];
        for (const [i, { editor, action }] of steps.entries()) {
          if (queued && action !== "retry") break;
          let result: string = action;
          if (action === "preview") previews.set(editor, latest);
          else if (action === "reload") loaded[editor] = latest;
          else if (action === "edit") {
            if (loaded[editor] === latest) {
              latest = i + 1;
              loaded[editor] = latest;
            } else result = "draft_changed";
          } else if (previews.get(editor) === latest) {
            queued = 1;
            result = action === "lose" ? "lost" : "accepted";
          } else result = "draft_changed";
          expected.push({
            result,
            markdown: storyBody(latest),
            queued,
            published: null,
            revision: pinnedRevision,
          });
        }
        return expected;
      },
      reached: (_, trace) => trace.map((entry) => entry.checkpoint),
      check(_, trace, expected) {
        return (
          differs(
            "submission",
            "preview freshness and retry",
            trace.map((entry) => entry.value),
            expected,
          ) ?? pass
        );
      },
    });

    oracleProperty({
      id: "shared-draft-edits",
      law: {
        statement:
          "Only an editor holding the latest draft version can save. Neither successful nor conflicting saves publish a revision.",
        authority: "Shared draft PATCH and draft_changed in app.test.ts",
        limits: "Two editors saving a new story between explicit reloads.",
      },
      histories: {
        arbitrary: fc.array(
          fc.record({
            editor: fc.integer({ min: 0, max: 1 }),
            reload: fc.boolean(),
          }),
          { minLength: 2, maxLength: 8 },
        ),
        fixed: [
          {
            name: "reject stale save then reload",
            history: [
              { editor: 0, reload: false },
              { editor: 1, reload: false },
              { editor: 1, reload: true },
              { editor: 0, reload: false },
            ],
          },
        ],
        runs: 5,
        fixedSeeds: [42],
      },
      async driver(steps, observe) {
        const { draft: initial, read, edit } = await sharedDraft("Initial", []);
        const versions = editors.map(() => initial.updatedAt);
        for (const [i, { editor, reload }] of steps.entries()) {
          if (reload) versions[editor] = (await read(editor)).updatedAt;
          const saved = await edit(editor, versions[editor]!, `Edit ${i}`);
          if (saved.statusCode === 200)
            versions[editor] = saved.json<ContextDraft>().updatedAt;
          const draft = await read(editor);
          observe("save", {
            status: saved.statusCode,
            error: saved.json().error?.code,
            markdown: draft.artifact.markdown,
            published: draft.publishedRevision,
          });
        }
        observe("revision", await authoritativeRevision());
      },
      model(steps) {
        let lastEditor: number | undefined;
        let markdown = "Initial";
        return steps.map(({ editor, reload }, i) => {
          const stale =
            lastEditor !== undefined && lastEditor !== editor && !reload;
          if (!stale) {
            lastEditor = editor;
            markdown = `Edit ${i}`;
          }
          return {
            status: stale ? 409 : 200,
            error: stale ? "draft_changed" : undefined,
            markdown,
            published: null,
          };
        });
      },
      check(_, trace, expected) {
        return (
          differs(
            "save",
            "optimistic concurrency",
            trace.slice(0, -1).map((entry) => entry.value),
            expected,
          ) ??
          differs(
            "revision",
            "publication",
            trace.at(-1)?.value,
            pinnedRevision,
          ) ??
          pass
        );
      },
    });
  });

  test("editors can propose selected findings without publishing the story", async () => {
    const cookie = await signIn();
    const peer = await signIn("peer@example.com");
    const headers = { cookie, origin };
    const workspaceId = (
      await app.inject({
        method: "POST",
        url: "/api/workspaces",
        headers,
        payload: {
          name: "Finding proposals",
          slug: "finding-proposals",
          capabilities: ["core", "product"],
        },
      })
    ).json().id;
    const root = `/api/workspaces/${workspaceId}`;
    const path = "context/product/stories/checkout.md";
    const [participant] = await database.db
      .select()
      .from(users)
      .where(eq(users.email, "peer@example.com"));
    await database.db.insert(workspaceMemberships).values({
      workspaceId,
      userId: participant!.id,
      roles: ["product_owner", "engineer"],
    });
    repositoryFiles = [
      {
        path,
        content:
          "---\nid: story-checkout\ntype: story\ntitle: Checkout\nstatus: proposed\nowners: []\ncapabilities: [product]\nrelationships: []\n---\n## Description\nCheckout\n\n## Acceptance criteria\n- Paid\n",
      },
    ];
    const [connection] = await database.db
      .insert(repositoryConnections)
      .values({
        workspaceId,
        kind: "context",
        url: "https://git.example/context.git",
        ref: "main",
        status: "current",
        currentRevision: pinnedRevision,
      })
      .returning();
    await database.db.insert(contextIndexRuns).values({
      workspaceId,
      connectionId: connection!.id,
      revision: pinnedRevision,
      status: "completed",
      current: true,
      jobId: "story-context",
      completedAt: new Date(),
    });
    const validation = await app.inject({
      method: "POST",
      url: `${root}/analysis-sessions`,
      headers,
      payload: {
        origin: { kind: "artifact", artifactId: "story-checkout" },
        instruction: "Validate checkout",
        capabilities: ["core", "product"],
        expectedContextRevision: pinnedRevision,
      },
    });
    const sessionId = validation.json().session.id;
    await database.db
      .update(analysisSessions)
      .set({
        status: "completed",
        startedAt: new Date(),
        completedAt: new Date(),
      })
      .where(eq(analysisSessions.id, sessionId));
    const findingId = crypto.randomUUID();
    await database.db.insert(analysisSessionFindings).values({
      id: findingId,
      workspaceId,
      analysisSessionId: sessionId,
      ordinal: 1,
      title: "Missing receipt",
      summary: "Show a receipt.",
      evidenceReferences: [
        { source: "context", revision: pinnedRevision, reference: path },
      ],
      evidenceCoverage: {
        level: "partial",
        availableSources: ["context"],
        unavailableSources: [{ source: "code", reason: "Not configured" }],
        evidenceCount: 1,
      },
      uncertainty: "medium",
      relationships: [],
      executionProvenance: fakeExecutionProvenance,
    });
    const selection = { sessionId, findingIds: [findingId] };
    const artifact = {
      id: "story-checkout",
      type: "story",
      title: "Checkout",
      status: "proposed",
      owners: [],
      capabilities: ["product"],
      relationships: [],
      markdown:
        "## Description\nCheckout\n\n## Acceptance criteria\n- Paid\n\n## Findings\nShow a receipt.",
    };
    const created = await app.inject({
      method: "POST",
      url: `${root}/drafts`,
      headers,
      payload: {
        path,
        existing: true,
        baseRevision: pinnedRevision,
        artifact,
        findingSelection: selection,
      },
    });
    expect(created.statusCode, created.body).toBe(201);
    const url = `${root}/drafts/${created.json().id}`;
    const reopened = await app.inject({ url, headers: { cookie: peer } });
    expect(reopened.json()).toMatchObject({
      status: "draft",
      publishedRevision: null,
      artifact,
      findingSources: [{ ...selection, revision: pinnedRevision }],
    });
    const edit = (
      editor: string,
      expectedUpdatedAt: string,
      markdown: string,
      findingSelection?: typeof selection,
    ) =>
      app.inject({
        method: "PATCH",
        url,
        headers: { cookie: editor, origin },
        payload: { ...artifact, markdown, expectedUpdatedAt, findingSelection },
      });
    const invalid = await edit(
      cookie,
      reopened.json().updatedAt,
      "Invalid reference",
      { sessionId, findingIds: [crypto.randomUUID()] },
    );
    expect(invalid.json()).toMatchObject({
      error: { code: "invalid_findings" },
    });
    const updated = await edit(
      peer,
      reopened.json().updatedAt,
      "Another editor's note",
    );
    expect(updated.statusCode).toBe(200);
    const conflict = await edit(
      cookie,
      reopened.json().updatedAt,
      artifact.markdown,
      selection,
    );
    expect(conflict.json()).toMatchObject({ error: { code: "draft_changed" } });
    const merged = await edit(
      cookie,
      updated.json().updatedAt,
      "Another editor's note\nShow a receipt.",
      selection,
    );
    expect(merged.statusCode, merged.body).toBe(200);
    await database.db
      .update(repositoryConnections)
      .set({ sourceGeneration: 2 })
      .where(eq(repositoryConnections.id, connection!.id));
    const stale = await edit(
      peer,
      merged.json().updatedAt,
      "Outdated proposal",
      selection,
    );
    expect(stale.json()).toMatchObject({ error: { code: "stale_findings" } });
    expect(
      (await app.inject({ url: `${root}/repositories`, headers })).json(),
    ).toMatchObject([{ kind: "context", revision: pinnedRevision }]);
    expect((await app.inject({ url, headers })).json()).toMatchObject({
      artifact: { markdown: "Another editor's note\nShow a receipt." },
      publishedRevision: null,
      findingSources: [{ ...selection, revision: pinnedRevision }],
    });
    expect(
      (
        await app.inject({
          url: `${root}/analysis-sessions/${sessionId}?artifactId=story-checkout`,
          headers,
        })
      ).json().session.stale,
    ).toBe(true);
    await database.db
      .update(workspaceMemberships)
      .set({ roles: ["product_owner"] })
      .where(eq(workspaceMemberships.userId, participant!.id));
    expect(
      (await app.inject({ url, headers: { cookie: peer } })).json()
        .findingSources,
    ).toEqual([]);
    expect(
      (
        await edit(
          peer,
          merged.json().updatedAt,
          "Hidden validation",
          selection,
        )
      ).statusCode,
    ).toBe(404);
  });

  test("Product contributors control only their own published validations and retry the original pins", async () => {
    const admin = await signIn();
    const cookie = await signIn("product@example.com");
    const [product] = await database.db
      .update(users)
      .set({ isAdministrator: false })
      .where(eq(users.email, "product@example.com"))
      .returning();
    const workspaceId = (
      await app.inject({
        method: "POST",
        url: "/api/workspaces",
        headers: { cookie: admin, origin },
        payload: {
          name: "Published validations",
          slug: "published-validations",
          capabilities: ["core", "product"],
        },
      })
    ).json().id;
    await database.db
      .insert(workspaceMemberships)
      .values({ workspaceId, userId: product!.id, roles: ["product_owner"] });
    const [connection] = await database.db
      .insert(repositoryConnections)
      .values({
        workspaceId,
        kind: "context",
        url: "https://git.example/context.git",
        ref: "main",
        status: "current",
        currentRevision: pinnedRevision,
      })
      .returning();
    await database.db.insert(contextIndexRuns).values({
      workspaceId,
      connectionId: connection!.id,
      revision: pinnedRevision,
      status: "completed",
      current: true,
      jobId: "story-context",
      completedAt: new Date(),
    });
    const base = `/api/workspaces/${workspaceId}/analysis-sessions`;
    const headers = { cookie, origin };
    const create = async (requester: string) => {
      const response = await app.inject({
        method: "POST",
        url: base,
        headers: { cookie: requester, origin },
        payload: {
          origin: { kind: "artifact", artifactId: "story" },
          instruction: "Validate story",
          capabilities: ["core", "product"],
          expectedContextRevision: pinnedRevision,
        },
      });
      expect(response.statusCode, response.body).toBe(202);
      return response.json().session;
    };
    const peerCookie = await signIn("peer@example.com");
    const [peer] = await database.db
      .update(users)
      .set({ isAdministrator: false })
      .where(eq(users.email, "peer@example.com"))
      .returning();
    await database.db
      .insert(workspaceMemberships)
      .values({ workspaceId, userId: peer!.id, roles: ["product_owner"] });
    const other = await create(peerCookie);
    const own = await create(cookie);
    const control = (id: string, action: string) =>
      app.inject({
        method: "POST",
        url: `${base}/${id}/${action}`,
        headers,
        payload: {},
      });
    expect((await app.inject({ url: base, headers })).statusCode).toBe(403);
    expect(
      (await app.inject({ url: `${base}/${own.id}`, headers })).statusCode,
    ).toBe(403);
    const listed = await app.inject({
      url: `${base}?artifactId=story`,
      headers,
    });
    expect(listed.json()).toMatchObject({ sessions: [{ id: own.id }] });
    expect(
      (
        await app.inject({
          url: `${base}/${other.id}?artifactId=story`,
          headers,
        })
      ).statusCode,
    ).toBe(404);
    expect((await control(other.id, "cancel")).statusCode).toBe(404);
    expect((await control(other.id, "retry")).statusCode).toBe(404);
    expect(
      (await control(String(own.number), "cancel")).json().session.status,
    ).toBe("cancelled");
    const failed = await create(cookie);
    await database.db
      .update(analysisSessions)
      .set({ status: "running", startedAt: new Date() })
      .where(eq(analysisSessions.id, failed.id));
    await database.db
      .update(analysisSessionAttempts)
      .set({ status: "running", startedAt: new Date() })
      .where(eq(analysisSessionAttempts.analysisSessionId, failed.id));
    expect((await control(failed.id, "cancel")).statusCode).toBe(404);
    const failure = {
      status: "failed",
      errorRetryable: true,
      errorCode: "unavailable",
      errorMessage: "Agent unavailable",
      completedAt: new Date(),
    } as const;
    await database.db
      .update(analysisSessions)
      .set(failure)
      .where(eq(analysisSessions.id, failed.id));
    await database.db
      .update(analysisSessionAttempts)
      .set(failure)
      .where(eq(analysisSessionAttempts.analysisSessionId, failed.id));
    await database.db
      .update(repositoryConnections)
      .set({ currentRevision: "b".repeat(40), sourceGeneration: 2 })
      .where(eq(repositoryConnections.id, connection!.id));
    const permission = (aiValidationEnabled: boolean) =>
      database.db
        .update(workspaceMemberships)
        .set({ aiValidationEnabled })
        .where(eq(workspaceMemberships.userId, product!.id));
    await permission(false);
    const detail = await app.inject({
      url: `${base}/${failed.number}?artifactId=story`,
      headers,
    });
    expect(detail.json()).toMatchObject({
      canRetryValidation: false,
      commands: [],
      events: [],
    });
    expect((await control(failed.id, "retry")).json().error.code).toBe(
      "ai_validation_disabled",
    );
    await permission(true);
    const retry = await control(String(failed.number), "retry");
    expect(retry.statusCode, retry.body).toBe(202);
    expect(retry.json().session).toMatchObject({
      id: failed.id,
      status: "queued",
      attemptCount: 2,
      sources: failed.sources,
    });
  });

  test("analysis sessions do not pin a completed index from an unavailable connection", async () => {
    const cookie = await signIn();
    const workspaceId = (
      await app.inject({
        method: "POST",
        url: "/api/workspaces",
        headers: { cookie, origin },
        payload: {
          name: "Unavailable source",
          slug: "unavailable-source",
          capabilities: ["core"],
        },
      })
    ).json<{ id: string }>().id;
    const [connection] = await database.db
      .insert(repositoryConnections)
      .values({
        workspaceId,
        kind: "context",
        url: "https://git.example/context.git",
        ref: "main",
        status: "unavailable",
        currentRevision: pinnedRevision,
      })
      .returning();
    await database.db.insert(contextIndexRuns).values({
      workspaceId,
      connectionId: connection!.id,
      revision: pinnedRevision,
      jobId: "old-current-index",
      status: "completed",
      current: true,
      completedAt: new Date(),
    });

    const checked = await app.inject({
      method: "POST",
      url: `/api/workspaces/${workspaceId}/analysis-sessions`,
      headers: { cookie, origin },
      payload: {
        origin: { kind: "artifact", artifactId: "story" },
        instruction: "Validate the displayed story",
        capabilities: ["core"],
        expectedContextRevision: pinnedRevision,
      },
    });
    expect(checked.statusCode, checked.body).toBe(409);
    expect(checked.json().error.code).toBe("story_revision_changed");
    const response = await app.inject({
      method: "POST",
      url: `/api/workspaces/${workspaceId}/analysis-sessions`,
      headers: { cookie, origin },
      payload: {
        origin: { kind: "task", taskId: "task-13" },
        instruction: "Do not use unavailable evidence",
        capabilities: ["core"],
      },
    });

    expect(response.statusCode, response.body).toBe(202);
    expect(response.json()).toMatchObject({
      session: {
        stale: false,
        sources: [
          {
            kind: "context",
            availability: "unavailable",
            connectionId: connection!.id,
            sourceGeneration: 1,
            revision: pinnedRevision,
            reason: "context repository is unavailable",
          },
          { kind: "code", availability: "unavailable" },
        ],
      },
    });
  });

  test("source changes make only pinned sessions stale before any later session read", async () => {
    const cookie = await signIn();
    const workspaceId = (
      await app.inject({
        method: "POST",
        url: "/api/workspaces",
        headers: { cookie, origin },
        payload: {
          name: "Monotonic stale",
          slug: "monotonic-stale",
          capabilities: ["core"],
        },
      })
    ).json<{ id: string }>().id;
    const otherWorkspaceId = (
      await app.inject({
        method: "POST",
        url: "/api/workspaces",
        headers: { cookie, origin },
        payload: {
          name: "Unrelated stale",
          slug: "unrelated-stale",
          capabilities: ["core"],
        },
      })
    ).json<{ id: string }>().id;
    const [connection, otherConnection] = await database.db
      .insert(repositoryConnections)
      .values([
        {
          workspaceId,
          kind: "context",
          url: "https://git.example/context.git",
          ref: "main",
          status: "current",
          currentRevision: pinnedRevision,
        },
        {
          workspaceId: otherWorkspaceId,
          kind: "context",
          url: "https://git.example/other-context.git",
          ref: "main",
          status: "current",
          currentRevision: pinnedRevision,
        },
      ])
      .returning();
    await database.db.insert(contextIndexRuns).values([
      {
        workspaceId,
        connectionId: connection!.id,
        revision: pinnedRevision,
        jobId: "monotonic-context",
        status: "completed",
        current: true,
        completedAt: new Date(),
      },
      {
        workspaceId: otherWorkspaceId,
        connectionId: otherConnection!.id,
        revision: pinnedRevision,
        jobId: "unrelated-context",
        status: "completed",
        current: true,
        completedAt: new Date(),
      },
    ]);
    const create = (targetWorkspaceId: string) =>
      app.inject({
        method: "POST",
        url: `/api/workspaces/${targetWorkspaceId}/analysis-sessions`,
        headers: { cookie, origin },
        payload: {
          origin: { kind: "task", taskId: "task-13" },
          instruction: "Track source changes",
          capabilities: ["core"],
        },
      });
    const sessionId = (await create(workspaceId)).json<{
      session: { id: string };
    }>().session.id;
    const otherSessionId = (await create(otherWorkspaceId)).json<{
      session: { id: string };
    }>().session.id;

    await database.db
      .update(repositoryConnections)
      .set({ currentRevision: "b".repeat(40) })
      .where(eq(repositoryConnections.id, connection!.id));
    await database.db
      .update(repositoryConnections)
      .set({ currentRevision: pinnedRevision })
      .where(eq(repositoryConnections.id, connection!.id));

    const [session] = await database.db
      .select()
      .from(analysisSessions)
      .where(eq(analysisSessions.id, sessionId));
    const [otherSession] = await database.db
      .select()
      .from(analysisSessions)
      .where(eq(analysisSessions.id, otherSessionId));
    expect(session!.staleAt).toBeInstanceOf(Date);
    expect(otherSession!.staleAt).toBeNull();
  });

  test("configuring a previously unavailable source makes only matching workspace sessions monotonically stale", async () => {
    const cookie = await signIn();
    const workspaceId = (
      await app.inject({
        method: "POST",
        url: "/api/workspaces",
        headers: { cookie, origin },
        payload: {
          name: "Late source",
          slug: "late-source",
          capabilities: ["core"],
        },
      })
    ).json<{ id: string }>().id;
    const otherWorkspaceId = (
      await app.inject({
        method: "POST",
        url: "/api/workspaces",
        headers: { cookie, origin },
        payload: {
          name: "Other late source",
          slug: "other-late-source",
          capabilities: ["core"],
        },
      })
    ).json<{ id: string }>().id;
    const create = (targetWorkspaceId: string) =>
      app.inject({
        method: "POST",
        url: `/api/workspaces/${targetWorkspaceId}/analysis-sessions`,
        headers: { cookie, origin },
        payload: {
          origin: { kind: "task", taskId: "task-13" },
          instruction: "Track newly configured sources",
          capabilities: ["core"],
        },
      });
    const sessionId = (await create(workspaceId)).json<{
      session: { id: string };
    }>().session.id;
    const otherSessionId = (await create(otherWorkspaceId)).json<{
      session: { id: string };
    }>().session.id;

    await database.db.insert(repositoryConnections).values({
      workspaceId: otherWorkspaceId,
      kind: "context",
      url: "https://git.example/other-context.git",
      ref: "main",
      status: "current",
      currentRevision: pinnedRevision,
    });
    expect(
      (
        await database.db
          .select()
          .from(analysisSessions)
          .where(eq(analysisSessions.id, sessionId))
      )[0]!.staleAt,
    ).toBeNull();

    const [connection] = await database.db
      .insert(repositoryConnections)
      .values({
        workspaceId,
        kind: "context",
        url: "https://git.example/context.git",
        ref: "main",
        status: "current",
        currentRevision: pinnedRevision,
      })
      .returning();
    const staleAt = (
      await database.db
        .select()
        .from(analysisSessions)
        .where(eq(analysisSessions.id, sessionId))
    )[0]!.staleAt;
    expect(staleAt).toBeInstanceOf(Date);
    await database.db
      .delete(repositoryConnections)
      .where(eq(repositoryConnections.id, connection!.id));
    await database.db.insert(repositoryConnections).values({
      workspaceId,
      kind: "context",
      url: "https://git.example/context-restored.git",
      ref: "main",
      status: "current",
      currentRevision: pinnedRevision,
    });
    expect(
      (
        await database.db
          .select()
          .from(analysisSessions)
          .where(eq(analysisSessions.id, sessionId))
      )[0]!.staleAt,
    ).toEqual(staleAt);

    const restored = await app.inject({
      method: "GET",
      url: `/api/workspaces/${workspaceId}/analysis-sessions/${sessionId}`,
      headers: { cookie },
    });
    expect(restored.statusCode, restored.body).toBe(200);
    expect(restored.json()).toMatchObject({ session: { stale: true } });
    expect(
      (
        await database.db
          .select()
          .from(analysisSessions)
          .where(eq(analysisSessions.id, otherSessionId))
      )[0]!.staleAt,
    ).toBeInstanceOf(Date);
  });

  test("completing a previously unavailable index durably marks the pinned session stale", async () => {
    const cookie = await signIn();
    const workspaceId = (
      await app.inject({
        method: "POST",
        url: "/api/workspaces",
        headers: { cookie, origin },
        payload: {
          name: "Late index",
          slug: "late-index",
          capabilities: ["core"],
        },
      })
    ).json<{ id: string }>().id;
    const [connection] = await database.db
      .insert(repositoryConnections)
      .values({
        workspaceId,
        kind: "context",
        url: "https://git.example/context.git",
        ref: "main",
        status: "current",
        currentRevision: pinnedRevision,
      })
      .returning();
    const created = await app.inject({
      method: "POST",
      url: `/api/workspaces/${workspaceId}/analysis-sessions`,
      headers: { cookie, origin },
      payload: {
        origin: { kind: "task", taskId: "task-13" },
        instruction: "Track index availability",
        capabilities: ["core"],
      },
    });
    const sessionId = created.json<{ session: { id: string } }>().session.id;
    expect(
      (
        await database.db
          .select()
          .from(analysisSessions)
          .where(eq(analysisSessions.id, sessionId))
      )[0]!.staleAt,
    ).toBeNull();

    await database.db.insert(contextIndexRuns).values({
      workspaceId,
      connectionId: connection!.id,
      revision: pinnedRevision,
      jobId: "late-context-index",
      status: "completed",
      current: true,
      completedAt: new Date(),
    });

    expect(
      (
        await database.db
          .select()
          .from(analysisSessions)
          .where(eq(analysisSessions.id, sessionId))
      )[0]!.staleAt,
    ).toBeInstanceOf(Date);
  });

  test("analysis reads expose unavailable inputs and immutable stale findings only inside their workspace", async () => {
    const cookie = await signIn();
    const otherCookie = await signIn("other@example.com");
    const workspaceId = (
      await app.inject({
        method: "POST",
        url: "/api/workspaces",
        headers: { cookie, origin },
        payload: {
          name: "Partial analysis",
          slug: "partial-analysis",
          capabilities: ["core", "product"],
        },
      })
    ).json<{ id: string }>().id;
    const otherWorkspaceId = (
      await app.inject({
        method: "POST",
        url: "/api/workspaces",
        headers: { cookie: otherCookie, origin },
        payload: {
          name: "Other analysis",
          slug: "other-analysis",
          capabilities: ["core"],
        },
      })
    ).json<{ id: string }>().id;
    const [contextConnection] = await database.db
      .insert(repositoryConnections)
      .values({
        workspaceId,
        kind: "context",
        url: "https://git.example/context.git",
        ref: "main",
        status: "current",
        currentRevision: pinnedRevision,
      })
      .returning();
    const [contextRun] = await database.db
      .insert(contextIndexRuns)
      .values({
        workspaceId,
        connectionId: contextConnection!.id,
        revision: pinnedRevision,
        jobId: "partial-context-index",
        status: "completed",
        current: true,
        completedAt: new Date(),
      })
      .returning();
    const payload = {
      origin: { kind: "task", taskId: "task-13" },
      instruction: "Inspect available evidence",
      capabilities: ["core", "product"],
    };

    const created = await app.inject({
      method: "POST",
      url: `/api/workspaces/${workspaceId}/analysis-sessions`,
      headers: { cookie, origin },
      payload,
    });
    expect(created.statusCode, created.body).toBe(202);
    expect(created.json()).toMatchObject({
      session: {
        stale: false,
        sources: [
          {
            kind: "context",
            availability: "available",
            snapshotId: contextRun!.id,
            revision: pinnedRevision,
          },
          {
            kind: "code",
            availability: "unavailable",
            connectionId: null,
            sourceGeneration: null,
            revision: null,
            reason: "code repository is not configured",
          },
        ],
      },
    });
    const sessionId = created.json<{ session: { id: string } }>().session.id;
    const findingId = crypto.randomUUID();
    await database.db.insert(analysisSessionFindings).values({
      id: findingId,
      workspaceId,
      analysisSessionId: sessionId,
      ordinal: 1,
      title: "Checkout evidence is partial",
      summary: "Only context evidence was available.",
      evidenceReferences: [
        {
          source: "context",
          revision: pinnedRevision,
          reference: "context/product/features/checkout.md",
        },
      ],
      evidenceCoverage: {
        level: "partial",
        availableSources: ["context"],
        unavailableSources: [
          { source: "code", reason: "code repository is not configured" },
        ],
        evidenceCount: 1,
      },
      uncertainty: "medium",
      relationships: [
        {
          type: "verified-by",
          source: "feature-checkout",
          target: "context/product/features/checkout.md",
          provenance: "human_confirmed",
        },
      ],
      executionProvenance: fakeExecutionProvenance,
    });

    const listed = await app.inject({
      method: "GET",
      url: `/api/workspaces/${workspaceId}/analysis-sessions`,
      headers: { cookie },
    });
    expect(listed.statusCode, listed.body).toBe(200);
    expect(listed.json()).toMatchObject({
      sessions: [{ id: sessionId, stale: false }],
    });
    const detail = await app.inject({
      method: "GET",
      url: `/api/workspaces/${workspaceId}/analysis-sessions/${sessionId}`,
      headers: { cookie },
    });
    expect(detail.statusCode, detail.body).toBe(200);
    expect(detail.json()).toMatchObject({
      session: { id: sessionId, executionProvenance: fakeExecutionProvenance },
      findings: [
        {
          id: findingId,
          uncertainty: "medium",
          executionProvenance: fakeExecutionProvenance,
        },
      ],
      events: [{ sequence: 1, attemptNumber: 1, status: "queued" }],
    });
    const otherSessions = await app.inject({
      url: `/api/workspaces/${otherWorkspaceId}/analysis-sessions`,
      headers: { cookie: otherCookie },
    });
    expect(otherSessions.json()).toMatchObject({ sessions: [] });
    for (const id of [workspaceId, otherWorkspaceId]) {
      const denied = await app.inject({
        url: `/api/workspaces/${id}/analysis-sessions/${sessionId}`,
        headers: { cookie: otherCookie },
      });
      expect(denied.statusCode).toBe(404);
      for (const hidden of [
        sessionId,
        findingId,
        pinnedRevision,
        "Checkout evidence",
        contextRun!.id,
      ])
        expect(denied.body).not.toContain(hidden);
    }

    await database.db
      .update(repositoryConnections)
      .set({ sourceGeneration: 2, currentRevision: "b".repeat(40) })
      .where(eq(repositoryConnections.id, contextConnection!.id));
    const stale = await app.inject({
      method: "GET",
      url: `/api/workspaces/${workspaceId}/analysis-sessions/${sessionId}`,
      headers: { cookie },
    });
    expect(stale.json()).toMatchObject({
      session: {
        stale: true,
        sources: [
          {
            kind: "context",
            snapshotId: contextRun!.id,
            sourceGeneration: 1,
            revision: pinnedRevision,
          },
          { kind: "code", availability: "unavailable" },
        ],
      },
      findings: [
        { id: findingId, summary: "Only context evidence was available." },
      ],
    });
    expect(
      await database.db
        .select()
        .from(analysisSessionSources)
        .where(eq(analysisSessionSources.analysisSessionId, sessionId)),
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          contextIndexRunId: contextRun!.id,
          sourceGeneration: 1,
          revision: pinnedRevision,
        }),
      ]),
    );
    const [persistedStaleSession] = await database.db
      .select()
      .from(analysisSessions)
      .where(eq(analysisSessions.id, sessionId));
    expect(persistedStaleSession!.staleAt).toBeInstanceOf(Date);

    await database.db
      .update(repositoryConnections)
      .set({ sourceGeneration: 1, currentRevision: pinnedRevision })
      .where(eq(repositoryConnections.id, contextConnection!.id));
    const restored = await app.inject({
      method: "GET",
      url: `/api/workspaces/${workspaceId}/analysis-sessions/${sessionId}`,
      headers: { cookie },
    });
    expect(restored.json()).toMatchObject({ session: { stale: true } });
    expect(
      (
        await database.db
          .select()
          .from(analysisSessions)
          .where(eq(analysisSessions.id, sessionId))
      )[0]!.staleAt,
    ).toEqual(persistedStaleSession!.staleAt);

    const disabled = await app.inject({
      method: "POST",
      url: `/api/workspaces/${otherWorkspaceId}/analysis-sessions`,
      headers: { cookie: otherCookie, origin },
      payload,
    });
    expect(disabled.statusCode).toBe(400);
    expect(disabled.json()).toMatchObject({
      error: { code: "capability_disabled" },
    });
    const targeted = await app.inject({
      method: "POST",
      url: `/api/workspaces/${workspaceId}/analysis-sessions`,
      headers: { cookie, origin },
      payload: {
        ...payload,
        requestedByUserId: crypto.randomUUID(),
        revision: pinnedRevision,
        snapshotId: contextRun!.id,
        job: {},
        fail: true,
      },
    });
    expect(targeted.statusCode).toBe(400);
    expect(
      await database.db
        .select()
        .from(analysisSessions)
        .where(eq(analysisSessions.workspaceId, workspaceId)),
    ).toHaveLength(1);
  });

  test("analysis cancellation and retry append ordered lifecycle events and reject reused transitions", async () => {
    const cookie = await signIn();
    const workspaceId = (
      await app.inject({
        method: "POST",
        url: "/api/workspaces",
        headers: { cookie, origin },
        payload: {
          name: "Analysis lifecycle",
          slug: "analysis-lifecycle",
          capabilities: ["core"],
        },
      })
    ).json<{ id: string }>().id;
    const [user] = await database.db
      .select()
      .from(users)
      .where(eq(users.email, "admin@example.com"));
    const create = (instruction: string) =>
      app.inject({
        method: "POST",
        url: `/api/workspaces/${workspaceId}/analysis-sessions`,
        headers: { cookie, origin },
        payload: {
          origin: { kind: "task", taskId: "task-13" },
          instruction,
          capabilities: ["core"],
        },
      });

    const cancellable = await create("Cancel this analysis");
    const cancelledId = cancellable.json<{ session: { id: string } }>().session
      .id;
    const cancelled = await app.inject({
      method: "POST",
      url: `/api/workspaces/${workspaceId}/analysis-sessions/${cancelledId}/cancel`,
      headers: { cookie, origin },
      payload: { reason: "No longer needed" },
    });
    expect(cancelled.statusCode, cancelled.body).toBe(200);
    expect(cancelled.json()).toMatchObject({
      session: {
        status: "cancelled",
        cancellation: {
          requestedByUserId: user!.id,
          reason: "No longer needed",
        },
        completedAt: expect.any(String),
      },
    });
    expect(
      await database.db
        .select()
        .from(analysisSessionAttempts)
        .where(eq(analysisSessionAttempts.analysisSessionId, cancelledId)),
    ).toMatchObject([{ status: "cancelled", completedAt: expect.any(Date) }]);
    expect(
      (
        await database.db
          .select()
          .from(analysisSessionEvents)
          .where(eq(analysisSessionEvents.analysisSessionId, cancelledId))
          .orderBy(asc(analysisSessionEvents.sequence))
      ).map(({ sequence, payload }) => ({ sequence, payload })),
    ).toEqual([
      {
        sequence: 1,
        payload: {
          type: "lifecycle",
          status: "queued",
          message: "Analysis queued",
        },
      },
      {
        sequence: 2,
        payload: {
          type: "lifecycle",
          status: "cancelled",
          message: "Analysis cancelled",
        },
      },
    ]);
    expect(
      (
        await app.inject({
          method: "POST",
          url: `/api/workspaces/${workspaceId}/analysis-sessions/${cancelledId}/cancel`,
          headers: { cookie, origin },
          payload: {},
        })
      ).statusCode,
    ).toBe(409);
    expect(
      (
        await app.inject({
          method: "POST",
          url: `/api/workspaces/${workspaceId}/analysis-sessions/${cancelledId}/retry`,
          headers: { cookie, origin },
          payload: {},
        })
      ).statusCode,
    ).toBe(409);

    const failed = await create("Retry this analysis");
    const failedId = failed.json<{ session: { id: string } }>().session.id;
    const completedAt = new Date();
    await database.db
      .update(analysisSessions)
      .set({
        status: "failed",
        errorCode: "agent_unavailable",
        errorMessage: "Agent unavailable",
        errorRetryable: false,
        completedAt,
        updatedAt: completedAt,
      })
      .where(eq(analysisSessions.id, failedId));
    await database.db
      .update(analysisSessionAttempts)
      .set({
        status: "failed",
        errorCode: "agent_unavailable",
        errorMessage: "Agent unavailable",
        errorRetryable: false,
        completedAt,
        updatedAt: completedAt,
      })
      .where(eq(analysisSessionAttempts.analysisSessionId, failedId));
    await database.db.insert(analysisSessionFindings).values({
      id: crypto.randomUUID(),
      workspaceId,
      analysisSessionId: failedId,
      ordinal: 1,
      title: "Preserved finding",
      summary: "This finding survives retries.",
      evidenceReferences: [],
      evidenceCoverage: {
        level: "none",
        availableSources: [],
        unavailableSources: [
          { source: "context", reason: "context repository is not configured" },
          { source: "code", reason: "code repository is not configured" },
        ],
        evidenceCount: 0,
      },
      uncertainty: "high",
      relationships: [],
      executionProvenance: fakeExecutionProvenance,
    });
    const failedDetail = await app.inject({
      method: "GET",
      url: `/api/workspaces/${workspaceId}/analysis-sessions/${failedId}`,
      headers: { cookie },
    });
    expect(failedDetail.json()).toMatchObject({
      session: {
        status: "failed",
        error: {
          code: "agent_unavailable",
          message: "Agent unavailable",
          retryable: false,
        },
      },
      findings: [{ title: "Preserved finding" }],
    });
    expect(
      (
        await app.inject({
          method: "POST",
          url: `/api/workspaces/${workspaceId}/analysis-sessions/${failedId}/retry`,
          headers: { cookie, origin },
          payload: {},
        })
      ).statusCode,
    ).toBe(409);
    await database.db
      .update(analysisSessions)
      .set({ errorRetryable: true })
      .where(eq(analysisSessions.id, failedId));
    await database.db
      .update(analysisSessionAttempts)
      .set({ errorRetryable: true })
      .where(eq(analysisSessionAttempts.analysisSessionId, failedId));
    const retried = await app.inject({
      method: "POST",
      url: `/api/workspaces/${workspaceId}/analysis-sessions/${failedId}/retry`,
      headers: { cookie, origin },
      payload: {},
    });
    expect(retried.statusCode, retried.body).toBe(202);
    expect(retried.json()).toMatchObject({
      session: {
        id: failedId,
        status: "queued",
        attemptCount: 2,
        error: null,
        completedAt: null,
      },
    });
    expect(
      await database.db
        .select()
        .from(analysisSessionAttempts)
        .where(eq(analysisSessionAttempts.analysisSessionId, failedId))
        .orderBy(asc(analysisSessionAttempts.attemptNumber)),
    ).toMatchObject([
      { attemptNumber: 1, status: "failed", errorCode: "agent_unavailable" },
      { attemptNumber: 2, status: "queued", errorCode: null },
    ]);
    expect(
      await database.db
        .select()
        .from(analysisSessionFindings)
        .where(eq(analysisSessionFindings.analysisSessionId, failedId)),
    ).toMatchObject([{ title: "Preserved finding" }]);
    const retryEvents = await database.db
      .select()
      .from(analysisSessionEvents)
      .where(eq(analysisSessionEvents.analysisSessionId, failedId))
      .orderBy(asc(analysisSessionEvents.sequence));
    expect(
      retryEvents.map(({ sequence, payload }) => ({ sequence, payload })),
    ).toEqual([
      {
        sequence: 1,
        payload: {
          type: "lifecycle",
          status: "queued",
          message: "Analysis queued",
        },
      },
      {
        sequence: 2,
        payload: {
          type: "lifecycle",
          status: "queued",
          message: "Analysis retry queued",
        },
      },
    ]);
    expect(
      (
        await app.inject({
          method: "POST",
          url: `/api/workspaces/${workspaceId}/analysis-sessions/${failedId}/retry`,
          headers: { cookie, origin },
          payload: {},
        })
      ).statusCode,
    ).toBe(409);
    const jobs = await database.db
      .select()
      .from(jobOutbox)
      .where(eq(jobOutbox.queue, "analysis-session"))
      .orderBy(asc(jobOutbox.createdAt));
    expect(jobs).toHaveLength(3);
    expect(jobs.at(-1)?.payload).toMatchObject({
      analysisSessionId: failedId,
      attemptNumber: 2,
      action: "engineering.use",
    });
    expect(JSON.stringify(jobs)).not.toContain("Retry this analysis");
  });

  test("cancelling a running analysis records one request without terminating buffered work", async () => {
    const cookie = await signIn();
    const workspaceId = (
      await app.inject({
        method: "POST",
        url: "/api/workspaces",
        headers: { cookie, origin },
        payload: {
          name: "Running cancellation",
          slug: "running-cancellation",
          capabilities: ["core"],
        },
      })
    ).json<{ id: string }>().id;
    const [user] = await database.db
      .select()
      .from(users)
      .where(eq(users.email, "admin@example.com"));
    const created = await app.inject({
      method: "POST",
      url: `/api/workspaces/${workspaceId}/analysis-sessions`,
      headers: { cookie, origin },
      payload: {
        origin: { kind: "task", taskId: "task-13" },
        instruction: "Preserve partial output",
        capabilities: ["core"],
      },
    });
    const sessionId = created.json<{ session: { id: string } }>().session.id;
    const startedAt = new Date();
    await database.db
      .update(analysisSessions)
      .set({ status: "running", startedAt, updatedAt: startedAt })
      .where(eq(analysisSessions.id, sessionId));
    await database.db
      .update(analysisSessionAttempts)
      .set({ status: "running", startedAt, updatedAt: startedAt })
      .where(eq(analysisSessionAttempts.analysisSessionId, sessionId));

    const cancelled = await app.inject({
      method: "POST",
      url: `/api/workspaces/${workspaceId}/analysis-sessions/${sessionId}/cancel`,
      headers: { cookie, origin },
      payload: { reason: "Stop after buffered output" },
    });

    expect(cancelled.statusCode, cancelled.body).toBe(200);
    expect(cancelled.json()).toMatchObject({
      session: {
        status: "running",
        cancellation: {
          requestedAt: expect.any(String),
          requestedByUserId: user!.id,
          reason: "Stop after buffered output",
        },
        completedAt: null,
      },
    });
    expect(
      await database.db
        .select()
        .from(analysisSessions)
        .where(eq(analysisSessions.id, sessionId)),
    ).toMatchObject([
      {
        status: "running",
        cancellationRequestedAt: expect.any(Date),
        cancellationRequestedByUserId: user!.id,
        cancellationReason: "Stop after buffered output",
        completedAt: null,
      },
    ]);
    expect(
      await database.db
        .select()
        .from(analysisSessionAttempts)
        .where(eq(analysisSessionAttempts.analysisSessionId, sessionId)),
    ).toMatchObject([{ status: "running", completedAt: null }]);
    expect(
      (
        await database.db
          .select()
          .from(analysisSessionEvents)
          .where(eq(analysisSessionEvents.analysisSessionId, sessionId))
          .orderBy(asc(analysisSessionEvents.sequence))
      ).map(({ sequence, type, payload }) => ({ sequence, type, payload })),
    ).toEqual([
      {
        sequence: 1,
        type: "lifecycle",
        payload: {
          type: "lifecycle",
          status: "queued",
          message: "Analysis queued",
        },
      },
      {
        sequence: 2,
        type: "progress",
        payload: { type: "progress", message: "Cancellation requested" },
      },
    ]);
    expect(
      await database.db
        .select()
        .from(auditEvents)
        .where(
          eq(auditEvents.action, "analysis_session.cancellation_requested"),
        ),
    ).toMatchObject([
      {
        workspaceId,
        actorId: user!.id,
        targetId: sessionId,
        outcome: "succeeded",
        metadata: { reason: "Stop after buffered output" },
      },
    ]);
    expect(
      (
        await app.inject({
          method: "POST",
          url: `/api/workspaces/${workspaceId}/analysis-sessions/${sessionId}/cancel`,
          headers: { cookie, origin },
          payload: {},
        })
      ).statusCode,
    ).toBe(409);
  });

  test("only the invited account can accept a workspace role once while the inviter can manage members", async () => {
    const owner = { origin, cookie: await signIn() };
    const email = "writer@example.com";
    const writer = { origin, cookie: await signIn(email) };
    await database.db
      .update(users)
      .set({ name: "Writer" })
      .where(eq(users.email, email));
    const manager = { origin, cookie: await signIn("manager@example.com") };
    const created = await app.inject({
      method: "POST",
      url: "/api/workspaces",
      headers: owner,
      payload: {
        name: "Garden",
        slug: "garden",
        capabilities: ["core", "product"],
      },
    });
    const workspaceId = created.json().id;
    const base = `/api/workspaces/${workspaceId}`;
    const added = await app.inject({
      method: "POST",
      url: `${base}/members`,
      headers: owner,
      payload: { email: "manager@example.com", roles: ["admin"] },
    });
    expect(added.statusCode, added.body).toBe(201);
    expect(added.json()).not.toHaveProperty("email");
    const roster = await app.inject({ url: `${base}/members`, headers: owner });
    expect(roster.statusCode).toBe(200);
    expect(roster.body).not.toContain("manager@example.com");
    await database.db.insert(federationHandles).values({
      handle: "manager",
      origin: "https://team.example",
      userId: added.json().id,
      personalActorId: crypto.randomUUID(),
      enabled: false,
      signingKeyEncrypted: "",
    });
    const identities = await app.inject({
      url: `${base}/member-identities`,
      headers: owner,
    });
    expect(identities.statusCode, identities.body).toBe(200);
    expect(identities.json()).toContainEqual({
      id: added.json().id,
      name: added.json().name,
      handle: "@manager@team.example",
    });
    expect(identities.body).not.toContain("manager@example.com");
    await database.db
      .update(users)
      .set({ isAdministrator: false, name: "manager@example.com" })
      .where(eq(users.email, "manager@example.com"));
    const search = (headers: typeof owner, query: string, roster = false) =>
      app.inject({
        method: "POST",
        url: `${base}/member-options`,
        headers,
        payload: { query, roster },
      });
    expect((await search(writer, email)).statusCode).toBe(404);
    expect((await search(manager, "writer")).json()).toEqual([]);
    expect((await search(owner, "manager")).json()).toEqual([]);
    const candidates = (await search(owner, "writer")).json();
    expect(candidates).toEqual([
      {
        id: expect.any(String),
        name: "Writer",
        pending: false,
      },
    ]);
    expect((await search(manager, email)).json()).toEqual(candidates);
    expect((await search(manager, email, true)).json()).toEqual([]);
    expect((await search(manager, "manager@", true)).json()).toEqual([]);
    expect((await search(manager, "MANAGER@example.com", true)).json()).toEqual(
      [{ id: added.json().id, name: "Workspace member", pending: false }],
    );
    expect((await search(writer, "manager@example.com", true)).statusCode).toBe(
      404,
    );
    const assistance = {
      requester: "manager@example.com",
      runId: crypto.randomUUID(),
      revision: pinnedRevision,
      sources: ["context/product/features/refunds.md"],
    };
    const [historical] = await database.db
      .insert(auditEvents)
      .values({
        workspaceId,
        actorId: added.json().id,
        action: "context_draft.assisted",
        targetType: "context_draft",
        targetId: crypto.randomUUID(),
        outcome: "succeeded",
        requestId: "historical-assistance",
        metadata: { assistance },
      })
      .returning();
    const activity = await app.inject({
      url: `${base}/activity`,
      headers: owner,
    });
    expect(activity.statusCode, activity.body).toBe(200);
    expect(activity.body).not.toContain(assistance.requester);
    expect(activity.json()).toContainEqual(
      expect.objectContaining({
        id: historical!.id,
        metadata: {
          assistance: { ...assistance, requester: "Workspace member" },
        },
      }),
    );
    for (const [path, status] of [
      ["members", 404],
      ["invitations", 409],
    ] as const) {
      const stale = await app.inject({
        method: "POST",
        url: `${base}/${path}`,
        headers: manager,
        payload: { email, userId: added.json().id, roles: ["viewer"] },
      });
      expect(stale.statusCode).toBe(status);
    }
    const invite = (headers: typeof owner) =>
      app.inject({
        method: "POST",
        url: `${base}/invitations`,
        headers,
        payload: { userId: candidates[0].id, roles: ["product_owner"] },
      });
    const list = async (headers: typeof owner) =>
      (
        await app.inject({
          method: "GET",
          url: "/api/workspace-invitations",
          headers,
        })
      ).json();
    const accept = (id: string, headers = writer) =>
      app.inject({
        method: "POST",
        url: `${base}/invitations/${id}/accept`,
        headers,
      });
    expect((await invite(manager)).statusCode).toBe(204);
    expect((await search(manager, "writer")).json()).toEqual([
      { ...candidates[0], pending: true },
    ]);
    expect(await list(owner)).toEqual([]);
    const [preview] = await list(writer);
    expect(preview).toMatchObject({
      workspaceId,
      name: "Garden",
      slug: "garden",
      roles: ["product_owner"],
      invitedBy: "Workspace member",
    });
    expect((await accept(preview.id, owner)).statusCode).toBe(404);
    expect(
      (
        await app.inject({
          method: "DELETE",
          url: `${base}/members/${added.json().id}`,
          headers: owner,
        })
      ).statusCode,
    ).toBe(204);
    expect((await accept(preview.id)).statusCode).toBe(404);
    const access = async () =>
      (
        await app.inject({
          method: "GET",
          url: "/api/workspaces",
          headers: writer,
        })
      ).json();
    expect(await access()).toEqual([]);
    expect(
      (
        await app.inject({
          method: "POST",
          url: `${base}/members`,
          headers: owner,
          payload: { email: "manager@example.com", roles: ["admin"] },
        })
      ).statusCode,
    ).toBe(201);
    expect(await list(writer)).toEqual([]);
    expect((await accept(preview.id)).statusCode).toBe(404);
    expect((await invite(manager)).statusCode).toBe(204);
    const [beforeSuspension] = await list(writer);
    for (const suspended of [true, false]) {
      const change = await app.inject({
        method: "PATCH",
        url: `/api/admin/users/${added.json().id}`,
        headers: owner,
        payload: { suspension: { suspended, reason: "Account review" } },
      });
      expect(change.statusCode).toBe(200);
    }
    expect(await list(writer)).toEqual([]);
    expect((await accept(beforeSuspension.id)).statusCode).toBe(404);
    expect((await invite(writer)).statusCode).toBe(404);
    expect((await invite(owner)).statusCode).toBe(204);
    const [revoked] = await list(writer);
    expect(
      (
        await app.inject({
          method: "POST",
          url: `${base}/invitations/revoke`,
          headers: owner,
          payload: { email },
        })
      ).statusCode,
    ).toBe(204);
    expect((await accept(revoked.id)).statusCode).toBe(404);
    expect((await invite(owner)).statusCode).toBe(204);
    const [expired] = await list(writer);
    await database.db.execute(
      sql`update workspace_invitations set created_at=now()-interval '168 hours' where id=${expired.id}`,
    );
    expect(await list(writer)).toEqual([]);
    expect((await accept(expired.id)).statusCode).toBe(404);
    expect((await invite(owner)).statusCode).toBe(204);
    const [fresh] = await list(writer);
    const { revision } = (
      await app.inject({
        method: "GET",
        url: "/api/admin/invitations",
        headers: owner,
      })
    ).json();
    const pause = (paused: boolean, revision: number) =>
      app.inject({
        method: "PUT",
        url: "/api/admin/invitations/policy",
        headers: owner,
        payload: { paused, revision },
      });
    expect((await pause(true, revision)).statusCode).toBe(204);
    try {
      expect((await invite(owner)).statusCode).toBe(403);
      expect((await accept(fresh.id)).statusCode).toBe(403);
      expect(await access()).toEqual([]);
    } finally {
      expect((await pause(false, revision + 1)).statusCode).toBe(204);
    }
    const results = await Promise.all([accept(fresh.id), accept(fresh.id)]);
    expect(results.map((r) => r.statusCode).sort()).toEqual([204, 404]);
    expect(await list(writer)).toEqual([]);
    expect(await access()).toEqual([
      expect.objectContaining({ id: workspaceId, roles: ["product_owner"] }),
    ]);
  });

  test("owners manage members while role and capability policy remains authoritative", async () => {
    const ownerCookie = await signIn();
    await signIn("member@example.com");
    const member = (
      await database.db
        .select()
        .from(users)
        .where(eq(users.email, "member@example.com"))
    )[0]!;
    const created = await app.inject({
      method: "POST",
      url: "/api/workspaces",
      headers: { cookie: ownerCookie, origin },
      payload: {
        name: "Policy",
        slug: "policy",
        capabilities: ["core", "product", "design", "delivery"],
      },
    });
    const workspaceId = created.json<{ id: string }>().id;

    const added = await app.inject({
      method: "POST",
      url: `/api/workspaces/${workspaceId}/members`,
      headers: { cookie: ownerCookie, origin },
      payload: { email: " Member@Example.com ", roles: ["viewer"] },
    });
    expect(added.statusCode).toBe(201);
    expect(added.json()).toMatchObject({ id: member.id, roles: ["viewer"] });
    const duplicate = await app.inject({
      method: "POST",
      url: `/api/workspaces/${workspaceId}/members`,
      headers: { cookie: ownerCookie, origin },
      payload: { email: "member@example.com", roles: ["viewer"] },
    });
    expect(duplicate.statusCode).toBe(409);

    const memberCookie = await signIn("member@example.com");
    expect(
      (
        await app.inject({
          method: "GET",
          url: `/api/workspaces/${workspaceId}/modules/product`,
          headers: { cookie: memberCookie },
        })
      ).statusCode,
    ).toBe(403);

    const changed = await app.inject({
      method: "PATCH",
      url: `/api/workspaces/${workspaceId}/members/${member.id}`,
      headers: { cookie: ownerCookie, origin },
      payload: {
        roles: ["product_owner", "designer"],
        expectedRoles: ["viewer"],
      },
    });
    expect(changed.statusCode).toBe(200);
    expect(
      (
        await app.inject({
          method: "GET",
          url: `/api/workspaces/${workspaceId}/modules/product`,
          headers: { cookie: memberCookie },
        })
      ).statusCode,
    ).toBe(200);
    expect(
      (
        await app.inject({
          method: "GET",
          url: `/api/workspaces/${workspaceId}/modules/design`,
          headers: { cookie: memberCookie },
        })
      ).statusCode,
    ).toBe(200);
    const stale = await app.inject({
      method: "PATCH",
      url: `/api/workspaces/${workspaceId}/members/${member.id}`,
      headers: { cookie: ownerCookie, origin },
      payload: { roles: ["viewer"], expectedRoles: ["viewer"] },
    });
    expect(stale.statusCode).toBe(409);
    const outsiderCookie = await signIn("outsider@example.com");
    const outsiderWorkspace = await app.inject({
      method: "POST",
      url: "/api/workspaces",
      headers: { cookie: outsiderCookie, origin },
      payload: { name: "Other", slug: "other", capabilities: ["core"] },
    });
    expect(
      (
        await app.inject({
          method: "GET",
          url: `/api/workspaces/${outsiderWorkspace.json<{ id: string }>().id}/members`,
          headers: { cookie: memberCookie },
        })
      ).statusCode,
    ).toBe(404);

    const removed = await app.inject({
      method: "DELETE",
      url: `/api/workspaces/${workspaceId}/members/${member.id}`,
      headers: { cookie: ownerCookie, origin },
    });
    expect(removed.statusCode).toBe(204);
    const audits = await database.db
      .select()
      .from(auditEvents)
      .where(eq(auditEvents.workspaceId, workspaceId));
    expect(audits.map((event) => event.action)).toEqual([
      "workspace.created",
      "workspace.member_added",
      "workspace.member_role_changed",
      "workspace.member_removed",
    ]);
  });

  test("a workspace cannot lose its final admin", async () => {
    const cookie = await signIn();
    const created = await app.inject({
      method: "POST",
      url: "/api/workspaces",
      headers: { cookie, origin },
      payload: { name: "Owned", slug: "owned", capabilities: ["core"] },
    });
    const workspaceId = created.json<{ id: string }>().id;
    const admin = (
      await database.db
        .select()
        .from(users)
        .where(eq(users.email, "admin@example.com"))
    )[0]!;

    const expanded = await app.inject({
      method: "PATCH",
      url: `/api/workspaces/${workspaceId}/members/${admin.id}`,
      headers: { cookie, origin },
      payload: { roles: ["engineer", "admin"], expectedRoles: ["admin"] },
    });
    expect(expanded.statusCode).toBe(200);
    const demoted = await app.inject({
      method: "PATCH",
      url: `/api/workspaces/${workspaceId}/members/${admin.id}`,
      headers: { cookie, origin },
      payload: { roles: ["engineer"], expectedRoles: ["engineer", "admin"] },
    });
    expect(demoted.statusCode).toBe(409);
    expect(demoted.json()).toMatchObject({
      error: {
        code: "last_admin",
        message: "A workspace must retain at least one admin",
      },
    });

    const response = await app.inject({
      method: "DELETE",
      url: `/api/workspaces/${workspaceId}/members/${admin.id}`,
      headers: { cookie, origin },
    });
    expect(response.statusCode).toBe(409);
    expect(response.json()).toMatchObject({
      error: {
        code: "last_admin",
        message: "A workspace must retain at least one admin",
      },
    });
    expect(
      await database.db
        .select()
        .from(workspaceMemberships)
        .where(eq(workspaceMemberships.workspaceId, workspaceId)),
    ).toMatchObject([{ roles: ["engineer", "admin"] }]);
  });

  test("additional application connections can be managed independently of the primary", async () => {
    const cookie = await signIn();
    const headers = { cookie, origin };
    const workspace = await app.inject({
      method: "POST",
      url: "/api/workspaces",
      headers,
      payload: {
        name: "Applications",
        slug: "applications",
        capabilities: ["core"],
      },
    });
    const base = `/api/workspaces/${workspace.json().id}/repositories`;
    const clientId = crypto.randomUUID();
    const apiId = crypto.randomUUID();
    for (const [key, name] of [
      ["context", "context"],
      ["primary_application", "server"],
      [clientId, "client"],
      [apiId, "api"],
    ]) {
      const saved = await app.inject({
        method: "PUT",
        url: `${base}/${key}`,
        headers,
        payload: { url: `https://git.example/${name}.git`, ref: "main" },
      });
      expect(saved.statusCode, saved.body).toBe(202);
    }
    const listed = await app.inject({ method: "GET", url: base, headers });
    expect(listed.json()).toHaveLength(4);
    expect(listed.json()).toContainEqual(
      expect.objectContaining({ id: clientId, kind: "application" }),
    );
    const removed = await app.inject({
      method: "DELETE",
      url: `${base}/${clientId}`,
      headers,
    });
    expect(removed.statusCode).toBe(204);
    const resurrected = await app.inject({
      method: "PUT",
      url: `${base}/${clientId}`,
      headers,
      payload: { url: "https://git.example/replacement.git", ref: "main" },
    });
    expect(resurrected.statusCode, resurrected.body).toBe(409);
    const remaining = await app.inject({ method: "GET", url: base, headers });
    expect(remaining.json()).toHaveLength(3);
    expect(remaining.json()).toContainEqual(
      expect.objectContaining({ id: apiId, kind: "application" }),
    );
  });

  test("owners manage repository connections without exposing credentials", async () => {
    const ownerCookie = await signIn();
    const created = await app.inject({
      method: "POST",
      url: "/api/workspaces",
      headers: { cookie: ownerCookie, origin },
      payload: { name: "Sources", slug: "sources", capabilities: ["core"] },
    });
    const workspaceId = created.json<{ id: string }>().id;
    await signIn("viewer@example.com");
    const viewer = (
      await database.db
        .select()
        .from(users)
        .where(eq(users.email, "viewer@example.com"))
    )[0]!;
    await database.db
      .insert(workspaceMemberships)
      .values({ workspaceId, userId: viewer.id, roles: ["viewer"] });
    const viewerCookie = await signIn("viewer@example.com");
    const secret = "repository-token-that-must-not-leak";

    const denied = await app.inject({
      method: "PUT",
      url: `/api/workspaces/${workspaceId}/repositories/context`,
      headers: { cookie: ownerCookie, origin },
      payload: {
        url: "https://git.example/context.git",
        ref: "main",
        credential: { token: secret },
      },
    });
    expect(denied.statusCode).toBe(404);
    await app.inject({
      method: "PUT",
      url: `/api/workspaces/${workspaceId}/git-forge`,
      headers: { cookie: ownerCookie, origin },
      payload: { baseUrl: "https://git.example", token: "service-token" },
    });
    forgejoRepositories = [
      {
        id: 21,
        fullName: "team/context",
        cloneUrl: "https://git.example/context.git",
        public: true,
        defaultBranch: "main",
        permissions: { push: true, admin: true },
      },
    ];
    const saved = await app.inject({
      method: "PUT",
      url: `/api/workspaces/${workspaceId}/repositories/context`,
      headers: { cookie: ownerCookie, origin },
      payload: {
        url: "https://git.example/context.git",
        ref: "main",
        credential: { username: "git", token: secret },
      },
    });
    expect(saved.statusCode).toBe(202);
    expect(saved.body).not.toContain(secret);
    expect(saved.json()).toMatchObject({
      workspaceId,
      kind: "context",
      status: "never_synchronized",
      revision: null,
    });

    const updateDescription = (
      cookie: string,
      previousDescription: string | null,
    ) =>
      app.inject({
        method: "PUT",
        url: `/api/workspaces/${workspaceId}/repositories/context/description`,
        headers: { cookie, origin },
        payload: {
          connectionId: saved.json().id,
          url: "https://git.example/context.git",
          previousDescription,
          description: "Shared product decisions",
        },
      });
    expect((await updateDescription(viewerCookie, null)).statusCode).toBe(403);
    expect((await updateDescription(ownerCookie, null)).statusCode).toBe(204);
    expect((await updateDescription(ownerCookie, null)).statusCode).toBe(409);

    const listed = await app.inject({
      method: "GET",
      url: `/api/workspaces/${workspaceId}/repositories`,
      headers: { cookie: viewerCookie },
    });
    expect(listed.statusCode).toBe(200);
    expect(listed.body).not.toContain(secret);
    expect(listed.json()).toMatchObject([
      {
        kind: "context",
        url: "https://git.example/context.git",
        description: "Shared product decisions",
      },
    ]);
    expect(
      (
        await app.inject({
          method: "PUT",
          url: `/api/workspaces/${workspaceId}/repositories/primary_application`,
          headers: { cookie: viewerCookie, origin },
          payload: { url: "https://git.example/app.git", ref: "main" },
        })
      ).statusCode,
    ).toBe(403);

    const [stored] = await database.db.select().from(repositoryConnections);
    expect(stored?.pendingCredentialEncrypted).toBeTruthy();
    expect(stored).toMatchObject({
      url: null,
      ref: null,
      pendingUrl: "https://git.example/context.git",
      pendingRef: "main",
    });
    expect(JSON.stringify(stored)).not.toContain(secret);
    const audits = await database.db
      .select()
      .from(auditEvents)
      .where(eq(auditEvents.workspaceId, workspaceId));
    const outbox = await database.db
      .select()
      .from(jobOutbox)
      .where(eq(jobOutbox.queue, "repository-synchronize"));
    expect(JSON.stringify(audits)).not.toContain(secret);
    expect(JSON.stringify(outbox)).not.toContain(secret);
    expect(outbox).toHaveLength(1);

    const updated = await app.inject({
      method: "PUT",
      url: `/api/workspaces/${workspaceId}/repositories/context`,
      headers: { cookie: ownerCookie, origin },
      payload: { url: "https://git.example/context.git", ref: "stable" },
    });
    expect(updated.statusCode).toBe(202);
    expect(updated.json()).toMatchObject({
      ref: "stable",
      description: "Shared product decisions",
    });
    const replacement = await app.inject({
      method: "PUT",
      url: `/api/workspaces/${workspaceId}/repositories/context`,
      headers: { cookie: ownerCookie, origin },
      payload: { url: "https://git.example/replacement.git", ref: "main" },
    });
    expect(replacement.statusCode).toBe(202);
    expect(replacement.json().description).toBeNull();
    expect((await updateDescription(ownerCookie, null)).statusCode).toBe(409);
    const deleteUrl = `/api/workspaces/${workspaceId}/repositories/context`;
    for (const query of [
      `connectionId=${saved.json().id}`,
      `generation=${saved.json().generation}`,
    ]) {
      const partial = await app.inject({
        method: "DELETE",
        url: `${deleteUrl}?${query}`,
        headers: { cookie: ownerCookie, origin },
      });
      expect(partial.statusCode, partial.body).toBe(400);
    }
    const staleRemoval = await app.inject({
      method: "DELETE",
      url: `${deleteUrl}?connectionId=${saved.json().id}&generation=${saved.json().generation}`,
      headers: { cookie: ownerCookie, origin },
    });
    expect(staleRemoval.statusCode, staleRemoval.body).toBe(409);
    expect(
      (
        await app.inject({
          method: "DELETE",
          url: `${deleteUrl}?connectionId=${replacement.json().id}&generation=${replacement.json().generation}`,
          headers: { cookie: ownerCookie, origin },
        })
      ).statusCode,
    ).toBe(204);
    expect(
      (
        await app.inject({
          method: "GET",
          url: `/api/workspaces/${workspaceId}/repositories`,
          headers: { cookie: ownerCookie },
        })
      ).json(),
    ).toEqual([]);
    expect(
      await database.db.select().from(repositoryConnections),
    ).toMatchObject([
      {
        credentialEncrypted: null,
        pendingCredentialEncrypted: null,
        deletedAt: expect.any(Date),
      },
    ]);
  });

  test("only owners test and save Forgejo credentials while viewers can read the public connection", async () => {
    const ownerCookie = await signIn();
    const workspaceId = (
      await app.inject({
        method: "POST",
        url: "/api/workspaces",
        headers: { cookie: ownerCookie, origin },
        payload: { name: "Forgejo", slug: "forgejo", capabilities: ["core"] },
      })
    ).json<{ id: string }>().id;
    await signIn("viewer@example.com");
    const [viewer] = await database.db
      .select()
      .from(users)
      .where(eq(users.email, "viewer@example.com"));
    await database.db
      .insert(workspaceMemberships)
      .values({ workspaceId, userId: viewer!.id, roles: ["viewer"] });
    const viewerCookie = await signIn("viewer@example.com");
    const token = "forgejo-token-that-must-not-leak";

    const tested = await app.inject({
      method: "POST",
      url: `/api/workspaces/${workspaceId}/git-forge/test`,
      headers: { cookie: ownerCookie, origin },
      payload: { baseUrl: "https://forge.example.test/", token },
    });
    expect(tested.statusCode, tested.body).toBe(200);
    expect(tested.json()).toEqual({ id: 42, username: "acceptance" });
    expect(await database.db.select().from(gitForgeConnections)).toHaveLength(
      0,
    );
    expect(
      (
        await app.inject({
          method: "POST",
          url: `/api/workspaces/${workspaceId}/git-forge/test`,
          headers: { cookie: viewerCookie, origin },
          payload: { baseUrl: "https://forge.example.test", token },
        })
      ).statusCode,
    ).toBe(403);

    const saved = await app.inject({
      method: "PUT",
      url: `/api/workspaces/${workspaceId}/git-forge`,
      headers: { cookie: ownerCookie, origin },
      payload: { baseUrl: "https://forge.example.test/", token },
    });
    expect(saved.statusCode, saved.body).toBe(200);
    expect(saved.body).not.toContain(token);
    expect(saved.json()).toMatchObject({
      workspaceId,
      baseUrl: "https://forge.example.test",
      account: forgejoAccount,
      status: "current",
      errorCode: null,
      credentialConfigured: true,
      generation: 1,
    });
    expect(Object.keys(saved.json()).sort()).toEqual(
      [
        "account",
        "baseUrl",
        "createdAt",
        "credentialConfigured",
        "errorCode",
        "generation",
        "id",
        "provider",
        "status",
        "updatedAt",
        "workspaceId",
      ].sort(),
    );

    const viewed = await app.inject({
      method: "GET",
      url: `/api/workspaces/${workspaceId}/git-forge`,
      headers: { cookie: viewerCookie },
    });
    expect(viewed.statusCode, viewed.body).toBe(200);
    expect(viewed.body).not.toContain(token);
    expect(viewed.json()).toEqual(saved.json());
    expect(
      (
        await app.inject({
          method: "PUT",
          url: `/api/workspaces/${workspaceId}/git-forge`,
          headers: { cookie: viewerCookie, origin },
          payload: { baseUrl: "https://forge.example.test", token },
        })
      ).statusCode,
    ).toBe(403);

    const [stored] = await database.db.select().from(gitForgeConnections);
    expect(stored?.apiTokenEncrypted).toBeTruthy();
    expect(stored?.webhookSecretEncrypted).toBeTruthy();
    expect(JSON.stringify(stored)).not.toContain(token);
    expect(
      Buffer.from(
        decryptRepositoryCredential(
          stored!.webhookSecretEncrypted,
          Buffer.alloc(32, 7).toString("base64"),
        ).token,
        "base64url",
      ),
    ).toHaveLength(32);
    const originalWebhookSecretEncrypted = stored!.webhookSecretEncrypted;
    const updated = await app.inject({
      method: "PUT",
      url: `/api/workspaces/${workspaceId}/git-forge`,
      headers: { cookie: ownerCookie, origin },
      payload: {
        baseUrl: "https://forge.example.test",
        token: "replacement-token",
      },
    });
    expect(updated.statusCode, updated.body).toBe(200);
    expect(updated.json()).toMatchObject({
      id: saved.json<{ id: string }>().id,
      generation: 1,
    });
    const connections = await database.db.select().from(gitForgeConnections);
    expect(connections).toHaveLength(1);
    expect(connections[0]?.webhookSecretEncrypted).toBe(
      originalWebhookSecretEncrypted,
    );
    expect(
      await database.db.select().from(gitForgeWebhookDeliveries),
    ).toHaveLength(0);
  });

  test("managed Forgejo service credentials are not exposed as workspace connections", async () => {
    const cookie = await signIn();
    const created = await app.inject({
      method: "POST",
      url: "/api/workspaces",
      headers: { cookie, origin },
      payload: { name: "Managed", slug: "managed", capabilities: ["core"] },
    });
    const workspaceId = created.json<{ id: string }>().id;
    const secret = "platform-service-secret";
    await database.db.insert(gitForgeConnections).values({
      workspaceId,
      baseUrl: "https://forge.example.test",
      apiTokenEncrypted: encryptRepositoryCredential(
        { token: secret },
        Buffer.alloc(32, 7).toString("base64"),
      ),
      webhookSecretEncrypted: encryptRepositoryCredential(
        { token: "webhook-secret" },
        Buffer.alloc(32, 7).toString("base64"),
      ),
      accountId: 42,
      accountUsername: "platform",
      managed: true,
    });

    const connection = await app.inject({
      method: "GET",
      url: `/api/workspaces/${workspaceId}/git-forge`,
      headers: { cookie },
    });
    const repositories = await app.inject({
      method: "GET",
      url: `/api/workspaces/${workspaceId}/git-forge/repositories`,
      headers: { cookie },
    });
    const disconnected = await app.inject({
      method: "DELETE",
      url: `/api/workspaces/${workspaceId}/git-forge`,
      headers: { cookie, origin },
    });

    expect(connection.statusCode).toBe(404);
    expect(repositories.statusCode).toBe(404);
    expect(disconnected.statusCode).toBe(404);
    expect(await database.db.select().from(gitForgeConnections)).toMatchObject([
      { workspaceId, managed: true },
    ]);
    expect(connection.body + repositories.body).not.toContain(secret);
    expect(forgejoWebhookCalls).toHaveLength(0);
  });

  test.each(["same_url", "different_url"])(
    "direct replacement never inherits a managed credential and preserves the active source until sync: %s",
    async (scenario) => {
      const cookie = await signIn();
      const workspaceId = (
        await app.inject({
          method: "POST",
          url: "/api/workspaces",
          headers: { cookie, origin },
          payload: { name: "Managed", slug: "managed", capabilities: ["core"] },
        })
      ).json<{ id: string }>().id;
      const [provider] = await database.db
        .insert(gitForgeConnections)
        .values({
          workspaceId,
          baseUrl: "https://forge.example.test",
          apiTokenEncrypted: "encrypted",
          webhookSecretEncrypted: "encrypted",
          accountId: 42,
          accountUsername: "platform",
          managed: true,
        })
        .returning();
      const url = "https://forge.example.test/platform/context.git";
      const credentialEncrypted = encryptRepositoryCredential(
        { token: "platform-secret" },
        Buffer.alloc(32, 7).toString("base64"),
      );
      await database.db.insert(repositoryConnections).values({
        workspaceId,
        kind: "context",
        managed: true,
        gitForgeConnectionId: provider!.id,
        externalRepositoryId: 101,
        fullName: "platform/context",
        defaultBranch: "main",
        url,
        ref: "main",
        credentialEncrypted,
        status: "current",
        currentRevision: "a".repeat(40),
      });

      const response = await app.inject({
        method: "PUT",
        url: `/api/workspaces/${workspaceId}/repositories/context`,
        headers: { cookie, origin },
        payload: {
          url:
            scenario === "different_url"
              ? "https://git.example.test/team/context.git"
              : url,
          ref: "main",
        },
      });

      expect(response.statusCode).toBe(202);
      expect(
        await database.db.select().from(repositoryConnections),
      ).toMatchObject([
        {
          managed: true,
          gitForgeConnectionId: provider!.id,
          fullName: "platform/context",
          externalRepositoryId: 101,
          defaultBranch: "main",
          credentialEncrypted,
          pendingCredentialEncrypted: null,
        },
      ]);
      expect(response.json()).toMatchObject({ provider: null });
      expect(response.body).not.toContain("platform-secret");
    },
  );

  test("an owner connection preserves both managed sources and their authenticated callback", async () => {
    const cookie = await signIn();
    const workspaceId = (
      await app.inject({
        method: "POST",
        url: "/api/workspaces",
        headers: { cookie, origin },
        payload: { name: "Managed", slug: "managed", capabilities: ["core"] },
      })
    ).json().id;
    const key = Buffer.alloc(32, 7).toString("base64");
    const [managed] = await database.db
      .insert(gitForgeConnections)
      .values({
        workspaceId,
        baseUrl: "https://platform.example.test",
        apiTokenEncrypted: encryptRepositoryCredential(
          { token: "platform-secret" },
          key,
        ),
        webhookSecretEncrypted: encryptRepositoryCredential(
          { token: "platform-webhook" },
          key,
        ),
        accountId: 7,
        accountUsername: "platform",
        managed: true,
      })
      .returning();
    const sources = await database.db
      .insert(repositoryConnections)
      .values(
        ["context", "primary_application"].map((kind, index) => ({
          workspaceId,
          kind: kind as "context" | "primary_application",
          managed: true,
          gitForgeConnectionId: managed!.id,
          externalRepositoryId: 100 + index,
          fullName: `platform/${kind}`,
          defaultBranch: "main",
          url: `https://platform.example.test/platform/${kind}.git`,
          ref: "main",
          credentialEncrypted: encryptRepositoryCredential(
            { token: "platform-secret" },
            key,
          ),
          status: "current" as const,
          currentRevision: "a".repeat(40),
        })),
      )
      .returning();

    const saved = await app.inject({
      method: "PUT",
      url: `/api/workspaces/${workspaceId}/git-forge`,
      headers: { cookie, origin },
      payload: { baseUrl: "https://owner.example.test", token: "owner-secret" },
    });
    expect(saved.statusCode).toBe(200);
    expect(saved.json().id).not.toBe(managed!.id);
    expect(await database.db.select().from(repositoryConnections)).toEqual(
      sources,
    );
    expect(
      await database.db
        .select()
        .from(gitForgeConnections)
        .where(eq(gitForgeConnections.id, managed!.id)),
    ).toEqual([managed]);
    expect(
      (
        await app.inject({
          method: "GET",
          url: `/api/workspaces/${workspaceId}/git-forge`,
          headers: { cookie },
        })
      ).json().id,
    ).toBe(saved.json().id);

    forgejoRepositories = [
      {
        public: true,
        id: 500,
        fullName: "owner/replacement",
        cloneUrl: "https://owner.example.test/owner/replacement.git",
        defaultBranch: "main",
        permissions: { push: true, admin: true },
      },
    ];
    const selected = await app.inject({
      method: "POST",
      url: `/api/workspaces/${workspaceId}/git-forge/repositories`,
      headers: { cookie, origin },
      payload: { kind: "context", externalRepositoryId: 500 },
    });
    expect(selected.statusCode).toBe(202);
    const [candidate] = await database.db
      .select()
      .from(repositoryConnections)
      .where(eq(repositoryConnections.id, sources[0]!.id));
    expect(candidate).toMatchObject({
      managed: true,
      gitForgeConnectionId: managed!.id,
      credentialEncrypted: sources[0]!.credentialEncrypted,
      pendingGitForgeConnectionId: saved.json().id,
    });
    expect(
      decryptRepositoryCredential(candidate!.pendingCredentialEncrypted!, key)
        .token,
    ).toBe("owner-secret");
    expect(
      await database.db
        .select()
        .from(repositoryConnections)
        .where(eq(repositoryConnections.id, sources[1]!.id)),
    ).toEqual([sources[1]]);
    const payload = JSON.stringify({ zen: "still connected" });
    const callback = await app.inject({
      method: "POST",
      url: `/api/webhooks/git-forge/${managed!.webhookId}`,
      headers: {
        "content-type": "application/json",
        "x-forgejo-delivery": "managed-ping",
        "x-forgejo-event": "ping",
        "x-forgejo-signature": createHmac("sha256", "platform-webhook")
          .update(payload)
          .digest("hex"),
      },
      payload,
    });
    expect(callback.statusCode).toBe(202);
    const changedOwner = await app.inject({
      method: "PUT",
      url: `/api/workspaces/${workspaceId}/git-forge`,
      headers: { cookie, origin },
      payload: {
        baseUrl: "https://other-owner.example.test",
        token: "other-owner-secret",
      },
    });
    expect(changedOwner.statusCode).toBe(200);
    expect(
      await database.db
        .select()
        .from(repositoryConnections)
        .where(eq(repositoryConnections.id, sources[0]!.id)),
    ).toMatchObject([
      {
        managed: true,
        gitForgeConnectionId: managed!.id,
        fullName: sources[0]!.fullName,
        credentialEncrypted: sources[0]!.credentialEncrypted,
        pendingUrl: null,
        status: "current",
      },
    ]);
    expect(
      await database.db
        .select()
        .from(repositoryConnections)
        .where(eq(repositoryConnections.id, sources[1]!.id)),
    ).toEqual([sources[1]]);
    forgejoFailure = new ForgejoError("git_forge_credential_revoked");
    await app.inject({
      method: "GET",
      url: `/api/workspaces/${workspaceId}/git-forge/repositories`,
      headers: { cookie },
    });
    expect(
      await database.db
        .select()
        .from(gitForgeConnections)
        .where(eq(gitForgeConnections.id, managed!.id)),
    ).toEqual([managed]);
  });

  test("disconnecting an external forge connection detaches linked repositories, resets review mode, and preserves managed connections", async () => {
    const cookie = await signIn();
    const workspaceId = (
      await app.inject({
        method: "POST",
        url: "/api/workspaces",
        headers: { cookie, origin },
        payload: {
          name: "Disconnect Forge",
          slug: "disconnect-forge",
          capabilities: ["core"],
        },
      })
    ).json().id;

    expect(
      (
        await app.inject({
          method: "DELETE",
          url: `/api/workspaces/${workspaceId}/forgejo`,
          headers: { cookie, origin },
        })
      ).statusCode,
    ).toBe(404);

    const key = Buffer.alloc(32, 7).toString("base64");
    const [managed] = await database.db
      .insert(gitForgeConnections)
      .values({
        workspaceId,
        baseUrl: "http://forgejo.internal:3000",
        apiTokenEncrypted: encryptRepositoryCredential(
          { token: "platform-token" },
          key,
        ),
        webhookSecretEncrypted: encryptRepositoryCredential(
          { token: "platform-webhook" },
          key,
        ),
        accountId: 1,
        accountUsername: "concord-platform",
        managed: true,
      })
      .returning();

    const saved = await app.inject({
      method: "PUT",
      url: `/api/workspaces/${workspaceId}/git-forge`,
      headers: { cookie, origin },
      payload: {
        baseUrl: "https://external.example.test",
        token: "external-token",
      },
    });
    expect(saved.statusCode).toBe(200);
    expect(saved.json().provider).toBe("forgejo");
    const externalId = saved.json().id;

    await database.db.insert(repositoryConnections).values({
      workspaceId,
      kind: "context",
      managed: false,
      url: "https://external.example.test/team/context.git",
      ref: "main",
      credentialEncrypted: encryptRepositoryCredential(
        { username: "reviewer", token: "external-token" },
        key,
      ),
      gitForgeConnectionId: externalId,
      externalRepositoryId: 77,
      fullName: "team/context",
      defaultBranch: "main",
      status: "current",
      currentRevision: "b".repeat(40),
    });

    const reviewMode = await app.inject({
      method: "PATCH",
      url: `/api/workspaces/${workspaceId}`,
      headers: { cookie, origin },
      payload: { contextPublicationMode: "forge_review" },
    });
    expect(reviewMode.statusCode).toBe(200);
    expect(reviewMode.json().contextPublicationMode).toBe("forge_review");

    const disconnected = await app.inject({
      method: "DELETE",
      url: `/api/workspaces/${workspaceId}/git-forge`,
      headers: { cookie, origin },
    });
    expect(disconnected.statusCode, disconnected.body).toBe(204);

    expect(
      (
        await app.inject({
          method: "GET",
          url: `/api/workspaces/${workspaceId}/git-forge`,
          headers: { cookie },
        })
      ).statusCode,
    ).toBe(404);

    const [workspaceRow] = await database.db
      .select()
      .from(workspaces)
      .where(eq(workspaces.id, workspaceId));
    expect(workspaceRow?.contextPublicationMode).toBe("direct");

    const [contextRepo] = await database.db
      .select()
      .from(repositoryConnections)
      .where(eq(repositoryConnections.workspaceId, workspaceId));
    expect(contextRepo).toMatchObject({
      status: "stale",
      gitForgeConnectionId: null,
      externalRepositoryId: null,
      fullName: null,
      defaultBranch: null,
      credentialEncrypted: null,
    });

    expect(
      await database.db
        .select()
        .from(gitForgeConnections)
        .where(eq(gitForgeConnections.id, managed!.id)),
    ).toEqual([managed]);
  });

  test("repository PUT observes a synchronization committing while the request is in flight", async () => {
    const cookie = await signIn();
    const workspaceId = (
      await app.inject({
        method: "POST",
        url: "/api/workspaces",
        headers: { cookie, origin },
        payload: { name: "Race", slug: "race", capabilities: ["core"] },
      })
    ).json().id;
    const [source] = await database.db
      .insert(repositoryConnections)
      .values({
        workspaceId,
        kind: "context",
        managed: true,
        url: "https://platform.example/context.git",
        ref: "main",
        credentialEncrypted: "old-platform-credential",
        status: "stale",
        currentRevision: "a".repeat(40),
        pendingUrl: "https://owner.example/first.git",
        pendingRef: "main",
        generation: 2,
      })
      .returning();
    const synchronizing = await database.pool.connect();
    let request: Promise<{ statusCode: number }> | undefined;
    try {
      await synchronizing.query("begin");
      await synchronizing.query(
        "update repository_connections set managed = false, url = 'https://owner.example/first.git', credential_encrypted = null, pending_url = null, pending_ref = null, current_revision = $1, status = 'current' where id = $2",
        ["b".repeat(40), source!.id],
      );
      request = app.inject({
        method: "PUT",
        url: `/api/workspaces/${workspaceId}/repositories/context`,
        headers: { cookie, origin },
        payload: { url: "https://owner.example/next.git", ref: "main" },
      });
      // Wait for the request's read or write to reach the locked source row.
      await vi.waitFor(async () => {
        const waiting = await database.pool.query(
          "select 1 from pg_stat_activity where wait_event_type = 'Lock' and query like '%repository_connections%'",
        );
        expect(waiting.rowCount).toBeGreaterThan(0);
      });
      await synchronizing.query("commit");
      expect((await request).statusCode).toBe(202);
      expect(
        await database.db.select().from(repositoryConnections),
      ).toMatchObject([
        {
          managed: false,
          url: "https://owner.example/first.git",
          credentialEncrypted: null,
          currentRevision: "b".repeat(40),
          pendingUrl: "https://owner.example/next.git",
          generation: 3,
        },
      ]);
    } finally {
      await synchronizing.query("rollback");
      synchronizing.release();
      await request;
    }
  });

  test.each(["rotation", "replacement"])(
    "owner selection handles forge %s during webhook registration",
    async (change) => {
      const replacesConnection = change === "replacement";
      const cookie = await signIn();
      const workspaceId = (
        await app.inject({
          method: "POST",
          url: "/api/workspaces",
          headers: { cookie, origin },
          payload: {
            name: "Rotation",
            slug: "rotation",
            capabilities: ["core"],
          },
        })
      ).json().id;
      const url = `/api/workspaces/${workspaceId}/git-forge`;
      await app.inject({
        method: "PUT",
        url,
        headers: { cookie, origin },
        payload: {
          baseUrl: "https://owner.example.test",
          token: "old-owner-token",
        },
      });
      forgejoRepositories = [
        {
          public: true,
          id: 500,
          fullName: "owner/context",
          cloneUrl: "https://owner.example.test/owner/context.git",
          defaultBranch: "main",
          permissions: { push: true, admin: true },
        },
      ];
      duringForgejoWebhook = async () => {
        const rotated = await app.inject({
          method: "PUT",
          url,
          headers: { cookie, origin },
          payload: {
            baseUrl: replacesConnection
              ? "https://replacement.example.test"
              : "https://owner.example.test",
            token: "rotated-owner-token",
          },
        });
        expect(rotated.statusCode).toBe(200);
        expect(rotated.json().generation).toBe(replacesConnection ? 2 : 1);
      };

      const selected = await app.inject({
        method: "POST",
        url: `${url}/repositories`,
        headers: { cookie, origin },
        payload: { kind: "context", externalRepositoryId: 500 },
      });

      if (replacesConnection) {
        expect(selected.statusCode).toBe(409);
        expect(selected.json().error.code).toBe("git_forge_connection_changed");
        expect(await database.db.select().from(repositoryConnections)).toEqual(
          [],
        );
        return;
      }
      expect(selected.statusCode).toBe(202);
      const [candidate] = await database.db
        .select()
        .from(repositoryConnections);
      expect(
        decryptRepositoryCredential(
          candidate!.pendingCredentialEncrypted!,
          Buffer.alloc(32, 7).toString("base64"),
        ),
      ).toEqual({ username: "acceptance", token: "rotated-owner-token" });
      expect(selected.body).not.toContain("owner-token");
    },
  );

  test("testing replacement credentials does not damage the saved Forgejo status", async () => {
    const cookie = await signIn();
    const workspaceId = (
      await app.inject({
        method: "POST",
        url: "/api/workspaces",
        headers: { cookie, origin },
        payload: {
          name: "Candidate",
          slug: "candidate",
          capabilities: ["core"],
        },
      })
    ).json<{ id: string }>().id;
    await app.inject({
      method: "PUT",
      url: `/api/workspaces/${workspaceId}/git-forge`,
      headers: { cookie, origin },
      payload: { baseUrl: "https://forge.example.test", token: "saved-token" },
    });
    forgejoFailure = new ForgejoError("git_forge_credential_revoked");

    const tested = await app.inject({
      method: "POST",
      url: `/api/workspaces/${workspaceId}/git-forge/test`,
      headers: { cookie, origin },
      payload: {
        baseUrl: "https://replacement.example.test",
        token: "bad-candidate",
      },
    });

    expect(tested.statusCode).toBe(502);
    expect(await database.db.select().from(gitForgeConnections)).toMatchObject([
      { status: "current", errorCode: null },
    ]);
    expect(
      await database.db
        .select()
        .from(auditEvents)
        .where(eq(auditEvents.action, "git_forge.provider_failed")),
    ).toHaveLength(1);
  });

  test("changing Forgejo providers invalidates the old webhook endpoint and stales selected repositories", async () => {
    const cookie = await signIn();
    const workspaceId = (
      await app.inject({
        method: "POST",
        url: "/api/workspaces",
        headers: { cookie, origin },
        payload: {
          name: "Replacement",
          slug: "replacement",
          capabilities: ["core"],
        },
      })
    ).json<{ id: string }>().id;
    await app.inject({
      method: "PUT",
      url: `/api/workspaces/${workspaceId}/git-forge`,
      headers: { cookie, origin },
      payload: { baseUrl: "https://old.example.test", token: "old-token" },
    });
    const [original] = await database.db.select().from(gitForgeConnections);
    await database.db.insert(repositoryConnections).values({
      workspaceId,
      gitForgeConnectionId: original!.id,
      externalRepositoryId: 101,
      fullName: "team/context",
      defaultBranch: "main",
      kind: "context",
      url: "https://old.example.test/team/context.git",
      ref: "main",
      credentialEncrypted: encryptRepositoryCredential(
        { username: "acceptance", token: "old-token" },
        Buffer.alloc(32, 7).toString("base64"),
      ),
      status: "current",
      currentRevision: "a".repeat(40),
    });
    await database.db.insert(gitForgeWebhookDeliveries).values({
      connectionId: original!.id,
      deliveryId: "accepted-before-replacement",
      event: "push",
      rawBody: "{}",
      checksum: "a".repeat(64),
    });

    const updated = await app.inject({
      method: "PUT",
      url: `/api/workspaces/${workspaceId}/git-forge`,
      headers: { cookie, origin },
      payload: { baseUrl: "https://new.example.test", token: "new-token" },
    });

    expect(updated.statusCode).toBe(200);
    const [replacement] = await database.db.select().from(gitForgeConnections);
    expect(replacement).toMatchObject({ id: original!.id, generation: 2 });
    expect(replacement!.webhookId).not.toBe(original!.webhookId);
    expect(replacement!.webhookSecretEncrypted).toBe(
      original!.webhookSecretEncrypted,
    );
    expect(
      await database.db.select().from(repositoryConnections),
    ).toMatchObject([
      {
        gitForgeConnectionId: null,
        externalRepositoryId: null,
        fullName: null,
        defaultBranch: null,
        credentialEncrypted: null,
        pendingUrl: null,
        pendingRef: null,
        pendingCredentialEncrypted: null,
        generation: 2,
        status: "stale",
        currentRevision: "a".repeat(40),
      },
    ]);
    expect(
      await database.db.select().from(gitForgeWebhookDeliveries),
    ).toMatchObject([{ status: "ignored", processedAt: expect.any(Date) }]);
    const oldCallback = await app.inject({
      method: "POST",
      url: `/api/webhooks/git-forge/${original!.webhookId}`,
      headers: {
        "content-type": "application/json",
        "x-forgejo-delivery": "old-delivery",
        "x-forgejo-event": "push",
        "x-forgejo-signature": "0".repeat(64),
      },
      payload: "{}",
    });
    expect(oldCallback.statusCode).toBe(404);
  });

  test("a saved GitHub connection accepts only signed GitHub deliveries", async () => {
    const cookie = await signIn();
    const workspace = await app.inject({
      method: "POST",
      url: "/api/workspaces",
      headers: { cookie, origin },
      payload: { name: "GitHub", slug: "github", capabilities: ["core"] },
    });
    const saved = await app.inject({
      method: "PUT",
      url: `/api/workspaces/${workspace.json().id}/git-forge`,
      headers: { cookie, origin },
      payload: {
        provider: "github",
        baseUrl: "https://github.com",
        token: "github-token",
      },
    });
    expect(saved.json()).toMatchObject({
      provider: "github",
      status: "current",
    });
    const [connection] = await database.db.select().from(gitForgeConnections);
    const secret = decryptRepositoryCredential(
      connection!.webhookSecretEncrypted,
      Buffer.alloc(32, 7).toString("base64"),
    ).token;
    const payload = '{"zen": "Keep it simple."}';
    const send = (body: string) =>
      app.inject({
        method: "POST",
        url: `/api/webhooks/git-forge/${connection!.webhookId}`,
        headers: {
          "content-type": "application/json",
          "x-github-delivery": "github-ping",
          "x-github-event": "ping",
          "x-hub-signature-256": `sha256=${createHmac("sha256", secret).update(payload).digest("hex")}`,
        },
        payload: body,
      });
    expect((await send(payload + " ")).statusCode).toBe(401);
    expect((await send(payload)).statusCode).toBe(202);
    expect((await send(payload)).statusCode).toBe(202);
    expect(
      await database.db.select().from(gitForgeWebhookDeliveries),
    ).toMatchObject([{ deliveryId: "github-ping", eventKind: "ping" }]);
  });

  test("refreshing a Forgejo token updates linked Git credentials without detaching the provider", async () => {
    const cookie = await signIn();
    const workspaceId = (
      await app.inject({
        method: "POST",
        url: "/api/workspaces",
        headers: { cookie, origin },
        payload: { name: "Refresh", slug: "refresh", capabilities: ["core"] },
      })
    ).json<{ id: string }>().id;
    await app.inject({
      method: "PUT",
      url: `/api/workspaces/${workspaceId}/git-forge`,
      headers: { cookie, origin },
      payload: { baseUrl: "https://forge.example.test", token: "old-token" },
    });
    const [connection] = await database.db.select().from(gitForgeConnections);
    const [application] = await database.db
      .insert(repositoryConnections)
      .values({
        workspaceId,
        gitForgeConnectionId: connection!.id,
        externalRepositoryId: 101,
        fullName: "team/application",
        defaultBranch: "main",
        kind: "primary_application",
        url: "https://forge.example.test/team/application.git",
        ref: "main",
        credentialEncrypted: encryptRepositoryCredential(
          { username: "acceptance", token: "old-token" },
          Buffer.alloc(32, 7).toString("base64"),
        ),
        status: "current",
        currentRevision: "a".repeat(40),
      })
      .returning();
    const coverage = {
      totalFileCount: 0,
      indexedFileCount: 0,
      excludedFileCount: 0,
      exclusionCounts: {
        binary: 0,
        oversized: 0,
        generated: 0,
        ignored: 0,
        policyDenied: 0,
        symlink: 0,
      },
    };
    await database.db.insert(applicationIndexRuns).values({
      workspaceId,
      connectionId: application!.id,
      revision: application!.currentRevision!,
      sourceUrl: application!.url!,
      sourceRef: application!.ref!,
      sourceFullName: application!.fullName,
      sourceGeneration: application!.sourceGeneration,
      jobId: "credential-refresh-index",
      status: "completed",
      current: true,
      coverage,
      completedAt: new Date(),
    });

    await app.inject({
      method: "PUT",
      url: `/api/workspaces/${workspaceId}/git-forge`,
      headers: { cookie, origin },
      payload: { baseUrl: "https://forge.example.test", token: "new-token" },
    });

    const [repository] = await database.db.select().from(repositoryConnections);
    expect(repository).toMatchObject({
      gitForgeConnectionId: connection!.id,
      generation: 1,
      sourceGeneration: 1,
      status: "current",
    });
    expect(
      decryptRepositoryCredential(
        repository!.credentialEncrypted!,
        Buffer.alloc(32, 7).toString("base64"),
      ),
    ).toEqual({ username: "acceptance", token: "new-token" });
    expect(
      (
        await app.inject({
          method: "GET",
          url: `/api/workspaces/${workspaceId}/code`,
          headers: { cookie },
        })
      ).json(),
    ).toMatchObject({ indexStatus: "current" });
  });

  test("legacy access stays unchanged until every source and participant passes activation", async () => {
    const cookie = await signIn();
    const organizationId = await createOrganization(cookie);
    const reader = await signIn("inherited@example.com");
    await setRole(cookie, organizationId, "inherited@example.com", "member");
    const headers = { cookie, origin };
    const workspaceId = (
      await app.inject({
        method: "POST",
        url: "/api/workspaces",
        headers,
        payload: {
          name: "Legacy",
          organizationId,
          slug: "legacy",
          capabilities: ["core", "product"],
        },
      })
    ).json().id;
    const base = `/api/workspaces/${workspaceId}`;
    await app.inject({
      method: "POST",
      url: `${base}/members`,
      headers,
      payload: { email: "admin@example.com", roles: ["admin"] },
    });
    const host = { baseUrl: "https://forge.example.test", provider: "forgejo" };
    const url = `${host.baseUrl}/team/legacy.git`;
    const forge = (
      await app.inject({
        method: "PUT",
        url: `${base}/git-forge`,
        headers,
        payload: { ...host, token: "shared-token" },
      })
    ).json();
    await database.db.insert(repositoryConnections).values({
      workspaceId,
      kind: "context",
      ref: "main",
      url,
      status: "current",
      currentRevision: pinnedRevision,
      credentialEncrypted: encryptRepositoryCredential(
        { token: "legacy" },
        Buffer.alloc(32, 7).toString("base64"),
      ),
    });
    const [source] = await database.db
      .insert(legacyRepositorySources)
      .values({
        workspaceId,
        provider: "",
        baseUrl: "",
        externalRepositoryId: 0,
        url,
      })
      .returning();
    const read = () => app.inject({ url: `${base}/repositories`, headers });
    expect((await read()).body).toContain("team/legacy");
    const saved = await app.inject({
      method: "POST",
      url: `${base}/drafts`,
      headers,
      payload: {
        path: "context/product/features/idea.md",
        artifact: {
          id: "feature-idea",
          type: "feature",
          title: "Proposal",
          status: "proposed",
          owners: ["po@example.com"],
          capabilities: ["product"],
          relationships: [],
          markdown: "Independent.\n",
        },
      },
    });
    expect(saved.statusCode, saved.body).toBe(201);
    const draftUrl = `${base}/drafts/${saved.json().id}`;
    await database.db
      .update(contextDrafts)
      .set({ independentlyAuthored: false });
    const derived = await app.inject({
      method: "POST",
      url: `${base}/drafts`,
      headers,
      payload: {
        path: "context/product/features/derived.md",
        artifact: { ...saved.json().artifact, id: "feature-derived" },
      },
    });
    expect(derived.statusCode, derived.body).toBe(201);
    await database.db
      .update(contextDrafts)
      .set({ independentlyAuthored: false })
      .where(eq(contextDrafts.id, derived.json().id));
    await database.db
      .update(auditEvents)
      .set({ metadata: { sourceDraftId: saved.json().id } })
      .where(eq(auditEvents.targetId, derived.json().id));
    const activate = (id?: number) =>
      withRepositoryVerification(
        {
          encryptionKey: Buffer.alloc(32, 7).toString("base64"),
          provider: (_type, _base, token) => ({
            testConnection: async () => ({
              id: token.startsWith("personal-") ? Number(token.slice(9)) : 42,
              username: "reader",
            }),
            listRepositories: async () => forgejoRepositories,
            ensureWorkspaceRepository: async () => {
              throw new Error("unexpected write");
            },
            ensureRepositoryWebhook: async () => {
              throw new Error("unexpected write");
            },
            ensurePullRequest: async () => {
              throw new Error("unexpected write");
            },
          }),
        },
        () =>
          activateRepositoryAccess(
            database.db,
            workspaceId,
            forge.id,
            forge.generation,
            id ? new Map([[source!.id, id]]) : new Map(),
          ),
      );
    forgejoRepositories = [
      {
        id: 71,
        fullName: "team/legacy",
        cloneUrl: url,
        defaultBranch: "main",
        permissions: { push: true, admin: false },
      },
    ];
    await expect(activate()).rejects.toThrow("unresolved");
    await expect(activate(71)).rejects.toThrow("unverified");
    expect((await read()).statusCode).toBe(200);
    await app.inject({
      method: "PUT",
      url: `${base}/git-forge/personal`,
      headers,
      payload: { ...host, token: "personal-73" },
    });
    await expect(activate(72)).rejects.toThrow("unverified");
    await expect(activate(71)).rejects.toThrow("unverified");
    const linked = await app.inject({
      method: "PUT",
      url: `${base}/git-forge/personal`,
      headers: { origin, cookie: reader },
      payload: { ...host, token: "personal-74" },
    });
    expect(linked.statusCode, linked.body).toBe(200);
    await activate(71);
    expect((await read()).body).toContain("team/legacy");
    const [context] = await database.db.select().from(repositoryConnections);
    await database.db.insert(repositoryRevisions).values({
      connectionId: context!.id,
      operationId: crypto.randomUUID(),
      revision: pinnedRevision,
      url,
      ref: "main",
      sourceTimestamp: new Date(),
    });
    const [run] = await database.db
      .insert(contextIndexRuns)
      .values({
        workspaceId,
        connectionId: context!.id,
        revision: pinnedRevision,
        jobId: "legacy-context",
        status: "completed",
        current: true,
      })
      .returning();
    await database.db.insert(indexedContextArtifacts).values({
      runId: run!.id,
      path: "context/product/features/published.md",
      stableId: "feature-published",
      type: "feature",
      title: "Published feature",
      status: "approved",
      owners: [],
      capabilities: ["product"],
      properties: {},
      markdown: "Published feature",
      authoritative: true,
      validationErrors: [],
      searchDocument: "Published feature",
    });
    await database.db.insert(repositoryAccessSources).values({
      ...host,
      workspaceId,
      url: `${host.baseUrl}/secret/old.git`,
      externalRepositoryId: 99,
    });
    const artifacts = (cookie: string) =>
      app.inject({ url: `${base}/artifacts`, headers: { cookie } });
    for (const actor of [cookie, reader]) {
      const visible = await artifacts(actor);
      expect(visible.statusCode, visible.body).toBe(200);
      expect(visible.body).toContain("Published feature");
      expect(visible.body).not.toContain("secret");
    }
    personalRepositories = [];
    expect((await artifacts(reader)).statusCode).toBe(404);
    expect((await read()).statusCode).toBe(404);
    expect(
      (await app.inject({ url: `${base}/drafts`, headers })).json().drafts,
    ).toMatchObject([{ id: saved.json().id }]);
    expect(
      (
        await app.inject({
          url: `${base}/drafts/${derived.json().id}`,
          headers,
        })
      ).statusCode,
    ).toBe(404);
    expect(
      (await app.inject({ url: draftUrl, headers })).json().artifact.title,
    ).toBe("Proposal");
    const updated = await app.inject({
      method: "PATCH",
      url: draftUrl,
      headers,
      payload: {
        ...saved.json().artifact,
        title: "Revised proposal",
        expectedUpdatedAt: saved.json().updatedAt,
      },
    });
    expect(updated.statusCode, updated.body).toBe(200);
    expect(
      (await app.inject({ url: draftUrl, headers })).json().artifact.title,
    ).toBe("Revised proposal");
    expect(
      (await app.inject({ url: draftUrl, headers: { cookie: reader } }))
        .statusCode,
    ).toBe(404);
    personalRepositories = undefined;
    expect((await artifacts(reader)).statusCode).toBe(200);
    forgejoRepositories[0]!.public = true;
    forgejoRepositories.push({
      ...forgejoRepositories[0]!,
      id: 99,
      fullName: "secret/old",
      cloneUrl: `${host.baseUrl}/secret/old.git`,
      public: false,
    });
    personalRepositories = [];
    personalUnavailable = true;
    expect((await artifacts(reader)).body).toContain("Published feature");
    await setRole(
      cookie,
      organizationId,
      "inherited@example.com",
      null,
      "member",
    );
    expect((await artifacts(reader)).statusCode).toBe(404);
  });

  test("shared Git access never discloses a private repository or installs its webhook", async () => {
    const headers = { origin, cookie: await signIn() };
    const workspaceId = (
      await app.inject({
        method: "POST",
        url: "/api/workspaces",
        headers,
        payload: {
          name: "Restricted",
          slug: "restricted",
          capabilities: ["core"],
        },
      })
    ).json().id;
    const url = `/api/workspaces/${workspaceId}/git-forge`;
    await app.inject({
      method: "PUT",
      url,
      headers,
      payload: { baseUrl: "https://forge.example.test", token: "shared-token" },
    });
    forgejoRepositories = [
      {
        id: 71,
        fullName: "secret/project",
        cloneUrl: "https://forge.example.test/secret/project.git",
        defaultBranch: "main",
        permissions: { push: true, admin: true },
        public: false,
      },
    ];
    const list = await app.inject({ url: `${url}/repositories`, headers });
    expect(list.json()).toEqual([]);
    const select = await app.inject({
      method: "POST",
      url: `${url}/repositories`,
      headers,
      payload: { kind: "primary_application", externalRepositoryId: 71 },
    });
    expect(select.statusCode).toBe(404);
    expect(select.body).not.toContain("secret");
    expect(forgejoWebhookCalls).toEqual([]);
  });

  test("GitHub App selection verifies the installation without creating a repository webhook", async () => {
    const headers = { origin, cookie: await signIn() };
    const workspaceId = (
      await app.inject({
        method: "POST",
        url: "/api/workspaces",
        headers,
        payload: {
          name: "Pilot",
          slug: "pilot",
          capabilities: ["core", "delivery"],
        },
      })
    ).json().id;
    const url = `/api/workspaces/${workspaceId}/git-forge`;
    const host = { baseUrl: "https://github.com", provider: "github" };
    for (const [path, token] of [
      ["", "service-token"],
      ["/personal", "personal-73"],
    ]) {
      const saved = await app.inject({
        method: "PUT",
        url: url + path,
        headers,
        payload: { ...host, token },
      });
      expect(saved.statusCode, saved.body).toBe(200);
    }
    forgejoRepositories = [
      {
        id: 71,
        fullName: "team/app",
        cloneUrl: "https://github.com/team/app.git",
        defaultBranch: "main",
        permissions: { push: false, pull: true, admin: false },
      },
    ];
    const dir = await mkdtemp(join(tmpdir(), "pilot-"));
    const keyPath = join(dir, "app.pem");
    await writeFile(
      keyPath,
      generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({
        format: "pem",
        type: "pkcs8",
      }),
    );
    vi.stubEnv(
      "WERKLI_GITHUB_APP",
      JSON.stringify({
        workspaceId,
        repositoryId: 71,
        appId: 7,
        installationId: 11,
        keyPath,
      }),
    );
    const installation = {
      app_id: 7,
      id: 11,
      suspended_at: null,
      permissions: { contents: "read" },
    };
    const send = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(Response.json({ ...installation, id: 12 }))
      .mockResolvedValueOnce(Response.json(installation))
      .mockResolvedValueOnce(
        Response.json({
          permissions: installation.permissions,
          token: "selected",
          repositories: [{ id: 71, full_name: "team/app" }],
        }),
      )
      .mockRejectedValue(new Error("Unexpected request"));
    const select = () =>
      app.inject({
        method: "POST",
        url: `${url}/repositories`,
        headers,
        payload: { kind: "primary_application", externalRepositoryId: 71 },
      });
    try {
      expect((await select()).statusCode).toBe(502);
      const selected = await select();
      expect(selected.statusCode, selected.body).toBe(202);
      expect(forgejoWebhookCalls).toEqual([]);
      expect(send).toHaveBeenCalledTimes(3);
    } finally {
      send.mockRestore();
      vi.unstubAllEnvs();
      await rm(dir, { recursive: true });
    }
  });

  test("private source reads require both membership and current individual provider access", async () => {
    const cookie = await signIn();
    const headers = { origin, cookie };
    const workspaceId = (
      await app.inject({
        method: "POST",
        url: "/api/workspaces",
        headers,
        payload: {
          name: "Private",
          slug: "private",
          capabilities: ["core", "product"],
        },
      })
    ).json().id;
    const base = `/api/workspaces/${workspaceId}`;
    const url = `${base}/git-forge`;
    const host = { baseUrl: "https://forge.example.test", provider: "forgejo" };
    await app.inject({
      method: "PUT",
      url,
      headers,
      payload: { ...host, token: "shared-token" },
    });
    forgejoRepositories = [
      {
        id: 71,
        fullName: "secret/project",
        cloneUrl: `${host.baseUrl}/secret/project.git`,
        defaultBranch: "main",
        permissions: { push: true, admin: true },
        public: false,
      },
    ];
    const link = (token: string) =>
      app.inject({
        method: "PUT",
        url: `${url}/personal`,
        headers,
        payload: { ...host, token },
      });
    expect((await link("shared-token")).statusCode).toBe(403);
    const linked = await link("personal-73");
    expect(linked.statusCode, linked.body).toBe(200);
    const selected = await app.inject({
      method: "POST",
      url: `${url}/repositories`,
      headers,
      payload: { kind: "primary_application", externalRepositoryId: 71 },
    });
    expect(selected.statusCode, selected.body).toBe(202);
    const connectionId = selected.json().id;
    const sourceUrl = forgejoRepositories[0]!.cloneUrl;
    await database.db
      .update(repositoryConnections)
      .set({
        url: sourceUrl,
        ref: "main",
        fullName: "secret/project",
        status: "current",
        currentRevision: pinnedRevision,
        pendingUrl: null,
        pendingRef: null,
        pendingSourceGeneration: null,
        pendingCredentialEncrypted: null,
        pendingGitForgeConnectionId: null,
        pendingExternalRepositoryId: null,
        pendingFullName: null,
        pendingDefaultBranch: null,
      })
      .where(eq(repositoryConnections.id, connectionId));
    const [run] = await database.db
      .insert(applicationIndexRuns)
      .values({
        workspaceId,
        connectionId,
        revision: pinnedRevision,
        sourceUrl,
        sourceRef: "main",
        sourceFullName: "secret/project",
        jobId: "private-index",
        status: "completed",
        current: true,
        fileCount: 1,
        symbolCount: 1,
        completedAt: new Date(),
        coverage: {
          totalFileCount: 1,
          indexedFileCount: 1,
          excludedFileCount: 0,
          exclusionCounts: {
            binary: 0,
            oversized: 0,
            generated: 0,
            ignored: 0,
            policyDenied: 0,
            symlink: 0,
          },
        },
      })
      .returning();
    const [file] = await database.db
      .insert(indexedApplicationFiles)
      .values({
        runId: run!.id,
        path: "secret.ts",
        language: "typescript",
        content: "class SecretPlan {}",
        byteCount: 19,
        checksum: "1".repeat(64),
        searchDocument: "secret.ts SecretPlan",
      })
      .returning();
    await database.db.insert(indexedApplicationSymbols).values({
      runId: run!.id,
      fileId: file!.id,
      name: "SecretPlan",
      kind: "class",
      startLine: 1,
      startColumn: 1,
      endLine: 1,
      endColumn: 20,
      searchDocument: "SecretPlan class secret.ts",
    });
    await database.db.insert(repositoryConnections).values({
      workspaceId,
      kind: "context",
      url: "https://git.example/context.git",
      ref: "main",
      status: "current",
      currentRevision: pinnedRevision,
    });
    const artifact = {
      id: "feature-idea",
      type: "feature",
      title: "Proposal",
      status: "proposed",
      owners: ["po@example.com"],
      capabilities: ["product"],
      relationships: [],
      markdown: "Independent.\n",
    };
    const saved = await app.inject({
      method: "POST",
      url: `${base}/drafts`,
      headers,
      payload: { path: "context/product/features/idea.md", artifact },
    });
    expect(saved.statusCode, saved.body).toBe(201);
    const draft = saved.json();
    const read = (cookie: string, path = "repositories") =>
      app.inject({ url: `${base}/${path}`, headers: { cookie } });
    const cachedPaths = [
      "code?q=SecretPlan",
      `code/file?connectionId=${connectionId}&sourceGeneration=1&revision=${pinnedRevision}&path=secret.ts`,
      "code/mentions?q=SecretPlan",
    ];
    for (const path of cachedPaths) {
      const allowed = await read(cookie, path);
      expect(allowed.statusCode, allowed.body).toBe(200);
      expect(allowed.body).toContain("SecretPlan");
      expect(allowed.headers["cache-control"]).toContain("no-store");
    }
    personalRepositories = [];
    for (const path of cachedPaths)
      expect((await read(cookie, path)).statusCode).toBe(404);
    personalRepositories = [
      {
        ...forgejoRepositories[0]!,
        permissions: { pull: false, push: false, admin: false },
      },
    ];
    expect((await read(cookie)).statusCode).toBe(404);
    personalRepositories = [
      {
        ...forgejoRepositories[0]!,
        permissions: { pull: true, push: false, admin: false },
      },
    ];
    expect((await read(cookie)).body).toContain("secret/project");
    const viewer = await signIn("viewer@example.com");
    const [user] = await database.db
      .select()
      .from(users)
      .where(eq(users.email, "viewer@example.com"));
    await database.db
      .insert(workspaceMemberships)
      .values({ workspaceId, userId: user!.id, roles: ["viewer"] });
    for (const path of ["repositories", ...cachedPaths, "workbench/threads"]) {
      const denied = await read(viewer, path);
      expect(denied.statusCode).toBe(404);
      expect(denied.body).not.toMatch(/secret/i);
    }
    if (!app.server.listening) await app.listen({ host: "127.0.0.1", port: 0 });
    const address = app.server.address();
    if (!address || typeof address === "string")
      throw new Error("API did not start");
    const events = await fetch(
      `http://127.0.0.1:${address.port}${base}/events`,
      { headers, signal: AbortSignal.timeout(6000) },
    );
    const stream = events.body!.getReader();
    expect((await stream.read()).done).toBe(false);
    forgejoFailure = new Error("secret/project offline");
    await database.db.insert(sessionEvents).values({
      workspaceId,
      type: "repository.synchronized",
      payload: { path: "secret.ts" },
    });
    expect((await stream.read()).done).toBe(true);
    for (const path of cachedPaths)
      expect((await read(cookie, path)).statusCode).toBe(404);
    expect((await read(cookie)).statusCode).toBe(404);
    expect((await read(cookie, "drafts")).json().drafts).toMatchObject([
      { id: draft.id },
    ]);
    expect(
      (await read(cookie, `drafts/${draft.id}`)).json().artifact.title,
    ).toBe("Proposal");
    const edit = await app.inject({
      method: "PATCH",
      url: `${base}/drafts/${draft.id}`,
      headers,
      payload: {
        ...artifact,
        title: "Updated",
        expectedUpdatedAt: draft.updatedAt,
      },
    });
    expect(edit.statusCode, edit.body).toBe(200);
    expect(edit.json().artifact.title).toBe("Updated");
    forgejoFailure = undefined;
    forgejoRepositories[0]!.id = 72;
    expect((await read(cookie)).statusCode).toBe(404);
    forgejoRepositories[0]!.id = 71;
    expect((await read(cookie)).statusCode).toBe(200);
    const restored = forgejoRepositories;
    duringDraftPreview = async () => {
      forgejoRepositories = [];
    };
    const preview = await app.inject({
      method: "POST",
      url: `${base}/drafts/${draft.id}/preview`,
      headers,
    });
    expect(preview.statusCode, preview.body).toBe(404);
    expect(preview.body).not.toContain("exact preview");
    forgejoRepositories = restored;
    expect(
      (await app.inject({ method: "DELETE", url: `${url}/personal`, headers }))
        .statusCode,
    ).toBe(204);
    expect((await read(cookie)).statusCode).toBe(404);
    expect((await link("personal-73")).statusCode).toBe(200);
    await database.db.insert(repositoryAccessSources).values({
      ...host,
      workspaceId,
      url: `${host.baseUrl}/other/history.git`,
      externalRepositoryId: 99,
    });
    for (const path of cachedPaths)
      expect((await read(cookie, path)).body).toContain("SecretPlan");
    personalRepositories = [];
    for (const path of cachedPaths)
      expect((await read(cookie, path)).statusCode).toBe(404);
    personalRepositories = undefined;
    const newHost = {
      provider: "forgejo",
      baseUrl: "https://new.example.test",
    };
    const replace = await app.inject({
      method: "PUT",
      url,
      headers,
      payload: { ...newHost, token: "new-service" },
    });
    expect(replace.statusCode).toBe(200);
    forgejoRepositories = [
      {
        ...forgejoRepositories[0]!,
        fullName: "new/project",
        cloneUrl: `${newHost.baseUrl}/new/project.git`,
      },
    ];
    expect((await read(cookie, cachedPaths[0])).statusCode).toBe(404);
    const relink = await app.inject({
      method: "PUT",
      url: `${url}/personal`,
      headers,
      payload: { ...newHost, token: "personal-75" },
    });
    expect(relink.statusCode).toBe(200);
    const choices = await read(cookie, "git-forge/repositories");
    expect(choices.body).toContain("new/project");
    const registered = await app.inject({
      method: "POST",
      url: `${url}/repositories`,
      headers,
      payload: { kind: "application", externalRepositoryId: 71 },
    });
    expect(registered.statusCode, registered.body).toBe(202);
    expect(registered.body).not.toContain("secret");
    const permitted = await read(cookie);
    expect(permitted.body).toContain("new/project");
    expect(permitted.body).not.toContain("secret");
    expect((await read(cookie, cachedPaths[0])).statusCode).toBe(404);
    await database.db
      .delete(workspaceMemberships)
      .where(eq(workspaceMemberships.workspaceId, workspaceId));
    expect((await read(cookie)).statusCode).toBe(404);
  });

  async function publicationFixture(slug = "checkout") {
    const cookie = await signIn();
    const headers = { origin, cookie };
    const workspaceId = (
      await app.inject({
        method: "POST",
        url: "/api/workspaces",
        headers,
        payload: {
          name: "Checkout",
          slug,
          capabilities: ["core", "product"],
        },
      })
    ).json<{ id: string }>().id;
    const base = `/api/workspaces/${workspaceId}`;
    const host = { baseUrl: "https://forge.example.test", provider: "forgejo" };
    const url = `${host.baseUrl}/private/context.git`;
    forgejoRepositories = [
      {
        id: 71,
        fullName: "private/context",
        cloneUrl: url,
        defaultBranch: "main",
        permissions: { push: true, admin: true },
        public: false,
      },
      {
        id: 72,
        fullName: "private/code",
        cloneUrl: `${host.baseUrl}/private/code.git`,
        defaultBranch: "main",
        permissions: { push: true, admin: true },
        public: true,
      },
    ];
    for (const [suffix, token] of [
      ["", "shared-token"],
      ["/personal", "personal-73"],
    ]) {
      expect(
        (
          await app.inject({
            method: "PUT",
            url: `${base}/git-forge${suffix}`,
            headers,
            payload: { ...host, token },
          })
        ).statusCode,
      ).toBe(200);
    }
    await database.db.insert(repositoryAccessSources).values(
      forgejoRepositories.map((repo) => ({
        ...host,
        workspaceId,
        url: repo.cloneUrl,
        externalRepositoryId: repo.id,
      })),
    );
    const [context] = await database.db
      .insert(repositoryConnections)
      .values({
        workspaceId,
        kind: "context",
        url,
        ref: "main",
        status: "current",
        currentRevision: pinnedRevision,
      })
      .returning();
    const connectionId = context!.id;
    await database.db.insert(repositoryRevisions).values({
      connectionId,
      operationId: crypto.randomUUID(),
      revision: pinnedRevision,
      url,
      ref: "main",
      sourceTimestamp: new Date(),
    });
    const [run] = await database.db
      .insert(contextIndexRuns)
      .values({
        workspaceId,
        connectionId,
        revision: pinnedRevision,
        jobId: "preview",
        status: "completed",
        current: true,
      })
      .returning();
    const runId = run!.id;
    const [story, feature] = await database.db
      .insert(indexedContextArtifacts)
      .values(
        ["Checkout", "Billing", "Invalid"].map((title, i) => ({
          runId,
          title,
          stableId: `internal-${i}`,
          type: i === 0 ? ("story" as const) : ("feature" as const),
          path: `context/product/${i === 0 ? "stories" : "features"}/${title}.md`,
          status: "approved" as const,
          authoritative: i !== 2,
          owners: ["owner@example.test"],
          capabilities: ["product" as const],
          searchDocument: "hidden",
          markdown:
            i === 0
              ? "Pay now.\n[[internal-1]]\n[private](../features/Billing.md)\nContact team@example.test\n[Receipt](data:text/plain;base64,UGFpZA==)"
              : "Invoices",
        })),
      )
      .returning();
    await database.db.insert(indexedContextRelationships).values({
      runId,
      sourceArtifactId: story!.id,
      resolvedTargetArtifactId: feature!.id,
      target: "internal-1",
      type: "part-of",
      key: "parent",
    });
    const [author] = await database.db
      .update(users)
      .set({ name: "Ada" })
      .where(eq(users.email, "admin@example.com"))
      .returning();
    await database.db.insert(contextDrafts).values({
      workspaceId,
      connectionId,
      path: story!.path,
      createdByUserId: author!.id,
      baseRevision: "b".repeat(40),
      status: "published",
      publishedRevision: pinnedRevision,
      renderedMarkdown: "Private draft",
      artifact: {
        id: "internal-0",
        type: "story",
        title: "Checkout",
        status: "approved",
        owners: [],
        capabilities: ["product"],
        relationships: [],
        markdown: "Private draft",
      },
    });
    const preview = (payload: object = {}, session = cookie) =>
      app.inject({
        method: "POST",
        url: `${base}/publication-preview`,
        headers: { origin, cookie: session },
        payload,
      });
    const publish = (payload: object, session = cookie) =>
      app.inject({
        method: "POST",
        url: `${base}/public-stories`,
        headers: { origin, cookie: session },
        payload,
      });
    return {
      preview,
      publish,
      headers,
      base,
      story: story!,
      feature: feature!,
      workspaceId,
    };
  }

  test("workspace moderators cannot reverse installation blocks or replay decisions", async () => {
    const { headers, base } = await publicationFixture();
    const other = await publicationFixture("other");
    const url = `${base}/federation/blocks`;
    const installation = "/api/admin/federation/blocks";
    const moderator = await signIn("moderator@example.com");
    await database.db
      .update(users)
      .set({ isAdministrator: false })
      .where(eq(users.email, "moderator@example.com"));
    const local = { ...headers, cookie: moderator };
    expect((await app.inject({ url, headers: local })).statusCode).toBe(404);
    const membership = await app.inject({
      method: "POST",
      url: `${base}/members`,
      headers,
      payload: { email: "moderator@example.com", roles: ["admin"] },
    });
    expect(membership.statusCode).toBe(201);
    const block = {
      kind: "actor",
      target: "https://peer.example/users/ada",
      blocked: true,
      reason: "Spam",
      previous: 0,
    };
    const change = (path: string, payload: object, auth = local) =>
      app.inject({ method: "PUT", url: path, headers: auth, payload });
    expect((await change(installation, block)).statusCode).toBe(403);
    expect((await change(url, { ...block, reason: " " })).statusCode).toBe(400);
    expect(
      (await change(url, { ...block, target: "http://peer.example/users/ada" }))
        .statusCode,
    ).toBe(400);
    const results = await Promise.all([change(url, block), change(url, block)]);
    expect(results.map((r) => r.statusCode).sort()).toEqual([200, 409]);
    const first = results.find((r) => r.statusCode === 200)!.json();
    expect(first.active).toMatchObject([
      { scope: "workspace", target: block.target },
    ]);
    expect(
      (
        await app.inject({ url: `${other.base}/federation/blocks`, headers })
      ).json().active,
    ).toEqual([]);
    const domain = {
      ...block,
      kind: "domain",
      target: "PEER.example",
      reason: "Private report",
    };
    const global = (await change(installation, domain, headers)).json();
    expect(global.history).toMatchObject([
      {
        target: "peer.example",
        reason: domain.reason,
        actorId: expect.any(String),
        at: expect.any(String),
        blocked: true,
      },
    ]);
    const undo = {
      ...block,
      blocked: false,
      previous: first.version,
      reason: "Reviewed",
    };
    expect((await change(url, undo)).statusCode).toBe(409);
    const current = await app.inject({ url, headers: local });
    expect(current.body).not.toContain(domain.reason);
    const restored = (
      await change(url, { ...undo, previous: current.json().version })
    ).json();
    expect(restored.active).toEqual([
      { scope: "installation", kind: "domain", target: "peer.example" },
    ]);
    expect(restored.history).toMatchObject([
      { blocked: false, reason: "Reviewed" },
      { blocked: true, reason: "Spam" },
    ]);
    expect(
      (
        await change(url, {
          ...domain,
          blocked: false,
          previous: restored.version,
        })
      ).statusCode,
    ).toBe(409);
    expect(
      (
        await change(
          installation,
          { ...domain, blocked: false, previous: global.version },
          headers,
        )
      ).json().active,
    ).toEqual([]);
    const final = (await app.inject({ url, headers: local })).json();
    expect(final.active).toEqual([]);
    expect(
      (
        await app.inject({
          method: "PATCH",
          url: `${base}/members/${membership.json().id}`,
          headers,
          payload: { roles: ["viewer"], expectedRoles: ["admin"] },
        })
      ).statusCode,
    ).toBe(200);
    expect(
      (await change(url, { ...block, previous: final.version })).statusCode,
    ).toBe(403);
    expect((await app.inject({ url, headers: local })).statusCode).toBe(403);
  });

  test("signed actor reads honor both block scopes and bind the signature to the external host", async () => {
    const webOrigin = "https://social.example.test";
    const actor = "https://peer.example/users/ada";
    const { privateKey, publicKey } = generateKeyPairSync("rsa", {
      modulusLength: 2048,
    });
    const key = {
      owner: actor,
      id: `${actor}#main-key`,
      publicKeyPem: publicKey.export({ type: "spki", format: "pem" }),
    };
    const fetchPeer = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async (url, init) => {
        expect(url).toBe(actor);
        expect(init?.redirect).toBe("error");
        return Response.json({ id: actor, type: "Person", publicKey: key });
      });
    onTestFinished(() => {
      fetchPeer.mockRestore();
    });
    const server = await createApp({
      databaseUrl: databaseUrl!,
      webOrigin,
      cookieSecure: true,
      logger: false,
      repositoryEncryptionKey: Buffer.alloc(32, 7).toString("base64"),
      federation: {
        enabled: true,
        trustedProxy: "127.0.0.1",
        lookup: async (host) => [
          {
            address: host === "peer.example" ? "93.184.216.34" : "10.0.0.1",
            family: 4,
          },
        ],
      },
    });
    onTestFinished(async () => server.close());
    const proxy = { host: "social.example.test", "x-forwarded-proto": "https" };
    async function enable(handle: string) {
      const { preview, publish, story, headers, base, workspaceId } =
        await publicationFixture(handle);
      const selection = [story.id];
      const approval = (await preview({ selection })).json().fingerprint;
      expect(
        (await publish({ selection, approval, confirm: true })).statusCode,
      ).toBe(200);
      expect(
        (
          await server.inject({
            method: "PUT",
            url: `${base}/federation`,
            headers: { ...proxy, cookie: headers.cookie, origin: webOrigin },
            payload: { handle, enabled: true, previous: null },
          })
        ).statusCode,
      ).toBe(200);
      return { headers, base, path: `/api/federation/actors/${workspaceId}` };
    }
    const first = await enable("roads");
    const second = await enable("trails");
    const personal = await server.inject({
      method: "PUT",
      url: "/api/account/federation",
      headers: { ...proxy, cookie: first.headers.cookie },
      payload: { handle: "author", enabled: true, previous: null },
    });
    expect(personal.statusCode).toBe(200);
    const finger = await server.inject({
      url: `/.well-known/webfinger?resource=acct:author@${proxy.host}`,
      headers: { ...proxy, accept: "application/jrd+json" },
    });
    const personalPath = new URL(
      finger.json().links.find((link: { rel: string }) => link.rel === "self")
        .href,
    ).pathname;
    function read(url: string, host = proxy.host, owner = actor) {
      const date = new Date().toUTCString();
      const accept = "application/activity+json";
      const message = `(request-target): get ${url}\naccept: ${accept}\nhost: ${host}\ndate: ${date}`;
      const signature = sign(
        "sha256",
        Buffer.from(message),
        privateKey,
      ).toString("base64");
      return server.inject({
        url,
        headers: {
          ...proxy,
          date,
          accept,
          signature: `keyId="${owner}#main-key",algorithm="rsa-sha256",headers="(request-target) accept host date",signature="${signature}"`,
        },
      });
    }
    expect(
      (await read(first.path, proxy.host, "https://internal.example/user"))
        .statusCode,
    ).toBe(403);
    expect(fetchPeer).not.toHaveBeenCalled();
    expect((await read(first.path, "forged.example")).statusCode).toBe(403);
    fetchPeer.mockResolvedValueOnce(
      Response.redirect("https://127.0.0.1/private"),
    );
    expect((await read(first.path)).statusCode).toBe(403);
    fetchPeer.mockResolvedValueOnce(
      Response.json({
        id: actor,
        type: "Person",
        publicKey: { ...key, owner: "https://victim.example" },
      }),
    );
    expect((await read(first.path)).statusCode).toBe(403);
    fetchPeer.mockResolvedValueOnce(new Response("x".repeat(131073)));
    expect((await read(first.path)).statusCode).toBe(403);
    expect((await read(first.path)).statusCode).toBe(200);
    const url = `${first.base}/federation/blocks`;
    const installation = "/api/admin/federation/blocks";
    async function update(path: string, blocked: boolean) {
      const { headers } = first;
      const previous = (await app.inject({ url: path, headers })).json()
        .version;
      const target =
        path === installation
          ? { kind: "domain", target: "peer.example" }
          : { kind: "actor", target: actor };
      expect(
        (
          await app.inject({
            method: "PUT",
            url: path,
            headers,
            payload: { ...target, previous, blocked, reason: "Review" },
          })
        ).statusCode,
      ).toBe(200);
    }
    await update(url, true);
    expect((await read(first.path)).statusCode).toBe(403);
    expect((await read(second.path)).statusCode).toBe(200);
    expect((await read(personalPath)).statusCode).toBe(200);
    await update(installation, true);
    await update(url, false);
    fetchPeer.mockClear();
    expect((await read(first.path)).statusCode).toBe(403);
    expect((await read(second.path)).statusCode).toBe(403);
    expect((await read(personalPath)).statusCode).toBe(403);
    expect(fetchPeer).not.toHaveBeenCalled();
    await update(installation, false);
    expect((await read(first.path)).statusCode).toBe(200);
    expect((await read(personalPath)).statusCode).toBe(200);
  });

  async function followedWorkspace(slug = "roads") {
    const webOrigin = "https://social.example.test";
    const proxy = { host: "social.example.test", "x-forwarded-proto": "https" };
    const actor = "https://peer.example/users/ada";
    const inbox = `${actor}/inbox`;
    const { privateKey, publicKey } = generateKeyPairSync("rsa", {
      modulusLength: 2048,
    });
    const key = {
      owner: actor,
      id: `${actor}#main-key`,
      publicKeyPem: publicKey.export({ type: "spki", format: "pem" }),
    };
    const deliveries: Request[] = [];
    const peer = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async (url, init) => {
        if (url === inbox) {
          deliveries.push(new Request(url, init));
          if (
            deliveries.length === 1 &&
            JSON.parse(String(init?.body)).type === "Create"
          )
            throw new Error("Connection lost after receipt");
          return new Response(null, {
            status: deliveries.length === 1 ? 503 : 202,
          });
        }
        expect(url).toBe(actor);
        return Response.json({
          id: actor,
          type: "Person",
          inbox,
          publicKey: key,
        });
      });
    onTestFinished(() => {
      peer.mockRestore();
    });
    const secret = Buffer.alloc(32, 7).toString("base64");
    const lookup = async () => [
      { address: "93.184.216.34", family: 4 as const },
    ];
    const start = () =>
      createApp({
        databaseUrl: databaseUrl!,
        webOrigin,
        cookieSecure: true,
        logger: false,
        repositoryEncryptionKey: secret,
        federation: { enabled: true, trustedProxy: "127.0.0.1", lookup },
      });
    let server = await start();
    onTestFinished(async () => server.close());
    const { preview, publish, story, headers, base, workspaceId } =
      await publicationFixture(slug);
    const selection = [story.id];
    const approval = (await preview({ selection })).json().fingerprint;
    const publication = await publish({ selection, approval, confirm: true });
    expect(publication.statusCode).toBe(200);
    const url = `${base}/federation`;
    const admin = { ...proxy, cookie: headers.cookie, origin: webOrigin };
    expect(
      (
        await server.inject({
          method: "PUT",
          url,
          headers: admin,
          payload: { handle: slug, enabled: true, previous: null },
        })
      ).statusCode,
    ).toBe(200);
    const status = async () =>
      (await server.inject({ url, headers: admin })).json();
    const path = `/api/federation/actors/${workspaceId}`;
    const object = webOrigin + path;
    const follow = { id: `${actor}/follows/1`, type: "Follow", actor, object };
    function send(activity: object, signed = activity, signer = actor) {
      const date = new Date().toUTCString();
      const digest = `SHA-256=${createHash("sha256").update(JSON.stringify(signed)).digest("base64")}`;
      const message = `(request-target): post ${path}/inbox\nhost: ${proxy.host}\ndate: ${date}\ndigest: ${digest}`;
      const signature = sign(
        "sha256",
        Buffer.from(message),
        privateKey,
      ).toString("base64");
      return server.inject({
        method: "POST",
        url: `${path}/inbox`,
        headers: {
          ...proxy,
          date,
          digest,
          "content-type": "application/activity+json",
          signature: `keyId="${signer}#main-key",algorithm="rsa-sha256",headers="(request-target) host date digest",signature="${signature}"`,
        },
        payload: JSON.stringify(activity),
      });
    }
    const endpoint = `${url}/stories/${publication.json().id}`;
    function read(url: string) {
      const date = new Date().toUTCString();
      const message = `(request-target): get ${url}\nhost: ${proxy.host}\ndate: ${date}`;
      const signature = sign(
        "sha256",
        Buffer.from(message),
        privateKey,
      ).toString("base64");
      return server.inject({
        url,
        headers: {
          ...proxy,
          date,
          signature: `keyId="${key.id}",algorithm="rsa-sha256",headers="(request-target) host date",signature="${signature}"`,
        },
      });
    }
    const deliverPost = () =>
      deliverStory(
        database.db,
        webOrigin,
        secret,
        decideWorkspaceAction,
        lookup,
      );
    const share = async () =>
      (await server.inject({ url: endpoint, headers: admin })).json();
    const removals = (payload?: object, cookie = admin.cookie) =>
      server.inject({
        method: payload ? "POST" : "GET",
        url: `${url}/stories/posts/removals`,
        headers: { ...admin, cookie },
        ...(payload ? { payload } : {}),
      });
    const approve = (approval: string, cookie = admin.cookie) =>
      server.inject({
        method: "POST",
        url: endpoint,
        headers: { ...admin, cookie },
        payload: { approval },
      });
    return {
      server,
      share,
      removals,
      deliverRemoval: () =>
        deliverStoryRemoval(database.db, webOrigin, secret, lookup),
      republish: async () =>
        publish({
          selection,
          approval: (await preview({ selection })).json().fingerprint,
          confirm: true,
        }),
      approve,
      read,
      deliverPost,
      send,
      follow,
      actor,
      object,
      url,
      proxy,
      admin,
      headers,
      base,
      webOrigin,
      secret,
      lookup,
      path,
      status,
      peer,
      key,
      deliveries,
      publication: publication.json(),
      setPause: async (paused: boolean, installation = false) => {
        const path = installation
          ? "/api/admin/federation/pause"
          : `${url}/pause`;
        const previous = (
          await server.inject({ url: path, headers: admin })
        ).json().version;
        const result = await server.inject({
          url: path,
          headers: admin,
          method: "PUT",
          payload: { paused, previous },
        });
        expect(result.statusCode).toBe(200);
      },
      revise: async (markdown: string) => {
        await database.db
          .update(indexedContextArtifacts)
          .set({ title: "Installments", markdown })
          .where(eq(indexedContextArtifacts.id, story.id));
        const approval = (await preview({ selection })).json().fingerprint;
        const result = await publish({ selection, approval, confirm: true });
        expect(result.statusCode).toBe(200);
        return result.json().revision;
      },
      restart: async () => {
        await server.close();
        server = await start();
        return server;
      },
    };
  }

  test("an installation pause overrides workspace decisions across restart", async () => {
    const fixture = await followedWorkspace();
    const { admin, url, send, follow, share, approve } = fixture;
    let server = fixture.server;
    const local = `${url}/pause`;
    const global = "/api/admin/federation/pause";
    const set = (path: string, paused: boolean, previous: string) =>
      server.inject({
        method: "PUT",
        url: path,
        headers: admin,
        payload: { paused, previous },
      });
    const status = async (path: string) =>
      (await server.inject({ url: path, headers: admin })).json();
    const initial = await status(local);
    expect(initial).toMatchObject({ paused: false, installationPaused: false });
    const email = "maintainer@example.com";
    const maintainer = { ...admin, cookie: await signIn(email) };
    await database.db
      .update(users)
      .set({ isAdministrator: false })
      .where(eq(users.email, email));
    expect(
      (await server.inject({ url: local, headers: maintainer })).statusCode,
    ).toBe(404);
    expect(
      (
        await app.inject({
          url: `${fixture.base}/members`,
          method: "POST",
          headers: fixture.headers,
          payload: { email, roles: ["admin"] },
        })
      ).statusCode,
    ).toBe(201);
    expect(
      (
        await server.inject({
          url: global,
          method: "PUT",
          headers: maintainer,
          payload: { paused: true, previous: initial.version },
        })
      ).statusCode,
    ).toBe(403);
    const { approval } = await share();
    expect((await set(local, true, initial.version)).statusCode).toBe(200);
    expect(
      (await server.inject({ url: local, headers: maintainer })).json(),
    ).toMatchObject({ paused: true, changedBy: "Ada" });
    expect((await set(local, false, initial.version)).statusCode).toBe(409);
    expect(
      (await set(global, true, (await status(global)).version)).statusCode,
    ).toBe(200);
    server = await fixture.restart();
    const paused = await status(local);
    expect(paused).toMatchObject({ paused: true, installationPaused: true });
    expect((await set(local, false, paused.version)).statusCode).toBe(409);
    expect((await send(follow)).statusCode).toBe(403);
    expect((await approve(approval)).statusCode).toBe(403);
    expect(
      (await set(global, false, (await status(global)).version)).statusCode,
    ).toBe(200);
    expect((await send(follow)).statusCode).toBe(403);
    expect(
      (
        await server.inject({
          url: local,
          method: "PUT",
          headers: maintainer,
          payload: { paused: false, previous: (await status(local)).version },
        })
      ).statusCode,
    ).toBe(200);
    expect((await send(follow)).statusCode).toBe(202);
    expect((await approve((await share()).approval)).statusCode).toBe(200);
    await fixture.deliverPost();
    expect((await fixture.deliveries[0]!.json()).type).toBe("Create");
  });

  test("a workspace pause cancels ordinary retries but preserves reads and Undo", async () => {
    const {
      setPause,
      share,
      approve,
      send,
      read,
      follow,
      deliverPost,
      deliveries,
      webOrigin,
      secret,
      lookup,
      restart,
      status,
    } = await followedWorkspace();
    expect((await send(follow)).statusCode).toBe(202);
    expect((await approve((await share()).approval)).statusCode).toBe(200);
    await deliverPost();
    expect((await share()).delivery.retrying).toBe(1);
    const path = new URL((await deliveries[0]!.json()).object.id).pathname;
    await setPause(true);
    expect((await share()).delivery.cancelled).toBe(1);
    expect((await status()).followers).toMatchObject([
      { acceptance: "cancelled" },
    ]);
    expect((await read(path)).statusCode).toBe(200);
    expect(
      (await send({ ...follow, id: `${follow.actor}/later` })).statusCode,
    ).toBe(403);
    await restart();
    const deliver = () =>
      deliverWorkspaceAcceptance(database.db, webOrigin, secret, lookup);
    await deliver();
    expect(deliveries).toHaveLength(1);
    await setPause(false);
    await deliver();
    await deliverPost();
    expect(deliveries).toHaveLength(1);
    expect((await read(path)).statusCode).toBe(200);
    expect((await send(follow)).statusCode).toBe(202);
    await deliver();
    expect(await deliveries[1]!.json()).toMatchObject({
      type: "Accept",
      object: { id: follow.id },
    });
    expect((await send(follow)).statusCode).toBe(202);
    await deliver();
    await deliverPost();
    expect(deliveries).toHaveLength(2);
    expect((await status()).followers).toEqual([
      { actor: follow.actor, acceptance: "sent" },
    ]);
    await setPause(true);
    expect(
      (
        await send({
          type: "Undo",
          id: `${follow.actor}/undo`,
          actor: follow.actor,
          object: follow,
        })
      ).statusCode,
    ).toBe(202);
    expect((await status()).followers).toEqual([]);
    await setPause(false);
    expect((await send(follow)).statusCode).toBe(409);
    const fresh = { ...follow, id: `${follow.actor}/fresh` };
    expect((await send(fresh)).statusCode).toBe(202);
    await deliver();
    expect(await deliveries[2]!.json()).toMatchObject({
      type: "Accept",
      object: { id: fresh.id },
    });
  });

  test("a maintainer previews only the public Story excerpt and revision before sharing", async () => {
    const { server, url, admin, object, publication, webOrigin, deliveries } =
      await followedWorkspace();
    const endpoint = `${url}/stories/${publication.id}`;
    const preview = await server.inject({ url: endpoint, headers: admin });
    expect(preview.statusCode).toBe(200);
    expect(preview.json()).toEqual({
      actor: object,
      handle: "@roads@social.example.test",
      audience: "Public",
      title: "Checkout",
      summary: "Pay now.",
      permalink: `${webOrigin}${publication.url}?revision=${publication.revision}`,
      postId: null,
      approval: expect.any(String),
      delivery: null,
    });
    expect(deliveries).toEqual([]);
  });

  test("concurrent approvals queue one Story for the current follow only", async () => {
    const {
      share,
      approve,
      send,
      follow,
      deliveries,
      restart,
      server,
      url,
      admin,
      status,
    } = await followedWorkspace();
    const stale = await share();
    for (const enabled of [false, true]) {
      expect(
        (
          await server.inject({
            method: "PUT",
            url,
            headers: admin,
            payload: {
              handle: "roads",
              enabled,
              previous: (await status()).version,
            },
          })
        ).statusCode,
      ).toBe(200);
    }
    expect((await approve(stale.approval)).statusCode).toBe(409);
    const { approval } = await share();
    expect(
      (await approve(approval, await signIn("visitor@example.com"))).statusCode,
    ).toBe(404);
    expect((await send(follow)).statusCode).toBe(202);
    const results = await Promise.all([approve(approval), approve(approval)]);
    expect(results.map((r) => r.statusCode).sort()).toEqual([200, 409]);
    await restart();
    expect(await share()).toMatchObject({
      approval: null,
      delivery: { pending: 1, retrying: 0, sent: 0, cancelled: 0 },
    });
    expect(deliveries).toEqual([]);
  });

  test("a local author explicitly sends one approved nested answer to the remote participant", async () => {
    const {
      server,
      admin,
      publication,
      object,
      send,
      actor,
      share,
      approve,
      deliveries,
      webOrigin,
      secret,
      lookup,
      peer,
      key,
      follow,
      base,
      setPause,
    } = await followedWorkspace();
    const url = `/api/discussions/${publication.id}`;
    const read = async () =>
      (await server.inject({ url, headers: admin })).json();
    const moderate = async (change: object) => {
      expect(
        (
          await server.inject({
            url: `${url}/moderation`,
            method: "POST",
            headers: admin,
            payload: {
              version: (await read()).moderation.version,
              change,
              reason: "Discussion rules",
            },
          })
        ).statusCode,
      ).toBe(204);
    };
    const post = (payload: object) =>
      server.inject({ url, method: "POST", headers: admin, payload });
    const identity = async (previous: string | null, enabled = true) =>
      (
        await server.inject({
          method: "PUT",
          url: "/api/account/federation",
          headers: admin,
          payload: {
            handle: "author",
            previous,
            enabled,
            ...(previous ? { workspaceId: object.split("/").at(-1) } : {}),
          },
        })
      ).json();
    await moderate({ action: "policy", policy: "immediate" });
    await moderate({ action: "remote-policy", policy: "immediate" });
    await post({ text: "Earlier local comment" });
    const grant = await identity((await identity(null)).version);
    expect((await read()).publicSend).toBeUndefined();
    const other = "https://peer.example/users/jo";
    peer.mockResolvedValueOnce(
      Response.json({
        id: other,
        inbox: `${other}/inbox`,
        type: "Person",
        publicKey: { ...key, id: `${other}#main-key`, owner: other },
      }),
    );
    const unrelated = { ...follow, id: `${other}/follow`, actor: other };
    expect((await send(unrelated, unrelated, other)).statusCode).toBe(202);
    expect((await approve((await share()).approval)).statusCode).toBe(200);
    const { publicSend, comments } = await read();
    expect(publicSend).toMatchObject({
      identity: "@author@social.example.test",
      audience: "Public",
      parents: [],
    });
    const publish = {
      identity: publicSend.identity,
      audience: "Public",
      post: publicSend.post,
      id: crypto.randomUUID(),
    };
    expect(
      (await post({ text: "Private parent", replyTo: comments[0].id, publish }))
        .statusCode,
    ).toBe(409);
    const to = ["https://www.w3.org/ns/activitystreams#Public"];
    const remote = `${actor}/notes/1`;
    expect(
      (
        await send({
          type: "Create",
          id: `${remote}/create`,
          actor,
          to,
          object: {
            type: "Note",
            id: remote,
            attributedTo: actor,
            inReplyTo: publish.post,
            to,
            content: "Can I pay by card?",
          },
        })
      ).statusCode,
    ).toBe(202);
    const [replyTo] = (await read()).publicSend.parents;
    expect(replyTo).toBeTruthy();
    await moderate({ action: "policy", policy: "review-all" });
    const answer = { text: "Yes <debit> & credit", replyTo, publish };
    expect((await post(answer)).json()).toEqual({ approved: false });
    expect((await post(answer)).statusCode).toBe(201);
    const deliver = () =>
      deliverStoryReply(
        database.db,
        webOrigin,
        secret,
        decideWorkspaceAction,
        lookup,
      );
    await deliver();
    expect(deliveries).toHaveLength(0);
    await moderate({ action: "approve", commentId: publish.id });
    expect((await read()).outgoing).toMatchObject([{ status: "pending" }]);
    await deliver();
    expect((await read()).outgoing).toMatchObject([{ status: "retrying" }]);
    await vi.waitFor(
      async () => {
        await deliver();
        expect(deliveries).toHaveLength(2);
      },
      { timeout: 4000, interval: 250 },
    );
    const [first, second] = await Promise.all(
      deliveries.map((request) => request.json()),
    );
    expect(first).toEqual(second);
    expect(first).toMatchObject({
      type: "Create",
      actor: expect.stringContaining(
        `${webOrigin}/api/federation/actors/person-`,
      ),
      to,
      cc: expect.arrayContaining([actor]),
      object: {
        type: "Note",
        attributedTo: first.actor,
        inReplyTo: remote,
        to,
        cc: expect.arrayContaining([actor]),
        tag: expect.arrayContaining([{ type: "Mention", href: actor }]),
        content: "<p>Yes &lt;debit&gt; &amp; credit</p>",
      },
    });
    expect(deliveries[0]!.headers.get("signature")).toContain(first.actor);
    expect((await read()).outgoing).toMatchObject([{ status: "sent" }]);
    expect((await read()).comments).toHaveLength(3);
    expect((await read()).comments.at(-1)).toMatchObject({
      author: publish.identity,
      replyTo,
    });
    await moderate({ action: "policy", policy: "immediate" });
    const queue = async () => {
      const id = crypto.randomUUID();
      expect(
        (await post({ ...answer, publish: { ...publish, id } })).statusCode,
      ).toBe(201);
      return id;
    };
    await queue();
    await moderate({ action: "lock" });
    await deliver();
    await moderate({ action: "unlock" });
    await queue();
    await setPause(true);
    await setPause(false);
    await deliver();
    await queue();
    const endpoint = `${base}/federation/blocks`;
    for (const blocked of [true, false]) {
      const { version: previous } = (
        await server.inject({ url: endpoint, headers: admin })
      ).json();
      expect(
        (
          await server.inject({
            url: endpoint,
            headers: admin,
            method: "PUT",
            payload: {
              previous,
              kind: "actor",
              target: actor,
              blocked,
              reason: "Spam",
            },
          })
        ).statusCode,
      ).toBe(200);
      await deliver();
    }
    await queue();
    await identity(grant.version, false);
    expect((await read()).outgoing[0].status).toBe("cancelled");
    await deliver();
    expect(deliveries).toHaveLength(2);
    expect(
      peer.mock.calls.filter(
        ([url, init]) => url === `${other}/inbox` && init?.method === "POST",
      ),
    ).toHaveLength(0);
    expect(
      (await read()).outgoing.map((row: { status: string }) => row.status),
    ).toEqual(["cancelled", "cancelled", "cancelled", "cancelled", "sent"]);
    expect((await read()).publicSend).toBeUndefined();
  });

  test("a local author can address the shared Story until membership ends", async () => {
    const {
      admin,
      headers,
      base,
      object,
      server,
      publication,
      parent,
      actor,
      send,
      reply,
      decide,
      proxy,
      deliveries,
      webOrigin,
      secret,
      lookup,
    } = await sharedDiscussion();
    const visitor = { ...admin, cookie: await signIn("visitor@example.com") };
    const member = await app.inject({
      method: "POST",
      url: `${base}/members`,
      headers,
      payload: { email: "visitor@example.com", roles: ["viewer"] },
    });
    expect(member.statusCode).toBe(201);
    const identity = async (previous: string | null) =>
      (
        await server.inject({
          method: "PUT",
          url: "/api/account/federation",
          headers: visitor,
          payload: {
            handle: "author",
            previous,
            enabled: true,
            ...(previous ? { workspaceId: object.split("/").at(-1) } : {}),
          },
        })
      ).json();
    const url = `/api/discussions/${publication.id}`;
    const read = async (headers = visitor) =>
      (await server.inject({ url, headers })).json();
    const version = (await read(admin)).moderation.version;
    expect(
      (
        await server.inject({
          method: "POST",
          url: `${url}/moderation`,
          headers: admin,
          payload: {
            version,
            change: { action: "policy", policy: "immediate" },
            reason: "Open discussion",
          },
        })
      ).statusCode,
    ).toBe(204);
    const person = await identity(null);
    expect((await read()).publicSend).toBeUndefined();
    await identity(person.version);
    await send(reply("Can I use a gift card?"));
    const publish = (text = "We accept gift cards") =>
      server.inject({
        method: "POST",
        url,
        headers: visitor,
        payload: {
          text,
          publish: {
            id: crypto.randomUUID(),
            post: parent,
            identity: "@author@social.example.test",
            audience: "Public",
          },
        },
      });
    expect((await publish("Withdraw this answer")).statusCode).toBe(201);
    const deliver = () =>
      deliverStoryReply(
        database.db,
        webOrigin,
        secret,
        decideWorkspaceAction,
        lookup,
      );
    await deliver();
    expect(await deliveries[1]!.json()).toMatchObject({
      object: {
        inReplyTo: parent,
        cc: expect.arrayContaining([actor, object]),
      },
    });
    expect((await publish("Keep this hidden")).statusCode).toBe(201);
    const hidden = (await read()).outgoing[0].id;
    expect(
      await decide(
        { action: "hide", commentId: hidden },
        (await read(admin)).moderation.version,
      ),
    ).toBe(204);
    expect((await publish()).statusCode).toBe(201);
    expect(
      (
        await app.inject({
          method: "DELETE",
          url: `${base}/members/${member.json().id}`,
          headers,
        })
      ).statusCode,
    ).toBe(204);
    await deliver();
    expect(deliveries).toHaveLength(2);
    expect((await read()).publicSend).toBeUndefined();
    expect((await publish()).statusCode).toBe(409);
    const [queued, , sent] = (await read()).outgoing;
    expect(queued.status).toBe("cancelled");
    expect((await read()).comments.at(-1).author).toBe(
      "@author@social.example.test",
    );
    const withdraw = (headers: typeof visitor) =>
      server.inject({
        method: "POST",
        url: "/api/account/federation/withdraw",
        headers,
        payload: { source: "local", id: sent.id },
      });
    expect((await withdraw(admin)).statusCode).toBe(404);
    expect((await withdraw(visitor)).statusCode).toBe(204);
    expect((await withdraw(visitor)).statusCode).toBe(204);
    expect(
      (await read()).comments.map((row: { id: string }) => row.id),
    ).not.toContain(sent.id);
    expect((await read()).withdrawals).toEqual([
      { id: sent.id, status: "pending" },
    ]);
    expect(
      await decide(
        { action: "approve", commentId: sent.id },
        (await read(admin)).moderation.version,
      ),
    ).toBe(409);
    await deliverReplyRemoval(database.db, webOrigin, secret, lookup);
    expect(await deliveries[2]!.json()).toMatchObject({
      type: "Delete",
      object: expect.stringContaining(sent.id),
    });
    expect((await read()).withdrawals).toEqual([
      { id: sent.id, status: "sent" },
    ]);
    expect(
      (await deleteAccount(visitor.cookie, "visitor@example.com")).statusCode,
    ).toBe(204);
    const remaining = await read(admin);
    expect(remaining.comments.at(-1)).toMatchObject({
      id: queued.id,
      author: "Ghost",
    });
    expect(
      remaining.moderation.queue.map((row: { id: string }) => row.id),
    ).not.toContain(sent.id);
    const page = await server.inject({ url: publication.url, headers: proxy });
    expect(page.body).toContain("Ghost");
    expect(page.body).toContain("We accept gift cards");
    expect(page.body).not.toMatch(
      /Keep this hidden|Withdraw this answer|@author@/,
    );
  });

  test("signed public replies enter a separate workspace review queue", async () => {
    const {
      server,
      admin,
      proxy,
      webOrigin,
      publication,
      send,
      actor,
      follow,
      share,
      approve,
      deliverPost,
      deliveries,
      base,
      revise,
    } = await followedWorkspace();
    expect((await send(follow)).statusCode).toBe(202);
    expect((await approve((await share()).approval)).statusCode).toBe(200);
    await deliverPost();
    const parent = (await deliveries[0]!.json()).object.id;
    const url = `/api/discussions/${publication.id}`;
    const read = async (headers = admin) =>
      (await server.inject({ url, headers })).json();
    const decide = async (change: object, version: string | null) =>
      (
        await server.inject({
          method: "POST",
          url: `${url}/moderation`,
          headers: admin,
          payload: { version, change, reason: "Community rules" },
        })
      ).statusCode;
    const to = ["https://www.w3.org/ns/activitystreams#Public"];
    const create = (id: string, inReplyTo = parent) => ({
      type: "Create",
      actor,
      id: `${actor}/activities/${id}`,
      to,
      object: {
        type: "Note",
        id: `${actor}/notes/${id}`,
        attributedTo: actor,
        inReplyTo,
        to,
        content: `<p>Remote ${id}</p>`,
      },
    });
    expect((await read()).moderation.remotePolicy).toBe("disabled");
    await send(create("closed"));
    expect(
      await decide({ action: "remote-policy", policy: "first-post" }, null),
    ).toBe(204);
    const first = create("one");
    expect((await send(first)).statusCode).toBe(202);
    await send(first);
    const { moderation, comments } = await read();
    expect(comments).toEqual([]);
    expect(moderation.queue).toEqual([
      expect.objectContaining({
        author: actor,
        text: "Remote one",
        status: "pending",
      }),
    ]);
    const commentId = moderation.queue[0].id;
    expect(
      await decide({ action: "approve", commentId }, moderation.version),
    ).toBe(204);
    expect(
      await decide({ action: "hide", commentId }, moderation.version),
    ).toBe(409);
    expect((await send(create("two", first.object.id))).statusCode).toBe(202);
    expect((await read()).comments).toMatchObject([
      { author: actor, text: "Remote one" },
      { replyTo: commentId, text: "Remote two" },
    ]);
    const visitor = { ...admin, cookie: await signIn("visitor@example.com") };
    await database.db
      .update(users)
      .set({ isAdministrator: false })
      .where(eq(users.email, "visitor@example.com"));
    expect(
      (
        await server.inject({
          method: "POST",
          url: `${url}/moderation`,
          headers: visitor,
          payload: {
            version: null,
            change: { action: "lock" },
            reason: "Denied",
          },
        })
      ).statusCode,
    ).toBe(403);
    const page = async () =>
      (
        await server.inject({
          url: `${publication.url}?revision=${publication.revision}`,
          headers: proxy,
        })
      ).body;
    expect(await page()).toContain(`href="#comment-${commentId}"`);
    expect(await page()).toContain(
      `/report/${publication.revision}/${commentId}`,
    );
    const report = async () =>
      server.inject({
        method: "POST",
        url: "/api/reports",
        headers: visitor,
        payload: {
          target: "reply",
          revision: publication.revision,
          commentId,
          reason: "Private concern",
        },
      });
    expect((await report()).statusCode).toBe(204);
    expect(
      (
        await server.inject({ url: "/api/admin/reports", headers: admin })
      ).json(),
    ).toMatchObject([
      { target: "reply", targetId: commentId, reason: "Private concern" },
    ]);
    expect((await read(visitor)).moderation).toBeNull();
    expect(await page()).not.toContain("Private concern");
    const moderate = async (change: object) =>
      expect(await decide(change, (await read()).moderation.version)).toBe(204);
    await moderate({ action: "hide", commentId });
    expect((await report()).statusCode).toBe(404);
    expect(await page()).not.toContain("Remote one");
    expect((await read(visitor)).comments).toEqual([
      expect.objectContaining({ text: "Remote two" }),
    ]);
    expect((await read(visitor)).comments[0]).not.toHaveProperty("replyTo");
    await send(create("hidden", first.object.id));
    await send(create("three"));
    expect(
      (await read()).moderation.queue.map((c: { status: string }) => c.status),
    ).toEqual(["hidden", "approved", "pending"]);
    await moderate({ action: "approve", commentId });
    await moderate({ action: "remote-policy", policy: "review-all" });
    await send(create("four"));
    expect((await read()).moderation.queue.at(-1).status).toBe("pending");
    await moderate({ action: "remote-policy", policy: "immediate" });
    await moderate({ action: "lock" });
    await send(create("locked"));
    await moderate({ action: "unlock" });
    const restricted = create("private");
    for (const audience of [[actor], [`${actor}/followers`], []]) {
      await send({
        ...restricted,
        to: audience,
        cc: to,
        object: { ...restricted.object, to: audience, cc: to },
      });
    }
    await send({
      ...restricted,
      object: { ...restricted.object, to: [actor] },
    });
    await send({ ...restricted, to: [actor] });
    expect(
      (
        await send({
          ...restricted,
          object: { ...restricted.object, attributedTo: `${actor}/other` },
        })
      ).statusCode,
    ).toBe(403);
    expect((await send(restricted, first)).statusCode).toBe(403);
    await send(create("unrelated", `${parent}?query=1`));
    await send({ ...first, id: `${actor}/new` });
    await send({ ...create("replay"), id: first.id });
    await send(create("five"));
    expect((await read()).moderation.queue).toHaveLength(5);
    expect((await read(visitor)).comments.at(-1).text).toBe("Remote five");
    for (const [kind, target, endpoint] of [
      ["actor", actor, `${base}/federation/blocks`],
      ["domain", "peer.example", "/api/admin/federation/blocks"],
    ] as const) {
      for (const blocked of [true, false]) {
        const { version: previous } = (
          await server.inject({ url: endpoint, headers: admin })
        ).json();
        const result = await server.inject({
          method: "PUT",
          url: endpoint,
          headers: admin,
          payload: { previous, kind, target, blocked, reason: "Spam" },
        });
        expect(result.statusCode).toBe(200);
        expect((await page()).includes("Remote five")).toBe(!blocked);
        expect((await read(visitor)).comments).toHaveLength(blocked ? 0 : 3);
        if (blocked)
          expect((await send(create("blocked"))).statusCode).toBe(403);
      }
    }
    await moderate({ action: "remote-policy", policy: "disabled" });
    await send(create("disabled"));
    expect((await read()).moderation.queue).toHaveLength(5);
    expect((await read()).moderation.history[0]).toMatchObject({
      reason: "Community rules",
      change: { action: "remote-policy", policy: "disabled" },
    });
    await moderate({ action: "policy", policy: "immediate" });
    expect(
      (
        await server.inject({
          method: "POST",
          url,
          headers: visitor,
          payload: { text: "Local only" },
        })
      ).statusCode,
    ).toBe(201);
    const local = (await read()).comments.at(-1);
    await moderate({ action: "remote-policy", policy: "immediate" });
    await send(
      create("local", `${webOrigin}${publication.url}#comment-${local.id}`),
    );
    expect((await read()).moderation.queue).toHaveLength(6);
    const next = await revise("Pay later.");
    expect(next).not.toBe(publication.revision);
    expect((await approve((await share()).update.approval)).statusCode).toBe(
      200,
    );
    expect((await send(create("updated", first.object.id))).statusCode).toBe(
      202,
    );
    expect((await read()).comments.at(-1)).toMatchObject({
      text: "Remote updated",
      replyTo: commentId,
    });
    for (const revision of [next, publication.revision]) {
      const html = (
        await server.inject({
          url: `${publication.url}?revision=${revision}`,
          headers: proxy,
        })
      ).body;
      expect(html).toContain("Remote two");
      expect(html).toContain("Remote updated");
      expect(html).toContain(`href="#comment-${commentId}"`);
    }
  });

  async function sharedDiscussion() {
    const fixture = await followedWorkspace();
    const {
      admin,
      server,
      publication,
      send,
      follow,
      share,
      approve,
      deliverPost,
      deliveries,
      actor,
      object,
    } = fixture;
    await send(follow);
    expect((await approve((await share()).approval)).statusCode).toBe(200);
    await deliverPost();
    const parent = (await deliveries[0]!.json()).object.id;
    const url = `/api/discussions/${publication.id}`;
    const read = async (instance = server) =>
      (await instance.inject({ url, headers: admin })).json();
    expect(
      (
        await server.inject({
          url: `${url}/moderation`,
          method: "POST",
          headers: admin,
          payload: {
            version: null,
            reason: "Open discussion",
            change: { action: "remote-policy", policy: "immediate" },
          },
        })
      ).statusCode,
    ).toBe(204);
    const to = ["https://www.w3.org/ns/activitystreams#Public", object];
    function reply(text: string, inReplyTo = parent) {
      const id = `${actor}/replies/${crypto.randomUUID()}`;
      return {
        "@context": "https://www.w3.org/ns/activitystreams",
        type: "Create",
        id: `${id}/create`,
        actor,
        to,
        object: {
          type: "Note",
          id,
          attributedTo: actor,
          to,
          inReplyTo,
          content: `<p>${text}</p>`,
          published: new Date().toISOString(),
          tag: [{ type: "Mention", href: object }],
        },
      };
    }
    async function decide(change: object, version: string, instance = server) {
      return (
        await instance.inject({
          url: `${url}/moderation`,
          method: "POST",
          headers: admin,
          payload: { version, reason: "Community rules", change },
        })
      ).statusCode;
    }
    return { ...fixture, read, reply, parent, decide };
  }

  test.each(["first-post", "review-all"])(
    "signed public replies need fresh approval after each edit under %s",
    async (policy) => {
      const { read, reply, send, decide, restart } = await sharedDiscussion();
      expect(
        await decide(
          { action: "remote-policy", policy },
          (await read()).moderation.version,
        ),
      ).toBe(204);
      const first = reply("First");
      await send(first);
      const { moderation } = await read();
      const commentId = moderation.queue[0].id;
      const approve = { action: "approve", commentId };
      expect(await decide(approve, moderation.version)).toBe(204);
      await send(reply("Child", first.object.id));
      const before = await read();
      expect(before.comments).toHaveLength(policy === "first-post" ? 2 : 1);
      const edit = {
        ...first,
        type: "Update",
        id: `${first.id}/edit`,
        object: { ...first.object, content: "Revised" },
      };
      expect((await send(edit)).statusCode).toBe(202);
      const pending = await read();
      expect(pending.comments).toHaveLength(before.comments.length - 1);
      if (policy === "first-post")
        expect(pending.comments[0]).not.toHaveProperty("replyTo");
      expect(pending.moderation.queue[0]).toMatchObject({
        id: commentId,
        text: "Revised",
        status: "pending",
      });
      expect(await decide(approve, before.moderation.version)).toBe(409);
      await send({
        ...edit,
        id: `${edit.id}/again`,
        object: { ...edit.object, content: "Latest" },
      });
      expect(await decide(approve, pending.moderation.version)).toBe(409);
      expect(await decide(approve, (await read()).moderation.version)).toBe(
        204,
      );
      const restarted = await restart();
      await send(edit);
      const restored = await read(restarted);
      expect(restored.comments[0]).toMatchObject({
        id: commentId,
        text: "Latest",
      });
      if (policy === "first-post")
        expect(restored.comments[1].replyTo).toBe(commentId);
    },
  );

  test("a signed Delete before Create retires only that reply", async () => {
    const { read, send, reply, peer, key } = await sharedDiscussion();
    const late = reply("Deleted");
    const deletion = {
      type: "Delete",
      id: `${late.id}/delete`,
      actor: late.actor,
      object: late.object.id,
    };
    expect((await send(deletion)).statusCode).toBe(202);
    expect((await send(late)).statusCode).toBe(202);
    const fresh = reply("Fresh");
    const other = "https://peer.example/users/other";
    peer.mockResolvedValueOnce(
      Response.json({
        type: "Person",
        id: other,
        inbox: `${other}/inbox`,
        publicKey: { ...key, id: `${other}#main-key`, owner: other },
      }),
    );
    const unrelated = {
      ...deletion,
      actor: other,
      id: `${other}/delete`,
      object: fresh.object.id,
    };
    expect((await send(unrelated, unrelated, other)).statusCode).toBe(202);
    expect((await send(fresh)).statusCode).toBe(202);
    expect((await read()).comments).toMatchObject([{ text: "Fresh" }]);
  });

  test("signed public replies lose deleted parents even with posting disabled", async () => {
    const {
      read,
      send,
      server,
      publication,
      proxy,
      reply,
      decide,
      setPause,
      restart,
    } = await sharedDiscussion();
    const parent = reply("Can I use a gift card?");
    await send(parent);
    const child = reply("Yes, at checkout.", parent.object.id);
    await send(child);
    const { comments, moderation } = await read();
    const commentId = comments[0].id;
    expect(comments[1].replyTo).toBe(commentId);
    const page = async (instance = server) =>
      (
        await instance.inject({
          url: `${publication.url}?revision=${publication.revision}`,
          headers: proxy,
        })
      ).body;
    expect(await page()).toContain(`href="#comment-${commentId}"`);
    const remove = {
      type: "Delete",
      actor: parent.actor,
      id: `${parent.id}/delete`,
      object: { type: "Tombstone", id: parent.object.id },
    };
    expect((await send(remove, parent)).statusCode).toBe(403);
    expect(
      await decide(
        { action: "remote-policy", policy: "disabled" },
        moderation.version,
      ),
    ).toBe(204);
    await setPause(true);
    const stale = (await read()).moderation.version;
    expect((await send(remove)).statusCode).toBe(202);
    expect(await decide({ action: "approve", commentId }, stale)).toBe(409);
    expect((await read()).moderation.queue).toHaveLength(1);
    await setPause(false);
    expect(
      await decide(
        { action: "remote-policy", policy: "immediate" },
        (await read()).moderation.version,
      ),
    ).toBe(204);
    const restarted = await restart();
    await send(remove);
    await send({
      ...remove,
      id: `${remove.id}/again`,
      object: parent.object.id,
    });
    await send({ ...parent, type: "Update", id: `${parent.id}/late` });
    await send({ ...parent, id: `${parent.id}/replay` });
    const remaining = await read(restarted);
    expect(remaining.comments).toMatchObject([
      { id: comments[1].id, text: "Yes, at checkout." },
    ]);
    expect(remaining.comments[0]).not.toHaveProperty("replyTo");
    expect(remaining.moderation.queue).toHaveLength(1);
    const html = await page(restarted);
    expect(html).toContain("Yes, at checkout.");
    expect(html).not.toContain("Can I use a gift card?");
    expect(html).not.toContain(commentId);
    expect(
      await decide(
        { action: "remote-policy", policy: "review-all" },
        remaining.moderation.version,
        restarted,
      ),
    ).toBe(204);
    const edit = {
      ...child,
      type: "Update",
      id: `${child.id}/edit`,
      object: { ...child.object, content: "Only in store." },
    };
    expect((await send(edit)).statusCode).toBe(202);
    expect((await read(restarted)).comments).toEqual([]);
    expect((await read(restarted)).moderation.queue).toMatchObject([
      { text: "Only in store.", status: "pending" },
    ]);
  });

  test("signed public replies recheck immediate edits and reject stale activity", async () => {
    const {
      read,
      reply,
      send,
      decide,
      setPause,
      actor,
      server,
      admin,
      url,
      peer,
      key,
    } = await sharedDiscussion();
    const first = reply("First");
    await send(first);
    const edit = (content: string, updated?: string) => ({
      ...first,
      type: "Update",
      id: `${actor}/updates/${crypto.randomUUID()}`,
      object: { ...first.object, content, updated },
    });
    const forged = edit("Forged");
    const other = `${actor}/other`;
    const impersonation = {
      ...forged,
      actor: other,
      object: { ...forged.object, attributedTo: other },
    };
    for (const activity of [
      impersonation,
      {
        type: "Delete",
        id: `${other}/delete`,
        actor: other,
        object: first.object.id,
      },
    ]) {
      peer.mockResolvedValueOnce(
        Response.json({
          id: other,
          type: "Person",
          inbox: `${other}/inbox`,
          publicKey: { ...key, id: `${other}#main-key`, owner: other },
        }),
      );
      expect((await send(activity, activity, other)).statusCode).toBe(403);
    }
    expect(
      (
        await send({
          ...forged,
          object: { ...forged.object, attributedTo: other },
        })
      ).statusCode,
    ).toBe(403);
    await send({ ...forged, object: { ...forged.object, to: [actor] } });
    expect((await send(edit("<script>bad()</script>"))).statusCode).toBe(400);
    const moderate = async (action: string) =>
      expect(await decide({ action }, (await read()).moderation.version)).toBe(
        204,
      );
    await moderate("lock");
    await send(edit("Locked"));
    await moderate("unlock");
    const blocked = edit("Blocked");
    for (const active of [true, false]) {
      const endpoint = `${url}/blocks`;
      const previous = (
        await server.inject({ url: endpoint, headers: admin })
      ).json().version;
      expect(
        (
          await server.inject({
            url: endpoint,
            method: "PUT",
            headers: admin,
            payload: {
              kind: "actor",
              target: actor,
              blocked: active,
              previous,
              reason: "Spam",
            },
          })
        ).statusCode,
      ).toBe(200);
      if (active) expect((await send(blocked)).statusCode).toBe(403);
    }
    expect((await read()).comments[0].text).toBe("First");
    await setPause(true);
    const paused = edit("Paused");
    expect((await send(paused)).statusCode).toBe(403);
    await send(first);
    await setPause(false);
    await send(paused);
    expect((await read()).comments[0].text).toBe("First");
    await send(
      edit("<p>Latest<script>bad()</script></p>", "2030-01-02T00:00:00Z"),
    );
    await send(edit("Late", "2030-01-01T00:00:00Z"));
    expect((await read()).comments[0].text).toBe("Latest");
  });

  test.each(["workspace", "installation"])(
    "signed public replies skipped during %s pause cannot replay after resume",
    async (scope) => {
      const { send, read, reply, setPause, restart } = await sharedDiscussion();
      const first = reply("First");
      await send(first);
      await setPause(true, scope === "installation");
      const skipped = reply("Skipped", first.object.id);
      expect((await send(skipped)).statusCode).toBe(403);
      expect((await read()).moderation.queue).toHaveLength(1);
      const restarted = await restart();
      await setPause(false, scope === "installation");
      await send(skipped);
      await send({ ...skipped, id: `${skipped.id}/retry` });
      await send({ ...reply("New object"), id: skipped.id });
      await send(reply("After", first.object.id));
      const { comments, moderation } = await read(restarted);
      expect(moderation.queue).toHaveLength(2);
      expect(comments).toMatchObject([
        { text: "First" },
        { text: "After", replyTo: comments[0].id },
      ]);
    },
  );

  test.each(["post", "revision"])(
    "signed public replies to a withdrawn %s and its children stay out of a reshare",
    async (kind) => {
      const {
        server,
        admin,
        base,
        publication,
        send,
        read,
        reply,
        parent,
        share,
        approve,
        removals,
        republish,
        deliverPost,
        deliveries,
      } = await sharedDiscussion();
      const first = reply("Old");
      await send(first);
      const nested = reply("Child", first.object.id);
      await send(nested);
      expect((await read()).comments).toHaveLength(2);
      if (kind === "post") {
        expect(
          (await removals({ action: "remove", postId: (await share()).postId }))
            .statusCode,
        ).toBe(200);
      } else {
        expect(
          (
            await server.inject({
              method: "DELETE",
              url: `${base}/public-stories/${publication.id}/${publication.revision}`,
              headers: admin,
            })
          ).statusCode,
        ).toBe(204);
        expect((await republish()).statusCode).toBe(200);
      }
      expect((await approve((await share()).approval)).statusCode).toBe(200);
      await deliverPost();
      const fresh = (await deliveries.at(-1)!.json()).object.id;
      expect(fresh).not.toBe(parent);
      for (const uri of [parent, first.object.id, nested.object.id]) {
        await send(reply("Late", uri));
      }
      await send(reply("Fresh", fresh));
      const { comments, moderation } = await read();
      expect(moderation.queue).toHaveLength(1);
      expect(comments).toMatchObject([{ text: "Fresh" }]);
    },
  );

  test("signed public replies decode escaped text from a Personal identity once", async () => {
    const { send, read, reply } = await sharedDiscussion();
    expect((await send(reply("A &amp; B &lt;ok&gt;"))).statusCode).toBe(202);
    expect((await read()).comments).toMatchObject([{ text: "A & B <ok>" }]);
  });

  test("signed public replies need separate approval in each workspace", async () => {
    for (const slug of ["roads", "trails"]) {
      const {
        server,
        admin,
        publication,
        send,
        actor,
        follow,
        share,
        approve,
        deliverPost,
        deliveries,
        peer,
        key,
      } = await followedWorkspace(slug);
      expect(
        (await send({ ...follow, id: `${actor}/follow/${slug}` })).statusCode,
      ).toBe(202);
      expect((await approve((await share()).approval)).statusCode).toBe(200);
      await deliverPost();
      const inReplyTo = (await deliveries.at(-1)!.json()).object.id;
      const url = `/api/discussions/${publication.id}`;
      const read = async () =>
        (await server.inject({ url, headers: admin })).json();
      const decide = async (change: object) =>
        expect(
          (
            await server.inject({
              method: "POST",
              url: `${url}/moderation`,
              headers: admin,
              payload: {
                version: (await read()).moderation.version,
                change,
                reason: "Community rules",
              },
            })
          ).statusCode,
        ).toBe(204);
      await decide({ action: "remote-policy", policy: "first-post" });
      const to = "https://www.w3.org/ns/activitystreams#Public";
      const activity = {
        type: "Create",
        id: `${actor}/create/${slug}`,
        actor,
        to,
        object: {
          type: "Note",
          id: `${actor}/note/${slug}`,
          inReplyTo,
          to,
          attributedTo: actor,
          content: "Is there a map?",
        },
      };
      expect((await send(activity)).statusCode).toBe(202);
      const { moderation, comments } = await read();
      expect(comments).toEqual([]);
      expect(moderation.queue[0].status).toBe("pending");
      await decide({ action: "approve", commentId: moderation.queue[0].id });
      expect((await read()).comments).toHaveLength(1);
      const other = "https://peer.example/users/jo";
      peer.mockResolvedValueOnce(
        Response.json({
          id: other,
          inbox: `${other}/inbox`,
          type: "Person",
          publicKey: { ...key, id: `${other}#main-key`, owner: other },
        }),
      );
      const second = {
        ...activity,
        id: `${other}/create/${slug}`,
        actor: other,
        object: {
          ...activity.object,
          id: `${other}/note/${slug}`,
          attributedTo: other,
        },
      };
      expect((await send(second, second, other)).statusCode).toBe(202);
      expect((await read()).moderation.queue.at(-1)).toMatchObject({
        author: other,
        status: "pending",
      });
      peer.mockRestore();
    }
  });

  test("a Story update needs a fresh preview and exactly one approval", async () => {
    const {
      share,
      approve,
      revise,
      read,
      deliverPost,
      deliveries,
      send,
      follow,
      server,
      proxy,
    } = await followedWorkspace();
    await send(follow);
    const original = await share();
    await approve(original.approval);
    await deliverPost();
    const path = new URL((await deliveries[0]!.json()).object.id).pathname;
    await revise("Pay later.");
    const preview = await share();
    expect(preview).toMatchObject({
      summary: "Pay now.",
      permalink: original.permalink,
      update: {
        title: "Installments",
        summary: "Pay later.",
        approval: expect.any(String),
      },
    });
    const latest = await revise("Pay tomorrow.");
    expect((await approve(preview.update.approval)).statusCode).toBe(409);
    expect((await read(path)).json().url).toBe(original.permalink);
    const link = new URL(original.permalink);
    const page = await server.inject({
      url: link.pathname + link.search,
      headers: proxy,
    });
    expect(page.statusCode).toBe(200);
    expect(page.body).toContain("Pay now.");
    expect(page.body).not.toContain("Pay tomorrow.");
    const { update } = await share();
    expect(update.permalink).toBe(
      `${link.origin}${link.pathname}?revision=${latest}`,
    );
    const results = await Promise.all([
      approve(update.approval),
      approve(update.approval),
    ]);
    expect(results.map((r) => r.statusCode).sort()).toEqual([200, 409]);
    expect(await share()).toMatchObject({
      summary: "Pay tomorrow.",
      permalink: update.permalink,
      approval: null,
      delivery: { pending: 1 },
    });
    expect((await read(path)).json().url).toBe(update.permalink);
  });

  async function signedStoryActivity(request: Request, publicKey: string) {
    const signature = request.headers.get("signature")!;
    const message = /headers="([^"]+)"/
      .exec(signature)![1]!
      .split(" ")
      .map(
        (name) =>
          `${name}: ${name === "(request-target)" ? "post /users/ada/inbox" : request.headers.get(name)}`,
      )
      .join("\n");
    expect(
      verify(
        "sha256",
        Buffer.from(message),
        publicKey,
        Buffer.from(/signature="([^"]+)"/.exec(signature)![1]!, "base64"),
      ),
    ).toBe(true);
    const body = await request.text();
    expect(request.headers.get("digest")).toBe(
      `SHA-256=${createHash("sha256").update(body).digest("base64")}`,
    );
    return JSON.parse(body);
  }

  test("the first approved revision after a skipped unsent Create starts with a Create", async () => {
    const {
      server,
      proxy,
      path,
      send,
      follow,
      share,
      approve,
      revise,
      setPause,
      deliverPost,
      deliveries,
    } = await followedWorkspace();
    const key = (await server.inject({ url: path, headers: proxy })).json()
      .publicKey.publicKeyPem;
    await send(follow);
    await approve((await share()).approval);
    for (const paused of [true, false]) {
      await setPause(paused);
      await deliverPost();
      expect(deliveries).toHaveLength(0);
    }
    await revise("Pay tomorrow.");
    const { update } = await share();
    expect((await approve(update.approval)).statusCode).toBe(200);
    await deliverPost();
    expect(await signedStoryActivity(deliveries[0]!, key)).toMatchObject({
      type: "Create",
      object: {
        url: update.permalink,
        content: expect.stringContaining("Pay tomorrow."),
      },
    });
  });

  test("a pause cancels a queued Story update without retiring the thread", async () => {
    const publisher = await followedWorkspace();
    const {
      send,
      follow,
      share,
      approve,
      revise,
      read,
      deliverPost,
      deliveries,
      setPause,
      server,
    } = publisher;
    const key = (
      await server.inject({ url: publisher.path, headers: publisher.proxy })
    ).json().publicKey.publicKeyPem;
    expect((await send(follow)).statusCode).toBe(202);
    await approve((await share()).approval);
    await deliverPost();
    const created = await signedStoryActivity(deliveries[0]!, key);
    const path = new URL(created.object.id).pathname;
    await revise("Pay later.");
    const { update } = await share();
    expect((await approve(update.approval)).statusCode).toBe(200);
    expect((await share()).delivery.pending).toBe(1);
    await setPause(true);
    expect((await share()).delivery.cancelled).toBe(1);
    expect((await read(path)).json().url).toBe(update.permalink);
    const original = new URL(created.object.url);
    expect(
      (
        await server.inject({
          url: original.pathname + original.search,
          headers: publisher.proxy,
        })
      ).body,
    ).toContain("Pay now.");
    await revise("Pay tomorrow.");
    expect((await approve((await share()).update.approval)).statusCode).toBe(
      403,
    );
    await deliverPost();
    await publisher.restart();
    await setPause(false);
    await deliverPost();
    expect(deliveries).toHaveLength(1);
    const fresh = (await share()).update;
    expect((await approve(fresh.approval)).statusCode).toBe(200);
    await deliverPost();
    expect(deliveries).toHaveLength(2);
    expect(await signedStoryActivity(deliveries[1]!, key)).toMatchObject({
      type: "Update",
      object: { id: created.object.id, url: fresh.permalink },
    });
  });

  test("signed Story updates keep the thread and supersede unacknowledged edits", async () => {
    const {
      share,
      approve,
      revise,
      send,
      follow,
      server,
      proxy,
      path,
      read,
      deliverPost,
      deliveries,
      peer,
      restart,
    } = await followedWorkspace();
    await send(follow);
    const key = (await server.inject({ url: path, headers: proxy })).json()
      .publicKey.publicKeyPem;
    await approve((await share()).approval);
    await deliverPost();
    const created = await signedStoryActivity(deliveries[0]!, key);
    const threads = new Map([
      [created.object.id, { note: created.object, replies: ["When?"] }],
    ]);
    async function edit(summary: string) {
      await revise(summary);
      const { update } = await share();
      expect((await approve(update.approval)).statusCode).toBe(200);
      await deliverPost();
      const activity = await signedStoryActivity(deliveries.at(-1)!, key);
      const url = update.permalink;
      expect(activity).toEqual({
        ...created,
        type: "Update",
        id: expect.stringMatching(/^https:/),
        object: {
          ...created.object,
          name: "Installments",
          content: `<p>Installments</p><p>${summary}</p><p><a href="${url}">${url}</a></p>`,
          url,
          updated: expect.any(String),
        },
      });
      return activity;
    }
    peer.mockImplementationOnce(async (url, init) => {
      deliveries.push(new Request(url, init));
      throw new Error("Lost acknowledgement");
    });
    const earlier = await edit("Pay later.");
    expect((await share()).delivery.retrying).toBe(1);
    await restart();
    const latest = await edit("Pay tomorrow.");
    expect(new Set([created.id, earlier.id, latest.id]).size).toBe(3);
    expect(Date.parse(latest.object.updated)).toBeGreaterThan(
      Date.parse(earlier.object.updated),
    );
    for (const { object } of [latest, earlier, latest]) {
      const thread = threads.get(object.id)!;
      if (
        Date.parse(object.updated) >
        Date.parse(thread.note.updated ?? thread.note.published)
      )
        thread.note = object;
    }
    expect([...threads.values()]).toEqual([
      { note: latest.object, replies: ["When?"] },
    ]);
    expect(
      (await read(new URL(created.object.id).pathname)).json(),
    ).toMatchObject(latest.object);
    expect((await share()).delivery.sent).toBe(1);
    await deliverPost();
    expect(deliveries).toHaveLength(3);
  });

  test("a signed Story Create survives lost acknowledgement and restart until unfollow", async () => {
    const {
      share,
      approve,
      send,
      read,
      follow,
      deliverPost,
      deliveries,
      restart,
      object,
      server,
      path,
      proxy,
    } = await followedWorkspace();
    expect((await send(follow)).statusCode).toBe(202);
    const profile = (await server.inject({ url: path, headers: proxy })).json();
    const { approval, permalink } = await share();
    expect((await approve(approval)).statusCode).toBe(200);
    await deliverPost();
    expect((await share()).delivery.retrying).toBe(1);
    const restarted = await restart();
    await vi.waitFor(
      async () => {
        await deliverPost();
        expect(deliveries).toHaveLength(2);
      },
      { timeout: 3500, interval: 250 },
    );
    await deliverPost();
    expect(deliveries).toHaveLength(2);
    expect((await share()).delivery.sent).toBe(1);
    expect(await deliveries[1]!.clone().text()).toBe(
      await deliveries[0]!.clone().text(),
    );
    const posts = new Map();
    for (const request of deliveries) {
      const activity = await signedStoryActivity(
        request,
        profile.publicKey.publicKeyPem,
      );
      expect(activity).toEqual({
        "@context": "https://www.w3.org/ns/activitystreams",
        type: "Create",
        actor: object,
        id: expect.stringMatching(/^https:/),
        to: "https://www.w3.org/ns/activitystreams#Public",
        object: {
          type: "Note",
          id: expect.stringContaining(`${object}/stories/`),
          attributedTo: object,
          to: "https://www.w3.org/ns/activitystreams#Public",
          name: "Checkout",
          content: `<p>Checkout</p><p>Pay now.</p><p><a href="${permalink}">${permalink}</a></p>`,
          url: permalink,
          published: expect.any(String),
        },
      });
      posts.set(activity.id, activity.object);
    }
    expect(posts.size).toBe(1);
    const note = [...posts.values()][0];
    const url = new URL(note.id).pathname;
    expect((await read(url)).json()).toMatchObject(note);
    const link = new URL(permalink);
    const page = await restarted.inject({
      url: link.pathname + link.search,
      headers: proxy,
    });
    expect(page.statusCode).toBe(200);
    expect(page.body).toContain("Pay now.");
    expect(page.body).not.toContain("<script");
    expect(
      (
        await send({
          type: "Undo",
          id: `${follow.actor}/undo`,
          actor: follow.actor,
          object: follow,
        })
      ).statusCode,
    ).toBe(202);
    expect((await read(url)).statusCode).toBe(404);
    expect(
      (await send({ ...follow, id: `${follow.actor}/again` })).statusCode,
    ).toBe(202);
    await deliverPost();
    expect(deliveries).toHaveLength(2);
    expect((await read(url)).statusCode).toBe(404);
  });

  test("retiring a shared post keeps the page public and invalidates earlier approvals", async () => {
    const {
      share,
      setPause,
      approve,
      removals,
      send,
      follow,
      deliverPost,
      deliveries,
      read,
      server,
      proxy,
      publication,
    } = await followedWorkspace();
    await send(follow);
    const preview = await share();
    await approve(preview.approval);
    await deliverPost();
    const uri = (await deliveries[0]!.json()).object.id;
    const postId = uri.split("/").at(-1);
    const change = { postId, action: "remove" };
    await setPause(true);
    expect(
      (await removals(change, await signIn("visitor@example.com"))).statusCode,
    ).toBe(404);
    expect((await removals(change)).statusCode).toBe(200);
    expect((await removals(change)).statusCode).toBe(409);
    expect((await read(new URL(uri).pathname)).statusCode).toBe(404);
    expect(
      (await server.inject({ url: publication.url, headers: proxy }))
        .statusCode,
    ).toBe(200);
    const paused = await share();
    expect((await approve(paused.approval)).statusCode).toBe(403);
    await setPause(false);
    expect((await approve(paused.approval)).statusCode).toBe(409);
    expect((await approve(preview.approval)).statusCode).toBe(409);
    expect((await approve((await share()).approval)).statusCode).toBe(200);
    expect((await share()).permalink).toBe(preview.permalink);
    expect((await share()).postId).not.toBe(postId);
  });

  test.each(["Create", "Update"])(
    "retiring a shared post cancels a queued %s across pause and restart",
    async (kind) => {
      const {
        send,
        follow,
        share,
        approve,
        deliverPost,
        deliverRemoval,
        deliveries,
        revise,
        removals,
        setPause,
        restart,
        read,
        object,
      } = await followedWorkspace();
      await send(follow);
      await approve((await share()).approval);
      if (kind === "Update") {
        await deliverPost();
        await revise("Pay later.");
        expect(
          (await approve((await share()).update.approval)).statusCode,
        ).toBe(200);
      }
      const { postId, delivery } = await share();
      expect(delivery.pending).toBe(1);
      const uri = `${object}/stories/${postId}`;
      expect((await removals({ action: "remove", postId })).statusCode).toBe(
        200,
      );
      await deliverPost();
      await setPause(true);
      await restart();
      await deliverRemoval();
      await setPause(false);
      await deliverPost();
      expect((await read(new URL(uri).pathname)).statusCode).toBe(404);
      const activities = await Promise.all(
        deliveries.map((request) => request.json()),
      );
      expect(activities.map((activity) => activity.type)).toEqual(
        kind === "Create" ? ["Delete"] : ["Create", "Delete"],
      );
      expect(activities.at(-1).object).toBe(uri);
    },
  );

  test("a withdrawn post retries the same signed Delete after restart and stays retired after republication", async () => {
    const {
      share,
      approve,
      send,
      read,
      follow,
      deliverPost,
      deliverRemoval,
      deliveries,
      server,
      admin,
      base,
      publication,
      proxy,
      restart,
      removals,
      republish,
      setPause,
      object,
      path,
    } = await followedWorkspace();
    const profile = (await server.inject({ url: path, headers: proxy })).json();
    await send(follow);
    const { approval } = await share();
    await approve(approval);
    await deliverPost();
    const create = await deliveries.shift()!.json();
    const uri = create.object.id;
    await setPause(true);
    expect(
      (
        await server.inject({
          method: "DELETE",
          url: `${base}/public-stories/${publication.id}/${publication.revision}`,
          headers: admin,
        })
      ).statusCode,
    ).toBe(204);
    expect((await read(new URL(uri).pathname)).statusCode).toBe(404);
    expect(
      (await server.inject({ url: publication.url, headers: proxy }))
        .statusCode,
    ).toBe(404);
    await restart();
    const history = async () => (await removals()).json();
    expect(await history()).toMatchObject([
      { recipients: [{ actor: follow.actor, status: "pending" }] },
    ]);
    await deliverRemoval();
    const [
      {
        postId,
        recipients: [recipient],
      },
    ] = await history();
    expect(recipient.status).toBe("failed");
    const retry = { action: "retry", postId, followId: recipient.followId };
    const restarted = await restart();
    expect((await removals(retry)).statusCode).toBe(200);
    await deliverRemoval();
    expect((await removals(retry)).statusCode).toBe(409);
    expect(await history()).toMatchObject([
      { recipients: [{ status: "accepted" }] },
    ]);
    expect(deliveries).toHaveLength(2);
    for (const request of deliveries) {
      expect(
        await signedStoryActivity(request, profile.publicKey.publicKeyPem),
      ).toMatchObject({
        type: "Delete",
        actor: object,
        id: `${uri}/delete`,
        object: uri,
      });
    }
    const next = await republish();
    expect(next.json().url).toBe(publication.url);
    expect((await approve((await share()).approval)).statusCode).toBe(403);
    await setPause(false);
    expect((await approve(approval)).statusCode).toBe(409);
    expect((await approve((await share()).approval)).statusCode).toBe(200);
    await deliverPost();
    expect(deliveries).toHaveLength(3);
    const fresh = await deliveries[2]!.json();
    expect(fresh.type).toBe("Create");
    expect(fresh.object.id).not.toBe(uri);
    expect((await read(new URL(uri).pathname)).statusCode).toBe(404);
    await send({
      type: "Create",
      id: `${follow.actor}/late`,
      actor: follow.actor,
      object: {
        type: "Note",
        id: `${follow.actor}/late-note`,
        attributedTo: follow.actor,
        inReplyTo: uri,
        to: create.to,
        content: "Late reply",
      },
    });
    const page = await restarted.inject({
      url: publication.url,
      headers: proxy,
    });
    expect(page.statusCode).toBe(200);
    expect(page.body).not.toContain("Late reply");
    expect((await read(new URL(uri).pathname)).statusCode).toBe(404);
    await deliverPost();
    expect(deliveries).toHaveLength(3);
  });

  test.each(["Create", "Update"])(
    "removing the approving administrator stops Story reads and %s retries",
    async (activity) => {
      const {
        server,
        base,
        admin,
        headers,
        share,
        approve,
        send,
        follow,
        deliverPost,
        deliveries,
        read,
        url,
        publication,
        revise,
        peer,
      } = await followedWorkspace();
      const email = "manager@example.com";
      const cookie = await signIn(email);
      const member = await app.inject({
        method: "POST",
        url: `${base}/members`,
        headers,
        payload: { email, roles: ["admin"] },
      });
      expect(member.statusCode).toBe(201);
      expect((await send(follow)).statusCode).toBe(202);
      if (activity === "Update") {
        await approve((await share()).approval);
        await deliverPost();
        await revise("Pay later.");
        peer.mockImplementationOnce(async (url, init) => {
          deliveries.push(new Request(url, init));
          return new Response(null, { status: 503 });
        });
      }
      const preview = await server.inject({
        url: `${url}/stories/${publication.id}`,
        headers: { ...admin, cookie },
      });
      const approval =
        activity === "Update"
          ? preview.json().update.approval
          : preview.json().approval;
      expect((await approve(approval, cookie)).statusCode).toBe(200);
      await deliverPost();
      const attempt = await deliveries.at(-1)!.json();
      expect(attempt.type).toBe(activity);
      expect((await share()).delivery.retrying).toBe(1);
      const path = new URL(attempt.object.id).pathname;
      expect((await read(path)).statusCode).toBe(200);
      expect(
        (
          await app.inject({
            method: "DELETE",
            url: `${base}/members/${member.json().id}`,
            headers,
          })
        ).statusCode,
      ).toBe(204);
      expect((await read(path)).statusCode).toBe(404);
      await vi.waitFor(
        async () => {
          await deliverPost();
          expect((await share()).delivery.cancelled).toBe(1);
        },
        { timeout: 3500, interval: 250 },
      );
      expect(deliveries).toHaveLength(activity === "Update" ? 2 : 1);
    },
  );

  test.each(["block", "withdraw", "disable", "refollow", "installation pause"])(
    "a queued Story stops before delivery on %s",
    async (loss) => {
      const {
        share,
        approve,
        send,
        follow,
        deliverPost,
        deliveries,
        restart,
        server,
        url,
        admin,
        base,
        publication,
        status,
      } = await followedWorkspace();
      expect((await send(follow)).statusCode).toBe(202);
      expect((await approve((await share()).approval)).statusCode).toBe(200);
      if (loss === "installation pause") {
        const path = "/api/admin/federation/pause";
        for (const paused of [true, false]) {
          const previous = (
            await server.inject({ url: path, headers: admin })
          ).json().version;
          expect(
            (
              await server.inject({
                url: path,
                headers: admin,
                method: "PUT",
                payload: { paused, previous },
              })
            ).statusCode,
          ).toBe(200);
        }
      } else if (loss === "block") {
        const blocks = `${url}/blocks`;
        const previous = (
          await server.inject({ url: blocks, headers: admin })
        ).json().version;
        expect(
          (
            await server.inject({
              method: "PUT",
              url: blocks,
              headers: admin,
              payload: {
                kind: "domain",
                target: "peer.example",
                reason: "Spam",
                previous,
                blocked: true,
              },
            })
          ).statusCode,
        ).toBe(200);
      } else if (loss === "withdraw") {
        expect(
          (
            await server.inject({
              method: "DELETE",
              url: `${base}/public-stories/${publication.id}/${publication.revision}`,
              headers: admin,
            })
          ).statusCode,
        ).toBe(204);
      } else if (loss === "disable") {
        for (const enabled of [false, true]) {
          expect(
            (
              await server.inject({
                method: "PUT",
                url,
                headers: admin,
                payload: {
                  handle: "roads",
                  enabled,
                  previous: (await status()).version,
                },
              })
            ).statusCode,
          ).toBe(200);
        }
      } else {
        expect(
          (
            await send({
              type: "Undo",
              id: `${follow.actor}/undo`,
              actor: follow.actor,
              object: follow,
            })
          ).statusCode,
        ).toBe(202);
        expect(
          (await send({ ...follow, id: `${follow.actor}/again` })).statusCode,
        ).toBe(202);
      }
      await restart();
      await deliverPost();
      expect(deliveries).toHaveLength(0);
      if (loss !== "withdraw")
        expect((await share()).delivery.cancelled).toBe(1);
    },
  );

  test("disabling discovery keeps removal available without allowing another share", async () => {
    const { server, url, admin, status, share, approve, removals, revise } =
      await followedWorkspace();
    await approve((await share()).approval);
    await revise("New summary.");
    const { postId, update } = await share();
    const { handle, version } = await status();
    const disabled = await server.inject({
      method: "PUT",
      url,
      headers: admin,
      payload: { handle, enabled: false, previous: version },
    });
    expect(disabled.statusCode).toBe(200);
    expect(await share()).toMatchObject({ postId, approval: null });
    expect((await share()).update).toBeUndefined();
    expect((await approve(update.approval)).statusCode).toBe(404);
    expect((await removals({ action: "remove", postId })).statusCode).toBe(200);
    expect(await share()).toMatchObject({ postId: null, approval: null });
  });

  test.each([{ archived: true }, { capabilities: ["core"] }])(
    "removal retries and signing keys survive %j",
    async (payload) => {
      const {
        server,
        base,
        headers,
        proxy,
        path,
        send,
        follow,
        share,
        approve,
        deliverPost,
        deliverRemoval,
        removals,
        deliveries,
      } = await followedWorkspace();
      const actor = () => server.inject({ url: path, headers: proxy });
      const key = (await actor()).json().publicKey;
      await send(follow);
      await approve((await share()).approval);
      await deliverPost();
      deliveries.length = 0;
      const changed = await app.inject({
        method: "PATCH",
        url: base,
        headers,
        payload,
      });
      expect(changed.statusCode, changed.body).toBe(200);
      const profile = (await actor()).json();
      expect(profile.publicKey).toMatchObject(key);
      expect(profile).not.toHaveProperty("name");
      expect(profile).not.toHaveProperty("preferredUsername");
      await deliverRemoval();
      const result = await removals();
      expect(result.statusCode, result.body).toBe(200);
      const [
        {
          postId,
          recipients: [{ followId, status }],
        },
      ] = result.json();
      expect(status).toBe("failed");
      expect(
        (await removals({ action: "retry", postId, followId })).statusCode,
      ).toBe(200);
      await deliverRemoval();
      expect((await removals()).json()).toMatchObject([
        { recipients: [{ status: "accepted" }] },
      ]);
      expect((await actor()).statusCode).toBe(404);
    },
  );

  test("workspace follows survive replay and restart without sending a backlog", async () => {
    const fixture = await followedWorkspace();
    const {
      send,
      follow,
      actor,
      object,
      url,
      proxy,
      admin,
      headers,
      base,
      webOrigin,
      secret,
      lookup,
      path,
      status,
      peer,
      key,
      deliveries,
    } = fixture;
    let server = fixture.server;
    expect(
      (await send({ ...follow, object: `${object}/other` })).statusCode,
    ).toBe(400);
    expect(
      (await send({ ...follow, actor: "https://peer.example/users/eve" }))
        .statusCode,
    ).toBe(403);
    expect(peer).not.toHaveBeenCalled();
    peer.mockResolvedValueOnce(
      Response.json({
        id: actor,
        type: "Person",
        inbox: "https://internal.example/inbox",
        publicKey: key,
      }),
    );
    expect((await send(follow)).statusCode).toBe(403);
    expect((await send(follow)).statusCode).toBe(202);
    server = await fixture.restart();
    expect((await send(follow)).statusCode).toBe(202);
    expect((await status()).followers).toEqual([
      { actor, acceptance: "pending" },
    ]);
    expect((await server.inject({ url, headers: proxy })).statusCode).toBe(401);
    const visitor = { ...proxy, cookie: await signIn("visitor@example.com") };
    expect((await server.inject({ url, headers: visitor })).statusCode).toBe(
      404,
    );
    expect(
      (
        await app.inject({
          method: "POST",
          url: `${base}/members`,
          headers,
          payload: { email: "visitor@example.com", roles: ["viewer"] },
        })
      ).statusCode,
    ).toBe(201);
    expect((await server.inject({ url, headers: visitor })).statusCode).toBe(
      403,
    );
    const profile = await server.inject({ url: path, headers: proxy });
    expect(profile.body).not.toContain(actor);
    const deliver = () =>
      deliverWorkspaceAcceptance(database.db, webOrigin, secret, lookup);
    await deliver();
    expect((await status()).followers).toEqual([
      { actor, acceptance: "retrying" },
    ]);
    await vi.waitFor(
      async () => {
        await deliver();
        expect(deliveries).toHaveLength(2);
      },
      { timeout: 3500, interval: 250 },
    );
    expect((await status()).followers).toEqual([{ actor, acceptance: "sent" }]);
    await deliver();
    expect(deliveries).toHaveLength(2);
    const acceptance = (await deliveries[0]!.clone().json()).id;
    for (const request of deliveries) {
      expect(request.method).toBe("POST");
      const signature = request.headers.get("signature")!;
      expect(signature).toContain(`keyId="${object}#main-key"`);
      const message = /headers="([^"]+)"/
        .exec(signature)![1]!
        .split(" ")
        .map(
          (name) =>
            `${name}: ${name === "(request-target)" ? "post /users/ada/inbox" : request.headers.get(name)}`,
        )
        .join("\n");
      expect(
        verify(
          "sha256",
          Buffer.from(message),
          profile.json().publicKey.publicKeyPem,
          Buffer.from(/signature="([^"]+)"/.exec(signature)![1]!, "base64"),
        ),
      ).toBe(true);
      const body = await request.text();
      expect(request.headers.get("digest")).toBe(
        `SHA-256=${createHash("sha256").update(body).digest("base64")}`,
      );
      expect(JSON.parse(body)).toEqual({
        "@context": "https://www.w3.org/ns/activitystreams",
        type: "Accept",
        actor: object,
        id: acceptance,
        to: actor,
        object: follow,
      });
    }
    const undo = { type: "Undo", id: `${actor}/undo/1`, actor, object: follow };
    expect((await send(undo, follow)).statusCode).toBe(403);
    expect(
      (await send({ ...undo, actor: "https://peer.example/users/eve" }))
        .statusCode,
    ).toBe(403);
    expect((await status()).followers).toHaveLength(1);
    expect((await send(undo)).statusCode).toBe(202);
    expect((await send(follow)).statusCode).toBe(409);
    expect((await status()).followers).toEqual([]);
    const next = { ...follow, id: `${actor}/follows/2` };
    expect(
      (await send({ ...undo, id: `${actor}/undo/2`, object: next.id }))
        .statusCode,
    ).toBe(202);
    expect((await send(next)).statusCode).toBe(409);
    const refollow = { ...follow, id: `${actor}/follows/3` };
    const concurrent = await Promise.all([send(refollow), send(refollow)]);
    expect(concurrent.map((response) => response.statusCode)).toEqual([
      202, 202,
    ]);
    expect((await send(undo)).statusCode).toBe(202);
    expect((await status()).followers).toHaveLength(1);
    await deliver();
    expect(deliveries).toHaveLength(3);
    expect(await deliveries[2]!.json()).toMatchObject({
      type: "Accept",
      id: expect.not.stringMatching(acceptance),
      object: refollow,
    });
    const pending = { ...follow, id: `${actor}/follows/4` };
    expect((await send(pending)).statusCode).toBe(202);
    expect(
      (await send({ ...undo, id: `${actor}/undo/4`, object: pending }))
        .statusCode,
    ).toBe(202);
    await deliver();
    expect(deliveries).toHaveLength(3);
    const last = { ...follow, id: `${actor}/follows/5` };
    expect((await send(last)).statusCode).toBe(202);
    const blocks = `${url}/blocks`;
    const previous = (
      await server.inject({ url: blocks, headers: admin })
    ).json().version;
    expect(
      (
        await server.inject({
          method: "PUT",
          url: blocks,
          headers: admin,
          payload: {
            kind: "domain",
            target: "peer.example",
            reason: "Spam",
            previous,
            blocked: true,
          },
        })
      ).statusCode,
    ).toBe(200);
    expect((await send(refollow)).statusCode).toBe(403);
    expect((await status()).followers).toEqual([]);
    await deliver();
    expect(deliveries).toHaveLength(3);
  });

  const personalPath = "/api/account/federation";
  const socialDomain = "social.example.test";
  const socialProxy = { host: socialDomain, "x-forwarded-proto": "https" };
  const socialServer = (
    lookup?: NonNullable<
      Parameters<typeof createApp>[0]["federation"]
    >["lookup"],
    domain = socialDomain,
  ) =>
    createApp({
      databaseUrl: databaseUrl!,
      webOrigin: `https://${domain}`,
      cookieSecure: true,
      repositoryEncryptionKey: Buffer.alloc(32, 7).toString("base64"),
      federation: { enabled: true, trustedProxy: "127.0.0.1", lookup },
      logger: false,
    });

  function deliverFollow(domain: string, fail: boolean | "reject" = false) {
    return JSON.parse(
      execFileSync(
        process.execPath,
        [
          "--import",
          "tsx",
          "--input-type=module",
          "-e",
          `
        import {createDatabase} from "@werkli/database";
        import {deliverRemoteFollow} from "./src/remote-workspace-follows.ts";
        const {db,pool}=createDatabase(process.env.TEST_DATABASE_URL);
        const sent=[];
        globalThis.fetch=async (url,init)=>{
          sent.push({url,body:init.body,headers:Object.fromEntries(init.headers)});
          if(process.argv[1]==="fail")throw new Error("Peer disconnected");
          if(process.argv[1]==="reject")return new Response(null,{status:403});
          return new Response(null,{status:202});
        };
        await deliverRemoteFollow(db,Buffer.alloc(32,7).toString("base64"),{
          origin:process.argv[2],lookup:async()=>[{address:"93.184.216.34",family:4}]
        });
        await pool.end();
        console.log(JSON.stringify(sent));
      `,
          fail === "reject" ? "reject" : fail ? "fail" : "ok",
          `https://${domain}`,
        ],
        {
          cwd: new URL("../../worker/", import.meta.url),
          encoding: "utf8",
          timeout: 15000,
        },
      ),
    );
  }

  async function followedStory() {
    const publisher = await followedWorkspace();
    const domain = "reader.example.test";
    const reader = await socialServer(publisher.lookup, domain);
    onTestFinished(async () => reader.close());
    const headers = {
      ...socialProxy,
      host: domain,
      cookie: await signIn("reader@example.com"),
    };
    const identity = await reader.inject({
      method: "PUT",
      url: personalPath,
      headers,
      payload: { handle: "ada", enabled: true, previous: null },
    });
    expect(identity.statusCode, identity.body).toBe(200);
    async function route(request: Request) {
      const url = new URL(request.url);
      const server = url.host === domain ? reader : publisher.server;
      const result = await server.inject({
        method: request.method === "POST" ? "POST" : "GET",
        url: url.pathname + url.search,
        headers: {
          ...socialProxy,
          host: url.host,
          ...Object.fromEntries(request.headers),
        },
        ...(request.body ? { payload: await request.text() } : {}),
      });
      return new Response(result.body, { status: result.statusCode });
    }
    publisher.peer.mockImplementation((input, init) =>
      route(new Request(input, init)),
    );
    const url = `${personalPath}/following`;
    const lookup = await reader.inject({
      method: "POST",
      url,
      headers,
      payload: { address: publisher.object },
    });
    expect(lookup.statusCode, lookup.body).toBe(200);
    const workspace = lookup.json();
    const follow = await reader.inject({
      method: "PUT",
      url,
      headers,
      payload: { action: "follow", previous: null, workspace },
    });
    expect(follow.statusCode, follow.body).toBe(200);
    const [request] = deliverFollow(domain);
    const response = await publisher.server.inject({
      method: "POST",
      url: new URL(request.url).pathname,
      headers: { ...publisher.proxy, ...request.headers },
      payload: request.body,
    });
    expect(response.statusCode, response.body).toBe(202);
    await deliverWorkspaceAcceptance(
      database.db,
      publisher.webOrigin,
      publisher.secret,
      publisher.lookup,
    );
    const list = async () => (await reader.inject({ url, headers })).json();
    expect(await list()).toMatchObject([{ status: "accepted", stories: [] }]);
    const { approval, permalink } = await publisher.share();
    expect((await publisher.approve(approval)).statusCode).toBe(200);
    await publisher.deliverPost();
    expect((await publisher.share()).delivery.sent).toBe(1);
    const original = await list();
    expect(original).toMatchObject([
      {
        workspace,
        stories: [
          {
            objectUri: expect.stringContaining(`${publisher.object}/stories/`),
            title: "Checkout",
            summary: "Pay now.",
            permalink,
          },
        ],
      },
    ]);
    return { publisher, reader, headers, domain, route, list, original };
  }

  async function approvedHomeReply() {
    const { publisher, reader, headers, domain, route, list, original } =
      await followedStory();
    const discussion = `/api/discussions/${publisher.publication.id}`;
    const read = async () =>
      (
        await publisher.server.inject({
          url: discussion,
          headers: publisher.admin,
        })
      ).json();
    const decide = async (change: object) => {
      const { moderation } = await read();
      const result = await publisher.server.inject({
        method: "POST",
        url: `${discussion}/moderation`,
        headers: publisher.admin,
        payload: {
          version: moderation.version,
          change,
          reason: "Community rules",
        },
      });
      expect(result.statusCode, result.body).toBe(204);
    };
    await decide({ action: "remote-policy", policy: "first-post" });
    const story = original[0].stories[0].objectUri;
    const post = async (text: string, parent = story) =>
      reader.inject({
        method: "POST",
        url: `${personalPath}/replies`,
        headers,
        payload: {
          id: crypto.randomUUID(),
          followId: original[0].id,
          parent,
          text,
          identity: `@ada@${domain}`,
          audience: "public",
        },
      });
    const deliver = () => {
      const sent = deliverFollow(domain);
      expect(sent).toHaveLength(1);
      const [request] = sent;
      expect(request.url).toBe(original[0].workspace.inbox);
      return new Request(request.url, {
        method: "POST",
        headers: request.headers,
        body: request.body,
      });
    };
    expect((await post("Walk & ride?")).statusCode).toBe(200);
    const first = deliver();
    const { actor, object } = await first.clone().json();
    expect(actor).toContain(`https://${domain}/api/federation/actors/person-`);
    expect(object.inReplyTo).toBe(story);
    expect((await route(first.clone())).status).toBe(202);
    expect((await route(first)).status).toBe(202);
    const pending = await read();
    expect(pending.comments).toEqual([]);
    expect(pending.moderation.queue).toMatchObject([
      { author: actor, text: "Walk & ride?", status: "pending" },
    ]);
    const commentId = pending.moderation.queue[0].id;
    await decide({ action: "approve", commentId });
    await decide({ action: "policy", policy: "immediate" });
    const identity = async (previous: string | null) => {
      const result = await publisher.server.inject({
        method: "PUT",
        url: personalPath,
        headers: publisher.admin,
        payload: {
          handle: "author",
          enabled: true,
          previous,
          ...(previous
            ? { workspaceId: publisher.object.split("/").at(-1) }
            : {}),
        },
      });
      expect(result.statusCode, result.body).toBe(200);
      return result.json().version;
    };
    const version = await identity(await identity(null));
    const answer = async () => {
      const { publicSend } = await read();
      const response = await publisher.server.inject({
        method: "POST",
        url: discussion,
        headers: publisher.admin,
        payload: {
          text: "Take the footbridge.",
          replyTo: commentId,
          publish: {
            identity: publicSend.identity,
            audience: "Public",
            post: story,
            id: crypto.randomUUID(),
          },
        },
      });
      expect(response.statusCode, response.body).toBe(201);
    };
    return {
      publisher,
      reader,
      headers,
      domain,
      route,
      list,
      discussion,
      read,
      decide,
      story,
      post,
      deliver,
      actor,
      object,
      commentId,
      version,
      answer,
    };
  }

  test("a withdrawn home answer cannot arrive after its Delete", async () => {
    const { publisher, route, list, answer, read } = await approvedHomeReply();
    await answer();
    const requests: Request[] = [];
    publisher.peer.mockImplementation((input, init) => {
      const request = new Request(input, init);
      if (request.method !== "POST") return route(request);
      requests.push(request);
      return Promise.resolve(new Response(null, { status: 202 }));
    });
    await deliverStoryReply(
      database.db,
      publisher.webOrigin,
      publisher.secret,
      decideWorkspaceAction,
      publisher.lookup,
    );
    const id = (await requests[0]!.clone().json()).object.id.split("/").at(-1);
    expect((await read()).outgoing).toMatchObject([{ status: "sent" }]);
    expect(
      (
        await publisher.server.inject({
          method: "POST",
          url: `${personalPath}/withdraw`,
          headers: publisher.admin,
          payload: { source: "local", id },
        })
      ).statusCode,
    ).toBe(204);
    await deliverReplyRemoval(
      database.db,
      publisher.webOrigin,
      publisher.secret,
      publisher.lookup,
    );
    expect((await route(requests[1]!)).status).toBe(202);
    expect((await route(requests[0]!)).status).toBe(202);
    expect((await list())[0].stories[0].replies).toHaveLength(1);
  }, 30000);

  test("signed home replies reach workspace moderation and stop on pause, revocation and withdrawal", async () => {
    const {
      publisher,
      reader,
      headers,
      domain,
      route,
      list,
      discussion,
      read,
      decide,
      story,
      post,
      deliver,
      actor,
      object,
      commentId,
    } = await approvedHomeReply();
    publisher.peer.mockResolvedValueOnce(
      Response.json({
        id: publisher.actor,
        type: "Person",
        inbox: `${publisher.actor}/inbox`,
        publicKey: publisher.key,
      }),
    );
    expect((await publisher.send(publisher.follow)).statusCode).toBe(202);
    publisher.peer.mockResolvedValueOnce(new Response(null, { status: 202 }));
    await deliverWorkspaceAcceptance(
      database.db,
      publisher.webOrigin,
      publisher.secret,
      publisher.lookup,
    );
    expect((await publisher.status()).followers).toContainEqual({
      actor: publisher.actor,
      acceptance: "sent",
    });
    const { publicSend } = await read();
    const answerId = crypto.randomUUID();
    const answer = await publisher.server.inject({
      method: "POST",
      url: discussion,
      headers: publisher.admin,
      payload: {
        text: "Which crossing?",
        replyTo: commentId,
        publish: {
          identity: publicSend.identity,
          audience: "Public",
          post: story,
          id: answerId,
        },
      },
    });
    expect(answer.statusCode, answer.body).toBe(201);
    const deliveries: Request[] = [];
    publisher.peer.mockImplementation((input, init) => {
      const request = new Request(input, init);
      if (request.method === "POST") deliveries.push(request.clone());
      return route(request);
    });
    const answerWorker = () =>
      deliverStoryReply(
        database.db,
        publisher.webOrigin,
        publisher.secret,
        decideWorkspaceAction,
        publisher.lookup,
      );
    await answerWorker();
    await answerWorker();
    expect(deliveries.map((item) => item.url)).toEqual([`${actor}/inbox`]);
    const signed = deliveries[0]!;
    const response = await signed.clone().json();
    expect(response.actor).toMatch(
      /^https:\/\/social\.example\.test\/api\/federation\/actors\/person-/,
    );
    expect(response.object).toMatchObject({
      id: `${response.actor}/replies/${answerId}`,
      attributedTo: response.actor,
      inReplyTo: object.id,
      cc: [actor],
      tag: [{ type: "Mention", href: actor }],
    });
    expect((await read()).outgoing).toMatchObject([{ status: "sent" }]);
    expect((await route(signed)).status).toBe(202);
    expect((await list())[0].stories).toMatchObject([
      {
        objectUri: story,
        replies: [
          { author: actor, objectUri: object.id },
          {
            author: response.actor,
            parent: object.id,
            mentioned: true,
            text: "Which crossing?",
          },
        ],
      },
    ]);
    expect(
      (await post("The east crossing.", response.object.id)).statusCode,
    ).toBe(200);
    const nested = deliver();
    expect((await nested.clone().json()).object).toMatchObject({
      inReplyTo: response.object.id,
      tag: [{ type: "Mention", href: response.actor }],
    });
    expect((await route(nested)).status).toBe(202);
    expect((await read()).comments).toMatchObject([
      { author: actor, text: "Walk & ride?" },
      {
        author: publicSend.identity,
        text: "Which crossing?",
        replyTo: commentId,
      },
      { author: actor, text: "The east crossing.", replyTo: answerId },
    ]);
    expect(
      (await post("Too late for this parent", response.object.id)).statusCode,
    ).toBe(200);
    const delayed = deliver();
    await decide({ action: "hide", commentId: answerId });
    expect((await route(delayed)).status).toBe(202);
    const visible = (await read()).comments;
    expect(visible).toMatchObject([
      { text: "Walk & ride?" },
      { text: "The east crossing." },
    ]);
    expect(visible[1]).not.toHaveProperty("replyTo");
    expect((await post("While paused")).statusCode).toBe(200);
    const paused = deliver();
    await publisher.setPause(true);
    expect((await route(paused.clone())).status).toBe(403);
    await publisher.setPause(false);
    expect((await route(paused)).status).toBe(202);
    expect((await read()).moderation.queue).toHaveLength(3);
    expect((await post("Queued")).statusCode).toBe(200);
    await publisher.setPause(true, true);
    expect((await post("Blocked")).statusCode).toBe(403);
    await publisher.setPause(false, true);
    expect(deliverFollow(domain)).toEqual([]);
    const enable = async (enabled: boolean) => {
      const previous = (
        await reader.inject({ url: personalPath, headers })
      ).json().version;
      expect(
        (
          await reader.inject({
            method: "PUT",
            url: personalPath,
            headers,
            payload: { handle: "ada", previous, enabled },
          })
        ).statusCode,
      ).toBe(200);
    };
    expect((await post("Canceled")).statusCode).toBe(200);
    await enable(false);
    expect((await post("No consent")).statusCode).toBe(403);
    const home = async () => (await list())[0].stories[0];
    expect((await home()).replies[0]).toMatchObject({
      author: actor,
      text: "Walk & ride?",
    });
    const id = (await home()).replies[0].id;
    const withdraw = (retry = false, cookie = headers.cookie) =>
      reader.inject({
        method: "POST",
        url: `${personalPath}/withdraw`,
        headers: { ...headers, cookie },
        payload: { source: "home", id, ...(retry ? { retry: true } : {}) },
      });
    expect((await withdraw(false, publisher.admin.cookie)).statusCode).toBe(
      404,
    );
    expect((await withdraw()).statusCode).toBe(204);
    expect((await home()).replies[0]).toMatchObject({
      text: "Which crossing?",
      parent: null,
    });
    expect(JSON.stringify(await home())).not.toContain("Walk & ride?");
    const [failed] = deliverFollow(domain, true);
    expect(JSON.parse(failed.body)).toMatchObject({
      type: "Delete",
      actor,
      object: object.id,
    });
    expect((await home()).withdrawals).toEqual([{ id, status: "failed" }]);
    expect((await withdraw(true, publisher.admin.cookie)).statusCode).toBe(404);
    expect((await withdraw(true)).statusCode).toBe(204);
    const profile = () =>
      reader.inject({ url: new URL(actor).pathname, headers });
    const verification = (await profile()).json();
    expect(verification.publicKey.owner).toBe(actor);
    expect(verification).not.toHaveProperty("preferredUsername");
    expect(verification).not.toHaveProperty("name");
    await publisher.setPause(true, true);
    await deliverReplyRemoval(
      database.db,
      `https://${domain}`,
      publisher.secret,
      publisher.lookup,
    );
    expect(await deliveries.at(-1)!.text()).toBe(failed.body);
    expect((await read()).comments).toMatchObject([
      { text: "The east crossing." },
    ]);
    expect((await home()).withdrawals).toEqual([{ id, status: "sent" }]);
    expect((await profile()).statusCode).toBe(404);
    await publisher.setPause(false, true);
    expect((await post("Still disabled")).statusCode).toBe(403);
    const localRemoval = await publisher.server.inject({
      method: "POST",
      url: `${personalPath}/withdraw`,
      headers: publisher.admin,
      payload: { source: "local", id: answerId },
    });
    expect(localRemoval.statusCode).toBe(204);
    await deliverReplyRemoval(
      database.db,
      publisher.webOrigin,
      publisher.secret,
      publisher.lookup,
    );
    expect((await read()).withdrawals).toEqual([
      { id: answerId, status: "sent" },
    ]);
    expect((await home()).replies[0]).toMatchObject({
      text: "The east crossing.",
      parent: null,
    });
    await enable(true);
    expect(deliverFollow(domain)).toEqual([]);
    expect((await post("Too late")).statusCode).toBe(200);
    const late = deliver();
    expect((await post("Still queued")).statusCode).toBe(200);
    await enable(false);
    expect(
      (
        await publisher.removals({
          action: "remove",
          postId: (await publisher.share()).postId,
        })
      ).statusCode,
    ).toBe(200);
    await publisher.deliverRemoval();
    expect((await list())[0].stories).toEqual([]);
    await enable(true);
    expect(deliverFollow(domain)).toEqual([]);
    expect((await post("Removed", object.id)).statusCode).toBe(409);
    expect((await route(late)).status).toBe(202);
    expect((await read()).comments).toEqual([]);
  }, 60000);

  test("worker interruption before and after receipt preserves one update and nested answer", async () => {
    const { publisher, route, list, read, story, answer, object } =
      await approvedHomeReply();
    async function attempt(
      stage: "before receipt" | "after receipt" | (() => Promise<void>),
    ) {
      const child = fork(
        new URL("../test/federation-worker.mjs", import.meta.url),
        [publisher.webOrigin],
        {
          cwd: new URL("../", import.meta.url),
          execArgv: ["--import", "tsx"],
        },
      );
      const exit = once(child, "exit");
      try {
        const [message] = await once(child, "message", {
          signal: AbortSignal.timeout(12000),
        });
        const request = new Request(message.url, {
          method: "POST",
          headers: message.headers,
          body: message.body,
        });
        if (stage !== "before receipt") {
          const response = await route(request.clone());
          expect(response.status).toBe(202);
          if (typeof stage === "function") {
            child.send(response.status);
            await vi.waitFor(stage, { timeout: 3000 });
          }
        }
        return request.json();
      } finally {
        child.kill("SIGKILL");
        expect(await exit).toEqual([null, "SIGKILL"]);
      }
    }
    await publisher.revise("Pay next week.");
    await publisher.approve((await publisher.share()).update.approval);
    const update = await attempt("before receipt");
    expect(update).toMatchObject({
      id: expect.stringMatching(/^https:/),
      type: "Update",
      object: { id: story },
    });
    expect((await list())[0].stories[0].summary).toBe("Pay now.");
    expect(await attempt("after receipt")).toEqual(update);
    expect((await list())[0].stories[0].summary).toBe("Pay next week.");
    expect(
      await attempt(async () => {
        expect((await publisher.share()).delivery.sent).toBe(1);
      }),
    ).toEqual(update);
    await answer();
    const reply = await attempt("before receipt");
    expect(reply).toMatchObject({
      id: expect.stringMatching(/^https:/),
      type: "Create",
      object: { inReplyTo: object.id },
    });
    expect((await list())[0].stories[0].replies).toHaveLength(1);
    expect(await attempt("after receipt")).toEqual(reply);
    expect((await list())[0].stories[0].replies).toHaveLength(2);
    expect(
      await attempt(async () => {
        expect((await read()).outgoing).toMatchObject([{ status: "sent" }]);
      }),
    ).toEqual(reply);
    expect((await list())[0].stories).toMatchObject([
      {
        objectUri: story,
        replies: [{ text: "Walk & ride?" }, { text: "Take the footbridge." }],
      },
    ]);
  }, 100000);

  test("resume cannot restore a revoked answer, skipped update or blocked reply", async () => {
    const {
      publisher,
      answer,
      post,
      deliver,
      actor,
      route,
      read,
      version,
      list,
    } = await approvedHomeReply();
    const { server, admin, share, approve, peer, webOrigin, secret, lookup } =
      publisher;
    expect((await post("Blocked question")).statusCode).toBe(200);
    const delayed = deliver();
    await answer();
    const retry = () =>
      deliverStoryReply(
        database.db,
        webOrigin,
        secret,
        decideWorkspaceAction,
        lookup,
      );
    peer.mockResolvedValueOnce(new Response(null, { status: 503 }));
    await retry();
    expect((await read()).outgoing).toMatchObject([{ status: "retrying" }]);
    await publisher.revise("Pay next month.");
    expect((await approve((await share()).update.approval)).statusCode).toBe(
      200,
    );
    const revoke = await server.inject({
      method: "PUT",
      url: personalPath,
      headers: admin,
      payload: {
        previous: version,
        handle: "author",
        enabled: false,
        workspaceId: publisher.object.split("/").at(-1),
      },
    });
    expect(revoke.statusCode, revoke.body).toBe(200);
    expect((await read()).outgoing).toMatchObject([{ status: "cancelled" }]);
    const url = `${publisher.url}/blocks`;
    const previous = (await server.inject({ url, headers: admin })).json()
      .version;
    expect(
      (
        await server.inject({
          url,
          headers: admin,
          method: "PUT",
          payload: {
            previous,
            kind: "actor",
            target: actor,
            blocked: true,
            reason: "Spam",
          },
        })
      ).statusCode,
    ).toBe(200);
    await publisher.setPause(true);
    await publisher.setPause(false);
    peer.mockClear();
    await retry();
    await publisher.deliverPost();
    expect(peer).not.toHaveBeenCalled();
    expect((await route(delayed)).status).toBe(403);
    expect((await share()).delivery.cancelled).toBe(1);
    expect((await read()).publicSend).toBeUndefined();
    expect((await read()).comments).toMatchObject([
      { text: "Take the footbridge." },
    ]);
    expect((await list())[0].stories).toMatchObject([{ summary: "Pay now." }]);
  }, 30000);

  test("withdrawal during a paused outage keeps a delayed update and reply out of a fresh conversation", async () => {
    const { publisher, route, list, read, story, post, deliver } =
      await approvedHomeReply();
    const {
      server,
      admin,
      publication,
      base,
      proxy,
      share,
      approve,
      removals,
    } = publisher;
    expect((await post("Late question")).statusCode).toBe(200);
    const late = deliver();
    const revision = await publisher.revise("Pay next year.");
    const { update } = await share();
    expect((await approve(update.approval)).statusCode).toBe(200);
    const failed: Request[] = [];
    const outage: typeof fetch = async (input, init) => {
      failed.push(new Request(input, init));
      return new Response(null, { status: 503 });
    };
    publisher.peer.mockImplementationOnce(outage);
    await publisher.deliverPost();
    expect((await share()).delivery.retrying).toBe(1);
    await publisher.setPause(true);
    expect(
      (
        await server.inject({
          method: "DELETE",
          url: `${base}/public-stories/${publication.id}/${revision}`,
          headers: admin,
        })
      ).statusCode,
    ).toBe(204);
    expect(
      (await server.inject({ url: publication.url, headers: proxy }))
        .statusCode,
    ).toBe(404);
    publisher.peer.mockImplementationOnce(outage);
    await publisher.deliverRemoval();
    const [
      {
        postId,
        recipients: [recipient],
      },
    ] = (await removals()).json();
    expect(recipient.status).toBe("failed");
    expect(
      (
        await removals({
          action: "retry",
          postId,
          followId: recipient.followId,
        })
      ).statusCode,
    ).toBe(200);
    const profile = () =>
      server.inject({ url: publisher.path, headers: proxy });
    const verification = (await profile()).json();
    expect(verification.publicKey.owner).toBe(publisher.object);
    expect(verification).not.toHaveProperty("name");
    expect(verification).not.toHaveProperty("preferredUsername");
    expect(
      (
        await server.inject({
          url: `/.well-known/webfinger?resource=acct:roads@${proxy.host}`,
          headers: proxy,
        })
      ).statusCode,
    ).toBe(404);
    await publisher.deliverRemoval();
    expect((await removals()).json()).toMatchObject([
      { recipients: [{ status: "accepted" }] },
    ]);
    expect((await profile()).statusCode).toBe(404);
    expect((await list())[0].stories).toEqual([]);
    expect((await publisher.republish()).json().url).toBe(publication.url);
    await publisher.setPause(false);
    expect((await approve((await share()).approval)).statusCode).toBe(200);
    await publisher.deliverPost();
    expect((await route(failed[0]!)).status).toBe(202);
    expect((await route(late)).status).toBe(202);
    expect((await read()).comments).toEqual([]);
    const following = await list();
    expect(following).toMatchObject([
      {
        status: "accepted",
        stories: [{ summary: "Pay next year.", replies: [] }],
      },
    ]);
    const fresh = following[0].stories[0];
    expect(fresh.objectUri).not.toBe(story);
    const permalink = new URL(fresh.permalink);
    expect(permalink.pathname).toBe(publication.url);
    expect(permalink.searchParams.has("revision")).toBe(true);
    const anonymous = await server.inject({
      url: permalink.pathname + permalink.search,
      headers: proxy,
    });
    expect(anonymous.statusCode).toBe(200);
    expect(anonymous.body).toContain("Pay next year.");
    expect(anonymous.body).not.toContain("Late question");
  }, 30000);

  test("the personal inbox keeps the newest signed Story update from a followed workspace", async () => {
    const { publisher, route, list, original } = await followedStory();
    const workspace = original[0].workspace;
    const delayed: Request[] = [];
    publisher.peer.mockImplementationOnce(async (input, init) => {
      delayed.push(new Request(input, init));
      return new Response(null, { status: 202 });
    });
    for (const summary of ["Pay later.", "Pay tomorrow & save."]) {
      await publisher.revise(summary);
      expect(await list()).toEqual(original);
      const { update } = await publisher.share();
      expect((await publisher.approve(update.approval)).statusCode).toBe(200);
      await publisher.deliverPost();
      expect((await publisher.share()).delivery.sent).toBe(1);
    }
    const latest = await list();
    expect(latest).toMatchObject([
      {
        workspace,
        stories: [
          {
            objectUri: original[0].stories[0].objectUri,
            title: "Installments",
            summary: "Pay tomorrow & save.",
            permalink: (await publisher.share()).permalink,
          },
        ],
      },
    ]);
    expect(delayed).toHaveLength(1);
    expect(await delayed[0]!.clone().json()).toMatchObject({
      type: "Update",
      object: { id: original[0].stories[0].objectUri },
    });
    expect((await route(delayed[0]!.clone())).status).toBe(202);
    expect((await route(delayed[0]!)).status).toBe(202);
    expect(await list()).toEqual(latest);
  }, 30000);

  test("remote workspace discovery, signed delivery and acknowledgements stay with the initiating account", async () => {
    const cookie = await signIn();
    let stallAfter = Infinity;
    const start = () =>
      socialServer(async (host) =>
        --stallAfter === 0
          ? new Promise<never>(() => {})
          : [
              {
                address: host === "peer.example" ? "93.184.216.34" : "10.0.0.1",
                family: 4,
              },
            ],
      );
    let server = await start();
    onTestFinished(async () => server.close());
    const headers = { ...socialProxy, cookie };
    const actor = "https://peer.example/groups/roads";
    const handle = "@roads@peer.example";
    const inbox = `${actor}/inbox`;
    const group = {
      id: actor,
      type: "Group",
      preferredUsername: "roads",
      name: "Roads",
      inbox,
    };
    const finger = {
      subject: "acct:roads@peer.example",
      links: [{ rel: "self", href: actor, type: "application/activity+json" }],
    };
    const fetchPeer = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async (url, init) => {
        expect(init?.redirect).toBe("error");
        if (url === actor) return Response.json(group);
        expect(new URL(String(url)).searchParams.get("resource")).toBe(
          finger.subject,
        );
        return Response.json(finger);
      });
    onTestFinished(() => {
      fetchPeer.mockRestore();
    });
    const url = `${personalPath}/following`;
    const deliver = (fail = false) => deliverFollow(socialDomain, fail);
    const lookup = (address: string) =>
      server.inject({ method: "POST", url, headers, payload: { address } });
    expect((await lookup(handle)).statusCode).toBe(403);
    expect(fetchPeer).not.toHaveBeenCalled();
    const identity = await server.inject({
      method: "PUT",
      url: personalPath,
      headers,
      payload: { handle: "ada", enabled: true, previous: null },
    });
    expect(identity.statusCode).toBe(200);
    for (const address of [handle, actor]) {
      const result = await lookup(address);
      expect(result.statusCode, result.body).toBe(200);
      expect(result.json()).toEqual({ actor, handle, name: "Roads", inbox });
    }
    stallAfter = 3;
    expect((await lookup(handle)).statusCode).toBe(400);
    expect(stallAfter).toBe(0);
    for (const invalid of [
      { type: "Person" },
      { inbox: "https://other.example/private" },
      { preferredUsername: "wrong" },
    ]) {
      fetchPeer.mockResolvedValueOnce(Response.json({ ...group, ...invalid }));
      expect((await lookup(actor)).statusCode).toBe(400);
    }
    fetchPeer.mockClear();
    expect(
      (await lookup("https://internal.example/groups/roads")).statusCode,
    ).toBe(400);
    expect(fetchPeer).not.toHaveBeenCalled();
    const workspace = { actor, handle, name: "Roads", inbox };
    const change = (
      action: string,
      previous: string | null,
      target = workspace,
    ) =>
      server.inject({
        method: "PUT",
        url,
        headers,
        payload: { action, previous, workspace: target },
      });
    const list = async (cookie: string) =>
      (
        await server.inject({ url, headers: { ...socialProxy, cookie } })
      ).json();
    expect(
      (
        await change("follow", null, {
          ...workspace,
          inbox: "https://peer.example/other",
        })
      ).statusCode,
    ).toBe(409);
    const result = await change("follow", null);
    expect(result.statusCode, result.body).toBe(200);
    const [pending] = result.json();
    expect(pending).toMatchObject({ workspace, status: "pending" });
    expect(await list(await signIn())).toEqual([pending]);
    expect(await list(await signIn("unrelated@example.com"))).toEqual([]);
    const pauseUrl = "/api/admin/federation/pause";
    const setPause = async (paused: boolean) => {
      const previous = (await server.inject({ url: pauseUrl, headers })).json()
        .version;
      const response = await server.inject({
        url: pauseUrl,
        headers,
        method: "PUT",
        payload: { paused, previous },
      });
      expect(response.statusCode).toBe(200);
    };
    await setPause(true);
    expect((await list(cookie))[0].delivery).toBe("failed");
    expect((await change("retry", pending.id)).statusCode).toBe(403);
    expect((await change("follow", null)).statusCode).toBe(403);
    expect(deliver()).toEqual([]);
    await setPause(false);
    expect(deliver()).toEqual([]);
    expect((await change("follow", null)).statusCode).toBe(409);
    expect((await change("unfollow", pending.id)).json()[0].status).toBe(
      "unfollowed",
    );
    const [again] = (await change("follow", pending.id)).json();
    expect(again.id).not.toBe(pending.id);
    expect((await change("unfollow", pending.id)).statusCode).toBe(409);
    const [lost] = deliver(true);
    expect(lost.url).toBe(inbox);
    expect(JSON.parse(lost.body)).toMatchObject({
      type: "Follow",
      object: actor,
    });
    expect(lost.headers.signature).toContain("#main-key");
    expect((await list(cookie))[0].delivery).toBe("failed");
    expect((await change("retry", again.id)).statusCode).toBe(200);
    expect(deliver()[0].body).toEqual(lost.body);
    again.delivery = "sent";
    const fingerResult = await server.inject({
      url: `/.well-known/webfinger?resource=acct:ada@${socialDomain}`,
      headers: { ...socialProxy, accept: "application/jrd+json" },
    });
    const person = fingerResult
      .json()
      .links.find((link: { rel: string }) => link.rel === "self").href;
    const path = `${new URL(person).pathname}/inbox`;
    const { privateKey, publicKey } = generateKeyPairSync("rsa", {
      modulusLength: 2048,
    });
    const key = {
      owner: actor,
      id: `${actor}#main-key`,
      publicKeyPem: publicKey.export({ format: "pem", type: "spki" }),
    };
    fetchPeer.mockImplementation(async (url) =>
      Response.json(url === actor ? { ...group, publicKey: key } : finger),
    );
    const acknowledge = (id: string, type: string, tamper = false) =>
      send(
        {
          id: `${actor}/responses/${id}/${type}`,
          type,
          actor,
          object: {
            type: "Follow",
            id: `${person}/follows/${id}`,
            actor: person,
            object: actor,
          },
        },
        tamper,
      );
    const send = (activity: unknown, tamper = false, signer = key.id) => {
      const payload = JSON.stringify(activity);
      const digest = `SHA-256=${createHash("sha256").update(payload).digest("base64")}`;
      const date = new Date().toUTCString();
      const message = `(request-target): post ${path}\nhost: ${socialDomain}\ndate: ${date}\ndigest: ${digest}`;
      const signature = sign(
        "sha256",
        Buffer.from(message),
        privateKey,
      ).toString("base64");
      return server.inject({
        method: "POST",
        url: path,
        payload: tamper ? `${payload} ` : payload,
        headers: {
          ...socialProxy,
          date,
          digest,
          "content-type": "application/activity+json",
          signature: `keyId="${signer}",algorithm="rsa-sha256",headers="(request-target) host date digest",signature="${signature}"`,
        },
      });
    };
    expect((await acknowledge(again.id, "Accept", true)).statusCode).toBe(403);
    await setPause(true);
    expect((await acknowledge(again.id, "Accept")).statusCode).toBe(403);
    await setPause(false);
    expect((await acknowledge(pending.id, "Accept")).statusCode).toBe(202);
    expect(await list(cookie)).toEqual([again]);
    expect((await acknowledge(again.id, "Reject")).statusCode).toBe(202);
    expect((await acknowledge(again.id, "Accept")).statusCode).toBe(202);
    expect((await list(cookie))[0].status).toBe("rejected");
    const [third] = (await change("follow", again.id)).json();
    expect((await acknowledge(third.id, "Accept")).statusCode).toBe(202);
    expect((await list(cookie))[0].status).toBe("accepted");
    const to = "https://www.w3.org/ns/activitystreams#Public";
    const objectUri = `${actor}/stories/${crypto.randomUUID()}`;
    const permalink = `https://peer.example/api/public/stories/${crypto.randomUUID()}?revision=${crypto.randomUUID()}`;
    const note = {
      type: "Note",
      id: objectUri,
      to,
      attributedTo: actor,
      name: "Crossings",
      content: `<p>Crossings</p><p>Walk &amp; <strong>ride</strong><script>leak()</script></p><p><a href="${permalink}">${permalink}</a></p>`,
      url: permalink,
      published: new Date().toISOString(),
    };
    const create = {
      id: `${objectUri}/create`,
      type: "Create",
      actor,
      to,
      object: note,
    };
    expect((await send(create)).statusCode).toBe(202);
    const stories = async () => (await list(cookie))[0].stories;
    expect(await stories()).toEqual([
      {
        objectUri,
        title: "Crossings",
        summary: "Walk & ride",
        permalink,
        replies: [],
      },
    ]);
    const other = {
      ...socialProxy,
      cookie: await signIn("unrelated@example.com"),
    };
    expect(await list(other.cookie)).toEqual([]);
    expect(
      (
        await server.inject({
          method: "PUT",
          url,
          headers: other,
          payload: { action: "unfollow", previous: third.id, workspace },
        })
      ).statusCode,
    ).toBe(403);
    expect(
      (
        await server.inject({
          method: "POST",
          url: path,
          headers: other,
          payload: create,
        })
      ).statusCode,
    ).toBeGreaterThanOrEqual(400);
    expect(
      (await server.inject({ url: "/api/workspaces", headers })).json(),
    ).toEqual([]);
    expect(
      (
        await server.inject({
          url: new URL(permalink).pathname,
          headers: socialProxy,
        })
      ).statusCode,
    ).toBe(404);
    const newRevision = new URL(permalink);
    newRevision.searchParams.set("revision", crypto.randomUUID());
    const update = {
      ...create,
      id: `${objectUri}/update`,
      type: "Update",
      object: {
        ...note,
        name: "Bridges",
        url: newRevision.href,
        content: `<p>Bridges</p><p>Walk across the river.</p><p><a href="${newRevision.href}">${newRevision.href}</a></p>`,
        updated: new Date(Date.now() + 1000).toISOString(),
      },
    };
    const skipped = `${actor}/stories/${crypto.randomUUID()}`;
    const skippedCreate = {
      ...create,
      id: `${skipped}/create`,
      object: { ...note, id: skipped },
    };
    const skippedUpdate = { ...update, id: `${objectUri}/skipped` };
    const beforePause = await stories();
    await setPause(true);
    for (const activity of [skippedCreate, skippedUpdate])
      expect((await send(activity)).statusCode).toBe(403);
    expect(await stories()).toEqual(beforePause);
    await server.close();
    server = await start();
    await setPause(false);
    for (const activity of [skippedCreate, skippedUpdate])
      expect((await send(activity)).statusCode).toBe(202);
    expect(await stories()).toEqual(beforePause);
    for (const invalid of [
      { ...update, to: person, cc: [to] },
      { ...update, object: { ...update.object, to: person } },
      { ...update, object: { ...update.object, attributedTo: person } },
      { ...update, object: { ...update.object, url: "javascript:alert(1)" } },
      { ...update, actor: "https://peer.example/groups/other" },
    ])
      expect((await send(invalid)).statusCode).toBeGreaterThanOrEqual(400);
    expect((await send(update, true)).statusCode).toBe(403);
    fetchPeer.mockResolvedValueOnce(
      Response.json({ ...group, type: "Person", publicKey: key }),
    );
    expect((await send(update)).statusCode).toBe(403);
    expect((await send(update)).statusCode).toBe(202);
    const edited = [
      {
        objectUri,
        title: "Bridges",
        replies: [],
        summary: "Walk across the river.",
        permalink: newRevision.href,
      },
    ];
    expect(await stories()).toEqual(edited);
    await server.close();
    server = await start();
    await send(create);
    await send({
      ...update,
      object: {
        ...update.object,
        name: "Duplicate",
        updated: new Date(Date.now() + 5000).toISOString(),
      },
    });
    await send({
      ...update,
      id: `${objectUri}/stale`,
      object: { ...note, updated: note.published },
    });
    expect(await stories()).toEqual(edited);
    const message = {
      followId: third.id,
      parent: objectUri,
      identity: `@ada@${socialDomain}`,
      audience: "public",
      text: "Which crossing?",
      id: crypto.randomUUID(),
    };
    const reply = (payload: object, auth = headers) =>
      server.inject({
        method: "POST",
        url: `${personalPath}/replies`,
        headers: auth,
        payload,
      });
    expect((await reply({ ...message, audience: "private" })).statusCode).toBe(
      400,
    );
    expect(
      (await reply({ ...message, identity: "@eve@example.test" })).statusCode,
    ).toBe(403);
    expect((await reply(message, other)).statusCode).toBe(403);
    expect(
      (await reply({ ...message, parent: `${objectUri}/fake` })).statusCode,
    ).toBe(409);
    expect((await reply(message)).statusCode).toBe(200);
    expect((await reply(message)).statusCode).toBe(200);
    const thread = async () => (await stories())[0].replies;
    expect(await thread()).toMatchObject([
      {
        parent: objectUri,
        author: person,
        text: message.text,
        delivery: "queued",
      },
    ]);
    const [attempt] = deliver(true);
    expect(attempt.url).toBe(inbox);
    const signature = attempt.headers.signature;
    expect(signature).toContain(`${person}#main-key`);
    const profile = await server.inject({
      url: new URL(person).pathname,
      headers: { ...socialProxy, accept: "application/activity+json" },
    });
    const signed = /headers="([^"]+)"/
      .exec(signature)![1]!
      .split(" ")
      .map(
        (name) =>
          `${name}: ${name === "(request-target)" ? "post /groups/roads/inbox" : attempt.headers[name]}`,
      )
      .join("\n");
    expect(
      verify(
        "sha256",
        Buffer.from(signed),
        profile.json().publicKey.publicKeyPem,
        Buffer.from(/signature="([^"]+)"/.exec(signature)![1]!, "base64"),
      ),
    ).toBe(true);
    expect(attempt.headers.digest).toBe(
      `SHA-256=${createHash("sha256").update(attempt.body).digest("base64")}`,
    );
    const posted = JSON.parse(attempt.body);
    expect(posted).toMatchObject({
      type: "Create",
      actor: person,
      to: [to, actor],
      object: {
        type: "Note",
        attributedTo: person,
        inReplyTo: objectUri,
        to: [to, actor],
        content: "<p>Which crossing?</p>",
      },
    });
    expect(await thread()).toMatchObject([{ delivery: "failed" }]);
    expect((await reply({ ...message, retry: true })).statusCode).toBe(200);
    expect(deliver().map((entry: { body: string }) => entry.body)).toEqual([
      attempt.body,
    ]);
    expect(await thread()).toMatchObject([{ delivery: "sent" }]);
    const author = "https://peer.example/users/grace";
    const answerKey = `${author}#main-key`;
    const answer = {
      type: "Create",
      id: `${author}/activities/1`,
      actor: author,
      to: [to, person],
      object: {
        type: "Note",
        id: `${author}/notes/1`,
        attributedTo: author,
        to: [to, person],
        inReplyTo: posted.object.id,
        content: "<p>The <b>east</b> crossing.</p><script>hidden</script>",
      },
    };
    const receive = (value: object) => {
      fetchPeer.mockResolvedValueOnce(
        Response.json({
          id: author,
          type: "Person",
          publicKey: { ...key, id: answerKey, owner: author },
        }),
      );
      return send(value, false, answerKey);
    };
    for (const invalid of [
      { ...answer.object, attributedTo: actor },
      { ...answer.object, inReplyTo: objectUri },
      { ...answer.object, inReplyTo: `${posted.object.id}/fake` },
      { ...answer.object, to: [person], cc: [to] },
      { ...answer.object, to: [to] },
      { ...answer.object, id: `${person}/spoof` },
    ])
      expect(
        (await receive({ ...answer, object: invalid })).statusCode,
      ).toBeGreaterThanOrEqual(400);
    expect(await thread()).toHaveLength(1);
    const skippedAnswer = {
      ...answer,
      id: `${author}/activities/skipped`,
      object: { ...answer.object, id: `${author}/notes/skipped` },
    };
    await setPause(true);
    expect((await receive(skippedAnswer)).statusCode).toBe(403);
    await setPause(false);
    expect((await receive(skippedAnswer)).statusCode).toBe(202);
    await receive({ ...skippedAnswer, id: `${author}/activities/replay` });
    expect(await thread()).toHaveLength(1);
    expect((await receive(answer)).statusCode).toBe(202);
    await receive(answer);
    await receive({ ...answer, id: `${author}/activities/2` });
    const mention = {
      ...answer,
      id: `${author}/activities/3`,
      object: {
        ...answer.object,
        id: `${author}/notes/3`,
        inReplyTo: answer.object.id,
        tag: [{ type: "Mention", href: person }],
        content: "<p>Ready &amp; open.</p>",
      },
    };
    expect((await receive(mention)).statusCode).toBe(202);
    expect(await stories()).toHaveLength(1);
    expect(await thread()).toMatchObject([
      { delivery: "sent" },
      { parent: posted.object.id, author, text: "The east crossing." },
      {
        parent: answer.object.id,
        author,
        mentioned: true,
        text: "Ready & open.",
      },
    ]);
    expect(await list(other.cookie)).toEqual([]);
    expect(deliver()).toEqual([]);
    const nested = {
      ...message,
      parent: answer.object.id,
      id: crypto.randomUUID(),
    };
    expect((await reply(nested)).statusCode).toBe(200);
    const [rejected] = deliverFollow(socialDomain, "reject");
    expect(JSON.parse(rejected.body).object).toMatchObject({
      inReplyTo: answer.object.id,
      to: [to, actor, author],
    });
    expect((await thread()).at(-1).delivery).toBe("failed");
    expect((await reply({ ...nested, retry: true })).statusCode).toBe(200);
    const toggle = async (enabled: boolean) => {
      const previous = (
        await server.inject({ url: personalPath, headers })
      ).json().version;
      expect(
        (
          await server.inject({
            method: "PUT",
            url: personalPath,
            headers,
            payload: { previous, handle: "ada", enabled },
          })
        ).statusCode,
      ).toBe(200);
    };
    await toggle(false);
    expect((await reply({ ...nested, retry: true })).statusCode).toBe(403);
    await toggle(true);
    expect(deliver()).toEqual([]);
    expect((await thread()).at(-1).delivery).toBe("failed");
    const removeAnswer = {
      id: `${author}/activities/remove`,
      type: "Delete",
      actor: author,
      object: answer.object.id,
    };
    expect(
      (await receive({ ...removeAnswer, object: posted.object.id })).statusCode,
    ).toBe(403);
    expect((await reply({ ...nested, retry: true })).statusCode).toBe(200);
    await setPause(true);
    expect((await receive(removeAnswer)).statusCode).toBe(202);
    await setPause(false);
    expect((await receive(removeAnswer)).statusCode).toBe(202);
    await receive(answer);
    expect(deliver()).toEqual([]);
    expect(await thread()).toMatchObject([
      { objectUri: posted.object.id },
      { parent: null, text: "Ready & open." },
      { parent: null, delivery: "failed" },
    ]);
    expect(JSON.stringify(await thread())).not.toContain(answer.object.id);
    expect((await reply({ ...nested, retry: true })).statusCode).toBe(409);
    const conversation = await thread();
    expect(
      (
        await send({
          ...update,
          id: `${objectUri}/update-after-replies`,
          object: {
            ...update.object,
            name: "Open crossings",
            updated: new Date(Date.now() + 10000).toISOString(),
          },
        })
      ).statusCode,
    ).toBe(202);
    expect(await stories()).toMatchObject([
      { objectUri, title: "Open crossings", replies: conversation },
    ]);
    const remove = {
      ...create,
      type: "Delete",
      id: `${objectUri}/delete`,
      object: objectUri,
    };
    await setPause(true);
    expect((await send(remove)).statusCode).toBe(202);
    expect(await stories()).toEqual([]);
    await server.close();
    server = await start();
    expect((await send(remove)).statusCode).toBe(202);
    expect(await stories()).toEqual([]);
    await setPause(false);
    await send({ ...create, id: `${objectUri}/recreate` });
    await send({ ...update, id: `${objectUri}/late` });
    expect(await stories()).toEqual([]);
    const next = `${actor}/stories/${crypto.randomUUID()}`;
    const fresh = {
      ...create,
      id: `${next}/create`,
      object: { ...note, id: next, published: new Date().toISOString() },
    };
    await send({ ...remove, id: `${next}/delete`, object: next });
    await send(fresh);
    expect(await stories()).toEqual([]);
    const replacement = `${actor}/stories/${crypto.randomUUID()}`;
    expect(
      (
        await send({
          ...fresh,
          id: `${replacement}/create`,
          object: { ...fresh.object, id: replacement },
        })
      ).statusCode,
    ).toBe(202);
    await send({
      ...update,
      id: `${objectUri}/after-reshare`,
      object: {
        ...update.object,
        updated: new Date(Date.now() + 10000).toISOString(),
      },
    });
    await send({ ...remove, id: `${objectUri}/repeat-delete` });
    expect(await stories()).toEqual([
      {
        objectUri: replacement,
        replies: [],
        title: "Crossings",
        summary: "Walk & ride",
        permalink,
      },
    ]);
    await send({ ...remove, id: `${replacement}/delete`, object: replacement });
    expect(await stories()).toEqual([]);
    const later = `${actor}/stories/${crypto.randomUUID()}`;
    const late = {
      ...create,
      id: `${later}/create`,
      object: { ...note, id: later, published: new Date().toISOString() },
    };
    const setBlock = async (blocked: boolean, previous: number) => {
      const result = await server.inject({
        method: "PUT",
        url: "/api/admin/federation/blocks",
        headers,
        payload: {
          kind: "domain",
          target: "peer.example",
          reason: blocked ? "Spam" : "Reviewed",
          blocked,
          previous,
        },
      });
      expect(result.statusCode).toBe(200);
      return result.json().version;
    };
    const blocked = await setBlock(true, 0);
    fetchPeer.mockClear();
    expect((await send(late)).statusCode).toBe(403);
    expect(fetchPeer).not.toHaveBeenCalled();
    expect(await stories()).toEqual([]);
    const restored = await setBlock(false, blocked);
    expect((await change("unfollow", third.id)).statusCode).toBe(200);
    expect((await send(late)).statusCode).toBe(403);
    expect(await stories()).toEqual([]);
    await setBlock(true, restored);
    fetchPeer.mockClear();
    expect((await lookup(handle)).statusCode).toBe(400);
    expect((await acknowledge(third.id, "Accept")).statusCode).toBe(403);
    expect((await send(late)).statusCode).toBe(403);
    expect(fetchPeer).not.toHaveBeenCalled();
    expect(deliver()).toEqual([]);
    expect((await list(cookie))[0]).toMatchObject({
      status: "unfollowed",
      delivery: "failed",
    });
    expect((await change("retry", third.id)).statusCode).toBe(409);
  }, 30000);

  test("workspace and account registrations cannot reserve the same handle", async () => {
    const { preview, publish, story, base, headers } =
      await publicationFixture();
    const selection = [story.id];
    const approval = (await preview({ selection })).json().fingerprint;
    expect(
      (await publish({ selection, approval, confirm: true })).statusCode,
    ).toBe(200);
    const server = await socialServer();
    onTestFinished(async () => server.close());
    const handle = "joint";
    const email = "joint@example.com";
    const cookie = await signIn("operator@example.com");
    const account = (name: string) =>
      server.inject({
        method: "POST",
        url: "/api/admin/users",
        headers: { ...socialProxy, cookie },
        payload: { handle: name, name: "Joint", email, password },
      });
    const attempts = await database.db.transaction(async (tx) => {
      await tx.execute(sql`lock table federation_handles in share mode`);
      const person = account(handle).then((r) => r.statusCode);
      const workspace = server
        .inject({
          method: "PUT",
          url: `${base}/federation`,
          headers: { ...socialProxy, cookie: headers.cookie },
          payload: { handle, enabled: true, previous: null },
        })
        .then((r) => r.statusCode);
      await vi.waitFor(
        async () => {
          const blocked = await tx.execute(
            sql`select 1 from pg_locks where relation = 'federation_handles'::regclass
              and not granted and pg_backend_pid() = any(pg_blocking_pids(pid))`,
          );
          expect(blocked.rowCount).toBe(2);
        },
        { timeout: 5000 },
      );
      return [person, workspace];
    });
    const results = await Promise.all(attempts);
    expect([
      [201, 409],
      [409, 200],
    ]).toContainEqual(results);
    if (results[0] === 409)
      expect((await account("other")).statusCode).toBe(201);
  }, 15000);

  test("a local handle stays private until enabled and stays reserved after deletion", async () => {
    const server = await socialServer();
    onTestFinished(async () => server.close());
    const admin = { ...socialProxy, cookie: await signIn() };
    const email = "writer@example.com";
    const handle = "writer";
    const create = (address: string) =>
      server.inject({
        method: "POST",
        url: "/api/admin/users",
        headers: admin,
        payload: { email: address, handle, name: "Writer", password },
      });
    const created = await create(email);
    expect(created.statusCode, created.body).toBe(201);
    const login = await server.inject({
      method: "POST",
      url: "/api/auth/login",
      headers: socialProxy,
      payload: { email, password },
    });
    const cookie = `${login.cookies[0]!.name}=${login.cookies[0]!.value}`;
    const headers = { ...socialProxy, cookie };
    const finger = () =>
      server.inject({
        url: `/.well-known/webfinger?resource=acct:writer@${socialDomain}`,
        headers: { ...socialProxy, accept: "application/jrd+json" },
      });
    expect((await finger()).statusCode).toBe(404);
    const read = async () =>
      (await server.inject({ url: personalPath, headers })).json();
    const initial = await read();
    expect(initial).toMatchObject({
      handle,
      domain: socialDomain,
      enabled: false,
      workspaces: [],
    });
    for (const enabled of [true, false]) {
      const changed = await server.inject({
        method: "PUT",
        url: personalPath,
        headers,
        payload: { handle, enabled, previous: (await read()).version },
      });
      expect(changed.json()).toMatchObject({
        handle,
        domain: socialDomain,
        enabled,
        workspaces: [],
      });
      if (enabled) expect((await finger()).statusCode).toBe(200);
    }
    const nextEmail = "updated@example.com";
    expect(
      (
        await server.inject({
          method: "PATCH",
          url: `/api/admin/users/${created.json().id}`,
          headers: admin,
          payload: { email: nextEmail, name: "New name" },
        })
      ).statusCode,
    ).toBe(200);
    const again = await server.inject({
      method: "POST",
      url: "/api/auth/login",
      headers: socialProxy,
      payload: { email: nextEmail, password },
    });
    headers.cookie = `${again.cookies[0]!.name}=${again.cookies[0]!.value}`;
    expect(await read()).toMatchObject({
      handle,
      domain: socialDomain,
      enabled: false,
    });
    expect((await deleteAccount(headers.cookie, nextEmail)).statusCode).toBe(
      204,
    );
    expect((await create("other@example.com")).statusCode).toBe(409);
  });

  test("legacy personal identities are unique and retired when the account is deleted", async () => {
    const email = "author@example.com";
    const cookie = await signIn(email);
    const other = await signIn();
    const server = await socialServer();
    onTestFinished(async () => server.close());
    const claim = (cookie: string, handle: string, instance = server) =>
      instance.inject({
        method: "PUT",
        url: personalPath,
        headers: { ...socialProxy, cookie },
        payload: { handle, enabled: true, previous: null },
      });
    const peer = (url: string) =>
      server.inject({
        url,
        headers: {
          ...socialProxy,
          accept: url.startsWith("/.")
            ? "application/jrd+json"
            : "application/activity+json",
        },
      });
    const finger = (handle: string) =>
      peer(`/.well-known/webfinger?resource=acct:${handle}@${socialDomain}`);
    expect((await claim(cookie, "author", app)).statusCode).toBe(403);
    expect((await finger("author")).statusCode).toBe(404);
    const results = await Promise.all([
      claim(cookie, "author"),
      claim(cookie, "writer"),
    ]);
    expect(results.map((r) => r.statusCode).sort()).toEqual([200, 409]);
    const { handle } = results.find((r) => r.statusCode === 200)!.json();
    expect((await claim(other, handle)).statusCode).toBe(409);
    const rival = await signIn("rival@example.com");
    const competing = await Promise.all([
      claim(other, "shared"),
      claim(rival, "shared"),
    ]);
    expect(competing.map((r) => r.statusCode).sort()).toEqual([200, 409]);
    const unclaimed = competing[0]!.statusCode === 409 ? other : rival;
    const actor = (await finger(handle))
      .json()
      .links.find((link: { rel: string }) => link.rel === "self").href;
    const path = new URL(actor).pathname;
    const reverse = await peer(
      `/.well-known/webfinger?resource=${encodeURIComponent(actor)}`,
    );
    expect(reverse.json().aliases).toContain(`acct:${handle}@${socialDomain}`);
    const profile = (await peer(path)).json();
    expect(profile).toMatchObject({
      type: "Person",
      id: actor,
      preferredUsername: handle,
      publicKey: { owner: actor },
    });
    for (const key of [
      "followers",
      "following",
      "outbox",
      "email",
      "workspaces",
    ])
      expect(profile).not.toHaveProperty(key);
    expect(
      (
        await app.inject({
          method: "PATCH",
          url: "/api/account/profile",
          headers: { cookie, origin },
          payload: { name: "New name" },
        })
      ).statusCode,
    ).toBe(200);
    expect((await peer(path)).json()).toMatchObject({
      id: actor,
      name: "New name",
      publicKey: profile.publicKey,
    });
    expect((await deleteAccount(cookie, email)).statusCode).toBe(204);
    expect((await peer(path)).statusCode).toBe(404);
    expect((await finger(handle)).statusCode).toBe(404);
    expect((await claim(unclaimed, handle)).statusCode).toBe(409);
  });

  test("only the author chooses a workspace and revocation survives a restart", async () => {
    const { preview, publish, story, headers, base, workspaceId } =
      await publicationFixture();
    const selection = [story.id];
    const approval = (await preview({ selection })).json().fingerprint;
    expect(
      (await publish({ selection, approval, confirm: true })).statusCode,
    ).toBe(200);
    const author = await signIn("visitor@example.com");
    const server = await socialServer();
    onTestFinished(async () => server.close());
    const put = (cookie: string, payload: object, url = personalPath) =>
      server.inject({
        method: "PUT",
        url,
        headers: { cookie, ...socialProxy },
        payload,
      });
    const read = async (cookie: string, instance = server) =>
      (
        await instance.inject({
          url: personalPath,
          headers: { cookie, ...socialProxy },
        })
      ).json();
    const roads = { handle: "roads", enabled: true, previous: null };
    expect(
      (await put(headers.cookie, roads, `${base}/federation`)).statusCode,
    ).toBe(200);
    expect((await put(author, roads)).statusCode).toBe(409);
    const choice = { ...roads, handle: "author" };
    const identity = (await put(author, choice)).json();
    expect(identity.workspaces).toEqual([]);
    const consent = { ...choice, previous: identity.version, workspaceId };
    expect((await put(author, consent)).statusCode).toBe(404);
    const add = () =>
      app.inject({
        method: "POST",
        url: `${base}/members`,
        headers,
        payload: { email: "visitor@example.com", roles: ["viewer"] },
      });
    const member = await add();
    expect(member.statusCode).toBe(201);
    expect((await read(author)).workspaces).toMatchObject([
      { id: workspaceId, allowed: false },
    ]);
    const grant = await put(author, consent);
    expect(grant.json().workspaces).toMatchObject([
      { id: workspaceId, allowed: true },
    ]);
    expect((await read(headers.cookie)).handle).toBeNull();
    expect((await put(headers.cookie, consent)).statusCode).toBe(409);
    const actor = (
      await server.inject({
        url: `/.well-known/webfinger?resource=acct:author@${socialDomain}`,
        headers: { ...socialProxy, accept: "application/jrd+json" },
      })
    )
      .json()
      .links.find((link: { rel: string }) => link.rel === "self").href;
    const profile = await server.inject({
      url: new URL(actor).pathname,
      headers: socialProxy,
    });
    expect(profile.statusCode).toBe(200);
    expect(profile.body).not.toContain(workspaceId);
    expect(profile.body).not.toContain("Checkout");
    expect(
      (
        await put(author, {
          ...consent,
          enabled: false,
          previous: grant.json().version,
        })
      ).statusCode,
    ).toBe(200);
    expect((await put(author, consent)).statusCode).toBe(409);
    const restarted = await socialServer();
    onTestFinished(async () => restarted.close());
    const revoked = await read(author, restarted);
    expect(revoked.workspaces).toMatchObject([
      { id: workspaceId, allowed: false },
    ]);
    expect(
      (await put(author, { ...consent, previous: revoked.version })).statusCode,
    ).toBe(200);
    expect(
      (
        await app.inject({
          method: "DELETE",
          url: `${base}/members/${member.json().id}`,
          headers,
        })
      ).statusCode,
    ).toBe(204);
    expect((await add()).statusCode).toBe(201);
    expect((await read(author)).workspaces).toMatchObject([
      { id: workspaceId, allowed: false },
    ]);
    const latest = await read(author);
    const granted = await put(author, { ...consent, previous: latest.version });
    const disabled = await put(author, {
      ...choice,
      enabled: false,
      previous: granted.json().version,
    });
    expect(disabled.json()).toMatchObject({ enabled: false, workspaces: [] });
    expect(
      (
        await server.inject({
          url: new URL(actor).pathname,
          headers: socialProxy,
        })
      ).statusCode,
    ).toBe(404);
    const restored = await put(author, {
      ...choice,
      previous: disabled.json().version,
    });
    expect(restored.json().workspaces).toMatchObject([
      { id: workspaceId, allowed: false },
    ]);
  });

  test("federation requires both approvals and a public revision behind the trusted proxy", async () => {
    const { preview, publish, story, headers, base, workspaceId } =
      await publicationFixture();
    const url = `${base}/federation`;
    const payload = { handle: "roads", enabled: true, previous: null };
    const finger =
      "/.well-known/webfinger?resource=acct:roads@social.example.test";
    const outbound = vi
      .spyOn(globalThis, "fetch")
      .mockRejectedValue(new Error("Unexpected outbound request"));
    onTestFinished(() => {
      outbound.mockRestore();
    });
    expect((await app.inject(finger)).statusCode).toBe(404);
    expect((await app.inject({ url, headers })).json()).toMatchObject({
      enabled: false,
      operatorEnabled: false,
      originReady: false,
      proxyReady: false,
    });
    expect(
      (await app.inject({ method: "PUT", url, headers, payload })).statusCode,
    ).toBe(403);
    const domain = "social.example.test";
    const webOrigin = `https://${domain}`;
    const start = (key = 7) =>
      createApp({
        databaseUrl: databaseUrl!,
        webOrigin,
        cookieSecure: true,
        repositoryEncryptionKey: Buffer.alloc(32, key).toString("base64"),
        federation: { enabled: true, trustedProxy: "127.0.0.1" },
        logger: false,
      });
    const server = await start();
    onTestFinished(async () => server.close());
    const proxy = { host: domain, "x-forwarded-proto": "https" };
    const change = (cookie = headers.cookie, data: object = payload) =>
      server.inject({
        url: url.replace(workspaceId, workspaceId.toUpperCase()),
        method: "PUT",
        headers: { cookie, origin: webOrigin, ...proxy },
        payload: data,
      });
    expect((await change()).statusCode).toBe(409);
    const core = await app.inject({
      url: "/api/workspaces",
      method: "POST",
      headers,
      payload: { name: "Core", slug: "core", capabilities: ["core"] },
    });
    expect(
      (
        await server.inject({
          url: `/api/workspaces/${core.json().id}/federation`,
          method: "PUT",
          headers: { ...proxy, cookie: headers.cookie, origin: webOrigin },
          payload,
        })
      ).statusCode,
    ).toBe(403);
    const selection = [story.id];
    const approval = (await preview({ selection })).json().fingerprint;
    expect(
      (await publish({ selection, approval, confirm: true })).statusCode,
    ).toBe(200);
    expect((await app.inject(finger)).statusCode).toBe(404);
    const visitor = await signIn("visitor@example.com");
    expect((await change(visitor)).statusCode).toBe(404);
    const added = await app.inject({
      url: `${base}/members`,
      method: "POST",
      headers,
      payload: { email: "visitor@example.com", roles: ["viewer"] },
    });
    expect(added.statusCode).toBe(201);
    expect((await change(visitor)).statusCode).toBe(403);
    expect(
      (await server.inject({ url: finger, headers: proxy })).statusCode,
    ).toBe(404);
    const results = await Promise.all([change(), change()]);
    expect(results.map((r) => r.statusCode).sort()).toEqual([200, 409]);
    const status = results.find((r) => r.statusCode === 200)!.json();
    expect(status).toMatchObject({
      enabled: true,
      handle: "roads",
      domain,
      proxyReady: true,
    });
    expect((await server.inject(finger)).statusCode).toBe(404);
    expect(
      (
        await server.inject({
          url: finger,
          headers: proxy,
          remoteAddress: "192.0.2.1",
        })
      ).statusCode,
    ).toBe(404);
    expect(
      (
        await server.inject({
          url: finger,
          headers: { ...proxy, host: "other.example.test" },
        })
      ).statusCode,
    ).toBe(404);
    const peer = (path: string, instance = server) =>
      instance.inject({
        url: path,
        headers: {
          ...proxy,
          accept: path.startsWith("/.")
            ? "application/jrd+json"
            : "application/activity+json",
        },
      });
    const discovery = await peer(finger);
    expect(discovery.statusCode, discovery.body).toBe(200);
    const actor = discovery
      .json()
      .links.find((link: { rel: string }) => link.rel === "self").href;
    expect(actor).toMatch(
      /^https:\/\/social\.example\.test\/api\/federation\/actors\//,
    );
    const path = new URL(actor).pathname;
    const profile = (await peer(path)).json();
    expect(path).toBe(`/api/federation/actors/${workspaceId}`);
    const uppercase = path.replace(workspaceId, workspaceId.toUpperCase());
    expect((await peer(uppercase)).json()).toEqual(profile);
    expect(profile).toMatchObject({
      id: actor,
      preferredUsername: "roads",
      name: "Checkout",
      publicKey: { owner: actor },
    });
    expect(profile.publicKey.publicKeyPem).toContain("BEGIN PUBLIC KEY");
    expect(JSON.stringify([profile, status, discovery.json()])).not.toContain(
      "PRIVATE KEY",
    );
    const wrongKey = await start(9);
    onTestFinished(async () => wrongKey.close());
    expect((await peer(path, wrongKey)).statusCode).toBe(404);
    const reverse = await peer(
      `/.well-known/webfinger?resource=${encodeURIComponent(actor)}`,
    );
    expect(reverse.json().aliases).toContain("acct:roads@social.example.test");
    const restarted = await start();
    onTestFinished(async () => restarted.close());
    expect((await peer(path, restarted)).json()).toEqual(profile);
    expect(
      (
        await app.inject({
          url: base,
          method: "PATCH",
          headers,
          payload: { name: "Roads" },
        })
      ).statusCode,
    ).toBe(200);
    const nextOwner = added.json().id;
    await database.db.transaction(async (tx) => {
      await tx
        .update(workspaceOwners)
        .set({ userId: nextOwner })
        .where(eq(workspaceOwners.workspaceId, workspaceId));
      await tx
        .delete(workspaceMemberships)
        .where(eq(workspaceMemberships.workspaceId, workspaceId));
      await tx
        .insert(workspaceMemberships)
        .values({ workspaceId, userId: nextOwner, roles: ["admin"] });
    });
    expect((await peer(path)).json()).toEqual({ ...profile, name: "Roads" });
    const disable = { ...payload, enabled: false, previous: status.version };
    expect((await change(headers.cookie, disable)).statusCode).toBe(404);
    const disabled = await change(visitor, disable);
    expect(disabled.statusCode).toBe(200);
    expect((await peer(path)).statusCode).toBe(404);
    expect((await peer(finger)).statusCode).toBe(404);
    expect(
      (await change(visitor, { ...payload, previous: disabled.json().version }))
        .statusCode,
    ).toBe(200);
    expect((await peer(path)).json()).toEqual({ ...profile, name: "Roads" });
    const [published] = (
      await app.inject({
        url: `${base}/public-stories`,
        headers: { cookie: visitor },
      })
    ).json();
    expect(
      (
        await app.inject({
          url: `${base}/public-stories/${published.id}/${published.revision}`,
          method: "DELETE",
          headers: { origin, cookie: visitor },
        })
      ).statusCode,
    ).toBe(204);
    expect((await peer(finger)).statusCode).toBe(404);
    const other = await publicationFixture("other");
    const selection2 = [other.story.id];
    const fingerprint = (await other.preview({ selection: selection2 })).json()
      .fingerprint;
    expect(
      (
        await other.publish({
          selection: selection2,
          approval: fingerprint,
          confirm: true,
        })
      ).statusCode,
    ).toBe(200);
    const conflict = await server.inject({
      method: "PUT",
      url: `${other.base}/federation`,
      headers: { cookie: other.headers.cookie, ...proxy, origin: webOrigin },
      payload,
    });
    expect(conflict.json().error.code).toBe("reserved_handle");
    expect(outbound).not.toHaveBeenCalled();
  });

  test("federation hides a project during a forge outage and withdraws it on a confirmed visibility change", async () => {
    const { preview, base, headers, workspaceId } = await publicationFixture();
    const project = { delivery: "Delivered" };
    const selection: string[] = [];
    const approval = (await preview({ project, selection })).json().fingerprint;
    const published = await app.inject({
      method: "POST",
      url: `${base}/public-project`,
      headers,
      payload: { project, selection, approval, confirm: true },
    });
    expect(published.statusCode, published.body).toBe(200);
    const host = "social.example.test";
    const webOrigin = `https://${host}`;
    const server = await createApp({
      databaseUrl: databaseUrl!,
      webOrigin,
      cookieSecure: true,
      repositoryEncryptionKey: Buffer.alloc(32, 7).toString("base64"),
      federation: { enabled: true, trustedProxy: "127.0.0.1" },
      gitForgeProviderFactory: () => ({
        testConnection: async () => forgejoAccount,
        listRepositories: async () => {
          if (forgejoFailure) throw forgejoFailure;
          return forgejoRepositories;
        },
        ensureWorkspaceRepository: vi.fn(),
        ensureRepositoryWebhook: vi.fn(),
        ensurePullRequest: vi.fn(),
      }),
      logger: false,
    });
    onTestFinished(async () => server.close());
    const proxy = { host, "x-forwarded-proto": "https" };
    const settings = {
      url: `${base}/federation`,
      headers: { ...proxy, cookie: headers.cookie, origin: webOrigin },
    };
    const enabled = await server.inject({
      ...settings,
      method: "PUT",
      payload: { handle: "roads", enabled: true, previous: null },
    });
    expect(enabled.statusCode, enabled.body).toBe(200);
    const actor = () =>
      server.inject({
        url: `/api/federation/actors/${workspaceId}`,
        headers: proxy,
      });
    expect((await actor()).statusCode).toBe(200);
    forgejoFailure = new Error("Forge unavailable");
    expect((await server.inject(settings)).json().publicWorkspace).toBe(false);
    expect((await actor()).statusCode).toBe(404);
    forgejoFailure = undefined;
    expect((await server.inject(settings)).json().publicWorkspace).toBe(true);
    expect((await actor()).statusCode).toBe(200);
    expect((await app.inject(published.json().url)).statusCode).toBe(200);
    forgejoRepositories[0]!.public = true;
    expect((await actor()).statusCode).toBe(404);
    forgejoRepositories[0]!.public = false;
    expect((await app.inject(published.json().url)).statusCode).toBe(404);
  });

  test("public project progress requires explicit private selection and publishes only reviewed product activity", async () => {
    const { preview, feature, base, headers, workspaceId } =
      await publicationFixture();
    const project = { delivery: "In progress" };
    const initial = await preview({ project });
    expect(initial.statusCode, initial.body).toBe(200);
    expect(initial.json().documents).toEqual([]);
    const selection = [feature.id];
    const approval = (await preview({ project, selection })).json().fingerprint;
    const payload = { project, selection, approval, confirm: true };
    const url = `${base}/public-project`;
    const publish = (body: object, cookie = headers.cookie) =>
      app.inject({
        method: "POST",
        url,
        headers: { ...headers, cookie },
        payload: body,
      });
    const visitor = await signIn("visitor@example.test");
    const [user] = await database.db
      .select()
      .from(users)
      .where(eq(users.email, "visitor@example.test"));
    await database.db
      .insert(workspaceMemberships)
      .values({ workspaceId, userId: user!.id, roles: ["viewer"] });
    expect((await publish(payload, visitor)).statusCode).toBe(403);
    expect(
      (await publish({ ...payload, project: { delivery: "Delivered" } }))
        .statusCode,
    ).toBe(409);
    const result = await publish(payload);
    expect(result.statusCode, result.body).toBe(200);
    expect((await publish(payload)).statusCode).toBe(409);
    const page = await app.inject(result.json().url);
    expect(page.statusCode).toBe(200);
    expect(page.headers["cache-control"]).toContain("no-store");
    expect(page.headers["set-cookie"]).toBeUndefined();
    expect(page.body).toContain("Billing");
    expect(page.body).toContain("Invoices");
    expect(page.body).toContain("In progress");
    expect(page.body).toContain("Public activity");
    expect(
      (await app.inject({ url, headers: { ...headers, cookie: visitor } }))
        .statusCode,
    ).toBe(403);
    expect(
      (
        await app.inject({
          method: "DELETE",
          url: `${url}/${result.json().revision}`,
          headers: { ...headers, cookie: visitor },
        })
      ).statusCode,
    ).toBe(403);
    expect(page.body).not.toMatch(
      /internal-|private|Checkout|Invalid|example|\.md|permission|audit|repository|commit|script/i,
    );
    expect(
      (
        await app.inject({
          method: "DELETE",
          url: `${url}/${result.json().revision}`,
          headers,
        })
      ).statusCode,
    ).toBe(204);
    expect((await app.inject(result.json().url)).statusCode).toBe(404);
  });

  test("public project progress excludes unselected context and withdraws permanently on a source visibility change", async () => {
    const { preview, feature, base, headers } = await publicationFixture();
    forgejoRepositories[0]!.public = true;
    forgejoRepositories[1]!.public = false;
    await database.db.insert(indexedContextArtifacts).values(
      (["initiative", "decision", "requirement"] as const).map((type) => ({
        runId: feature.runId,
        type,
        title: `Published ${type}`,
        stableId: `internal-${type}`,
        path: `context/product/${type}s/current.md`,
        status: "active" as const,
        authoritative: true,
        owners: [],
        capabilities: ["product" as const],
        searchDocument: "hidden",
        markdown: "Reviewed result",
      })),
    );
    const project = { delivery: null };
    const defaults = (await preview({ project })).json();
    expect(defaults.documents).toHaveLength(4);
    const selection = defaults.choices
      .filter((choice: { id: string }) => choice.id !== feature.id)
      .map((choice: { id: string }) => choice.id);
    const approval = (await preview({ project, selection })).json().fingerprint;
    const publish = () =>
      app.inject({
        method: "POST",
        url: `${base}/public-project`,
        headers,
        payload: { project, selection, approval, confirm: true },
      });
    const result = await publish();
    expect(result.statusCode, result.body).toBe(200);
    const { url } = result.json();
    const page = await app.inject(url);
    expect(page.body).toContain("Roadmap");
    expect(page.body).toContain("Published initiative");
    expect(page.body).toContain("Published decision");
    expect(page.body).toContain("Published requirement");
    expect(page.body).not.toMatch(
      /Billing|Delivery|private|internal-|Checkout|audit|\.git|admin|Invalid/i,
    );
    forgejoRepositories[0]!.public = false;
    expect((await app.inject(url)).statusCode).toBe(404);
    forgejoRepositories[0]!.public = true;
    expect((await app.inject(url)).statusCode).toBe(404);
    expect((await publish()).statusCode).toBe(409);
    expect(
      (await app.inject({ url: `${base}/public-project`, headers })).json(),
    ).toBeNull();
    const refreshed = (await preview({ project, selection })).json();
    const restored = await app.inject({
      method: "POST",
      url: `${base}/public-project`,
      headers,
      payload: {
        project,
        selection,
        approval: refreshed.fingerprint,
        confirm: true,
      },
    });
    expect(restored.json().url).toBe(url);
    expect((await app.inject(url)).statusCode).toBe(200);
    for (const archived of [true, false]) {
      const response = await app.inject({
        method: "PATCH",
        url: base,
        headers,
        payload: { archived },
      });
      expect(response.statusCode, response.body).toBe(200);
      expect((await app.inject(url)).statusCode).toBe(404);
    }
  });

  test("public project progress can publish delivery alone and a visibility change observed in preview withdraws it", async () => {
    const { preview, base, headers } = await publicationFixture();
    forgejoRepositories[1]!.public = false;
    const project = { delivery: "Delivered" };
    const selection: string[] = [];
    const approval = (await preview({ project, selection })).json().fingerprint;
    expect(approval).toBeTruthy();
    const result = await app.inject({
      method: "POST",
      url: `${base}/public-project`,
      headers,
      payload: { project, selection, approval, confirm: true },
    });
    expect(result.statusCode, result.body).toBe(200);
    const { url } = result.json();
    const page = await app.inject(url);
    expect(page.body).toContain("Delivered");
    expect(page.body).not.toMatch(
      /Billing|Checkout|Invalid|private|internal-|audit|\.git|admin|code|permissions/i,
    );
    forgejoRepositories[0]!.public = true;
    expect((await preview({ project })).json().publicContext).toBe(true);
    forgejoRepositories[0]!.public = false;
    expect((await app.inject(url)).statusCode).toBe(404);
  });

  test("suggestion policy defaults closed and only workspace administrators can change it", async () => {
    const { headers, base } = await publicationFixture();
    const url = `${base}/suggestion-policy`;
    const visitor = { origin, cookie: await signIn("visitor@example.test") };
    const change = (session: typeof visitor, mode: string) =>
      app.inject({
        method: "PUT",
        url,
        headers: session,
        payload: { mode, previous: "disabled" },
      });
    expect((await app.inject({ url, headers })).json()).toEqual({
      mode: "disabled",
    });
    expect((await change(visitor, "immediate")).statusCode).toBe(404);
    expect((await change(headers, "review-all")).statusCode).toBe(200);
    expect((await change(headers, "immediate")).statusCode).toBe(409);
    expect((await app.inject({ url, headers })).json()).toEqual({
      mode: "review-all",
    });
  });

  async function suggestionFixture() {
    const { preview, publish, story, headers, base, workspaceId } =
      await publicationFixture();
    const selection = [story.id];
    const approval = (await preview({ selection })).json().fingerprint;
    const { revision, url, id } = (
      await publish({ selection, approval, confirm: true })
    ).json();
    const visitor = { origin, cookie: await signIn("visitor@example.test") };
    await database.db
      .update(users)
      .set({ isAdministrator: false, name: "Sam" })
      .where(eq(users.email, "visitor@example.test"));
    const endpoint = `/api/account/suggestions/${revision}`;
    const policy = (mode: string, previous = "disabled") =>
      app.inject({
        method: "PUT",
        url: `${base}/suggestion-policy`,
        headers,
        payload: { mode, previous },
      });
    const edit = (payload: object, session = visitor) =>
      app.inject({ method: "POST", url: endpoint, headers: session, payload });
    const load = (session = visitor) =>
      app.inject({ url: endpoint, headers: session });
    return {
      preview,
      workspaceId,
      policy,
      publish,
      edit,
      load,
      headers,
      visitor,
      endpoint,
      url,
      revision,
      id,
      base,
      story,
    };
  }

  async function reviewFixture() {
    const fixture = await suggestionFixture();
    const { policy, edit, story, headers, base } = fixture;
    repositoryFiles = [
      {
        path: story.path.toLowerCase(),
        content:
          "---\nid: internal-0\ntype: story\ntitle: Checkout\nstatus: proposed\nowners: [po@example.test]\ncapabilities: [product]\nrelationships: []\n---\n## Description\nPrivate update\n\n## Acceptance criteria\n- Paid\n",
      },
    ];
    await policy("review-all");
    const submit = (version: number, text: string) =>
      edit({ action: "submit", version, text, mode: "review-all" });
    await submit(0, "Send a receipt.");
    const url = `${base}/suggestions`;
    const list = (session = headers) => app.inject({ url, headers: session });
    const decide = (payload: object, session = headers) =>
      app.inject({ method: "POST", url, headers: session, payload });
    return { ...fixture, submit, list, decide };
  }

  test("document suggestions require a fresh decision after edits and keep the changed source private", async () => {
    const { list, decide, visitor, load, submit, url } = await reviewFixture();
    expect((await list(visitor)).statusCode).toBe(404);
    const [item] = (await list()).json();
    expect(item.original).toContain("Pay now.");
    expect(item.current).toContain("Private update");
    const request = {
      ...item.pin,
      decision: "changes_requested",
      feedback: "Which address?",
    };
    expect((await decide(request, visitor)).statusCode).toBe(404);
    expect((await decide(request)).statusCode).toBe(204);
    expect((await load()).json().proposal).toMatchObject({
      status: "changes_requested",
      feedback: "Which address?",
    });
    expect((await load()).body).not.toContain("Private update");
    await submit(1, "Send a receipt to the billing address.");
    expect((await decide(request)).statusCode).toBe(409);
    const [revision] = (await list()).json();
    expect(revision.text).toContain("billing address");
    const decline = { ...revision.pin, decision: "declined" };
    const results = await Promise.all([decide(decline), decide(decline)]);
    expect(results.map((r) => r.statusCode).sort()).toEqual([204, 409]);
    expect((await load()).json().proposal.status).toBe("declined");
    expect((await app.inject(url)).body).not.toContain("billing address");
  });

  test("document suggestions bind acceptance to one reviewed change and recover the publisher's receipt", async () => {
    const {
      list,
      decide,
      base,
      headers,
      visitor,
      load,
      url,
      workspaceId,
      story,
      preview: publicPreview,
    } = await reviewFixture();
    const [item] = (await list()).json();
    const markdown = item.current.replace("Private update", item.text);
    const accept = { ...item.pin, decision: "accepted", markdown };
    expect(
      (await decide({ ...accept, baseRevision: "c".repeat(40) })).statusCode,
    ).toBe(409);
    const invalid = await decide({
      ...accept,
      markdown: markdown.replace("- Paid", ""),
    });
    expect(invalid.statusCode, invalid.body).toBe(422);
    expect(invalid.json().error.message).toMatch(/acceptance criteria/i);
    expect((await load()).json().proposal.status).toBe("submitted");
    expect((await app.inject(url)).body).not.toContain(item.text);
    expect((await decide(accept)).statusCode).toBe(204);
    const publicStory = await app.inject(url);
    expect(publicStory.body).toContain(item.text);
    expect(publicStory.body).toContain("Pay now.");
    const [accepted] = (await list()).json();
    expect(accepted).toMatchObject({
      status: "accepted",
      contributor: "Sam",
      reviewer: "Ada",
      publisher: null,
      publication: null,
    });
    expect((await load()).body).not.toContain("Acceptance criteria");
    const publisher = {
      origin,
      cookie: await signIn("publisher@example.test"),
    };
    const post = (path: string, payload: object, session = publisher) =>
      app.inject({
        method: "POST",
        url: `${base}/${path}`,
        headers: session,
        payload,
      });
    expect(
      (
        await post(
          "members",
          { email: "publisher@example.test", roles: ["product_owner"] },
          headers,
        )
      ).statusCode,
    ).toBe(201);
    await app.inject({
      method: "PUT",
      url: `${base}/git-forge/personal`,
      headers: publisher,
      payload: {
        provider: "forgejo",
        baseUrl: "https://forge.example.test",
        token: "personal-74",
      },
    });
    const change = accepted.change;
    const preview = await post("changes/preview", change);
    expect(preview.statusCode, preview.body).toBe(200);
    const input = {
      ...change,
      suggestionId: item.pin.id,
      contentHash: preview.json().contentHash,
      publicationMode: "direct",
    };
    expect((await post("changes/submit", input, visitor)).statusCode).toBe(404);
    expect(preview.json().errors).toEqual([]);
    expect(
      (await post("changes/submit", { ...input, suggestionId: undefined }))
        .statusCode,
    ).toBe(409);
    const altered = {
      ...change,
      artifact: {
        ...change.artifact,
        markdown: markdown.replace(item.text, "Other text"),
      },
    };
    const other = await post("changes/preview", altered);
    expect(
      (
        await post("changes/submit", {
          ...input,
          ...altered,
          contentHash: other.json().contentHash,
        })
      ).statusCode,
    ).toBe(409);
    expect(
      (
        await post("changes/submit", {
          ...input,
          publicationMode: "forge_review",
        })
      ).statusCode,
    ).toBe(409);
    duringDraftPreview = async () => {
      personalRepositories = [];
    };
    expect((await post("changes/submit", input)).statusCode).toBe(404);
    personalRepositories = undefined;
    duringDraftPreview = undefined;
    const sent = await post("changes/submit", input);
    expect(sent.statusCode, sent.body).toBe(202);
    const replay = await post("changes/submit", input);
    expect(replay.json().id).toBe(change.requestId);
    const [receipt] = (await list()).json();
    expect(receipt).toMatchObject({
      contributor: "Sam",
      reviewer: "Ada",
      publisher: expect.any(String),
      publication: "publishing",
    });
    expect(receipt.publisher).not.toBe("Ada");
    expect((await load()).body).not.toContain(change.requestId);
    expect((await load()).json().proposal).toMatchObject({
      status: "accepted",
      publication: "pending",
    });
    const retryRequestId = crypto.randomUUID();
    await database.db.transaction(async (tx) => {
      await tx
        .update(contextDrafts)
        .set({ status: "draft" })
        .where(eq(contextDrafts.id, change.requestId));
      await tx.insert(sessionEvents).values([
        {
          workspaceId,
          type: "context_draft.publication_denied",
          operationKey: `context-draft-publish:${change.requestId}`,
          payload: { draftId: change.requestId, retryRequestId },
        },
        {
          workspaceId,
          type: "suggestion.publication_retry_available",
          operationKey: `suggestion-publication-retry:${retryRequestId}`,
          payload: { draftId: change.requestId, suggestionId: item.pin.id },
        },
      ]);
    });
    const [failed] = (await list()).json();
    expect(failed.change.requestId).toBe(retryRequestId);
    const retryInput = {
      ...input,
      ...failed.change,
      contentHash: (await post("changes/preview", failed.change)).json()
        .contentHash,
    };
    expect(
      (await post("changes/submit", { ...retryInput, suggestionId: undefined }))
        .statusCode,
    ).toBe(409);
    expect((await post("changes/submit", input)).json().status).toBe("draft");
    const attempts = await Promise.all([
      post("changes/submit", retryInput),
      post("changes/submit", retryInput),
    ]);
    expect(attempts.map((attempt) => attempt.statusCode)).toEqual([202, 202]);
    expect(attempts.map((attempt) => attempt.json().id)).toEqual([
      change.requestId,
      change.requestId,
    ]);
    expect(
      await database.db
        .select()
        .from(jobOutbox)
        .where(eq(jobOutbox.id, retryRequestId)),
    ).toHaveLength(1);
    expect((await load()).json().proposal.publication).toBe("pending");
    const publishedRevision = "d".repeat(40);
    const [publishedDraft] = await database.db
      .select({ markdown: contextDrafts.renderedMarkdown })
      .from(contextDrafts)
      .where(eq(contextDrafts.id, change.requestId));
    await database.db
      .update(contextDrafts)
      .set({ status: "published", publishedRevision })
      .where(eq(contextDrafts.id, change.requestId));
    await database.db
      .update(repositoryConnections)
      .set({ currentRevision: publishedRevision });
    await database.db
      .update(repositoryRevisions)
      .set({ revision: publishedRevision });
    await database.db
      .update(contextIndexRuns)
      .set({ revision: publishedRevision });
    await database.db
      .update(indexedContextArtifacts)
      .set({ path: change.path, markdown })
      .where(eq(indexedContextArtifacts.id, story.id));
    expect((await load()).json().proposal.publication).toBe("published");
    const exposed = await publicPreview({ selection: [story.id] });
    expect(exposed.statusCode, exposed.body).toBe(200);
    expect(exposed.json().documents[0].contributors).toMatchObject([
      { name: "Sam" },
    ]);
    await database.db
      .update(contextDrafts)
      .set({ renderedMarkdown: "Independently edited text." })
      .where(eq(contextDrafts.id, change.requestId));
    expect((await load()).json().proposal.publication).toBeNull();
    const edited = await publicPreview({ selection: [story.id] });
    expect(edited.json().documents[0].contributors).toMatchObject([
      { name: receipt.publisher },
    ]);
    await database.db
      .update(contextDrafts)
      .set({ renderedMarkdown: publishedDraft!.markdown })
      .where(eq(contextDrafts.id, change.requestId));
    expect(
      (await deleteAccount(visitor.cookie, "visitor@example.test")).statusCode,
    ).toBe(204);
    expect((await list()).json()).toMatchObject([
      {
        contributor: "Ghost",
        reviewer: "Ada",
        publisher: receipt.publisher,
        publication: "published",
      },
    ]);
  });

  test("document suggestions require a new decision when the context source generation changes at the same commit", async () => {
    const { workspaceId, list, decide, base, headers } = await reviewFixture();
    const [item] = (await list()).json();
    const accept = {
      ...item.pin,
      decision: "accepted",
      markdown: item.current.replace("Private update", item.text),
    };
    expect((await decide(accept)).statusCode).toBe(204);
    const [accepted] = (await list()).json();
    await database.db
      .update(repositoryConnections)
      .set({ sourceGeneration: item.pin.source.generation + 1 })
      .where(eq(repositoryConnections.workspaceId, workspaceId));
    const post = (path: string, payload: object) =>
      app.inject({
        method: "POST",
        url: `${base}/changes/${path}`,
        headers,
        payload,
      });
    const preview = await post("preview", accepted.change);
    expect(preview.statusCode, preview.body).toBe(200);
    const submitted = await post("submit", {
      ...accepted.change,
      suggestionId: item.pin.id,
      publicationMode: "direct",
      contentHash: preview.json().contentHash,
    });
    expect(submitted.statusCode, submitted.body).toBe(409);
    const [stale] = (await list()).json();
    expect(stale).toMatchObject({
      pin: { baseRevision: item.pin.baseRevision, latest: item.pin.latest },
      stale: true,
      change: null,
    });
    expect((await decide(accept)).statusCode).toBe(409);
    expect((await decide({ ...accept, ...stale.pin })).statusCode).toBe(204);
    expect((await list()).json()[0].change.requestId).not.toBe(
      accepted.change.requestId,
    );
  });

  test("document suggestions compare intervening public revisions and reject a superseded acceptance", async () => {
    const {
      list,
      decide,
      base,
      story,
      publish,
      preview,
      headers,
      edit,
      load,
      policy,
    } = await reviewFixture();
    const [item] = (await list()).json();
    const markdown = item.current.replace("Private update", item.text);
    const accept = { ...item.pin, decision: "accepted", markdown };
    await policy("disabled", "review-all");
    expect((await decide(accept)).statusCode).toBe(409);
    await policy("review-all");
    expect((await decide(accept)).statusCode).toBe(204);
    const [accepted] = (await list()).json();
    const post = (path: string, payload: object) =>
      app.inject({
        method: "POST",
        url: `${base}/changes/${path}`,
        headers,
        payload,
      });
    const input = {
      ...accepted.change,
      suggestionId: item.pin.id,
      publicationMode: "direct",
      contentHash: (await post("preview", accepted.change)).json().contentHash,
    };
    await database.db
      .update(indexedContextArtifacts)
      .set({ markdown: "Pay later." })
      .where(eq(indexedContextArtifacts.id, story.id));
    const selection = [story.id];
    const approval = (await preview({ selection })).json().fingerprint;
    await publish({ selection, approval, confirm: true });
    const [moved] = (await list()).json();
    expect(moved).toMatchObject({
      original: item.original,
      latest: "Pay later.",
      stale: true,
    });
    expect(moved.change).toBeNull();
    expect((await post("submit", input)).statusCode).toBe(409);
    expect((await decide({ ...accept, ...moved.pin })).statusCode).toBe(204);
    const [updated] = (await list()).json();
    expect(updated.stale).toBe(false);
    expect(updated.change.requestId).not.toEqual(input.requestId);
    expect((await edit({ action: "withdraw", version: 1 })).statusCode).toBe(
      200,
    );
    expect(
      (
        await post("submit", {
          ...input,
          ...updated.change,
          contentHash: (await post("preview", updated.change)).json()
            .contentHash,
        })
      ).statusCode,
    ).toBe(409);
    expect((await load()).json().lastSubmission.posted).toBe(false);
  });

  test("document suggestions preserve a nonmember's draft and submitted version without publishing", async () => {
    const { policy, edit, load, headers, url, revision } =
      await suggestionFixture();
    const draft = { action: "save", version: 0, text: "Send a receipt." };
    expect((await edit(draft)).statusCode).toBe(403);
    await policy("review-all");
    const original = (await app.inject(url)).body;
    expect((await load()).json()).toMatchObject({
      revision,
      title: "Checkout",
      proposal: null,
    });
    expect((await edit(draft)).statusCode).toBe(200);
    expect((await load()).json().proposal).toMatchObject({
      status: "draft",
      version: 1,
      text: draft.text,
    });
    expect((await load(headers)).json().proposal).toBeNull();
    expect((await edit(draft)).statusCode).toBe(409);
    const submit = {
      action: "submit",
      version: 1,
      mode: "review-all",
      text: draft.text,
    };
    expect((await edit(submit, headers)).statusCode).toBe(409);
    expect((await edit(submit)).json().proposal).toMatchObject({
      status: "submitted",
      version: 2,
      posted: false,
    });
    const revised = { ...draft, version: 2, text: "Email a receipt." };
    expect((await edit(revised)).json()).toMatchObject({
      proposal: { status: "draft", text: revised.text },
      lastSubmission: { text: draft.text, version: 2 },
    });
    expect(
      (await edit({ ...submit, version: 3, text: revised.text })).statusCode,
    ).toBe(200);
    await policy("disabled", "review-all");
    expect((await edit({ ...revised, version: 4 })).statusCode).toBe(403);
    expect(
      (await edit({ action: "withdraw", version: 4 })).json().proposal.status,
    ).toBe("withdrawn");
    expect((await load()).json().lastSubmission.text).toBe(revised.text);
    expect((await app.inject(url)).body).toBe(original);
  });

  test("document suggestions reject unsafe edits, private and withdrawn bases and stale submission consent", async () => {
    const {
      policy,
      edit,
      load,
      endpoint,
      visitor,
      headers,
      base,
      story,
      id,
      revision,
    } = await suggestionFixture();
    await policy("review-all");
    const save = { action: "save", version: 0, text: "Email the receipt." };
    expect((await app.inject({ url: endpoint })).statusCode).toBe(401);
    expect(
      (
        await app.inject({
          method: "POST",
          url: endpoint,
          headers: { origin },
          payload: save,
        })
      ).statusCode,
    ).toBe(401);
    for (const patch of [
      { path: "AGENTS.md" },
      { status: "approved" },
      { owner: "Sam" },
      { posted: true },
      { text: "<script>alert(1)</script>" },
      { text: "```sh\nrun\n```" },
      { text: "[link](javascript:alert(1))" },
      { text: "#!/bin/bash\nrun" },
      { text: "---\ntitle: Secret\n---" },
    ]) {
      expect((await edit({ ...save, ...patch })).statusCode).toBe(400);
    }
    expect(
      (
        await app.inject({
          method: "POST",
          url: `/api/account/suggestions/${story.id}`,
          headers: visitor,
          payload: save,
        })
      ).statusCode,
    ).toBe(404);
    await policy("immediate", "review-all");
    expect(
      (await edit({ ...save, action: "submit", mode: "review-all" }))
        .statusCode,
    ).toBe(409);
    expect((await load()).json().proposal).toBeNull();
    const writes = await Promise.all([edit(save), edit(save)]);
    expect(writes.map((r) => r.statusCode).sort()).toEqual([200, 409]);
    expect(
      (
        await app.inject({
          method: "DELETE",
          url: `${base}/public-stories/${id}/${revision}`,
          headers,
        })
      ).statusCode,
    ).toBe(204);
    expect((await load()).statusCode).toBe(404);
    expect((await edit({ ...save, version: 1 })).statusCode).toBe(404);
  });

  test("document suggestions show only posted submissions with contributor credit", async () => {
    const { policy, edit, url, revision } = await suggestionFixture();
    const page = async () => (await app.inject(url)).body;
    await policy("first-post");
    const submit = {
      action: "submit",
      version: 0,
      text: "Pending wording.",
      mode: "first-post",
    };
    expect((await edit(submit)).json().proposal.posted).toBe(false);
    expect(await page()).not.toContain(submit.text);
    await policy("immediate", "first-post");
    expect(await page()).not.toContain(submit.text);
    const post = {
      ...submit,
      mode: "immediate",
      version: 1,
      text: "Send a receipt after payment.",
    };
    expect((await edit(post)).json().proposal.posted).toBe(true);
    const posted = await page();
    expect(posted).toContain(`/suggest/${revision}`);
    expect(posted).toContain("Submitted by Sam");
    expect(posted).toContain(post.text);
    expect(posted).not.toContain("visitor@example.test");
    await edit({ action: "save", version: 2, text: "Private draft." });
    expect(await page()).not.toContain("Private draft.");
    expect(await page()).toContain(post.text);
    await edit({ action: "withdraw", version: 3 });
    expect(await page()).not.toContain(post.text);
    const resumed = await edit({
      action: "save",
      version: 4,
      text: "Revise again.",
    });
    expect(resumed.json().lastSubmission).toMatchObject({
      text: post.text,
      posted: false,
    });
  });

  test("public attribution keeps links and reply positions through suspension, reinstatement and deletion", async () => {
    const { policy, edit, load, headers, visitor, id, revision, base, url } =
      await suggestionFixture();
    const reader = { origin, cookie: await signIn("reader@example.test") };
    await database.db
      .update(users)
      .set({ isAdministrator: false })
      .where(eq(users.email, "reader@example.test"));
    const discussion = `/api/discussions/${id}`;
    const read = (session = reader) =>
      app.inject({ url: discussion, headers: session });
    const moderate = async (change: object) =>
      app.inject({
        method: "POST",
        url: `${discussion}/moderation`,
        headers,
        payload: {
          version: (await read(headers)).json().moderation.version,
          reason: "Community guidelines",
          change,
        },
      });
    const post = (text: string, replyTo?: string) =>
      app.inject({
        method: "POST",
        url: discussion,
        headers: visitor,
        payload: { text, replyTo },
      });
    await policy("immediate");
    const proposal = {
      action: "submit",
      version: 0,
      text: "Send receipts by email.",
      mode: "immediate",
    };
    const withdrawn = "Old payment instructions.";
    expect(
      (await edit({ ...proposal, text: withdrawn })).json().proposal.posted,
    ).toBe(true);
    expect(
      (await edit({ action: "withdraw", version: 1 })).json().proposal.posted,
    ).toBe(false);
    expect(
      (await edit({ ...proposal, version: 2 })).json().proposal.posted,
    ).toBe(true);
    expect(
      (
        await edit({ action: "save", version: 3, text: "Private draft." })
      ).json().proposal.status,
    ).toBe("draft");
    await moderate({ action: "policy", policy: "immediate" });
    await post("Can I pay by card?");
    await post("Hidden question.");
    const [root, hidden] = (await read(headers)).json().moderation.queue;
    await moderate({ action: "hide", commentId: hidden.id });
    expect((await post("Do you accept debit cards?", root.id)).statusCode).toBe(
      201,
    );
    expect((await post("Forbidden reply", hidden.id)).statusCode).toBe(404);
    const comments = (await read()).json().comments;
    expect(comments).toMatchObject([
      { id: root.id, author: "Sam", text: "Can I pay by card?" },
      { replyTo: root.id, author: "Sam", text: "Do you accept debit cards?" },
    ]);
    const page = `${url}?revision=${revision}`;
    const original = (await app.inject(page)).body;
    expect(original).toContain(`id="comment-${root.id}"`);
    expect(original).toContain(`id="comment-${comments[1].id}"`);
    expect(original).toContain(`href="#comment-${root.id}"`);
    expect(original).toMatch(
      /id="proposal-([\da-f-]+)"[^<]*<a href="[^"]+#proposal-\1"/,
    );
    expect(original).toContain(`href="${url}#comment-${root.id}"`);
    expect(original).toContain(`href="${url}#comment-${comments[1].id}"`);
    expect(original).toContain(`href="${page}#proposal-`);
    expect(original).toContain("Submitted by Sam");
    expect(original).toContain(proposal.text);
    const verify = async (author: string) => {
      const html = (await app.inject(page)).body;
      const response = await read();
      expect(html).toBe(original.replaceAll("Sam", author));
      expect(response.json().comments).toEqual(
        comments.map((comment: object) => ({ ...comment, author })),
      );
      const personal = await load(reader);
      for (const body of [html, response.body, personal.body]) {
        expect(body).not.toContain(withdrawn);
        expect(body).not.toMatch(
          /Hidden question|Private draft|visitor@example.test/,
        );
        expect(body).not.toContain(root.authorId);
      }
      expect(personal.json().proposal).toBeNull();
    };
    await verify("Sam");
    for (const suspended of [true, false]) {
      const change = await app.inject({
        method: "PATCH",
        url: `/api/admin/users/${root.authorId}`,
        headers,
        payload: { suspension: { suspended, reason: "Account review" } },
      });
      expect(change.statusCode).toBe(200);
      await verify("Sam");
    }
    const email = "visitor@example.test";
    const login = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      headers: { origin },
      payload: { email, password },
    });
    expect(
      (await deleteAccount(`werkli_session=${login.cookies[0]!.value}`, email))
        .statusCode,
    ).toBe(204);
    await verify("Ghost");
    expect((await load()).statusCode).toBe(401);
    expect(
      (await moderate({ action: "hide", commentId: root.id })).statusCode,
    ).toBe(204);
    for (const body of [(await app.inject(page)).body, (await read()).body]) {
      expect(body).not.toContain(root.id);
      expect(body).not.toContain(root.text);
      expect(body).toContain(comments[1].text);
    }
    expect(
      (
        await app.inject({
          method: "DELETE",
          url: `${base}/public-stories/${id}/${revision}`,
          headers,
        })
      ).statusCode,
    ).toBe(204);
    for (const response of [
      await app.inject(page),
      await read(),
      await load(reader),
    ]) {
      expect(response.statusCode).toBe(404);
      expect(response.body).not.toMatch(
        /receipts|card|Hidden question|Private draft/,
      );
    }
  });

  test("public discussion and document suggestions share withdrawal but not posting rules", async () => {
    const { policy, edit, load, headers, visitor, id, revision, base, url } =
      await suggestionFixture();
    const discussion = `/api/discussions/${id}`;
    const post = () =>
      app.inject({
        method: "POST",
        url: discussion,
        headers: visitor,
        payload: { text: "Can I pay by card?" },
      });
    await policy("immediate");
    const suggestion = {
      action: "submit",
      version: 0,
      text: "List payment methods.",
      mode: "immediate",
    };
    expect((await edit(suggestion)).json().proposal.posted).toBe(true);
    expect((await post()).statusCode).toBe(403);
    const { moderation } = (
      await app.inject({ url: discussion, headers })
    ).json();
    expect(
      (
        await app.inject({
          method: "POST",
          url: `${discussion}/moderation`,
          headers,
          payload: {
            version: moderation.version,
            reason: "Open questions",
            change: { action: "policy", policy: "immediate" },
          },
        })
      ).statusCode,
    ).toBe(204);
    await policy("review-all", "immediate");
    expect((await post()).json().approved).toBe(true);
    const page = await app.inject(url);
    expect(page.body).toContain(`/suggest/${revision}`);
    expect(page.body).toContain(`/discussion/${id}`);
    expect(page.body).toContain(suggestion.text);
    expect(page.body).toContain("Can I pay by card?");
    expect(
      (
        await app.inject({
          method: "DELETE",
          url: `${base}/public-stories/${id}/${revision}`,
          headers,
        })
      ).statusCode,
    ).toBe(204);
    expect((await app.inject(url)).statusCode).toBe(404);
    expect((await load()).statusCode).toBe(404);
    expect(
      (await app.inject({ url: discussion, headers: visitor })).statusCode,
    ).toBe(404);
    expect((await post()).statusCode).toBe(404);
    expect(
      (await edit({ ...suggestion, version: 1, mode: "review-all" }))
        .statusCode,
    ).toBe(404);
  });

  async function discussionFixture() {
    const { preview, publish, story, headers, base, workspaceId } =
      await publicationFixture();
    const selection = [story.id];
    const approval = (await preview({ selection })).json().fingerprint;
    const { id, url, revision } = (
      await publish({ selection, approval, confirm: true })
    ).json();
    const visitor = { origin, cookie: await signIn("visitor@example.test") };
    await database.db
      .update(users)
      .set({ name: "Jo", isAdministrator: false })
      .where(eq(users.email, "visitor@example.test"));
    const discussion = `/api/discussions/${id}`;
    const read = (session = headers) =>
      app.inject({ url: discussion, headers: session });
    const post = (text: string, session = visitor) =>
      app.inject({
        method: "POST",
        url: discussion,
        headers: session,
        payload: { text },
      });
    const moderate = async (
      change: object,
      session = headers,
      reason = "Community guidelines",
    ) =>
      app.inject({
        method: "POST",
        url: `${discussion}/moderation`,
        headers: session,
        payload: {
          version: (await read()).json().moderation.version,
          reason,
          change,
        },
      });
    return {
      read,
      post,
      moderate,
      visitor,
      headers,
      url,
      discussion,
      workspaceId,
      republish: async () => {
        const approval = (await preview({ selection })).json().fingerprint;
        return publish({ selection, approval, confirm: true });
      },
      withdraw: () =>
        app.inject({
          method: "DELETE",
          url: `${base}/public-stories/${id}/${revision}`,
          headers,
        }),
    };
  }

  test("public discussion starts disabled and only workspace administrators can enable immediate comments", async () => {
    const { post, read, moderate, visitor, url, discussion } =
      await discussionFixture();
    expect((await post("Disabled")).statusCode).toBe(403);
    expect(
      (
        await app.inject({
          method: "POST",
          url: discussion,
          payload: { text: "Anonymous" },
        })
      ).statusCode,
    ).toBe(401);
    const change = { action: "policy", policy: "immediate" };
    expect((await moderate(change, visitor)).statusCode).toBe(403);
    expect((await moderate(change, undefined, " ")).statusCode).toBe(400);
    expect((await moderate(change)).statusCode).toBe(204);
    expect((await post("Hello <script>")).statusCode).toBe(201);
    const page = await app.inject(url);
    expect(page.body).toContain("Hello &lt;script&gt;");
    expect(page.body).toContain("Jo");
    expect(page.body).not.toContain("Disabled");
    expect(page.body).not.toContain("visitor@example.test");
    expect((await read(visitor)).json().moderation).toBeNull();
    expect((await read()).json().moderation.history[0]).toMatchObject({
      reason: "Community guidelines",
      actor: "Ada",
      createdAt: expect.any(String),
      change,
    });
  });

  test("public discussion first-post review requires approval, review-all never inherits it", async () => {
    const { post, read, moderate, visitor, url } = await discussionFixture();
    await moderate({ action: "policy", policy: "first-post" });
    expect((await post("First draft")).json()).toEqual({ approved: false });
    expect((await post("Another pending")).json()).toEqual({ approved: false });
    expect((await app.inject(url)).body).not.toContain("First draft");
    expect((await read(visitor)).body).not.toContain("First draft");
    const first = (await read()).json().moderation.queue[0];
    expect(first).toMatchObject({
      author: "Jo",
      status: "pending",
      text: "First draft",
    });
    const approve = { action: "approve", commentId: first.id };
    expect((await moderate(approve, visitor)).statusCode).toBe(403);
    expect((await moderate(approve)).statusCode).toBe(204);
    expect((await post("Another approved")).json()).toEqual({ approved: true });
    expect(
      (await moderate({ action: "policy", policy: "review-all" })).statusCode,
    ).toBe(204);
    expect((await post("Still pending")).json()).toEqual({ approved: false });
    await moderate({ action: "policy", policy: "immediate" });
    const page = await app.inject(url);
    expect(page.body).toContain("First draft");
    expect(page.body).toContain("Another approved");
    expect(page.body).not.toContain("pending");
  });

  test("public discussion locks and blocks compose without restoring hidden comments", async () => {
    const {
      post,
      read,
      moderate,
      visitor,
      url,
      withdraw,
      republish,
      discussion,
      headers,
    } = await discussionFixture();
    await moderate({ action: "policy", policy: "immediate" });
    await post("Original comment");
    const { id: commentId, authorId } = (await read()).json().moderation
      .queue[0];
    for (const change of [
      { action: "hide", commentId },
      { action: "block", authorId },
      { action: "lock" },
    ]) {
      expect((await moderate(change, visitor)).statusCode).toBe(403);
      expect((await moderate(change)).statusCode).toBe(204);
    }
    expect((await app.inject(url)).body).not.toContain("Original comment");
    expect((await read(visitor)).body).not.toContain("Original comment");
    expect((await post("Locked", headers)).statusCode).toBe(403);
    await moderate({ action: "unlock" });
    expect((await post("Blocked")).statusCode).toBe(403);
    expect((await post("Other participant", headers)).statusCode).toBe(201);
    await moderate({ action: "lock" });
    await moderate({ action: "unblock", authorId });
    expect((await post("Still locked")).statusCode).toBe(403);
    await moderate({ action: "policy", policy: "disabled" });
    await moderate({ action: "unlock" });
    expect((await post("Still disabled")).statusCode).toBe(403);
    await moderate({ action: "policy", policy: "immediate" });
    expect((await post("Allowed")).statusCode).toBe(201);
    expect((await app.inject(url)).body).not.toContain("Original comment");
    expect((await moderate({ action: "approve", commentId })).statusCode).toBe(
      204,
    );
    expect((await app.inject(url)).body).toContain("Original comment");
    const stale = (await read()).json().moderation.version;
    await moderate({ action: "hide", commentId });
    expect(
      (
        await app.inject({
          method: "POST",
          url: `${discussion}/moderation`,
          headers,
          payload: {
            version: stale,
            change: { action: "approve", commentId },
            reason: "Late",
          },
        })
      ).statusCode,
    ).toBe(409);
    expect((await withdraw()).statusCode).toBe(204);
    expect((await read()).statusCode).toBe(404);
    expect((await post("Withdrawn")).statusCode).toBe(404);
    expect((await app.inject(url)).statusCode).toBe(404);
    expect((await republish()).json().url).toBe(url);
    expect((await app.inject(url)).body).not.toContain("Other participant");
    expect((await read()).json().moderation.queue).toEqual([]);
    expect((await moderate({ action: "approve", commentId })).statusCode).toBe(
      409,
    );
  });

  test("public discussion rechecks workspace authority when a decision waits for a role change", async () => {
    const { discussion, read, headers, workspaceId } =
      await discussionFixture();
    const { version } = (await read()).json().moderation;
    const revoking = await database.pool.connect();
    let request: Promise<{ statusCode: number }> | undefined;
    try {
      await revoking.query("begin");
      await revoking.query("select id from workspaces where id=$1 for update", [
        workspaceId,
      ]);
      await revoking.query(
        "update workspace_memberships set roles='{viewer}' where workspace_id=$1",
        [workspaceId],
      );
      request = app.inject({
        method: "POST",
        url: `${discussion}/moderation`,
        headers,
        payload: {
          version,
          reason: "No longer authorized",
          change: { action: "policy", policy: "immediate" },
        },
      });
      await vi.waitFor(async () => {
        const waiting = await database.pool.query(
          "select 1 from pg_stat_activity where datname=current_database() and wait_event_type='Lock' and query like '%workspaces%'",
        );
        expect(waiting.rowCount).toBeGreaterThan(0);
      });
      await revoking.query("commit");
      expect((await request).statusCode).toBe(403);
      expect((await read()).json()).toMatchObject({
        moderation: null,
        policy: "disabled",
      });
    } finally {
      await revoking.query("rollback");
      revoking.release();
      await request;
    }
  });

  test("public discussion persists across restart and throttles only the frequent poster", async () => {
    const { moderate, visitor, discussion, headers, url } =
      await discussionFixture();
    await moderate({ action: "policy", policy: "immediate" });
    const restarted = await createApp({
      databaseUrl: databaseUrl!,
      webOrigin: origin,
      cookieSecure: false,
      repositoryEncryptionKey: Buffer.alloc(32, 7).toString("base64"),
      logger: false,
    });
    const send = (text: string, session = visitor) =>
      restarted.inject({
        method: "POST",
        headers: session,
        url: discussion,
        payload: { text },
      });
    try {
      for (let i = 0; i < 20; i++)
        expect((await send(`Comment ${i}`)).statusCode).toBe(201);
      expect((await send("Too many")).statusCode).toBe(429);
      expect((await send("Moderator", headers)).statusCode).toBe(201);
    } finally {
      await restarted.close();
    }
    expect(
      (await deleteAccount(visitor.cookie, "visitor@example.test")).statusCode,
    ).toBe(204);
    const page = await app.inject(url);
    expect(page.body).toContain("Ghost");
    expect(page.body).toContain("Comment 19");
    expect(page.body).not.toContain("Too many");
    expect(page.body).not.toContain(">Jo<");
  });

  test("private abuse reports throttle only the reporter for one minute", async () => {
    const { preview, publish, story, headers } = await publicationFixture();
    const selection = [story.id];
    const approval = (await preview({ selection })).json().fingerprint;
    const { revision, url } = (
      await publish({ selection, approval, confirm: true })
    ).json();
    const visitor = await signIn("visitor@example.test");
    const limited = await createApp({
      databaseUrl: databaseUrl!,
      webOrigin: origin,
      cookieSecure: false,
      repositoryEncryptionKey: Buffer.alloc(32, 7).toString("base64"),
      logger: false,
    });
    const submit = (cookie: string) =>
      limited.inject({
        method: "POST",
        url: "/api/reports",
        headers: { origin, cookie },
        payload: {
          target: "account",
          revision,
          contributor: 0,
          reason: "Private concern",
        },
      });
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      for (let i = 0; i < 10; i++)
        expect((await submit(visitor)).statusCode).toBe(204);
      expect((await submit(visitor)).statusCode).toBe(429);
      expect((await submit(headers.cookie)).statusCode).toBe(204);
      expect((await limited.inject(url)).body).toContain("Ada");
      vi.setSystemTime(Date.now() + 61000);
      expect((await submit(visitor)).statusCode).toBe(204);
    } finally {
      vi.useRealTimers();
      await limited.close();
    }
  });

  test("private abuse reports identify public targets only for system administrators", async () => {
    const { preview, publish, story, headers, workspaceId, base } =
      await publicationFixture();
    const selection = [story.id];
    const approval = (await preview({ selection })).json().fingerprint;
    const { revision, url, id } = (
      await publish({ selection, approval, confirm: true })
    ).json();
    const page = await app.inject(url);
    for (const target of ["workspace", "contribution", "0"])
      expect(page.body).toContain(`/report/${revision}/${target}`);
    const cookie = await signIn("visitor@example.test");
    const [visitor] = await database.db
      .update(users)
      .set({ isAdministrator: false })
      .where(eq(users.email, "visitor@example.test"))
      .returning();
    const queue = "/api/admin/reports";
    const outsider = await signIn("outsider@example.test");
    const [other] = await database.db
      .update(users)
      .set({ isAdministrator: false })
      .where(eq(users.email, "outsider@example.test"))
      .returning();
    const report = (
      target: string,
      reason = "Private concern",
      contributor?: number,
    ) =>
      app.inject({
        method: "POST",
        url: "/api/reports",
        headers: { origin, cookie },
        payload: { revision, target, reason, contributor },
      });
    expect((await report("workspace")).statusCode).toBe(204);
    expect((await report("account", "Private concern", 0)).statusCode).toBe(
      204,
    );
    expect((await report("contribution")).statusCode).toBe(204);
    expect((await report("contribution", "  ")).statusCode).toBe(400);
    expect((await report("account", "Private concern", 20)).statusCode).toBe(
      404,
    );
    expect((await app.inject(queue)).statusCode).toBe(401);
    const readQueue = () =>
      app.inject({ url: queue, headers: { cookie: outsider } });
    expect((await readQueue()).statusCode).toBe(403);
    await database.db.insert(workspaceMemberships).values({
      workspaceId,
      userId: other!.id,
      roles: ["admin"],
    });
    expect((await readQueue()).statusCode).toBe(403);
    expect(
      (await app.inject({ url: queue, headers: { cookie } })).statusCode,
    ).toBe(403);
    const response = await app.inject({ url: queue, headers });
    expect(response.headers["cache-control"]).toContain("no-store");
    const admin = (await app.inject({ url: "/api/session", headers })).json()
      .user;
    expect(response.json()).toEqual(
      expect.arrayContaining(
        [
          ["workspace", workspaceId],
          ["account", admin.id],
          ["contribution", revision],
        ].map(([target, targetId]) =>
          expect.objectContaining({
            target,
            targetId,
            reporterId: visitor!.id,
            reason: "Private concern",
            createdAt: expect.any(String),
            decision: null,
            publicUrl: `${url}?revision=${revision}`,
          }),
        ),
      ),
    );
    const publicPage = await app.inject(url);
    expect(publicPage.body).not.toContain("Private concern");
    expect(publicPage.body).not.toContain(visitor!.id);
    const reportId = response.json()[0].id;
    const decide = (session: string, reason: string) =>
      app.inject({
        method: "POST",
        url: `${queue}/${reportId}/decision`,
        headers: { cookie: session, origin },
        payload: { outcome: "dismissed", reason },
      });
    expect((await decide(outsider, "Unrelated")).statusCode).toBe(403);
    expect((await decide(cookie, "Reporter")).statusCode).toBe(403);
    expect((await decide(headers.cookie, " ")).statusCode).toBe(400);
    const decisions = await Promise.all(
      ["Reviewed", "Duplicate"].map((reason) => decide(headers.cookie, reason)),
    );
    expect(decisions.map((d) => d.statusCode).sort()).toEqual([204, 409]);
    expect(
      (
        await app.inject({
          method: "DELETE",
          url: `${base}/public-stories/${id}/${revision}`,
          headers,
        })
      ).statusCode,
    ).toBe(204);
    expect((await report("workspace")).statusCode).toBe(404);
    const closed = (await app.inject({ url: queue, headers }))
      .json<{ id: string }[]>()
      .find((row) => row.id === reportId);
    expect(closed).toMatchObject({
      id: reportId,
      publicUrl: null,
      reason: "Private concern",
      decision: {
        actorId: admin.id,
        reason: decisions[0]!.statusCode === 204 ? "Reviewed" : "Duplicate",
        outcome: "dismissed",
        decidedAt: expect.any(String),
      },
    });
  });

  async function deliveryFixture(
    status: "approved" | "archived" | "proposed" = "approved",
    neighbors: Record<string, string> = {},
  ) {
    const headers = { origin, cookie: await signIn() };
    const workspaceId = (
      await app.inject({
        method: "POST",
        url: "/api/workspaces",
        headers,
        payload: {
          name: "Checkout",
          slug: "checkout",
          capabilities: ["core", "product"],
        },
      })
    ).json().id;
    const base = `/api/workspaces/${workspaceId}`;
    const path = "context/product/stories/checkout.md";
    const [admin] = await database.db
      .select()
      .from(users)
      .where(eq(users.email, "admin@example.com"));
    await database.db.insert(federationHandles).values({
      handle: "ada",
      userId: admin!.id,
      personalActorId: crypto.randomUUID(),
      origin: "https://team.example",
      enabled: false,
      signingKeyEncrypted: "",
    });
    const read = async () => {
      const response = await app.inject({
        url: `${base}/artifact?path=${path}`,
        headers,
      });
      expect(response.statusCode, response.body).toBe(200);
      return response.json();
    };
    const delivery = {
      status: "in-review",
      assignees: ["@ada@team.example", "@ada@remote.example"],
    };
    const url = "https://git.example/context.git";
    const [context] = await database.db
      .insert(repositoryConnections)
      .values({
        workspaceId,
        kind: "context",
        status: "current",
        url,
        ref: "main",
      })
      .returning();
    const connectionId = context!.id;
    const snapshots = new Map<string, typeof repositoryFiles>();
    const generations = new Map<string, number>();
    async function stage(
      revision: string,
      frontmatter: string,
      accepted = false,
      criterion = "Paid",
      standing = status,
      owner = "Product",
      renamed?: string,
    ) {
      head = revision;
      if (!accepted) {
        const [updated] = await database.db
          .update(repositoryConnections)
          .set({
            currentRevision: revision,
            generation: sql`${repositoryConnections.generation} + 1`,
          })
          .where(eq(repositoryConnections.id, connectionId))
          .returning({ generation: repositoryConnections.generation });
        generations.set(revision, updated!.generation);
        await database.db.insert(repositoryRevisions).values({
          connectionId,
          revision,
          operationId: crypto.randomUUID(),
          url,
          ref: "main",
          sourceTimestamp: new Date(),
        });
        repositoryFiles = [
          {
            path,
            content: `---
id: internal-0
type: story
title: Checkout
status: ${standing}
owners: [ ${owner} ]
capabilities: [ product ]
${frontmatter}
---
## Description
Checkout

## Acceptance criteria
- ${criterion}

## Delivery
Merged in 2024. Tracker: completed.
`,
          },
        ];
      }
      const checkout = repositoryFiles[0]!;
      if (renamed) {
        checkout.path = renamed;
        repositoryFiles.push({
          path,
          content: checkout.content.replace("internal-0", "replacement"),
        });
      }
      snapshots.set(
        revision,
        structuredClone([
          ...repositoryFiles,
          ...Object.entries(neighbors).map(([id, column]) => ({
            path: `context/product/stories/${id}.md`,
            content: checkout.content
              .replace("internal-0", id)
              .replace(
                /^delivery:.*(?:\n +.*)*/m,
                `delivery: {status: ${column}}`,
              ),
          })),
        ]),
      );
    }
    async function index(
      revision: string,
      frontmatter: string,
      accepted = false,
      criterion = "Paid",
      standing = status,
      owner = "Product",
      renamed?: string,
    ) {
      await stage(
        revision,
        frontmatter,
        accepted,
        criterion,
        standing,
        owner,
        renamed,
      );
      await processRevision(revision, accepted);
    }
    async function processRevision(
      revision: string,
      accepted = false,
      missing?: string,
    ) {
      const [queued] = await database.db
        .select()
        .from(jobOutbox)
        .where(
          and(
            eq(jobOutbox.queue, "context-reindex"),
            sql`${jobOutbox.payload}->>'revision' = ${revision}`,
          ),
        );
      if (accepted)
        expect(queued?.payload).toMatchObject({
          requestedByUserId: expect.any(String),
        });
      execFileSync(
        process.execPath,
        [
          "--import",
          "tsx",
          "--input-type=module",
          "-e",
          `
      import {createDatabase} from "@werkli/database";
      import {processContextIndex} from "./src/service.ts";
      const {db,pool}=createDatabase(process.env.TEST_DATABASE_URL);
      const {job,snapshots}=JSON.parse(process.argv[1]);
      const read=async({revision})=>({revision,files:snapshots[revision]});
      await processContextIndex(db,job,"external-edit",read,"unused");
      await pool.end();
    `,
          JSON.stringify({
            job: queued?.payload ?? {
              workspaceId,
              connectionId,
              generation: generations.get(revision),
              revision,
              operationId: crypto.randomUUID(),
            },
            snapshots: Object.fromEntries(
              [...snapshots].filter(([sha]) => sha !== missing),
            ),
          }),
        ],
        { cwd: new URL("../../worker/", import.meta.url), timeout: 15000 },
      );
    }
    return {
      read,
      index,
      stage,
      processRevision,
      headers,
      workspaceId,
      path,
      base,
      delivery,
      adminId: admin!.id,
    };
  }

  async function linkedReviewFixture(
    provider: "github" | "forgejo" | "gitlab",
    draftOnly = false,
    startWork = false,
    external = false,
  ) {
    const { index, read, workspaceId, adminId, path, base, headers } =
      await deliveryFixture();
    await index(pinnedRevision, "delivery: {status: not-started}");
    await database.db
      .update(workspaces)
      .set({ capabilities: ["core", "product", "delivery"] })
      .where(eq(workspaces.id, workspaceId));
    const encrypted = encryptRepositoryCredential(
      { token: "secret" },
      Buffer.alloc(32, 7).toString("base64"),
    );
    const baseUrl = `https://${provider}.com`;
    const [forge] = await database.db
      .insert(gitForgeConnections)
      .values({
        workspaceId,
        provider,
        baseUrl,
        accountId: 7,
        accountUsername: "team",
        apiTokenEncrypted: encrypted,
        webhookSecretEncrypted: encrypted,
        status: "current",
      })
      .returning();
    const [repo] = await database.db
      .insert(repositoryConnections)
      .values({
        workspaceId,
        gitForgeConnectionId: forge!.id,
        externalRepositoryId: 7,
        kind:
          external && provider === "gitlab"
            ? "application"
            : "primary_application",
        fullName: "team/app",
        defaultBranch: "main",
        url: `${baseUrl}/team/app.git`,
        status: "current",
        currentRevision: pinnedRevision,
      })
      .returning();
    const url = `${baseUrl}/team/app/${provider === "gitlab" ? "-/merge_requests" : provider === "github" ? "pull" : "pulls"}/3`;
    if (!external)
      await database.db.insert(auditEvents).values({
        workspaceId,
        actorId: adminId,
        targetType: "repository_connection",
        targetId: repo!.id,
        action: "story.implementation_pr_opened",
        requestId: "link",
        outcome: "succeeded",
        metadata: {
          storyPath: path,
          storyRevision: pinnedRevision,
          storyArtifactId: "internal-0",
          pullRequestNumber: 3,
          pullRequestUrl: url,
          sourceGeneration: 1,
        },
      });
    let writes = 0;
    publishStory = async (input) => {
      repositoryFiles = input.files;
      head = String(++writes).repeat(40);
      return {
        revision: head,
        branch: input.branch,
        filesWritten: input.files.length,
      };
    };
    if (startWork) {
      const start = await app.inject({
        method: "POST",
        headers,
        url: `${base}/stories/delivery`,
        payload: { path, baseRevision: pinnedRevision, action: "in-progress" },
      });
      expect(start.statusCode, start.body).toBe(200);
      await index(head, "", true);
    }
    const created = new Date(
      Date.now() - (startWork ? 0 : 60000),
    ).toISOString();
    const pr = {
      id: 33,
      number: 3,
      iid: 3,
      title: "Checkout",
      body: "",
      state: provider === "gitlab" ? "opened" : "open",
      url,
      html_url: url,
      web_url: url,
      created_at: created,
      updated_at: created,
      draft: true,
      merged: false,
      merge_commit_sha: null as string | null,
      merged_at: null as string | null,
      sha: pinnedRevision,
      head: { ref: "topic", sha: pinnedRevision, repo: { id: 7 } },
      base: { ref: "main", sha: pinnedRevision },
      source_branch: "topic",
      target_branch: "main",
      last_commit: { id: pinnedRevision },
    };
    const mock = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async (input) =>
        Response.json(
          /\/(pulls|merge_requests)\/3$/.test(String(input)) ? pr : [pr],
        ),
      );
    onTestFinished(() => {
      mock.mockRestore();
    });
    async function send(
      action: string,
      seconds: number,
      request = pr,
      deliveryId = crypto.randomUUID(),
      expected = 202,
    ) {
      request.state =
        action === "closed"
          ? request.merged && provider === "gitlab"
            ? "merged"
            : "closed"
          : provider === "gitlab"
            ? "opened"
            : "open";
      request.updated_at = new Date(
        Date.parse(created) + 1000 * seconds,
      ).toISOString();
      const payload = JSON.stringify(
        provider === "gitlab"
          ? {
              project: { id: 7 },
              object_attributes: {
                ...request,
                action:
                  action === "opened"
                    ? "open"
                    : action === "closed"
                      ? request.merged
                        ? "merge"
                        : "close"
                      : action === "reopened"
                        ? "reopen"
                        : "update",
              },
            }
          : {
              repository: { id: 7 },
              number: request.number,
              pull_request: request,
              action,
            },
      );
      const signature = createHmac("sha256", "secret")
        .update(payload)
        .digest("hex");
      const response = await app.inject({
        method: "POST",
        url: `/api/webhooks/git-forge/${forge!.webhookId}`,
        payload,
        headers: {
          "content-type": "application/json",
          ...(provider === "gitlab"
            ? {
                "x-gitlab-event": "Merge Request Hook",
                "x-gitlab-token": "secret",
                "x-gitlab-event-uuid": deliveryId,
              }
            : {
                [`x-${provider}-event`]: "pull_request",
                [`x-${provider}-delivery`]: deliveryId,
                ...(provider === "github"
                  ? { "x-hub-signature-256": `sha256=${signature}` }
                  : { "x-forgejo-signature": signature }),
              }),
        },
      });
      expect(response.statusCode, response.body).toBe(expected);
    }
    async function accepted(status: string) {
      expect(repositoryFiles[0]!.content).toContain(`status: ${status}`);
      await index(head, "", true);
      const detail = await read();
      expect(detail.delivery.status).toBe(status);
      expect(detail.deliveryHistory).toHaveLength(writes);
      expect(detail.deliveryHistory[0]).toMatchObject({
        to: status,
        cause: status === "done" ? "done" : "linked-review",
      });
    }
    if (!external) await send("opened", 0);
    if (!startWork && !external) await accepted("in-progress");
    pr.draft = false;
    const ready =
      provider === "github"
        ? "ready_for_review"
        : provider === "forgejo"
          ? "edited"
          : "update";
    if (!draftOnly && !external) {
      await send(ready, 1);
      if (startWork) await index(head, "", true);
      else await accepted("in-review");
    }
    return {
      read,
      index,
      path,
      headers,
      base,
      send,
      accepted,
      mock,
      pr,
      ready,
      created,
      repo: repo!,
      adminId,
      workspaceId,
      writes: () => writes,
    };
  }

  test("Story view belongs to one member in one workspace", async () => {
    const cookie = await signIn();
    const viewer = await signIn("viewer@example.com");
    const [member] = await database.db
      .select()
      .from(users)
      .where(eq(users.email, "viewer@example.com"));
    const create = async (slug: string) => {
      const created = await app.inject({
        method: "POST",
        url: "/api/workspaces",
        headers: { cookie, origin },
        payload: { name: slug, slug, capabilities: ["core", "product"] },
      });
      return created.json<{ id: string }>().id;
    };
    const first = await create("atlas");
    const second = await create("ledger");
    const view = (workspaceId: string, session: string, value?: string) =>
      app.inject({
        method: value ? "PUT" : "GET",
        url: `/api/workspaces/${workspaceId}/stories/view`,
        headers: { cookie: session, origin },
        ...(value && { payload: { view: value } }),
      });
    expect((await view(first, cookie)).json()).toEqual({ view: "list" });
    expect((await view(first, viewer, "board")).statusCode).toBe(404);
    await database.db
      .insert(workspaceMemberships)
      .values({ workspaceId: first, userId: member!.id, roles: ["viewer"] });
    expect((await view(first, viewer, "board")).statusCode).toBe(200);
    expect((await view(first, cookie)).json()).toEqual({ view: "list" });
    await view(first, cookie, "board");
    expect((await view(first, cookie)).json()).toEqual({ view: "board" });
    expect((await view(second, cookie)).json()).toEqual({ view: "list" });
    await view(first, cookie, "list");
    expect((await view(first, cookie)).json()).toEqual({ view: "list" });
    expect((await view(first, viewer)).json()).toEqual({ view: "board" });
  });

  test("one forge listing supplies delivery for 320 Stories before a manual update", async () => {
    const { workspaceId, headers, base, path, mock, read } =
      await linkedReviewFixture("github");
    const [run] = await database.db
      .select()
      .from(contextIndexRuns)
      .where(
        and(
          eq(contextIndexRuns.workspaceId, workspaceId),
          eq(contextIndexRuns.current, true),
        ),
      );
    await database.db.insert(indexedContextArtifacts).values(
      Array.from({ length: 319 }, (_, i) => ({
        runId: run!.id,
        path: `context/product/stories/other-${i}.md`,
        stableId: `other-${i}`,
        title: `Other ${i}`,
        type: "story" as const,
        status: "approved" as const,
        capabilities: ["product" as const],
        authoritative: true,
        markdown: "",
        searchDocument: "",
      })),
    );
    mock.mockClear();
    const list = await app.inject({
      headers,
      url: `${base}/artifacts?type=story&capability=product&storyWork=true`,
    });
    expect(list.statusCode, list.body).toBe(200);
    expect(list.json().artifacts).toHaveLength(320);
    expect(list.json().artifacts[0]).toMatchObject({
      path,
      delivery: { status: "in-review" },
      openPr: { number: 3 },
    });
    expect(list.json().artifacts[319].delivery).toEqual({
      status: "not-started",
      assignees: [],
    });
    expect(mock).toHaveBeenCalledTimes(1);
    mock.mockRejectedValueOnce(new Error("Forge unavailable"));
    const partial = await app.inject({
      headers,
      url: `${base}/artifacts?type=story&capability=product&storyWork=true`,
    });
    expect(partial.json().artifacts[319].delivery.uncertain).toBe(true);
    expect(partial.json().artifacts[0].delivery.status).toBe("in-review");
    expect(mock).toHaveBeenCalledTimes(2);
    const checkout = and(
      eq(indexedContextArtifacts.runId, run!.id),
      eq(indexedContextArtifacts.path, path),
    );
    const [existing] = await database.db
      .select()
      .from(indexedContextArtifacts)
      .where(checkout);
    await database.db
      .update(indexedContextArtifacts)
      .set({
        properties: sql`${indexedContextArtifacts.properties} - 'delivery'`,
      })
      .where(checkout);
    mock.mockResolvedValueOnce(Response.json([]));
    const missing = await app.inject({
      headers,
      url: `${base}/artifacts?type=story&capability=product&storyWork=true`,
    });
    expect(missing.json().artifacts[0].delivery.uncertain).toBe(true);
    expect(missing.json().artifacts[319].delivery.uncertain).toBeUndefined();
    expect(mock).toHaveBeenCalledTimes(3);
    await database.db
      .update(indexedContextArtifacts)
      .set({ properties: existing!.properties })
      .where(checkout);
    const detail = await read();
    const result = await app.inject({
      method: "POST",
      headers,
      url: `${base}/stories/delivery`,
      payload: {
        path,
        baseRevision: detail.indexedRevision,
        action: "in-progress",
      },
    });
    expect(result.statusCode, result.body).toBe(200);
  }, 60000);

  async function externalFixture(number = 3) {
    const fixture = await linkedReviewFixture(
      "github",
      false,
      false,
      number === 3,
    );
    const { base, path, headers, repo } = fixture;
    const url = `${base}/stories/internal-0/implementation-requests`;
    const update = (unlink?: string, currentPath = path) =>
      app.inject({
        method: "POST",
        headers,
        url,
        payload: {
          path: currentPath,
          baseRevision: head,
          connectionId: repo.id,
          sourceGeneration: 1,
          number,
          unlink,
        },
      });
    const retry = () =>
      app.inject({
        method: "POST",
        headers,
        url: `${base}/stories/retry-review`,
        payload: { path },
      });
    return { ...fixture, url, update, retry };
  }

  test("GitHub fork requests cannot create an implementation link", async () => {
    const { pr, update, url, headers, writes } = await externalFixture();
    pr.head.repo.id = 99;
    const result = await update();
    expect(result.statusCode, result.body).toBe(409);
    expect(result.json().error.message).toMatch(/fork/i);
    expect((await app.inject({ headers, url })).json()[0].links).toEqual([]);
    expect(writes()).toBe(0);
  }, 60000);

  test.each(["start", "retry", "later decision", "done"])(
    "an old ready request uses the original link time after %s",
    async (mode) => {
      const {
        update,
        retry,
        index,
        read,
        pr,
        mock,
        send,
        writes,
        base,
        headers,
        path,
      } = await externalFixture();
      const change = async (action: string) => {
        const response = await app.inject({
          method: "POST",
          headers,
          url: `${base}/stories/delivery`,
          payload: { path, baseRevision: head, action },
        });
        expect(response.statusCode, response.body).toBe(200);
        await index(head, "", true);
      };
      await change("in-progress");
      if (mode === "done") {
        await change("done");
        pr.updated_at = new Date(Date.now() + 5000).toISOString();
      }
      const before = writes();
      if (mode === "retry" || mode === "later decision")
        mock
          .mockResolvedValueOnce(Response.json(pr))
          .mockRejectedValueOnce(new Error("offline"));
      const link = await update();
      expect(link.statusCode, link.body).toBe(200);
      if (mode === "later decision") {
        await index("e".repeat(40), "delivery: {status: not-started}");
        expect((await retry()).statusCode).toBe(204);
        expect(writes()).toBe(before);
        expect((await read()).delivery.status).toBe("not-started");
        return;
      }
      if (mode === "retry") {
        mock.mockRejectedValueOnce(new Error("offline"));
        expect((await retry()).statusCode).toBe(503);
        expect((await read()).delivery.canRetry).toBe(true);
        expect((await retry()).statusCode).toBe(204);
      }
      if (mode === "done") {
        expect(writes()).toBe(before);
        expect((await read()).delivery.status).toBe("done");
        return;
      }
      expect(writes()).toBe(before + 1);
      await index(head, "", true);
      expect((await read()).delivery.status).toBe("in-review");
      await send("synchronize", 65);
      expect(writes()).toBe(before + 1);
    },
    60000,
  );

  test("an assignment-only Git edit preserves initial verification and Retry", async () => {
    const { update, retry, index, read, base, headers, mock, writes, pr } =
      await externalFixture();
    mock
      .mockImplementationOnce(async () => Response.json(pr))
      .mockRejectedValueOnce(new Error("offline"));
    expect((await update()).statusCode).toBe(200);
    expect((await read()).delivery.uncertain).toBe(true);
    await index(
      "d".repeat(40),
      'delivery: {status: not-started, assignees: ["@ada@team.example"]}',
    );
    const list = await app.inject({
      headers,
      url: `${base}/artifacts?type=story&storyWork=true`,
    });
    expect.soft(list.json().artifacts[0].delivery.uncertain).toBe(true);
    expect.soft((await read()).delivery.uncertain).toBe(true);
    expect((await retry()).statusCode).toBe(204);
    expect(writes()).toBe(1);
    expect(repositoryFiles[0]!.content).toContain("@ada@team.example");
    await index(head, "", true);
    expect((await read()).delivery.uncertain).toBeUndefined();
  }, 60000);

  test.each(["restored", "replaced"])(
    "a temporarily unavailable review source is %s without redelivery",
    async (mode) => {
      const { repo, send, pr, writes, ready, adminId, path, workspaceId } =
        await linkedReviewFixture("github", true);
      const id = crypto.randomUUID();
      await database.db
        .update(repositoryConnections)
        .set({ status: "unavailable" })
        .where(eq(repositoryConnections.id, repo.id));
      await send(ready, 2, pr, id);
      const receipt = async () =>
        (
          await database.db
            .select()
            .from(gitForgeWebhookDeliveries)
            .where(eq(gitForgeWebhookDeliveries.deliveryId, id))
        )[0]!;
      expect(await receipt()).toMatchObject({
        linkedReviewPending: true,
        linkedReviewAttempts: 0,
      });
      await database.db
        .update(repositoryConnections)
        .set({
          status: "current",
          sourceGeneration: mode === "restored" ? 1 : 2,
        })
        .where(eq(repositoryConnections.id, repo.id));
      if (mode === "replaced")
        await database.db.insert(auditEvents).values({
          workspaceId,
          actorId: adminId,
          targetType: "repository_connection",
          targetId: repo.id,
          action: "story.implementation_pr_opened",
          requestId: "replacement",
          outcome: "succeeded",
          metadata: {
            storyPath: path,
            storyRevision: head,
            storyArtifactId: "internal-0",
            pullRequestNumber: 3,
            pullRequestUrl: pr.html_url,
            sourceGeneration: 2,
          },
        });
      await database.db
        .update(gitForgeWebhookDeliveries)
        .set({ linkedReviewRetryAt: new Date() })
        .where(eq(gitForgeWebhookDeliveries.deliveryId, id));
      await vi.waitFor(
        async () => expect((await receipt()).linkedReviewPending).toBe(false),
        { timeout: 15000 },
      );
      expect(writes()).toBe(mode === "restored" ? 2 : 1);
    },
    60000,
  );

  test.each(["listing", "publication", "merge"])(
    "verify an initial implementation link after a concurrent or failed %s",
    async (problem) => {
      const {
        update,
        retry,
        repo,
        workspaceId,
        pr,
        mock,
        writes,
        read,
        index,
      } = await externalFixture();
      const publish = publishStory;
      pr.draft = true;
      if (problem === "listing") {
        await database.db.insert(repositoryConnections).values({
          workspaceId,
          kind: "application",
          gitForgeConnectionId: repo.gitForgeConnectionId,
          externalRepositoryId: 8,
          fullName: "team/other",
          defaultBranch: "main",
          url: "https://github.com/team/other.git",
          status: "current",
        });
        mock.mockImplementation(async (input) =>
          String(input).includes("/other/")
            ? new Response(null, { status: 503 })
            : Response.json(String(input).endsWith("/pulls/3") ? pr : [pr]),
        );
      } else if (problem === "publication")
        publishStory = async () => {
          throw new Error("offline");
        };
      else {
        const snapshot = Response.json(pr);
        mock.mockImplementationOnce(async () => {
          pr.state = "closed";
          pr.merged = true;
          pr.merge_commit_sha = "b".repeat(40);
          pr.merged_at = new Date().toISOString();
          return snapshot;
        });
      }
      const linked = await update();
      expect(linked.statusCode, linked.body).toBe(200);
      if (problem !== "merge") {
        expect((await read()).delivery.uncertain).toBe(true);
        expect(writes()).toBe(0);
        publishStory = publish;
        mock.mockImplementation(async (input) =>
          Response.json(
            String(input).includes("/other/")
              ? []
              : String(input).endsWith("/pulls/3")
                ? pr
                : [pr],
          ),
        );
        const result = await retry();
        expect(result.statusCode, result.body).toBe(204);
      }
      expect(writes()).toBe(1);
      await index(head, "", true);
      expect((await read()).delivery).toEqual({
        status: problem === "merge" ? "done" : "in-progress",
        assignees: [],
      });
      expect((await retry()).statusCode).toBe(204);
      expect(writes()).toBe(1);
    },
    60000,
  );

  test("an unavailable initial link stops blocking the Story when its source is replaced", async () => {
    const { update, repo, read, retry, writes } = await externalFixture();
    publishStory = async () => {
      throw new Error("offline");
    };
    expect((await update()).json().deliveryPending).toBe(true);
    expect((await read()).delivery.uncertain).toBe(true);
    await database.db
      .update(repositoryConnections)
      .set({ sourceGeneration: 2 })
      .where(eq(repositoryConnections.id, repo.id));
    expect((await read()).delivery.uncertain).toBeUndefined();
    expect((await retry()).statusCode).toBe(204);
    expect(writes()).toBe(0);
  }, 60000);

  test("a Product owner retries signed observations while an initial link still needs an engineer", async () => {
    const {
      update,
      retry,
      workspaceId,
      path,
      base,
      mock,
      pr,
      send,
      read,
      writes,
    } = await externalFixture(4);
    const cookie = await signIn("other@example.com");
    const [peer] = await database.db
      .select()
      .from(users)
      .where(eq(users.email, "other@example.com"));
    await database.db
      .insert(workspaceMemberships)
      .values({ workspaceId, userId: peer!.id, roles: ["product_owner"] });
    const request = (post = false) =>
      app.inject({
        headers: { origin, cookie },
        ...(post
          ? {
              method: "POST" as const,
              url: `${base}/stories/retry-review`,
              payload: { path },
            }
          : { url: `${base}/artifact?path=${path}` }),
      });
    const other = {
      ...pr,
      number: 4,
      id: 44,
      html_url: pr.html_url.replace("/3", "/4"),
    };
    mock
      .mockResolvedValueOnce(Response.json(other))
      .mockRejectedValueOnce(new Error("offline"));
    expect((await update()).json().deliveryPending).toBe(true);
    expect.soft((await request()).json().delivery.canRetry).toBe(false);
    expect((await request(true)).statusCode).toBe(403);
    const live = {
      ...pr,
      updated_at: new Date(Date.parse(pr.created_at) + 4000).toISOString(),
    };
    mock.mockImplementation(async (input) =>
      Response.json(
        [live, other].find((r) =>
          String(input).endsWith(`/pulls/${r.number}`),
        ) ?? [live, other],
      ),
    );
    await send("synchronize", 2);
    const role = (role: "viewer" | "product_owner") =>
      database.db
        .update(workspaceMemberships)
        .set({ roles: [role] })
        .where(
          and(
            eq(workspaceMemberships.workspaceId, workspaceId),
            eq(workspaceMemberships.userId, peer!.id),
          ),
        );
    await role("viewer");
    expect((await request()).json().delivery.canRetry).toBe(false);
    expect((await request(true)).statusCode).toBe(403);
    await role("product_owner");
    expect.soft((await request()).json().delivery.canRetry).toBe(true);
    expect((await request(true)).statusCode).toBe(204);
    expect((await request()).json().delivery).toMatchObject({
      uncertain: true,
      canRetry: false,
    });
    expect((await read()).delivery.canRetry).toBe(true);
    expect((await retry()).statusCode).toBe(204);
    expect((await read()).delivery.uncertain).toBeUndefined();
    expect(writes()).toBe(2);
  }, 60000);

  test("Retry cannot publish an initial observation after authority loss or unlink", async () => {
    const { update, retry, read, workspaceId, adminId, writes, base, path } =
      await externalFixture();
    const publish = publishStory;
    publishStory = async () => {
      throw new Error("offline");
    };
    const linked = await update();
    expect(linked.json().deliveryPending).toBe(true);
    publishStory = publish;
    const roles = async (role: "viewer" | "admin") =>
      database.db
        .update(workspaceMemberships)
        .set({ roles: [role] })
        .where(
          and(
            eq(workspaceMemberships.workspaceId, workspaceId),
            eq(workspaceMemberships.userId, adminId),
          ),
        );
    await roles("viewer");
    expect((await retry()).statusCode).toBe(403);
    const cookie = await signIn("other@example.com");
    const [editor] = await database.db
      .select()
      .from(users)
      .where(eq(users.email, "other@example.com"));
    await database.db
      .insert(workspaceMemberships)
      .values({ workspaceId, userId: editor!.id, roles: ["engineer"] });
    const result = await app.inject({
      method: "POST",
      headers: { origin, cookie },
      url: `${base}/stories/retry-review`,
      payload: { path },
    });
    expect(result.statusCode, result.body).toBe(503);
    expect(writes()).toBe(0);
    await roles("admin");
    expect((await update(linked.json().linkId)).statusCode).toBe(200);
    expect((await retry()).statusCode).toBe(204);
    expect((await read()).delivery.uncertain).toBeUndefined();
    expect(writes()).toBe(0);
  }, 60000);

  test("a signed merge during external linking survives the open snapshot and replay", async () => {
    const { update, mock, send, pr, writes, read, index } =
      await externalFixture();
    let start!: () => void, resume!: () => void;
    const started = new Promise<void>((resolve) => {
      start = resolve;
    });
    const resumed = new Promise<void>((resolve) => {
      resume = resolve;
    });
    const original = Response.json(pr);
    mock.mockImplementationOnce(async () => {
      start();
      await resumed;
      return original;
    });
    const linking = update().then((response) => response);
    await started;
    pr.merged = true;
    pr.merge_commit_sha = "b".repeat(40);
    pr.merged_at = new Date().toISOString();
    const id = crypto.randomUUID();
    try {
      await send("closed", 65, pr, id);
      mock.mockResolvedValueOnce(new Response(null, { status: 503 }));
    } finally {
      resume();
    }
    const linked = await linking;
    expect(linked.statusCode, linked.body).toBe(200);
    expect(linked.json().deliveryPending).toBe(true);
    await vi.waitFor(
      async () => {
        const [receipt] = await database.db
          .select()
          .from(gitForgeWebhookDeliveries)
          .where(eq(gitForgeWebhookDeliveries.deliveryId, id));
        expect(receipt?.linkedReviewPending).toBe(false);
      },
      { timeout: 10000 },
    );
    expect(writes()).toBe(1);
    await index(head, "", true);
    expect((await read()).delivery).toEqual({ status: "done", assignees: [] });
    await send("closed", 65, pr, id);
    expect(writes()).toBe(1);
  }, 60000);

  test("an implementation request follows its Story across a rename and path reuse", async () => {
    const { update, url, headers, path, index, send, pr, writes } =
      await externalFixture();
    const { linkId } = (await update()).json();
    await index(head, "", true);
    const moved = path.replace("checkout.md", "renamed.md");
    await index(
      "c".repeat(40),
      "delivery: {status: in-review}",
      false,
      "Paid",
      "approved",
      "Product",
      moved,
    );
    expect((await app.inject({ headers, url })).json()[0].links).toEqual([
      { linkId, number: 3 },
    ]);
    expect(
      (
        await app.inject({
          headers,
          url: url.replace("internal-0", "replacement"),
        })
      ).json()[0].links,
    ).toEqual([]);
    pr.draft = true;
    await send("converted_to_draft", 65);
    expect(writes()).toBe(2);
    expect(repositoryFiles[0]?.path).toBe(moved);
    await index(head, "", true);
    expect((await update(linkId, moved)).statusCode).toBe(200);
  }, 60000);

  test("link and verify an external request without a draft indicator", async () => {
    const { base, path, headers, repo, pr, index, read, send, ready } =
      await linkedReviewFixture("github", false, false, true);
    Reflect.deleteProperty(pr, "draft");
    const linked = await app.inject({
      method: "POST",
      headers,
      url: `${base}/stories/internal-0/implementation-requests`,
      payload: {
        path,
        baseRevision: head,
        connectionId: repo.id,
        sourceGeneration: 1,
        number: 3,
      },
    });
    expect(linked.statusCode, linked.body).toBe(200);
    await index(head, "", true);
    expect((await read()).delivery.status).toBe("in-progress");
    pr.draft = false;
    await send(ready, 0);
    expect((await read()).delivery.uncertain).toBe(true);
    Reflect.deleteProperty(pr, "draft");
    const result = await app.inject({
      method: "POST",
      headers,
      url: `${base}/stories/retry-review`,
      payload: { path },
    });
    expect(result.statusCode, result.body).toBe(204);
    expect((await read()).delivery.uncertain).toBeUndefined();
  }, 60000);

  test.each(["github", "forgejo", "gitlab"] as const)(
    "link and unlink a current external %s request without Workbench",
    async (provider) => {
      const {
        base,
        path,
        headers,
        workspaceId,
        repo,
        read,
        index,
        writes,
        mock,
        send,
        pr,
        ready,
      } = await linkedReviewFixture(provider, false, false, true);
      const url = `${base}/stories/internal-0/implementation-requests`;
      const update = (body: object, actor = headers) =>
        app.inject({
          method: "POST",
          headers: actor,
          url,
          payload: {
            path,
            baseRevision: head,
            connectionId: repo.id,
            sourceGeneration: 1,
            number: 3,
            ...body,
          },
        });
      const list = async () => (await app.inject({ headers, url })).json();
      const viewer = { origin, cookie: await signIn("other@example.com") };
      const [other] = await database.db
        .select()
        .from(users)
        .where(eq(users.email, "other@example.com"));
      await database.db
        .insert(workspaceMemberships)
        .values({ workspaceId, userId: other!.id, roles: ["viewer"] });
      expect((await update({}, viewer)).statusCode).toBe(403);
      expect((await update({ sourceGeneration: 2 })).statusCode).toBe(409);
      expect((await update({ baseRevision: "f".repeat(40) })).statusCode).toBe(
        409,
      );
      expect((await update({ url: "https://other.invalid" })).statusCode).toBe(
        400,
      );
      mock.mockResolvedValueOnce(
        Response.json({
          ...pr,
          html_url: "https://other.invalid/pull/3",
          web_url: "https://other.invalid/pull/3",
        }),
      );
      expect((await update({})).statusCode).toBe(409);
      expect(writes()).toBe(0);
      const linked = await update({});
      expect(linked.statusCode, linked.body).toBe(200);
      const { linkId } = linked.json();
      expect(await list()).toMatchObject([
        { connectionId: repo.id, links: [{ number: 3, linkId }] },
      ]);
      expect(writes()).toBe(1);
      await index(head, "", true);
      expect((await read()).delivery.status).toBe("in-review");
      pr.draft = true;
      await send(provider === "github" ? "converted_to_draft" : ready, 65);
      await index(head, "", true);
      expect((await read()).delivery.status).toBe("in-progress");
      expect((await update({ unlink: crypto.randomUUID() })).statusCode).toBe(
        409,
      );
      expect((await update({ unlink: linkId }, viewer)).statusCode).toBe(403);
      expect((await update({ unlink: linkId })).statusCode).toBe(200);
      expect(await list()).toMatchObject([{ links: [] }]);
      pr.draft = false;
      await send(ready, 70);
      expect(writes()).toBe(2);
      expect(
        mock.mock.calls.some(
          ([, init]) => init?.method && init.method !== "GET",
        ),
      ).toBe(false);
    },
    60000,
  );

  test("indexed review matching treats Assignees as case-insensitive sets", async () => {
    const expected = ["@ada@team.example", "@max@team.example"];
    for (const actual of [
      ["@MAX@team.example", "@Ada@team.example"],
      [expected[0]!],
      [...expected, "@sam@team.example"],
    ]) {
      const result = await database.db.execute<{ matches: boolean }>(
        sql`select ${sameReviewedHandles(sql`${JSON.stringify(expected)}::jsonb`, sql`${JSON.stringify(actual)}::jsonb`)} as matches`,
      );
      expect(result.rows[0]?.matches).toBe(sameHandles(expected, actual));
    }
  });

  test("external linking respects legacy request numbers and rechecks the editor after host lookup", async () => {
    const {
      base,
      path,
      headers,
      workspaceId,
      adminId,
      repo,
      mock,
      pr,
      writes,
    } = await linkedReviewFixture("github", false, false, true);
    const update = () =>
      app.inject({
        method: "POST",
        headers,
        url: `${base}/stories/internal-0/implementation-requests`,
        payload: {
          path,
          baseRevision: head,
          connectionId: repo.id,
          sourceGeneration: 1,
          number: 3,
        },
      });
    mock.mockImplementationOnce(async () => {
      await database.db
        .update(workspaceMemberships)
        .set({ roles: ["viewer"] })
        .where(
          and(
            eq(workspaceMemberships.workspaceId, workspaceId),
            eq(workspaceMemberships.userId, adminId),
          ),
        );
      return Response.json(pr);
    });
    expect((await update()).statusCode).toBe(403);
    await database.db
      .update(workspaceMemberships)
      .set({ roles: ["admin"] })
      .where(
        and(
          eq(workspaceMemberships.workspaceId, workspaceId),
          eq(workspaceMemberships.userId, adminId),
        ),
      );
    await database.db.insert(auditEvents).values({
      workspaceId,
      actorId: adminId,
      action: "story.implementation_pr_opened",
      requestId: "legacy",
      targetType: "repository_connection",
      targetId: repo.id,
      outcome: "succeeded",
      metadata: { branch: pr.head.ref, pullRequestNumber: 3 },
    });
    expect((await update()).statusCode).toBe(409);
    expect(writes()).toBe(0);
  }, 60000);

  test("unlink discards uncertain evidence and prevents an old receipt from acting on a new link", async () => {
    const {
      base,
      path,
      headers,
      repo,
      read,
      index,
      writes,
      mock,
      send,
      pr,
      ready,
    } = await linkedReviewFixture("github", false, false, true);
    const url = `${base}/stories/internal-0/implementation-requests`;
    const update = (unlink?: string) =>
      app.inject({
        method: "POST",
        headers,
        url,
        payload: {
          path,
          baseRevision: head,
          connectionId: repo.id,
          sourceGeneration: 1,
          number: 3,
          unlink,
        },
      });
    const linked = await update();
    expect(linked.statusCode).toBe(200);
    await index(head, "", true);
    expect((await update()).statusCode).toBe(409);
    const id = crypto.randomUUID();
    mock.mockResolvedValueOnce(Response.json([{ ...pr }]));
    pr.draft = true;
    await send("converted_to_draft", 65, pr, id, 503);
    await database.db
      .update(gitForgeWebhookDeliveries)
      .set({ linkedReviewRetryAt: new Date(Date.now() + 60000) })
      .where(eq(gitForgeWebhookDeliveries.deliveryId, id));
    expect((await read()).delivery.uncertain).toBe(true);
    expect((await update(linked.json().linkId)).statusCode).toBe(200);
    expect((await read()).delivery.uncertain).toBeUndefined();
    pr.draft = false;
    expect((await update()).statusCode).toBe(200);
    pr.draft = true;
    await send("converted_to_draft", 65, pr, id);
    expect((await read()).delivery.uncertain).toBeUndefined();
    expect(writes()).toBe(1);
    await index(
      "e".repeat(40),
      "delivery: {status: in-review}",
      false,
      "Changed",
    );
    await send(ready, 70);
    expect(writes()).toBe(1);
  }, 60000);

  test.each(["synchronize", "merge"])(
    "another linked request cannot hide uncertainty from the list, details or Retry: %s",
    async (action) => {
      const {
        workspaceId,
        adminId,
        path,
        base,
        headers,
        repo,
        pr,
        send,
        read,
        mock,
        writes,
        index,
      } = await linkedReviewFixture("github");
      const other = {
        ...pr,
        id: 44,
        number: 4,
        html_url: pr.html_url.replace("/3", "/4"),
      };
      await linkSecondRequest(
        workspaceId,
        adminId,
        repo.id,
        path,
        other.html_url,
      );
      mock.mockImplementation(async (input) =>
        Response.json(
          [pr, other].find((r) =>
            String(input).endsWith(`/pulls/${r.number}`),
          ) ?? [pr, other],
        ),
      );
      await send("opened", 2, other);
      pr.draft = true;
      await send("converted_to_draft", 1);
      expect((await read()).delivery.uncertain).toBe(true);
      if (action === "merge") {
        other.merged = true;
        other.merge_commit_sha = "b".repeat(40);
        other.merged_at = new Date(
          Date.parse(pr.created_at) + 3000,
        ).toISOString();
        await send("closed", 3, other);
        await index(head, "", true);
      } else await send("synchronize", 3, other);
      const list = async () =>
        (
          await app.inject({
            headers,
            url: `${base}/artifacts?type=story&storyWork=true`,
          })
        ).json().artifacts[0].delivery;
      expect.soft((await list()).uncertain).toBe(true);
      expect((await read()).delivery.uncertain).toBe(true);
      expect(
        (
          await app.inject({
            method: "POST",
            headers,
            url: `${base}/stories/retry-review`,
            payload: { path },
          })
        ).statusCode,
      ).toBe(204);
      expect((await list()).uncertain).toBeUndefined();
      expect((await read()).delivery.uncertain).toBeUndefined();
      expect(writes()).toBe(action === "merge" ? 3 : 2);
    },
    60000,
  );

  async function linkSecondRequest(
    workspaceId: string,
    adminId: string,
    repositoryId: string,
    path: string,
    url: string,
    number = 4,
  ) {
    await database.db.insert(auditEvents).values({
      workspaceId,
      actorId: adminId,
      targetType: "repository_connection",
      targetId: repositoryId,
      action: "story.implementation_pr_opened",
      requestId: "second",
      outcome: "succeeded",
      metadata: {
        storyPath: path,
        storyRevision: pinnedRevision,
        storyArtifactId: "internal-0",
        pullRequestNumber: number,
        pullRequestUrl: url,
        sourceGeneration: 1,
      },
    });
  }
  test.each(["initial", "retry"])(
    "closing an external request completes a partial merge once during %s verification",
    async (mode) => {
      const {
        update,
        retry,
        index,
        read,
        pr,
        send,
        writes,
        mock,
        workspaceId,
        adminId,
        repo,
        path,
      } = await externalFixture(4);
      const other = {
        ...pr,
        number: 4,
        id: 44,
        html_url: pr.html_url.replace("/3", "/4"),
      };
      const third = {
        ...pr,
        number: 5,
        id: 55,
        html_url: pr.html_url.replace("/3", "/5"),
      };
      const requests = mode === "initial" ? [pr, other, third] : [pr, other];
      mock.mockImplementation(async (input) =>
        Response.json(
          requests.find((r) => String(input).endsWith(`/pulls/${r.number}`)) ??
            requests,
        ),
      );
      if (mode === "retry") {
        mock
          .mockResolvedValueOnce(Response.json(other))
          .mockRejectedValueOnce(new Error("offline"));
        expect((await update()).json().deliveryPending).toBe(true);
      } else
        await linkSecondRequest(
          workspaceId,
          adminId,
          repo.id,
          path,
          third.html_url,
          5,
        );
      pr.merged = true;
      pr.merge_commit_sha = "b".repeat(40);
      pr.merged_at = new Date(Date.parse(pr.created_at) + 2000).toISOString();
      await send("closed", 2);
      expect((await read()).deliveryHistory[0].mergeOutcome).toBe("open-work");
      const open = Response.json(other);
      third.state = other.state = "closed";
      other.updated_at = new Date(
        Date.parse(pr.created_at) + 65000,
      ).toISOString();
      if (mode === "initial") {
        mock.mockResolvedValueOnce(open);
        const result = await update();
        expect(result.json().deliveryPending, result.body).toBe(false);
      } else expect((await retry()).statusCode).toBe(204);
      expect(repositoryFiles[0]!.content).toContain("status: done");
      await index(head, "", true);
      expect((await read()).delivery.uncertain).toBeUndefined();
      expect((await retry()).statusCode).toBe(204);
      expect(writes()).toBe(3);
    },
    60000,
  );

  test.each(["rename", "changed scope"])(
    "partial merge across a Story rename: %s",
    async (mode) => {
      const { update, index, pr, mock, send, path, headers, base, repo } =
        await externalFixture();
      const other = {
        ...pr,
        number: 4,
        id: 44,
        html_url: pr.html_url.replace("/3", "/4"),
      };
      mock.mockImplementation(async (input) =>
        Response.json(
          [pr, other].find((r) =>
            String(input).endsWith(`/pulls/${r.number}`),
          ) ?? [pr, other],
        ),
      );
      expect((await update()).statusCode).toBe(200);
      await index(head, "", true);
      const second = await app.inject({
        method: "POST",
        headers,
        url: `${base}/stories/internal-0/implementation-requests`,
        payload: {
          path,
          baseRevision: head,
          connectionId: repo.id,
          sourceGeneration: 1,
          number: 4,
        },
      });
      expect(second.statusCode, second.body).toBe(200);
      pr.merged = true;
      pr.merge_commit_sha = "b".repeat(40);
      pr.merged_at = new Date().toISOString();
      await send("closed", 65);
      expect(repositoryFiles[0]!.content).toContain("status: in-review");
      const moved = path.replace("checkout.md", "renamed.md");
      await index(
        "c".repeat(40),
        "delivery: {status: in-review}",
        false,
        mode === "rename" ? "Paid" : "Refunded",
        "approved",
        "Product",
        moved,
      );
      await send("closed", 66, other);
      if (mode === "rename")
        expect(repositoryFiles.map((f) => f.path)).toEqual([moved]);
      else
        expect(repositoryFiles.find((f) => f.path === path)?.content).toContain(
          "status: in-review",
        );
      expect(repositoryFiles.find((f) => f.path === moved)?.content).toContain(
        mode === "rename" ? "status: done" : "status: in-review",
      );
    },
    60000,
  );

  test.each(["close", "retry", "draft", "offline", "stale", "start"])(
    "a partial merge waits for the other request: %s",
    async (action) => {
      const {
        read,
        index,
        path,
        headers,
        base,
        mock,
        send,
        pr,
        repo,
        adminId,
        workspaceId,
      } = await linkedReviewFixture("github", false, action === "start");
      const other = {
        ...pr,
        draft: action === "draft" || action === "start",
        number: 4,
        id: 44,
        html_url: pr.html_url.replace("/3", "/4"),
      };
      await linkSecondRequest(
        workspaceId,
        adminId,
        repo.id,
        path,
        other.html_url,
      );
      pr.state = "closed";
      pr.merged = true;
      pr.merge_commit_sha = "b".repeat(40);
      pr.merged_at = new Date(Date.parse(pr.created_at) + 2000).toISOString();
      mock.mockImplementation(async (input) =>
        Response.json(String(input).endsWith("/pulls/3") ? pr : [pr, other]),
      );
      async function record() {
        const response = await app.inject({
          method: "POST",
          url: `${base}/pull-requests/3/merge`,
          headers,
          payload: {
            connectionId: repo.id,
            sourceGeneration: 1,
            expectedHeadRevision: pinnedRevision,
            expectedPullRequestUrl: pr.html_url,
            recordHostMerge: true,
          },
        });
        expect(response.statusCode, response.body).toBe(200);
        return response.json();
      }
      const partial = await record();
      if (other.draft) {
        expect(partial.storyOutcome).toBe("updated");
        expect(repositoryFiles[0]!.content).toContain("status: in-progress");
        await index(head, "", true);
        expect((await read()).delivery.status).toBe("in-progress");
        other.state = "closed";
        await send("closed", 65, other);
        expect(repositoryFiles[0]!.content).toContain("status: done");
        return;
      }
      expect(partial).toMatchObject({
        merged: true,
        storyOutcome: "unchanged",
      });
      expect((await read()).delivery.status).toBe("in-review");
      expect((await read()).deliveryHistory[0]).toMatchObject({
        actor: "Merged request #3",
        mergeOutcome: "open-work",
      });
      other.state = "closed";
      if (action === "offline" || action === "stale") {
        let failed = false;
        mock.mockImplementation(async (input) => {
          if (!String(input).endsWith("/pulls/3"))
            return Response.json([pr, other]);
          if (failed) return Response.json(pr);
          failed = true;
          if (action === "offline") throw new Error("offline");
          return Response.json({
            ...pr,
            head: { ...pr.head, sha: "c".repeat(40) },
          });
        });
        await send("closed", 65, other, undefined, 503);
        expect(repositoryFiles[0]!.content).not.toContain("status: done");
        await vi.waitFor(
          () => expect(repositoryFiles[0]!.content).toContain("status: done"),
          { timeout: 15000 },
        );
        return;
      }
      if (action === "close") {
        await send("closed", 65, other);
        expect(repositoryFiles[0]!.content).toContain("status: done");
        await index(head, "", true);
        expect((await read()).deliveryHistory[0]).toMatchObject({
          actor: "Merged request #3",
          to: "done",
        });
        return;
      }
      const publish = publishStory;
      publishStory = async () => {
        throw new Error("offline");
      };
      expect(await record()).toMatchObject({
        merged: true,
        storyOutcome: "write_failed",
      });
      expect((await read()).delivery.status).toBe("in-review");
      expect((await read()).deliveryHistory[0].mergeOutcome).toBe(
        "write-failed",
      );
      publishStory = publish;
      const receipt = await record();
      expect(receipt).toMatchObject({ merged: true, storyOutcome: "updated" });
      expect(await record()).toEqual(receipt);
      await index(head, "", true);
      expect((await read()).delivery.status).toBe("done");
      expect(
        mock.mock.calls.some(([input]) => String(input).endsWith("/merge")),
      ).toBe(false);
    },
    60000,
  );

  test.each([
    "lag",
    "list lag",
    "head lag",
    "permission",
    "lease",
    "write",
    "restart",
  ])(
    "a signed merge recovers without redelivery after %s",
    async (problem) => {
      const { pr, send, created, adminId, workspaceId, mock, read, writes } =
        await linkedReviewFixture("github");
      const id = crypto.randomUUID();
      pr.merged = true;
      pr.merge_commit_sha = "b".repeat(40);
      pr.merged_at = new Date(Date.parse(created) + 2000).toISOString();
      const publish = publishStory;
      if (problem === "lag")
        mock.mockResolvedValueOnce(Response.json({ ...pr, merged: false }));
      if (problem === "head lag")
        mock
          .mockImplementationOnce(async () => Response.json(pr))
          .mockImplementationOnce(async () =>
            Response.json([
              { ...pr, head: { ...pr.head, sha: "c".repeat(40) } },
            ]),
          );
      if (problem === "list lag")
        mock
          .mockImplementationOnce(async () => Response.json(pr))
          .mockImplementationOnce(async () =>
            Response.json([{ ...pr, merged: false, state: "open" }]),
          );
      if (problem === "write" || problem === "restart")
        publishStory = async () => {
          throw new Error("offline");
        };
      if (problem === "permission")
        await database.db
          .update(users)
          .set({ deactivatedAt: new Date() })
          .where(eq(users.id, adminId));
      if (problem === "lease")
        await database.db.execute(
          sql`insert into linked_review_leases values (${"merge:" + workspaceId},gen_random_uuid(),now()+interval '10 minutes')`,
        );
      await send("closed", 2, pr, id, 503);
      expect(writes()).toBe(2);
      if (problem === "restart") {
        await app.close();
        app = await startApi();
        await app.ready();
      }
      publishStory = publish;
      if (problem === "permission") {
        await database.db
          .update(users)
          .set({ deactivatedAt: null })
          .where(eq(users.id, adminId));
        expect((await read()).deliveryHistory[0].mergeOutcome).toBe(
          "write-failed",
        );
      }
      if (problem === "lease")
        await database.db.execute(
          sql`delete from linked_review_leases where operation=${"merge:" + workspaceId}`,
        );
      await vi.waitFor(
        async () => {
          const [delivery] = await database.db
            .select()
            .from(gitForgeWebhookDeliveries)
            .where(eq(gitForgeWebhookDeliveries.deliveryId, id));
          expect(delivery?.linkedReviewPending).toBe(false);
        },
        { timeout: 15000, interval: 250 },
      );
      expect(writes()).toBe(3);
      expect(repositoryFiles[0]!.content).toContain("status: done");
    },
    60000,
  );

  test.each(["timestamp", "head", "state"])(
    "signed readiness recovers after listing lag: %s",
    async (lag) => {
      const {
        pr,
        send,
        ready,
        mock,
        read,
        index,
        writes,
        base,
        headers,
        path,
      } = await linkedReviewFixture("github", true);
      mock.mockImplementationOnce(async () =>
        Response.json([
          {
            ...pr,
            ...(lag === "timestamp" && { updated_at: pr.created_at }),
            ...(lag === "head" && {
              head: { ...pr.head, sha: "c".repeat(40) },
            }),
            ...(lag === "state" && { state: "closed" }),
          },
        ]),
      );
      await send(ready, 3, pr, undefined, 503);
      expect((await read()).delivery.uncertain).toBe(true);
      if (lag === "head") {
        const retry = await app.inject({
          method: "POST",
          headers,
          url: `${base}/stories/retry-review`,
          payload: { path },
        });
        expect(retry.statusCode, retry.body).toBe(204);
        expect(writes()).toBe(2);
      }
      await vi.waitFor(() => expect(writes()).toBe(2), { timeout: 15000 });
      await index(head, "", true);
      expect((await read()).delivery.uncertain).toBeUndefined();
      expect((await read()).delivery.status).toBe("in-review");
      await send("closed", 2);
      expect(writes()).toBe(2);
    },
    60000,
  );

  test.each(["ahead", "tied", "previously closed"])(
    "an editor verifies an acknowledged %s observation without redelivery",
    async (scenario) => {
      const {
        pr,
        send,
        read,
        index,
        writes,
        base,
        path,
        workspaceId,
        mock,
        created,
      } = await linkedReviewFixture("github", true);
      const cookie = await signIn("other@example.com");
      const [editor] = await database.db
        .select()
        .from(users)
        .where(eq(users.email, "other@example.com"));
      await database.db
        .insert(workspaceMemberships)
        .values({ workspaceId, userId: editor!.id, roles: ["engineer"] });
      const id = crypto.randomUUID();
      if (scenario === "previously closed") await send("closed", 1);
      const at = scenario === "tied" ? 0 : 4;
      const live = {
        ...pr,
        state: "open",
        updated_at: new Date(Date.parse(created) + 1000 * at).toISOString(),
      };
      mock.mockImplementation(async (input) =>
        Response.json(String(input).endsWith("/pulls/3") ? live : [live]),
      );
      await send("ready_for_review", scenario === "tied" ? 0 : 2, pr, id);
      expect((await read()).delivery.uncertain).toBe(true);
      const retry = () =>
        app.inject({
          method: "POST",
          headers: { origin, cookie },
          url: `${base}/stories/retry-review`,
          payload: { path },
        });
      const result = await retry();
      expect(result.statusCode, result.body).toBe(204);
      expect(writes()).toBe(2);
      await index(head, "", true);
      expect((await read()).delivery).toEqual({
        status: "in-review",
        assignees: [],
      });
      expect((await retry()).statusCode).toBe(204);
      expect(writes()).toBe(2);
      const [receipt] = await database.db
        .select()
        .from(gitForgeWebhookDeliveries)
        .where(eq(gitForgeWebhookDeliveries.deliveryId, id));
      const audits = await database.db
        .select()
        .from(auditEvents)
        .where(
          and(
            eq(auditEvents.workspaceId, workspaceId),
            eq(auditEvents.action, "story.review_retry_requested"),
          ),
        );
      expect(audits).toMatchObject([
        {
          actorId: editor!.id,
          requestId: expect.any(String),
          metadata: { receiptId: receipt!.id },
        },
      ]);
    },
    60000,
  );

  test("a later Git decision supersedes a pending readiness retry even while the listing lags", async () => {
    const { pr, send, ready, mock, read, index, writes } =
      await linkedReviewFixture("github", true);
    const id = crypto.randomUUID();
    mock.mockImplementation(async () =>
      Response.json([{ ...pr, draft: true, updated_at: pr.created_at }]),
    );
    await send(ready, 3, pr, id, 503);
    await database.db
      .update(gitForgeWebhookDeliveries)
      .set({ linkedReviewRetryAt: new Date(Date.now() + 60000) })
      .where(eq(gitForgeWebhookDeliveries.deliveryId, id));
    await index("e".repeat(40), "delivery: {status: done}");
    await send(ready, 3, pr, id);
    expect((await read()).delivery).toEqual({ status: "done", assignees: [] });
    expect(writes()).toBe(1);
  }, 60000);

  test("Retry skips exhausted observations and signed redelivery clears the warning", async () => {
    const {
      base,
      headers,
      path,
      workspaceId,
      adminId,
      repo,
      send,
      read,
      pr,
      mock,
      writes,
    } = await linkedReviewFixture("github");
    const retry = () =>
      app.inject({
        method: "POST",
        headers,
        url: `${base}/stories/retry-review`,
        payload: { path },
      });
    const id = crypto.randomUUID();
    const stale = { ...pr };
    pr.draft = true;
    mock.mockResolvedValueOnce(Response.json([stale]));
    await send("converted_to_draft", 3, pr, id, 503);
    await database.db
      .update(gitForgeWebhookDeliveries)
      .set({
        linkedReviewAttempts: 23,
        linkedReviewRetryAt: new Date(Date.now() + 60000),
      })
      .where(eq(gitForgeWebhookDeliveries.deliveryId, id));
    mock.mockResolvedValueOnce(Response.json([stale]));
    await send("converted_to_draft", 3, pr, id, 503);
    expect.soft((await read()).delivery).toMatchObject({
      uncertain: true,
      canRetry: false,
      needsRedelivery: true,
    });
    expect.soft((await retry()).statusCode).toBe(409);
    const other = {
      ...pr,
      number: 4,
      id: 44,
      draft: false,
      html_url: pr.html_url.replace("/3", "/4"),
    };
    await linkSecondRequest(
      workspaceId,
      adminId,
      repo.id,
      path,
      other.html_url,
    );
    const live = {
      ...other,
      updated_at: new Date(Date.parse(pr.created_at) + 6000).toISOString(),
    };
    mock.mockImplementation(async (input) =>
      Response.json(
        [pr, live].find((r) =>
          String(input).endsWith(`/pulls/${r.number}`),
        ) ?? [pr, live],
      ),
    );
    await send("opened", 5, other);
    expect((await read()).delivery).toMatchObject({
      uncertain: true,
      canRetry: true,
      needsRedelivery: true,
    });
    expect((await retry()).statusCode).toBe(204);
    expect((await read()).delivery).toMatchObject({
      uncertain: true,
      canRetry: false,
      needsRedelivery: true,
    });
    await send("converted_to_draft", 3, pr, id);
    expect((await read()).delivery.uncertain).toBeUndefined();
    expect((await read()).delivery.needsRedelivery).toBeUndefined();
    expect(writes()).toBe(2);
  }, 60000);

  test("repository managers can identify exhausted reviews without Story history until signed recovery", async () => {
    const { base, headers, send, pr, workspaceId } =
      await linkedReviewFixture("github");
    const id = crypto.randomUUID();
    const publish = publishStory;
    publishStory = async () => {
      throw new Error("offline");
    };
    await send("closed", 3, pr, id, 503);
    await database.db
      .update(gitForgeWebhookDeliveries)
      .set({
        linkedReviewAttempts: 23,
        linkedReviewRetryAt: new Date(Date.now() + 60000),
      })
      .where(eq(gitForgeWebhookDeliveries.deliveryId, id));
    await send("closed", 3, pr, id, 503);
    await database.db
      .delete(auditEvents)
      .where(
        and(
          eq(auditEvents.workspaceId, workspaceId),
          eq(auditEvents.action, "story.merge_observed"),
        ),
      );
    const url = `${base}/git-forge/exhausted-reviews`;
    const failures = await app.inject({ headers, url });
    expect(failures.statusCode, failures.body).toBe(200);
    expect(failures.json()).toEqual([{ provider: "github", deliveryId: id }]);
    const other = { origin, cookie: await signIn("other@example.com") };
    const [viewer] = await database.db
      .select()
      .from(users)
      .where(eq(users.email, "other@example.com"));
    await database.db
      .insert(workspaceMemberships)
      .values({ workspaceId, userId: viewer!.id, roles: ["viewer"] });
    const denied = await app.inject({ headers: other, url });
    expect(denied.statusCode).toBe(403);
    expect(denied.body).not.toContain(id);
    publishStory = publish;
    await send("closed", 3, pr, id);
    expect((await app.inject({ headers, url })).json()).toEqual([]);
  }, 60000);

  test("retrying the same review delivery after a failed push applies it once", async () => {
    const { send, pr, read, index, writes } =
      await linkedReviewFixture("github");
    const id = crypto.randomUUID();
    const publish = publishStory;
    publishStory = async () => {
      throw new Error("offline");
    };
    await send("closed", 3, pr, id, 503);
    await database.db
      .execute(sql`insert into linked_review_leases(operation,owner,expires_at)
      select 'delivery:' || connection_id || ':' || delivery_id, gen_random_uuid(), now() - interval '1 minute'
      from git_forge_webhook_deliveries where delivery_id=${id}`);
    publishStory = publish;
    await send("closed", 3, pr, id);
    await send("closed", 3, pr, id);
    expect(writes()).toBe(3);
    await index(head, "", true);
    const detail = await read();
    expect(detail.delivery.status).toBe("in-progress");
    expect(detail.deliveryHistory).toMatchObject([
      { cause: "linked-review", to: "in-progress" },
      { mergeOutcome: "write-failed" },
      { cause: "linked-review", to: "in-review" },
      { cause: "linked-review", to: "in-progress" },
    ]);
  }, 60000);

  test("concurrent merge deliveries share one available pool connection", async () => {
    const connect = vi.spyOn(
      Object.getPrototypeOf(database.pool) as typeof database.pool,
      "connect",
    );
    const { send, pr, created, writes } = await linkedReviewFixture("github");
    const pool = connect.mock.contexts.find(
      (client) => client !== database.pool,
    ) as typeof database.pool;
    connect.mockRestore();
    pr.merged = true;
    pr.merge_commit_sha = "b".repeat(40);
    pr.merged_at = new Date(Date.parse(created) + 2000).toISOString();
    const before = writes();
    const held = await Promise.all(
      Array.from({ length: (pool.options.max ?? 10) - 1 }, () =>
        pool.connect(),
      ),
    );
    const id = crypto.randomUUID();
    const requests = Promise.all([
      send("closed", 2, pr, id),
      send("closed", 2, pr, id),
    ]);
    try {
      await Promise.race([
        requests,
        new Promise((_, reject) =>
          setTimeout(() => reject(new Error("Pool exhausted")), 4000).unref(),
        ),
      ]);
    } finally {
      for (const client of held) client.release();
      await requests;
    }
    expect(writes()).toBe(before + 1);
  }, 60000);

  test.each([
    "original",
    "renamed",
    "legacy receipt",
    "implicit",
    "independent",
  ])(
    "an external merge preserves unpublished Workbench files for the %s Story",
    async (mode) => {
      const {
        workspaceId,
        adminId,
        path,
        pr,
        send,
        created,
        accepted,
        read,
        base,
        headers,
        index,
      } = await linkedReviewFixture("github", true);
      const worktreePath = await mkdtemp(join(tmpdir(), "implementation-"));
      onTestFinished(() => rm(worktreePath, { recursive: true, force: true }));
      const file = join(worktreePath, "unpublished.txt");
      await writeFile(file, "local edit");
      const [profile] = await database.db
        .insert(workspaceAgentProfiles)
        .values({
          workspaceId,
          createdByUserId: adminId,
          scope: "workspace_bot",
          name: "Implementation",
          provider: "fixture",
          model: "fixture",
        })
        .returning();
      const [thread] = await database.db
        .insert(interactiveThreads)
        .values({
          workspaceId,
          createdByUserId: adminId,
          agentProfileId: profile!.id,
          title: "Implementation",
          branch: "topic",
          storyPath: path,
          storyArtifactId: "internal-0",
          storyRevision: pinnedRevision,
          storagePath: "unused",
          worktreePath,
        })
        .returning();
      await database.db
        .delete(auditEvents)
        .where(
          and(
            eq(auditEvents.workspaceId, workspaceId),
            eq(auditEvents.action, "story.implementation_pr_opened"),
          ),
        );
      await database.db.insert(workbenchForgeRequests).values({
        id: crypto.randomUUID(),
        threadId: thread!.id,
        actorId: adminId,
        digest: "pending",
      });
      const early = crypto.randomUUID();
      await send("ready_for_review", 3, pr, early, 503);
      await send("opened", 2, { ...pr, head: { ...pr.head, ref: "other" } });
      await database.db
        .update(interactiveThreads)
        .set({ pullRequestNumber: pr.number, pullRequestUrl: pr.url })
        .where(eq(interactiveThreads.id, thread!.id));
      await vi.waitFor(
        () =>
          expect(repositoryFiles[0]!.content).toContain("status: in-review"),
        { timeout: 15000, interval: 250 },
      );
      await accepted("in-review");
      const currentPath =
        mode === "renamed" ? path.replace("checkout.md", "renamed.md") : path;
      if (mode === "renamed") {
        await index(
          "c".repeat(40),
          "delivery: {status: in-review}",
          false,
          "Paid",
          "approved",
          "Product",
          currentPath,
        );
        const board = await app.inject({
          headers,
          url: `${base}/artifacts?type=story&storyWork=true`,
        });
        const stories = board.json().artifacts;
        expect
          .soft(
            stories.find((s: { path: string }) => s.path === currentPath)
              .activeThread,
          )
          .toBe(thread!.number);
        expect(
          stories.find((s: { path: string }) => s.path === path).activeThread,
        ).toBeUndefined();
        const threads = await app.inject({
          headers,
          url: `${base}/workbench/threads?storyArtifactId=internal-0&storyPath=${currentPath}`,
        });
        expect(threads.statusCode, threads.body).toBe(200);
        expect.soft(threads.json()[0].storyMatchesCurrent).toBe(true);
        const replacement = repositoryFiles.find((file) => file.path === path)!;
        const publish = publishStory;
        publishStory = async (input) => {
          expect(input.files.map((file) => file.path)).toEqual([currentPath]);
          const result = await publish(input);
          repositoryFiles.push(replacement);
          return result;
        };
        pr.draft = true;
        await send("converted_to_draft", 65);
        expect(repositoryFiles[0]?.path).toBe(currentPath);
        expect(repositoryFiles[0]?.content).toContain("status: in-progress");
        await index(head, "", true);
      } else {
        pr.draft = true;
        await send("converted_to_draft", 3);
        expect((await read()).delivery.uncertain).toBe(true);
      }
      pr.merged = true;
      pr.merge_commit_sha = "b".repeat(40);
      pr.merged_at = new Date(Date.parse(created) + 68000).toISOString();
      await send("closed", 68);
      expect(await readFile(file, "utf8")).toBe("local edit");
      expect(repositoryFiles[0]!.content).toContain("status: done");
      await index(head, "", true);
      if (mode === "legacy receipt") {
        await database.db
          .delete(auditEvents)
          .where(
            and(
              eq(auditEvents.workspaceId, workspaceId),
              eq(auditEvents.action, "story.review_observed"),
              sql`metadata->>'state'='merged'`,
            ),
          );
        expect((await read()).delivery.uncertain).toBe(true);
        const result = await app.inject({
          method: "POST",
          headers,
          url: `${base}/stories/retry-review`,
          payload: { path },
        });
        expect(result.statusCode, result.body).toBe(204);
      }
      const list = await app.inject({
        headers,
        url: `${base}/artifacts?type=story&storyWork=true`,
      });
      const detail = async () =>
        (
          await app.inject({
            headers,
            url: `${base}/artifact?path=${currentPath}`,
          })
        ).json().delivery;
      expect
        .soft(
          list
            .json()
            .artifacts.find((s: { path: string }) => s.path === currentPath)
            .delivery.uncertain,
        )
        .toBeUndefined();
      expect.soft((await detail()).uncertain).toBeUndefined();
      if (mode === "implicit" || mode === "independent") {
        if (mode === "independent")
          await database.db.insert(interactiveThreads).values({
            workspaceId,
            createdByUserId: adminId,
            agentProfileId: profile!.id,
            title: "Separate work",
            branch: "other",
            storyPath: path,
            storyArtifactId: "internal-0",
            storyRevision: pinnedRevision,
            storagePath: "other",
            worktreePath: join(worktreePath, "other"),
          });
        const status = mode === "implicit" ? "done" : "in-progress";
        await index("d".repeat(40), "");
        expect((await detail()).status).toBe(status);
        await index("e".repeat(40), "", false, "Refunded");
        expect(await detail()).toMatchObject({ status, scopeChanged: true });
        expect(
          (
            await app.inject({
              headers,
              url: `${base}/artifacts?type=story&storyWork=true`,
            })
          ).json().artifacts[0],
        ).toMatchObject({ delivery: { status }, scopeChanged: true });
        expect(await readFile(file, "utf8")).toBe("local edit");
        return;
      }
      if (mode === "renamed")
        expect((await read()).delivery.status).toBe("in-review");
      const reopen = await app.inject({
        method: "POST",
        headers,
        url: `${base}/stories/delivery`,
        payload: { path: currentPath, baseRevision: head, action: "reopen" },
      });
      expect(reopen.statusCode, reopen.body).toBe(200);
      await index(head, "", true);
      expect((await detail()).status).toBe("in-progress");
    },
    60000,
  );

  async function notifyReview(
    connectionId: string,
    reviewPayload: unknown,
    merged: boolean,
    action?: string,
  ) {
    const deliveryId = crypto.randomUUID();
    await database.db.insert(gitForgeWebhookDeliveries).values({
      connectionId,
      deliveryId,
      event: merged || action ? "pull_request" : "pull_request_rejected",
      checksum: "a".repeat(64),
      rawBody: JSON.stringify({
        number: 1,
        action: action ?? (merged ? "closed" : "reviewed"),
        repository: { id: 7 },
        review: { type: "reject", content: "Needs changes" },
        pull_request: reviewPayload,
      }),
    });
    execFileSync(
      process.execPath,
      [
        "--import",
        "tsx",
        "--input-type=module",
        "-e",
        `
        import {createDatabase} from "@werkli/database";
        import {processForgejoWebhookDelivery} from "./src/service.ts";
        const {db,pool}=createDatabase(process.env.TEST_DATABASE_URL);
        const job=JSON.parse(process.argv[1]);
        for(const attempt of ["review", "redelivery"]){
          await processForgejoWebhookDelivery(db,job,attempt,async()=>{throw new Error()},"unused");
        }
        await pool.end();
      `,
        JSON.stringify({ connectionId, deliveryId }),
      ],
      { cwd: new URL("../../worker/", import.meta.url), timeout: 15000 },
    );
  }
  test.each([
    "stale index",
    "legacy accepted",
    "legacy accepted reset",
    "legacy accepted unlink",
    "legacy accepted replacement",
    "legacy rejected",
    "legacy partial",
    "legacy link ready",
    "legacy link draft",
    "legacy link rejected",
    "legacy converted",
    "legacy closed",
    "pending review",
    "partial",
    "late acceptance",
    "draft",
    "closed",
    "rejected",
    "ready again",
  ])(
    "automatic delivery on a protected context branch: %s",
    async (scenario) => {
      const legacy = scenario.startsWith("legacy");
      const external =
        scenario === "legacy accepted unlink"
          ? await externalFixture()
          : undefined;
      const linked = await external?.update();
      if (external) await external.index(head, "", true);
      const link = scenario.startsWith("legacy link");
      const change =
        scenario === "legacy converted" || scenario === "legacy closed";
      const partial = scenario.endsWith("partial");
      const {
        base,
        headers,
        workspaceId,
        read,
        pr,
        send,
        created,
        mock,
        index,
        repo,
        adminId,
        path,
      } =
        external ??
        (await linkedReviewFixture(
          "github",
          !legacy && !partial && scenario !== "stale index",
          false,
          link,
        ));
      if (legacy) {
        await index("c".repeat(40), "");
        expect((await read()).delivery.status).toBe(
          link ? "not-started" : "in-review",
        );
      }
      const forge = await connectDeliveryForge(workspaceId);
      const other = {
        ...pr,
        number: 4,
        id: 44,
        draft: true,
        html_url: pr.html_url.replace("/3", "/4"),
      };
      if (partial)
        await linkSecondRequest(
          workspaceId,
          adminId,
          repo.id,
          path,
          other.html_url,
        );
      let accepted = false;
      let rejected = false;
      let reviewPayload: unknown;
      const acceptedRevision = "e".repeat(40);
      await database.db
        .update(workspaces)
        .set({ contextPublicationMode: "forge_review" })
        .where(eq(workspaces.id, workspaceId));
      const revision = "d".repeat(40);
      const url = "https://git.example/team/context/pulls/1";
      let submissions = 0;
      let proposal: { head: string; body: string } | undefined;
      mock.mockImplementation(async (input, init) => {
        const endpoint = new URL(String(input)).pathname;
        if (endpoint.endsWith("/pulls/3")) return Response.json(pr);
        if (endpoint.includes("/team/app/"))
          return Response.json(partial ? [pr, other] : [pr]);
        if (endpoint.endsWith("/branches/main"))
          return Response.json({ name: "main", protected: true });
        if (init?.method === "POST") {
          submissions++;
          accepted = false;
          proposal = JSON.parse(String(init.body));
        }
        const pull = proposal && {
          id: 1,
          number: 1,
          title: "Delivery",
          html_url: url,
          body: proposal.body,
          head: { ref: proposal.head, sha: revision },
          base: { ref: "main", sha: head },
          state: accepted || rejected ? "closed" : "open",
          merged: accepted,
          merge_commit_sha: accepted ? acceptedRevision : null,
          updated_at: new Date().toISOString(),
        };
        reviewPayload = pull;
        return Response.json(
          endpoint.endsWith("/pulls") && init?.method !== "POST"
            ? pull
              ? [pull]
              : []
            : pull,
        );
      });
      publishStory = async (input) => {
        expect(input.advanceSource).toBe(false);
        expect(input.files[0]!.content).toContain(
          `status: ${submissions ? (["draft", "closed"].includes(scenario) ? "in-progress" : "done") : first}`,
        );
        return { revision, branch: input.branch, filesWritten: 1 };
      };
      const first =
        partial || scenario === "legacy link draft" || change
          ? "in-progress"
          : link || (!legacy && scenario !== "stale index")
            ? "in-review"
            : "done";
      if (link || change) {
        const from = link ? "not-started" : "in-review";
        pr.draft =
          scenario === "legacy link draft" || scenario === "legacy converted";
        if (link) {
          const result = await app.inject({
            method: "POST",
            headers,
            url: `${base}/stories/internal-0/implementation-requests`,
            payload: {
              path,
              baseRevision: head,
              connectionId: repo.id,
              sourceGeneration: 1,
              number: 3,
            },
          });
          expect(result.statusCode, result.body).toBe(200);
        } else await send(pr.draft ? "converted_to_draft" : "closed", 120);
        expect(submissions).toBe(1);
        const list = async () =>
          (
            await app.inject({
              headers,
              url: `${base}/artifacts?type=story&storyWork=true`,
            })
          ).json().artifacts[0];
        const detail = await read();
        expect.soft(detail.delivery.status).toBe(from);
        expect
          .soft(detail.deliveryReview)
          .toMatchObject({ state: "pending", status: first });
        expect
          .soft((await list()).delivery)
          .toMatchObject({ status: from, pending: true });
        if (link) expect((await list()).openPr.number).toBe(3);
        rejected = scenario === "legacy link rejected";
        accepted = !rejected;
        expect((await read()).deliveryReview.state).toBe(
          accepted ? "merged" : "closed",
        );
        await notifyReview(forge.id, reviewPayload, accepted, "closed");
        expect.soft((await read()).delivery.status).toBe(from);
        if (accepted) {
          await index(acceptedRevision, `delivery: {status: ${first}}`);
          expect((await read()).deliveryHistory[0]).toMatchObject({
            from,
            to: first,
            actor: "Linked review",
          });
        }
        expect((await list()).delivery.status).toBe(accepted ? first : from);
        return;
      }
      if (first === "in-review") await send("ready_for_review", 1);
      if (["draft", "closed", "rejected", "ready again"].includes(scenario)) {
        const id = crypto.randomUUID();
        pr.draft = scenario !== "closed";
        await send(pr.draft ? "converted_to_draft" : "closed", 2, pr, id);
        const [waiting] = await database.db
          .select()
          .from(gitForgeWebhookDeliveries)
          .where(eq(gitForgeWebhookDeliveries.deliveryId, id));
        expect(waiting).toMatchObject({
          linkedReviewPending: true,
          linkedReviewAttempts: 0,
        });
        expect(submissions).toBe(1);
        if (scenario === "ready again") {
          pr.draft = false;
          await send("ready_for_review", 3);
        }
        rejected = scenario === "rejected";
        accepted = !rejected;
        expect((await read()).deliveryReview.state).toBe(
          rejected ? "closed" : "merged",
        );
        await notifyReview(forge.id, reviewPayload, accepted, "closed");
        if (accepted)
          await index(acceptedRevision, "delivery: {status: in-review}");
        await database.db
          .update(gitForgeWebhookDeliveries)
          .set({ linkedReviewRetryAt: new Date() })
          .where(eq(gitForgeWebhookDeliveries.deliveryId, id));
        await vi.waitFor(
          async () => {
            const [receipt] = await database.db
              .select()
              .from(gitForgeWebhookDeliveries)
              .where(eq(gitForgeWebhookDeliveries.deliveryId, id));
            expect(receipt?.linkedReviewPending).toBe(false);
          },
          { timeout: 20000, interval: 250 },
        );
        if (rejected || scenario === "ready again") {
          expect(submissions).toBe(1);
          expect((await read()).delivery.status).toBe(
            rejected ? "in-progress" : "in-review",
          );
        } else {
          expect(submissions).toBe(2);
          expect((await read()).deliveryReview).toMatchObject({
            state: "pending",
            status: "in-progress",
          });
        }
        return;
      }
      pr.merged = true;
      pr.merge_commit_sha = "b".repeat(40);
      pr.merged_at = new Date(Date.parse(created) + 2000).toISOString();
      const id = crypto.randomUUID();
      if (legacy) {
        pr.merged_at = new Date().toISOString();
        await send("closed", 65, pr, id);
        expect(submissions).toBe(1);
        const detail = await read();
        if (partial) {
          expect(detail.delivery.status).toBe("in-review");
          expect(detail.deliveryReview).toMatchObject({
            state: "pending",
            status: "in-progress",
          });
          accepted = true;
          expect((await read()).deliveryReview.state).toBe("merged");
          await notifyReview(forge.id, reviewPayload, true, "closed");
          await index(acceptedRevision, "delivery: {status: in-progress}");
          expect((await read()).deliveryHistory[0]).toMatchObject({
            from: "in-review",
            to: "in-progress",
            actor: "Merged request #3",
          });
          return;
        }
        expect.soft(detail.delivery.status).toBe("in-review");
        expect
          .soft(detail.deliveryReview)
          .toMatchObject({ state: "pending", status: "done" });
        expect.soft(detail.deliveryHistory[0]).toMatchObject({
          from: "in-review",
          to: "in-review",
          mergeOutcome: "requires-review",
        });
        const list = async () =>
          (
            await app.inject({
              headers,
              url: `${base}/artifacts?type=story&storyWork=true`,
            })
          ).json().artifacts[0].delivery;
        expect
          .soft(await list())
          .toMatchObject({ status: "in-review", pending: true });
        mock.mockRejectedValueOnce(new Error("host unavailable"));
        expect((await read()).delivery.status).toBe("in-review");
        mock.mockRejectedValueOnce(new Error("host unavailable"));
        expect(await list()).toMatchObject({
          status: "in-review",
          uncertain: true,
          pending: true,
        });
        accepted = scenario.startsWith("legacy accepted");
        rejected = !accepted;
        expect((await read()).deliveryReview.state).toBe(
          accepted ? "merged" : "closed",
        );
        await notifyReview(forge.id, reviewPayload, accepted, "closed");
        expect((await read()).delivery.status).toBe("in-review");
        if (accepted) {
          await index(acceptedRevision, "delivery: {status: done}");
          const indexed = await read();
          expect(indexed.delivery.status).toBe("done");
          expect(indexed.deliveryHistory[0]).toMatchObject({
            from: "in-review",
            to: "done",
            actor: "Merged request #3",
          });
          expect((await list()).status).toBe("done");
          if (scenario === "legacy accepted reset")
            await index("8".repeat(40), "delivery: {status: not-started}");
          await index("f".repeat(40), "");
          if (external)
            expect(
              (await external.update(linked!.json().linkId)).statusCode,
            ).toBe(200);
          if (scenario === "legacy accepted replacement")
            await database.db
              .update(repositoryConnections)
              .set({ sourceGeneration: 2 })
              .where(eq(repositoryConnections.id, repo.id));
          if (scenario !== "legacy accepted") {
            expect((await read()).delivery.status).not.toBe("done");
            expect((await list()).status).not.toBe("done");
            await index("9".repeat(40), "", false, "Refunded");
            expect((await read()).delivery.status).not.toBe("done");
            expect((await list()).status).not.toBe("done");
            return;
          }
          expect.soft((await read()).delivery.status).toBe("done");
          expect.soft((await list()).status).toBe("done");
          await index("9".repeat(40), "", false, "Refunded");
          expect((await read()).delivery).toMatchObject({
            status: "done",
            scopeChanged: true,
          });
          expect((await list()).status).toBe("done");
        } else expect((await list()).status).toBe("in-review");
        expect((await list()).pending).toBeUndefined();
        expect(submissions).toBe(1);
        return;
      }
      if (scenario !== "stale index") {
        await send("closed", 2, pr, id, scenario === "partial" ? 202 : 503);
        if (scenario === "late acceptance")
          await database.db
            .update(gitForgeWebhookDeliveries)
            .set({ linkedReviewRetryAt: new Date(Date.now() + 60000) })
            .where(eq(gitForgeWebhookDeliveries.deliveryId, id));
        if (scenario === "partial") await send("closed", 2);
        expect(submissions).toBe(1);
        accepted = true;
        expect((await read()).deliveryReview.state).toBe("merged");
        if (scenario !== "late acceptance")
          await notifyReview(forge.id, reviewPayload, true);
        await index(acceptedRevision, `delivery: {status: ${first}}`);
        expect((await read()).delivery.status).toBe(first);
        if (scenario === "late acceptance") {
          await send("closed", 2, pr, id, 503);
          expect(submissions).toBe(1);
          await notifyReview(forge.id, reviewPayload, true);
        }
        if (scenario === "partial") await send("closed", 65, other);
        await vi.waitFor(() => expect(submissions).toBe(2), {
          timeout: 20000,
          interval: 250,
        });
        await send("closed", 2);
        expect((await read()).deliveryReview).toMatchObject({
          state: "pending",
          status: "done",
        });
        expect(submissions).toBe(2);
        return;
      }
      const context = and(
        eq(repositoryConnections.workspaceId, workspaceId),
        eq(repositoryConnections.kind, "context"),
      );
      await database.db
        .update(repositoryConnections)
        .set({ currentRevision: "f".repeat(40) })
        .where(context);
      await send("closed", 2, pr, id, 503);
      expect(submissions).toBe(0);
      await database.db
        .update(repositoryConnections)
        .set({ currentRevision: head })
        .where(context);
      await vi.waitFor(() => expect(submissions).toBe(1), {
        timeout: 15000,
        interval: 250,
      });
      await send("closed", 2);
      await send("closed", 2);
      expect(await read()).toMatchObject({
        delivery: { status: "in-review" },
        deliveryReview: { state: "pending", status: "done", url },
      });
      expect((await read()).deliveryHistory[0].mergeOutcome).toBe(
        "requires-review",
      );
      expect(submissions).toBe(1);
    },
    60000,
  );

  test.each(["github", "gitlab", "forgejo"] as const)(
    "a verified merge on %s updates only delivery and cannot finish reopened work",
    async (provider) => {
      const { read, index, path, headers, base, send, pr, created, writes } =
        await linkedReviewFixture(provider);
      if (provider === "github") {
        await index(
          "c".repeat(40),
          "werkli_version: 1\nrelationships: []\ndelivery: { status: in-review }",
          false,
          "Paid",
          "proposed",
          "Payments",
        );
        expect((await read()).delivery.scopeChanged).toBeUndefined();
      }
      const content = repositoryFiles[0]!.content;
      pr.merged = true;
      pr.merge_commit_sha = "b".repeat(40);
      pr.merged_at = new Date(Date.parse(created) + 2000).toISOString();
      await send("closed", 2);
      expect(repositoryFiles[0]!.content).toBe(
        content.replace("status: in-review", "status: done"),
      );
      await index(head, "", true);
      expect((await read()).deliveryHistory[0]).toMatchObject({
        actor: "Merged request #3",
        to: "done",
      });
      const result = await app.inject({
        method: "POST",
        url: `${base}/stories/delivery`,
        headers,
        payload: { path, baseRevision: head, action: "reopen" },
      });
      expect(result.statusCode, result.body).toBe(200);
      await index(head, "", true);
      await send("closed", 120);
      expect((await read()).delivery.status).toBe("in-progress");
      expect(writes()).toBe(4);
    },
    60000,
  );

  test("inferred review survives a scope edit without using stale requests for completion", async () => {
    const { index, read, headers, base, send, pr, created, writes } =
      await linkedReviewFixture("github");
    await index("d".repeat(40), "");
    expect((await read()).delivery.status).toBe("in-review");
    await index("e".repeat(40), "", false, "Refunded");
    expect((await read()).delivery).toMatchObject({
      status: "in-review",
      scopeChanged: true,
    });
    const list = await app.inject({
      headers,
      url: `${base}/artifacts?type=story&storyWork=true`,
    });
    expect(list.json().artifacts[0]).toMatchObject({
      scopeChanged: true,
      delivery: { status: "in-review" },
    });
    pr.merged = true;
    pr.merge_commit_sha = "b".repeat(40);
    pr.merged_at = new Date(Date.parse(created) + 120000).toISOString();
    await send("closed", 120);
    expect(writes()).toBe(2);
    expect((await read()).delivery).toMatchObject({
      status: "in-review",
      scopeChanged: true,
    });
  }, 60000);

  test("retained legacy delivery shows pending verification in the Board and details", async () => {
    const { update, retry, index, read, pr, mock, headers, base } =
      await externalFixture(4);
    await index("d".repeat(40), "");
    await index("e".repeat(40), "", false, "Refunded");
    const other = {
      ...pr,
      number: 4,
      id: 44,
      html_url: pr.html_url.replace("/3", "/4"),
    };
    mock
      .mockResolvedValueOnce(Response.json(other))
      .mockRejectedValueOnce(new Error("offline"));
    expect((await update()).json().deliveryPending).toBe(true);
    const list = await app.inject({
      headers,
      url: `${base}/artifacts?type=story&storyWork=true`,
    });
    const expected = { status: "in-review", uncertain: true };
    expect(list.json().artifacts[0].delivery).toMatchObject(expected);
    expect((await read()).delivery).toMatchObject(expected);
    mock.mockImplementation(async (input) =>
      Response.json(String(input).endsWith("/pulls/4") ? other : [pr, other]),
    );
    expect((await retry()).statusCode).toBe(204);
    expect((await read()).delivery.uncertain).toBeUndefined();
  }, 60000);

  test.each(["current", "untagged", "replaced source"])(
    "a failed merge cannot restore legacy completion after a scope edit: %s",
    async (mode) => {
      const { update, index, read, pr, send, repo, workspaceId } =
        await externalFixture();
      const linked = await update();
      await index(head, "", true);
      await index("d".repeat(40), "");
      pr.merged = true;
      pr.merge_commit_sha = "b".repeat(40);
      pr.merged_at = new Date().toISOString();
      publishStory = async () => {
        throw new Error("offline");
      };
      await send("closed", 65, pr, crypto.randomUUID(), 503);
      expect((await read()).delivery.status).toBe("in-review");
      if (mode === "untagged")
        await database.db
          .update(auditEvents)
          .set({ metadata: sql`metadata - 'linkId'` })
          .where(
            and(
              eq(auditEvents.workspaceId, workspaceId),
              inArray(auditEvents.action, [
                "story.merge_observed",
                "pull_request.merged_in_tandem",
              ]),
            ),
          );
      if (mode === "replaced source")
        await database.db
          .update(repositoryConnections)
          .set({ sourceGeneration: 2 })
          .where(eq(repositoryConnections.id, repo.id));
      else expect((await update(linked.json().linkId)).statusCode).toBe(200);
      expect((await read()).delivery.status).toBe("not-started");
      await index("e".repeat(40), "", false, "Refunded");
      expect((await read()).delivery.status).toBe("not-started");
    },
    60000,
  );

  test("an unavailable legacy link keeps the previous delivery through retries", async () => {
    const { index, read, update, retry, headers, base } =
      await externalFixture();
    await index("d".repeat(40), "");
    const publish = publishStory;
    publishStory = async () => {
      throw new Error("offline");
    };
    expect((await update()).json().deliveryPending).toBe(true);
    expect((await read()).delivery).toMatchObject({
      status: "not-started",
      uncertain: true,
    });
    expect(
      (
        await app.inject({
          headers,
          url: `${base}/artifacts?type=story&storyWork=true`,
        })
      ).json().artifacts[0].delivery.status,
    ).toBe("not-started");
    publishStory = publish;
    expect((await retry()).statusCode).toBe(204);
    await index(head, "", true);
    expect((await read()).delivery.status).toBe("in-review");
  }, 60000);

  test("a failed signed legacy draft transition keeps review until indexed", async () => {
    const { index, read, send, pr, headers, base } =
      await linkedReviewFixture("github");
    await index("d".repeat(40), "");
    pr.draft = true;
    const publish = publishStory;
    publishStory = async () => {
      throw new Error("offline");
    };
    const id = crypto.randomUUID();
    await send("converted_to_draft", 120, pr, id, 503);
    expect.soft((await read()).delivery.status).toBe("in-review");
    expect
      .soft(
        (
          await app.inject({
            headers,
            url: `${base}/artifacts?type=story&storyWork=true`,
          })
        ).json().artifacts[0].delivery.status,
      )
      .toBe("in-review");
    publishStory = publish;
    await send("converted_to_draft", 120, pr, id);
    await index(head, "", true);
    expect((await read()).delivery.status).toBe("in-progress");
  }, 60000);

  test("a failed legacy partial merge retains review across a scope edit", async () => {
    const {
      index,
      read,
      send,
      pr,
      workspaceId,
      adminId,
      path,
      repo,
      mock,
      headers,
      base,
    } = await linkedReviewFixture("github");
    const other = {
      ...pr,
      number: 4,
      id: 44,
      draft: true,
      html_url: pr.html_url.replace("/3", "/4"),
    };
    await linkSecondRequest(
      workspaceId,
      adminId,
      repo.id,
      path,
      other.html_url,
    );
    mock.mockImplementation(async (input) =>
      Response.json(String(input).endsWith("/pulls/3") ? pr : [pr, other]),
    );
    await index("d".repeat(40), "");
    pr.merged = true;
    pr.merge_commit_sha = "b".repeat(40);
    pr.merged_at = new Date().toISOString();
    publishStory = async () => {
      throw new Error("offline");
    };
    await send("closed", 65, pr, crypto.randomUUID(), 503);
    const detail = await read();
    expect(detail.delivery.status).toBe("in-review");
    expect(detail.deliveryHistory[0].mergeOutcome).toBe("write-failed");
    await index("e".repeat(40), "", false, "Refunded");
    expect((await read()).delivery).toMatchObject({
      status: "in-review",
      scopeChanged: true,
    });
    expect(
      (
        await app.inject({
          headers,
          url: `${base}/artifacts?type=story&storyWork=true`,
        })
      ).json().artifacts[0],
    ).toMatchObject({ delivery: { status: "in-review" }, scopeChanged: true });
  }, 60000);

  test.each([
    "unlink",
    "replacement",
    "reopened",
    "explicit reset",
    "changed criteria",
    "missing original revision",
  ])(
    "a successful legacy merge loses authority after %s",
    async (mode) => {
      const { index, read, update, send, pr, repo, headers, base } =
        await externalFixture();
      const linked = await update();
      await index(head, "", true);
      pr.merged = true;
      pr.merge_commit_sha = "b".repeat(40);
      pr.merged_at = new Date().toISOString();
      await send("closed", 120);
      await index(head, "", true);
      expect((await read()).delivery.status).toBe("done");
      if (mode === "reopened")
        await index("d".repeat(40), "delivery: {status: in-progress}");
      if (mode === "explicit reset")
        await index("d".repeat(40), "delivery: {status: not-started}");
      if (mode === "changed criteria")
        await index(
          "d".repeat(40),
          "delivery: {status: done}",
          false,
          "Changed",
        );
      if (mode === "missing original revision")
        await database.db.delete(indexedContextArtifacts).where(
          inArray(
            indexedContextArtifacts.runId,
            database.db
              .select({ id: contextIndexRuns.id })
              .from(contextIndexRuns)
              .where(
                and(
                  eq(contextIndexRuns.workspaceId, repo.workspaceId),
                  eq(contextIndexRuns.revision, pinnedRevision),
                ),
              ),
          ),
        );
      await index(
        "e".repeat(40),
        "",
        false,
        mode === "changed criteria" ? "Changed" : "Paid",
      );
      if (mode === "unlink")
        expect((await update(linked.json().linkId)).statusCode).toBe(200);
      if (mode === "replacement")
        await database.db
          .update(repositoryConnections)
          .set({ sourceGeneration: 2 })
          .where(eq(repositoryConnections.id, repo.id));
      expect.soft((await read()).delivery.status).not.toBe("done");
      await index("f".repeat(40), "", false, "Refunded");
      expect((await read()).delivery.status).not.toBe("done");
      expect(
        (
          await app.inject({
            headers,
            url: `${base}/artifacts?type=story&storyWork=true`,
          })
        ).json().artifacts[0].delivery.status,
      ).not.toBe("done");
    },
    60000,
  );

  test("a failed legacy write recovers on signed redelivery and initializes verified work", async () => {
    const { index, read, send, pr, headers, base } =
      await linkedReviewFixture("github");
    await index("d".repeat(40), "");
    pr.merged = true;
    pr.merge_commit_sha = "b".repeat(40);
    pr.merged_at = new Date().toISOString();
    const publish = publishStory;
    publishStory = async () => {
      throw new Error("offline");
    };
    const id = crypto.randomUUID();
    await send("closed", 65, pr, id, 503);
    expect((await read()).delivery.status).toBe("in-review");
    publishStory = publish;
    await send("closed", 65, pr, id);
    expect(repositoryFiles[0]?.content).toContain("status: done");
    await index(head, "", true);
    expect((await read()).delivery.status).toBe("done");
    await index("e".repeat(40), "");
    expect((await read()).delivery.status).toBe("done");
    await index("f".repeat(40), "", false, "Refunded");
    expect((await read()).delivery).toMatchObject({
      status: "done",
      scopeChanged: true,
    });
    expect(
      (
        await app.inject({
          headers,
          url: `${base}/artifacts?type=story&storyWork=true`,
        })
      ).json().artifacts[0],
    ).toMatchObject({ delivery: { status: "done" }, scopeChanged: true });
  }, 60000);

  test("verified legacy completion still requires a scope decision after a failed write", async () => {
    const { index, read, headers, path, base, send, pr } =
      await linkedReviewFixture("github");
    const revision = "d".repeat(40);
    await index(revision, "");
    pr.merged = true;
    pr.merge_commit_sha = "b".repeat(40);
    pr.merged_at = new Date().toISOString();
    publishStory = async () => {
      throw new Error("offline");
    };
    await send("closed", 65, pr, crypto.randomUUID(), 503);
    expect((await read()).delivery.status).toBe("in-review");
    const preview = await app.inject({
      method: "POST",
      headers,
      url: `${base}/changes/preview`,
      payload: {
        requestId: crypto.randomUUID(),
        path,
        existing: true,
        baseRevision: revision,
        artifact: {
          id: "internal-0",
          type: "story",
          title: "Checkout",
          status: "approved",
          owners: ["Product"],
          capabilities: ["product"],
          relationships: [],
          markdown:
            "## Description\nCheckout\n\n## Acceptance criteria\n- Refunded\n",
        },
      },
    });
    expect(preview.statusCode, preview.body).toBe(200);
    expect.soft(preview.json().reopenDiff).toBeTruthy();
    await index("e".repeat(40), "", false, "Refunded");
    expect((await read()).delivery).toMatchObject({
      status: "in-review",
      scopeChanged: true,
    });
    const list = await app.inject({
      headers,
      url: `${base}/artifacts?type=story&storyWork=true`,
    });
    expect(list.json().artifacts[0]).toMatchObject({
      scopeChanged: true,
      delivery: { status: "in-review" },
    });
  }, 60000);

  test("merging a request for the previous specification leaves the Story in review", async () => {
    const { read, index, send, pr, writes } =
      await linkedReviewFixture("github");
    await index(
      "c".repeat(40),
      "delivery: {status: in-review}",
      false,
      "Refunded",
    );
    expect((await read()).deliveryHistory[0]).toMatchObject({
      scopeChanged: true,
    });
    pr.merged = true;
    pr.merge_commit_sha = "b".repeat(40);
    pr.merged_at = new Date(Date.now() + 60000).toISOString();
    await send("closed", 120);
    const result = await read();
    expect(result.delivery).toMatchObject({
      status: "in-review",
      scopeChanged: true,
    });
    expect(writes()).toBe(2);
  }, 60000);

  test("a late first receipt cannot finish a manually reopened Story", async () => {
    const { read, index, path, headers, base, send, pr, created, writes } =
      await linkedReviewFixture("github");
    for (const action of ["done", "reopen"]) {
      const response = await app.inject({
        method: "POST",
        url: `${base}/stories/delivery`,
        headers,
        payload: { path, baseRevision: head, action, confirmOpenWork: true },
      });
      expect(response.statusCode, response.body).toBe(200);
      await index(head, "", true);
    }
    pr.merged = true;
    pr.merge_commit_sha = "b".repeat(40);
    pr.merged_at = new Date(Date.parse(created) + 2000).toISOString();
    await send("closed", 120);
    expect((await read()).delivery.status).toBe("in-progress");
    expect(writes()).toBe(4);
  }, 60000);

  test.each(["github", "forgejo", "gitlab"] as const)(
    "linked %s review events publish Story delivery once",
    async (provider) => {
      const {
        read,
        path,
        headers,
        base,
        send,
        accepted,
        mock,
        pr,
        ready,
        created,
        writes,
      } = await linkedReviewFixture(provider);
      const completedWhileOpen = provider === "github";
      if (!completedWhileOpen) {
        await send("closed", 2);
        await accepted("in-progress");
      }
      const result = await app.inject({
        method: "POST",
        url: `${base}/stories/delivery`,
        headers,
        payload: {
          action: "done",
          path,
          baseRevision: head,
          confirmOpenWork: true,
        },
      });
      expect(result.statusCode, result.body).toBe(200);
      await accepted("done");
      const manualWrites = completedWhileOpen ? 3 : 4;
      if (!completedWhileOpen) await send("closed", 2);
      expect(writes()).toBe(manualWrites);
      const manual =
        (Date.parse((await read()).deliveryHistory[0].at) -
          Date.parse(created)) /
        1000;
      const reopened = manual + 10;
      const retryCurrent = async () => {
        const response = await app.inject({
          method: "POST",
          headers,
          url: `${base}/stories/retry-review`,
          payload: { path },
        });
        expect(response.statusCode, response.body).toBe(204);
        expect((await read()).delivery.uncertain).toBeUndefined();
      };
      mock.mockResolvedValueOnce(
        Response.json([
          {
            ...pr,
            state: provider === "gitlab" ? "opened" : "open",
            updated_at: new Date(
              Date.parse(created) + reopened * 1000,
            ).toISOString(),
          },
        ]),
      );
      await send("closed", manual - 10);
      expect((await read()).delivery).toMatchObject({
        status: "done",
        uncertain: true,
      });
      await send(ready, 1);
      await send("reopened", manual - 20);
      expect((await read()).delivery).toMatchObject({
        status: "done",
        uncertain: true,
      });
      expect(writes()).toBe(manualWrites);
      pr.state = provider === "gitlab" ? "opened" : "open";
      pr.updated_at = new Date(
        Date.parse(created) + 1000 * reopened,
      ).toISOString();
      await retryCurrent();
      expect((await read()).delivery.status).toBe("done");
      if (provider === "github") {
        pr.updated_at = new Date(
          Date.parse(created) + (reopened + 2) * 1000,
        ).toISOString();
        mock.mockResolvedValueOnce(Response.json([{ ...pr }]));
        await send("reopened", reopened + 1);
        expect((await read()).delivery.uncertain).toBe(true);
        pr.updated_at = new Date(
          Date.parse(created) + (reopened + 2) * 1000,
        ).toISOString();
        await retryCurrent();
      } else await send("reopened", reopened);
      await accepted("in-review");
      expect((await read()).delivery.uncertain).toBeUndefined();
      await send("reopened", reopened);
      await send("closed", 2);
      expect((await read()).delivery.status).toBe("in-review");
      await send("closed", provider === "github" ? reopened + 2 : reopened);
      expect((await read()).delivery).toMatchObject({
        status: "in-review",
        uncertain: true,
      });
      expect(writes()).toBe(manualWrites + 1);
      pr.state = provider === "gitlab" ? "opened" : "open";
      await retryCurrent();
      expect(writes()).toBe(manualWrites + 1);
    },
    60000,
  );

  async function connectDeliveryForge(workspaceId: string) {
    const key = Buffer.alloc(32, 7).toString("base64");
    const [forge] = await database.db
      .insert(gitForgeConnections)
      .values({
        workspaceId,
        baseUrl: "https://git.example",
        apiTokenEncrypted: encryptRepositoryCredential(
          { token: "test-token" },
          key,
        ),
        webhookSecretEncrypted: encryptRepositoryCredential(
          { token: "test-webhook" },
          key,
        ),
        accountId: 7,
        accountUsername: "platform",
        managed: true,
      })
      .returning();
    await database.db
      .update(repositoryConnections)
      .set({
        gitForgeConnectionId: forge!.id,
        fullName: "team/context",
        externalRepositoryId: 7,
        defaultBranch: "main",
      })
      .where(
        and(
          eq(repositoryConnections.workspaceId, workspaceId),
          eq(repositoryConnections.kind, "context"),
        ),
      );
    return forge!;
  }

  test.each(["in-progress", "reopen"])(
    "board action %s assigns only unassigned Stories",
    async (action) => {
      const { index, headers, path, base, read, workspaceId } =
        await deliveryFixture();
      const status = action === "reopen" ? "done" : "not-started";
      await index(
        pinnedRevision,
        `delivery: {status: ${status}, assignees: ["@lin@remote.example"]}`,
      );
      const coordinator = { origin, cookie: await signIn("other@example.com") };
      const [other] = await database.db
        .select()
        .from(users)
        .where(eq(users.email, "other@example.com"));
      await database.db
        .insert(workspaceMemberships)
        .values({ workspaceId, userId: other!.id, roles: ["viewer"] });
      let pushes = 0;
      publishStory = async (input) => {
        repositoryFiles = input.files;
        head = String(++pushes).repeat(40);
        return {
          revision: head,
          branch: input.branch,
          filesWritten: input.files.length,
        };
      };
      const move = (baseRevision: string, actor = headers) =>
        app.inject({
          method: "POST",
          url: `${base}/stories/delivery`,
          headers: actor,
          payload: { path, action, baseRevision, assignIfUnassigned: true },
        });
      expect((await move(head, coordinator)).statusCode).toBe(403);
      await database.db
        .update(workspaceMemberships)
        .set({ roles: ["engineer"] })
        .where(eq(workspaceMemberships.userId, other!.id));
      const result = await move(head);
      expect(result.statusCode, result.body).toBe(200);
      expect(repositoryFiles[0]!.content).toContain("@lin@remote.example");
      await index(head, "", true);
      expect((await read()).delivery).toEqual({
        status: "in-progress",
        assignees: ["@ada@team.example"],
      });
      expect((await move(pinnedRevision, coordinator)).statusCode).toBe(409);
      await index(
        "e".repeat(40),
        `delivery: {status: ${status}, assignees: ["@ada@team.example", "@lin@remote.example"]}`,
      );
      expect((await move(head, coordinator)).statusCode).toBe(200);
      expect(repositoryFiles[0]!.content).toContain("@lin@remote.example");
      await index(head, "", true);
      expect((await read()).delivery).toEqual({
        status: "in-progress",
        assignees: ["@ada@team.example"],
      });
    },
    45000,
  );

  async function activeImplementation(
    workspaceId: string,
    adminId: string,
    path: string,
    inferred: string,
  ) {
    const [profile] = await database.db
      .insert(workspaceAgentProfiles)
      .values({
        workspaceId,
        createdByUserId: adminId,
        scope: "workspace_bot",
        name: "Implementation",
        provider: "fixture",
        model: "fixture",
      })
      .returning();
    await database.db.insert(interactiveThreads).values({
      workspaceId,
      createdByUserId: adminId,
      agentProfileId: profile!.id,
      title: "Implementation",
      branch: "topic",
      storyPath: path,
      storyArtifactId: inferred,
      storyRevision: pinnedRevision,
      storagePath: "unused",
      worktreePath: "unused",
      status: "active",
    });
  }
  test.each(["anchor", "reset", "scope"])(
    "Board placement uses an inferred %s",
    async (scenario) => {
      const { index, workspaceId, adminId, path, headers, base, read } =
        await deliveryFixture("approved", { alpha: "not-started" });
      await index(
        pinnedRevision,
        scenario === "anchor" ? "delivery: {status: not-started}" : "",
      );
      const inferred = scenario === "anchor" ? "alpha" : "internal-0";
      if (scenario === "anchor")
        await database.db
          .update(indexedContextArtifacts)
          .set({ properties: {} })
          .where(eq(indexedContextArtifacts.stableId, inferred));
      await activeImplementation(
        workspaceId,
        adminId,
        scenario === "anchor" ? "context/product/stories/alpha.md" : path,
        inferred,
      );
      const list = async () =>
        (
          await app.inject({
            headers,
            url: `${base}/artifacts?type=story&storyWork=true`,
          })
        ).json().artifacts;
      const [alpha, source] = await list();
      expect((scenario === "anchor" ? alpha : source).delivery.status).toBe(
        "in-progress",
      );
      if (scenario === "scope") {
        await index("b".repeat(40), "werkli_version: 1\nrelationships: []");
        expect((await read()).delivery.status).toBe("in-progress");
        await index("c".repeat(40), "", false, "Refunded");
        expect((await read()).delivery).toMatchObject({
          scopeChanged: true,
          status: "in-progress",
        });
        expect(
          (await list()).find((item: { id: string }) => item.id === inferred),
        ).toMatchObject({
          scopeChanged: true,
          delivery: { status: "in-progress" },
        });
        return;
      }
      publishStory = async (input) => {
        repositoryFiles = input.files;
        head = "e".repeat(40);
        return { revision: head, branch: input.branch, filesWritten: 1 };
      };
      const moved = await app.inject({
        method: "POST",
        headers,
        url: `${base}/stories/delivery`,
        payload: {
          path,
          baseRevision: pinnedRevision,
          action: scenario === "anchor" ? "in-progress" : "not-started",
          placement: {
            version: source.priority.version,
            anchor: "alpha",
            anchorVersion: alpha.priority.version,
            side: "before",
          },
        },
      });
      expect(moved.statusCode, moved.body).toBe(200);
      await index(head, "", true);
      expect(
        (await list()).find((item: { id: string }) => item.id === "internal-0")
          .priority,
      ).toMatchObject({ position: 1, version: moved.json().placementVersion });
    },
    30000,
  );

  test.each([false, true])(
    "a lost push response places a Story once and Undo restores its neighbors, skipped revision: %s",
    async (skip) => {
      const { index, headers, base, path } = await deliveryFixture("approved", {
        alpha: "not-started",
        delta: "not-started",
        first: "in-review",
        last: "in-review",
      });
      await index(pinnedRevision, "delivery: {status: not-started}");
      const other = { origin, cookie: await signIn() };
      const list = async (actor = headers) => {
        const response = await app.inject({
          headers: actor,
          url: `${base}/artifacts?type=story&storyWork=true`,
        });
        return (
          response.json().artifacts as {
            id: string;
            priority: { version: string; position: number };
          }[]
        ).sort((a, b) => a.priority.position - b.priority.position);
      };
      const initial = await list();
      const version = (id: string) =>
        initial.find((row) => row.id === id)!.priority.version;
      const root = await mkdtemp(join(tmpdir(), "placement-"));
      onTestFinished(() => rm(root, { recursive: true, force: true }));
      const git = (...args: string[]) =>
        execFileSync(
          "git",
          ["-c", "user.name=Ada", "-c", "user.email=ada@example.com", ...args],
          { cwd: root, encoding: "utf8" },
        ).trim();
      git("init", "-q", "-b", "main");
      await mkdir(join(root, "context/product/stories"), { recursive: true });
      let pushes = 0;
      publishStory = async (input) => {
        pushes++;
        await writeFile(join(root, path), input.files[0]!.content);
        git("add", path);
        git("commit", "-qm", input.message);
        head = git("rev-parse", "HEAD");
        repositoryFiles = [
          { path, content: git("show", `HEAD:${path}`) + "\n" },
        ];
        throw new Error("Lost response after push");
      };
      const change = (undo = false) =>
        app.inject({
          method: "POST",
          headers,
          url: `${base}/stories/delivery`,
          payload: {
            path,
            baseRevision: undo ? head : pinnedRevision,
            action: undo ? "undo" : "in-review",
            ...(!undo && {
              placement: {
                version: version("internal-0"),
                side: "after",
                anchor: "first",
                anchorVersion: version("first"),
              },
            }),
          },
        });
      const moved = await change();
      expect(moved.statusCode, moved.body).toBe(200);
      expect(repositoryFiles[0]!.content).toContain("status: in-review");
      if (skip) {
        git("commit", "--allow-empty", "-qm", "Unrelated change");
        await index(git("rev-parse", "HEAD"), "delivery: {status: in-review}");
      } else await index(head, "", true);
      expect((await change()).statusCode).toBe(409);
      expect(pushes).toBe(1);
      expect((await list(other)).map((row) => row.id)).toEqual([
        "alpha",
        "delta",
        "first",
        "internal-0",
        "last",
      ]);
      const undo = await change(true);
      expect(undo.statusCode, undo.body).toBe(200);
      await index(head, "", true);
      expect(repositoryFiles[0]!.content).toContain("status: not-started");
      expect((await list()).map((row) => row.id)).toEqual(
        initial.map((row) => row.id),
      );
      const stale = await change();
      expect(stale.statusCode).toBe(409);
      expect(stale.json().error.message).toMatch(/Administrator.*number 2/);
      expect(pushes).toBe(2);
      const restored = await list(other);
      const again = await app.inject({
        method: "POST",
        headers,
        url: `${base}/stories/delivery`,
        payload: {
          path,
          action: "in-review",
          baseRevision: head,
          placement: {
            version: restored[1]!.priority.version,
            side: "before",
            anchor: "last",
            anchorVersion: version("last"),
          },
        },
      });
      expect(again.statusCode, again.body).toBe(200);
      await index(head, "", true);
      const reorder = await app.inject({
        method: "POST",
        headers: other,
        url: `${base}/stories/priority`,
        payload: {
          id: "internal-0",
          version: again.json().placementVersion,
          status: "in-review",
          side: "after",
          anchor: "last",
        },
      });
      expect(reorder.statusCode, reorder.body).toBe(200);
      expect((await change(true)).statusCode).toBe(409);
      expect(pushes).toBe(3);
      expect((await list()).at(-1)?.id).toBe("internal-0");
      expect(git("show", `HEAD:${path}`)).toContain("status: in-review");
    },
    30000,
  );

  test("get_artifact shows permitted Story delivery and active Assignees", async () => {
    const { index, headers, path, base } = await deliveryFixture();
    await index(
      pinnedRevision,
      `delivery: {status: done, assignees: ["@ada@team.example", "@lin@remote.example"]}`,
    );
    const response = await app.inject({
      method: "POST",
      headers,
      url: `${base}/mcp`,
      payload: {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "get_artifact", arguments: { idOrPath: path } },
      },
    });
    expect(response.statusCode, response.body).toBe(200);
    expect(
      JSON.parse(response.json().result.content[0].text).artifact.delivery,
    ).toEqual({ status: "done", assignees: ["@ada@team.example"] });
  }, 30000);

  test("deleting an account ends its assignments before retiring the Handle", async () => {
    const { index, workspaceId, read } = await deliveryFixture();
    const email = "other@example.com";
    const cookie = await signIn(email);
    const [account] = await database.db
      .select()
      .from(users)
      .where(eq(users.email, email));
    const userId = account!.id;
    await database.db
      .insert(workspaceMemberships)
      .values({ workspaceId, userId, roles: ["viewer"] });
    await database.db.insert(federationHandles).values({
      handle: "sam",
      userId,
      personalActorId: crypto.randomUUID(),
      origin: "https://team.example",
      enabled: false,
      signingKeyEncrypted: "",
    });
    await index(
      pinnedRevision,
      `delivery: {status: in-review, assignees: ["@sam@team.example"]}`,
    );
    expect((await deleteAccount(cookie, email)).statusCode).toBe(204);
    expect(await read()).toMatchObject({
      delivery: { assignees: [] },
      deliveryCleanup: ["@sam@team.example"],
      deliveryHistory: [{ cause: "departure", removed: ["@sam@team.example"] }],
    });
  }, 30000);

  test("Undo reverses the actor's latest manual delivery change and refuses intervening edits", async () => {
    const { index, headers, path, base, read, workspaceId } =
      await deliveryFixture();
    await index(pinnedRevision, "delivery: {status: not-started}");
    const other = { origin, cookie: await signIn("other@example.com") };
    const [member] = await database.db
      .select()
      .from(users)
      .where(eq(users.email, "other@example.com"));
    await database.db
      .insert(workspaceMemberships)
      .values({ workspaceId, userId: member!.id, roles: ["engineer"] });
    let pushes = 0;
    publishStory = async (input) => {
      repositoryFiles = input.files;
      head = String(++pushes).repeat(40);
      return {
        revision: head,
        branch: input.branch,
        filesWritten: input.files.length,
      };
    };
    const change = (action: string, baseRevision = head, actor = headers) =>
      app.inject({
        method: "POST",
        url: `${base}/stories/delivery`,
        headers: actor,
        payload: {
          path,
          action,
          baseRevision,
          ...(action === "assign" && { assignees: ["@ada@team.example"] }),
        },
      });
    expect((await change("start")).statusCode).toBe(200);
    await index(head, "", true);
    expect((await change("undo", head, other)).statusCode).toBe(409);
    const undo = await change("undo");
    expect(undo.statusCode, undo.body).toBe(200);
    await index(head, "", true);
    expect(await read()).toMatchObject({
      delivery: { status: "not-started", assignees: [] },
      deliveryHistory: [
        {
          cause: "undo",
          actor: "Administrator",
          removed: ["@ada@team.example"],
        },
        { cause: "start" },
      ],
    });
    expect((await change("undo")).statusCode).toBe(409);
    expect((await change("in-progress")).statusCode).toBe(200);
    await index(head, "", true);
    const before = head;
    expect((await change("in-review", head, other)).statusCode).toBe(200);
    await index(head, "", true);
    expect((await change("undo", before)).statusCode).toBe(409);
    expect((await read()).delivery.status).toBe("in-review");
    expect((await change("assign", before)).statusCode).toBe(200);
    await index(head, "", true);
    expect((await read()).delivery).toMatchObject({
      status: "in-review",
      assignees: ["@ada@team.example"],
    });
    expect((await change("undo")).statusCode).toBe(200);
    await index(head, "", true);
    expect((await read()).delivery).toMatchObject({
      status: "in-review",
      assignees: [],
    });
    expect(pushes).toBe(6);
  }, 45000);

  test("Story Assignees change independently of progress and ownership", async () => {
    const { index, headers, workspaceId, path, base, read } =
      await deliveryFixture();
    await index(
      pinnedRevision,
      `delivery: {status: not-started, assignees: ["@lin@remote.example"]}`,
    );
    const viewer = { origin, cookie: await signIn("other@example.com") };
    const [member] = await database.db
      .select()
      .from(users)
      .where(eq(users.email, "other@example.com"));
    const userId = member!.id;
    await database.db.insert(federationHandles).values({
      handle: "sam",
      userId,
      personalActorId: crypto.randomUUID(),
      origin: "https://team.example",
      enabled: false,
      signingKeyEncrypted: "",
    });
    const ada = "@ada@team.example";
    const sam = "@sam@team.example";
    const assign = (
      assignees: string[],
      actor = headers,
      baseRevision = head,
    ) =>
      app.inject({
        method: "POST",
        url: `${base}/stories/delivery`,
        headers: actor,
        payload: { path, action: "assign", assignees, baseRevision },
      });
    expect((await assign([sam])).statusCode).toBe(422);
    await database.db
      .insert(workspaceMemberships)
      .values({ workspaceId, userId, roles: ["viewer"] });
    let pushes = 0;
    publishStory = async (input) => {
      repositoryFiles = input.files;
      head = String(++pushes).repeat(40);
      return {
        revision: head,
        branch: input.branch,
        filesWritten: input.files.length,
      };
    };
    const result = await assign([ada, sam]);
    expect(result.statusCode, result.body).toBe(200);
    expect(repositoryFiles[0]!.content).toContain("@lin@remote.example");
    await index(head, "", true);
    expect(await read()).toMatchObject({
      delivery: { status: "not-started", assignees: [ada, sam] },
      artifact: { owners: ["Product"] },
      deliveryHistory: [
        {
          actor: "Administrator",
          cause: "assign",
          at: expect.any(String),
          added: [ada, sam],
          removed: [],
        },
      ],
    });
    const asViewer = async () =>
      (
        await app.inject({
          url: `${base}/artifact?path=${path}`,
          headers: viewer,
        })
      ).json();
    expect((await asViewer()).assignedBy).toBe("Administrator");
    expect((await read()).assignedBy).toBeUndefined();
    expect((await assign([], viewer)).statusCode).toBe(403);
    expect((await assign([ada], headers, pinnedRevision)).statusCode).toBe(409);
    expect((await assign([sam, ada])).statusCode).toBe(200);
    expect(pushes).toBe(1);
    expect((await assign([sam])).statusCode).toBe(200);
    expect(repositoryFiles[0]!.content).not.toContain(ada);
    await index(head, "", true);
    expect((await read()).deliveryHistory[0]).toMatchObject({
      removed: [ada],
      added: [],
    });
    expect((await asViewer()).assignedBy).toBe("Administrator");
    expect((await assign([])).statusCode).toBe(200);
    await index(head, "", true);
    expect((await asViewer()).assignedBy).toBeUndefined();
  }, 45000);

  test.each([
    "current",
    "superseded",
    "later addition",
    "other Story",
    "other source",
  ])(
    "a departing Assignee in a Git revision awaiting indexing: %s",
    async (scenario) => {
      const {
        index,
        stage,
        processRevision,
        workspaceId,
        headers,
        base,
        read,
        path,
      } = await deliveryFixture();
      await index(pinnedRevision, "delivery: {status: in-review}");
      const revision = "b".repeat(40);
      const assigned = `delivery: {status: in-review, assignees: ["@sam@team.example"]}`;
      await stage(
        revision,
        scenario === "later addition"
          ? "delivery: {status: in-review}"
          : assigned,
      );
      if (scenario === "other Story") {
        const [file] = repositoryFiles;
        file!.content = file!.content.replace(
          "id: internal-0",
          "id: internal-1",
        );
        await stage(revision, "", true);
      }
      const viewer = { origin, cookie: await signIn("other@example.com") };
      const [member] = await database.db
        .select()
        .from(users)
        .where(eq(users.email, "other@example.com"));
      const userId = member!.id;
      await database.db.insert(federationHandles).values({
        handle: "sam",
        userId,
        personalActorId: crypto.randomUUID(),
        origin: "https://team.example",
        enabled: false,
        signingKeyEncrypted: "",
      });
      const join = () =>
        database.db
          .insert(workspaceMemberships)
          .values({ workspaceId, userId, roles: ["viewer"] });
      await join();
      expect(
        (
          await app.inject({
            method: "DELETE",
            url: `${base}/members/${userId}`,
            headers,
          })
        ).statusCode,
      ).toBe(204);
      await join();
      const next = scenario === "current" ? revision : "c".repeat(40);
      if (next !== revision) {
        await stage(next, `${assigned}\npriority_note: unrelated`);
        if (scenario === "other source") {
          const [repo] = await database.db
            .update(repositoryConnections)
            .set({ sourceGeneration: 2 })
            .where(eq(repositoryConnections.workspaceId, workspaceId))
            .returning();
          await database.db
            .update(repositoryRevisions)
            .set({ sourceGeneration: 2 })
            .where(
              and(
                eq(repositoryRevisions.connectionId, repo!.id),
                eq(repositoryRevisions.revision, next),
              ),
            );
        }
        await processRevision(revision);
        expect((await read()).indexedRevision).toBe(pinnedRevision);
      }
      if (scenario === "superseded") {
        await expect(processRevision(next, false, revision)).rejects.toThrow();
        const [failure] = await database.db
          .select()
          .from(contextIndexRuns)
          .where(
            and(
              eq(contextIndexRuns.workspaceId, workspaceId),
              eq(contextIndexRuns.revision, next),
            ),
          );
        expect(failure).toMatchObject({
          status: "failed",
          errorCode: "context_index_failed",
          retryAt: expect.any(Date),
        });
      }
      await processRevision(next);
      if (scenario === "superseded") await processRevision(next);
      const asViewer = async () =>
        (
          await app.inject({
            url: `${base}/artifact?path=${path}`,
            headers: viewer,
          })
        ).json();
      if (
        scenario === "later addition" ||
        scenario === "other Story" ||
        scenario === "other source"
      ) {
        expect((await read()).delivery.assignees).toEqual([
          "@sam@team.example",
        ]);
        expect((await read()).deliveryHistory).toHaveLength(1);
        return;
      }
      expect((await asViewer()).assignedBy).toBeUndefined();
      expect(await read()).toMatchObject({
        delivery: { assignees: [] },
        deliveryCleanup: ["@sam@team.example"],
        deliveryHistory: [
          { cause: "departure", removed: ["@sam@team.example"] },
          { cause: "git", added: ["@sam@team.example"] },
        ],
      });
      if (scenario !== "superseded") return;
      let writes = 0;
      publishStory = async (input) => {
        expect(input.advanceSource).toBe(true);
        repositoryFiles = input.files;
        head = String(++writes).repeat(40);
        return { revision: head, branch: input.branch, filesWritten: 1 };
      };
      const change = (action: string, actor = headers) =>
        app.inject({
          method: "POST",
          url: `${base}/stories/delivery`,
          headers: actor,
          payload: {
            action,
            path,
            baseRevision: head,
            ...(action === "assign" && { assignees: ["@sam@team.example"] }),
          },
        });
      expect((await change("reconcile", viewer)).statusCode).toBe(403);
      expect((await change("reconcile")).statusCode).toBe(200);
      expect(repositoryFiles[0]!.content).toContain("priority_note: unrelated");
      expect(repositoryFiles[0]!.content).not.toContain("@sam@team.example");
      await index(head, "", true);
      expect((await read()).deliveryHistory).toHaveLength(2);
      expect((await change("assign")).statusCode).toBe(200);
      await index(head, "", true);
      expect(await asViewer()).toMatchObject({
        delivery: { assignees: ["@sam@team.example"] },
        assignedBy: "Administrator",
        deliveryHistory: [
          { cause: "assign" },
          { cause: "departure" },
          { cause: "git" },
        ],
      });
    },
    60000,
  );

  test.each([
    "failed write",
    "index lag",
    "superseded write",
    "no delivery permission",
  ])(
    "a departure survives %s and rejoining until reassignment",
    async (scenario) => {
      const { index, stage, workspaceId, headers, path, base, read } =
        await deliveryFixture();
      const sam = "@sam@team.example";
      await index(
        pinnedRevision,
        `delivery: {status: done, assignees: ["@lin@remote.example"]}`,
      );
      const viewer = { origin, cookie: await signIn("other@example.com") };
      const [member] = await database.db
        .select()
        .from(users)
        .where(eq(users.email, "other@example.com"));
      const userId = member!.id;
      await database.db.insert(federationHandles).values({
        handle: "sam",
        userId,
        personalActorId: crypto.randomUUID(),
        origin: "https://team.example",
        enabled: false,
        signingKeyEncrypted: "",
      });
      const join = () =>
        database.db
          .insert(workspaceMemberships)
          .values({ workspaceId, userId, roles: ["viewer"] });
      await join();
      let offline = false;
      let writes = 0;
      publishStory = async (input) => {
        if (offline) throw new Error("offline");
        repositoryFiles = input.files;
        head = String(++writes).repeat(40);
        return { revision: head, branch: input.branch, filesWritten: 1 };
      };
      const change = (action: string, actor = headers) =>
        app.inject({
          method: "POST",
          url: `${base}/stories/delivery`,
          headers: actor,
          payload: {
            path,
            action,
            baseRevision: head,
            ...(action === "assign" && { assignees: [sam] }),
          },
        });
      expect((await change("assign")).statusCode).toBe(200);
      if (scenario === "superseded write") await stage(head, "", true);
      else if (scenario !== "index lag") await index(head, "", true);
      let removingActor = headers;
      if (scenario === "no delivery permission") {
        const org = await createOrganization(headers.cookie);
        removingActor = { origin, cookie: await signIn("manager@example.com") };
        expect(
          (await setRole(headers.cookie, org, "manager@example.com", "admin"))
            .statusCode,
        ).toBe(200);
        await database.db
          .update(workspaceOwners)
          .set({ userId: null, organizationId: org })
          .where(eq(workspaceOwners.workspaceId, workspaceId));
      }
      offline = scenario !== "no delivery permission";
      const removed = await app.inject({
        method: "DELETE",
        url: `${base}/members/${userId}`,
        headers: removingActor,
      });
      expect(removed.statusCode, removed.body).toBe(204);
      expect(writes).toBe(1);
      offline = true;
      await join();
      if (scenario === "index lag") await index(head, "", true);
      if (scenario === "superseded write")
        await index(
          "c".repeat(40),
          `delivery: {status: done, assignees: ["@lin@remote.example","${sam}"]}\npriority_note: unrelated`,
        );
      const asViewer = async () =>
        (
          await app.inject({
            url: `${base}/artifact?path=${path}`,
            headers: viewer,
          })
        ).json();
      const departed = await asViewer();
      expect(departed.indexedRevision).toBe(head);
      expect(departed.delivery).toEqual({
        status: "done",
        assignees: [],
        ...(scenario === "superseded write" && { scopeChanged: true }),
      });
      expect(departed.assignedBy).toBeUndefined();
      expect(departed.deliveryCleanup).toEqual([sam]);
      expect(departed.deliveryHistory).toMatchObject([
        ...(scenario === "superseded write"
          ? [{ cause: "git", scopeChanged: true }]
          : []),
        {
          cause: "departure",
          actor: expect.any(String),
          at: expect.any(String),
          removed: [sam],
        },
        { cause: "assign", added: [sam] },
      ]);
      expect((await change("reconcile", viewer)).statusCode).toBe(403);
      expect((await change("reconcile")).statusCode).toBe(503);
      offline = false;
      repositoryFiles[0]!.content += "\nIndependent edit\n";
      const retry = await change("reconcile");
      expect(retry.statusCode, retry.body).toBe(200);
      expect(repositoryFiles[0]!.content).toContain("@lin@remote.example");
      expect(repositoryFiles[0]!.content).toContain("Independent edit");
      expect(repositoryFiles[0]!.content).not.toContain(sam);
      await index(head, "", true);
      expect((await read()).deliveryHistory).toEqual([
        expect.objectContaining({
          cause: "git",
          scopeChanged: true,
          added: [],
          removed: [],
        }),
        ...departed.deliveryHistory,
      ]);
      expect((await read()).deliveryCleanup).toBeUndefined();
      expect((await change("assign")).statusCode).toBe(200);
      await index(head, "", true);
      expect(await asViewer()).toMatchObject({
        delivery: { status: "done", assignees: [sam] },
        assignedBy: "Administrator",
      });
    },
    60000,
  );

  test.each([
    "Start work",
    "Start coding",
    "Retry delivery",
    "Reviewed coding",
  ])(
    "%s records Story delivery across sessions",
    async (action) => {
      const coding = action !== "Start work";
      const status = coding ? "proposed" : "approved";
      const { index, headers, path, base, read, workspaceId, adminId } =
        await deliveryFixture(status);
      await index(
        pinnedRevision,
        action === "Start coding" || action === "Reviewed coding"
          ? ""
          : `delivery: {status: not-started, assignees: ["@lin@remote.example"]}`,
      );
      const second = { origin, cookie: await signIn() };
      const root = await mkdtemp(join(tmpdir(), "delivery-"));
      onTestFinished(() => rm(root, { recursive: true, force: true }));
      const git = (...args: string[]) =>
        execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
      git("init", "-q", "-b", "main");
      await mkdir(join(root, "context/product/stories"), { recursive: true });
      repositoryFiles[0]!.content += "\nIndependent Git edit\n";
      await writeFile(join(root, path), repositoryFiles[0]!.content);
      git("add", path);
      git(
        "-c",
        "user.name=Ada",
        "-c",
        "user.email=ada@example.com",
        "commit",
        "-qm",
        "External edit",
      );
      git("clone", "-q", "--bare", ".", "origin.git");
      head = git("rev-parse", "HEAD");
      const original = head;
      publishStory = async (input) => {
        const result = execFileSync(
          process.execPath,
          [
            "--import",
            "tsx",
            "--input-type=module",
            "-e",
            `
        import {publishContextBatch} from "./src/import.ts";
        const [root,input]=JSON.parse(process.argv[1]);
        console.log(JSON.stringify(await publishContextBatch(root,input,true)));
      `,
            JSON.stringify([root, { ...input, url: join(root, "origin.git") }]),
          ],
          { cwd: new URL("../../runner/", import.meta.url), encoding: "utf8" },
        );
        head = git("--git-dir=origin.git", "rev-parse", "main");
        repositoryFiles = [
          {
            path,
            content: git("--git-dir=origin.git", "show", `main:${path}`) + "\n",
          },
        ];
        return JSON.parse(result);
      };
      const change = (action: string) =>
        app.inject({
          method: "POST",
          url: `${base}/stories/delivery`,
          headers,
          payload: { path, action, baseRevision: pinnedRevision },
        });
      if (coding) {
        vi.stubEnv("WERKLI_WORKTREE_ROOT", join(root, "worktrees"));
        onTestFinished(() => {
          vi.unstubAllEnvs();
        });
        const key = Buffer.alloc(32, 7).toString("base64");
        const secret = encryptRepositoryCredential({ token: "local" }, key);
        const [forge] = await database.db
          .insert(gitForgeConnections)
          .values({
            workspaceId,
            provider: "forgejo",
            baseUrl: `file://${root}`,
            accountId: 1,
            accountUsername: "local",
            apiTokenEncrypted: secret,
            webhookSecretEncrypted: secret,
          })
          .returning();
        git("clone", "-q", "--bare", ".", "team/app.git");
        await database.db.insert(repositoryConnections).values({
          workspaceId,
          kind: "primary_application",
          gitForgeConnectionId: forge!.id,
          externalRepositoryId: 1,
          fullName: "team/app",
          defaultBranch: "main",
          ref: "main",
          currentRevision: original,
          url: `file://${root}/team/app.git`,
        });
        await database.db.insert(workspaceAgentProfiles).values({
          workspaceId,
          scope: "workspace_bot",
          name: "Implementation",
          provider: "openai-completions",
          model: "gpt-4o-mini",
          baseUrl: "http://127.0.0.1:1",
          encryptedCredential: secret,
          enabled: true,
          createdByUserId: adminId,
        });
        const threads = `${base}/workbench/threads`;
        const codingRequestId = crypto.randomUUID();
        const viewer = await signIn("other@example.com");
        const [other] = await database.db
          .select()
          .from(users)
          .where(eq(users.email, "other@example.com"));
        await database.db
          .insert(workspaceMemberships)
          .values({ workspaceId, userId: other!.id, roles: ["viewer"] });
        const forbidden = await app.inject({
          method: "POST",
          url: threads,
          headers: { origin, cookie: viewer },
          payload: {
            storyPath: path,
            storyRevision: pinnedRevision,
            codingRequestId,
          },
        });
        expect(forbidden.statusCode).toBe(403);
        const start = (storyPath: string) =>
          app.inject({
            method: "POST",
            url: threads,
            headers,
            payload: {
              storyPath,
              storyRevision: pinnedRevision,
              codingRequestId,
            },
          });
        expect(
          (await start("context/product/stories/missing.md")).statusCode,
        ).toBe(409);
        expect(head).toBe(original);
        const setMode = (contextPublicationMode: "direct" | "forge_review") =>
          database.db
            .update(workspaces)
            .set({ contextPublicationMode })
            .where(eq(workspaces.id, workspaceId));
        if (action === "Retry delivery") await setMode("forge_review");
        const reviewUrl = "https://git.example/team/context/pulls/4";
        if (action === "Reviewed coding") {
          await connectDeliveryForge(workspaceId);
          let pull: object | undefined;
          vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
            const endpoint = new URL(url).pathname;
            if (endpoint.endsWith("/branches/main"))
              return Response.json({ name: "main", protected: true });
            if (endpoint.endsWith("/pulls/4")) return Response.json(pull);
            if (init.method === "POST") {
              const { head: branch, body } = JSON.parse(String(init.body));
              const sha = git("--git-dir=origin.git", "rev-parse", branch);
              pull = {
                id: 4,
                number: 4,
                title: "Delivery",
                html_url: reviewUrl,
                head: { ref: branch, sha },
                base: { ref: "main", sha: original },
                body,
                state: "open",
                merged: false,
                merge_commit_sha: null,
                updated_at: new Date().toISOString(),
              };
              return Response.json(pull);
            }
            return Response.json([]);
          });
          onTestFinished(() => {
            vi.unstubAllGlobals();
          });
        }
        const created = await start(path);
        expect(created.statusCode, created.body).toBe(201);
        onTestFinished(() => closeInteractiveSession(created.json().id));
        expect(created.json()).toMatchObject({
          storyPath: path,
          storyRevision: pinnedRevision,
        });
        if (action === "Retry delivery") {
          expect(created.json().deliveryError).toMatch(/review/i);
          expect(head).toBe(original);
          await setMode("direct");
        } else expect(created.json().deliveryError).toBeUndefined();
        const replay = await start(path);
        expect(replay.json().id).toBe(created.json().id);
        if (action === "Reviewed coding") {
          expect(created.json().deliveryReviewUrl, created.body).toBe(
            reviewUrl,
          );
          expect(head).toBe(original);
          expect(await read()).toMatchObject({
            delivery: { status: "not-started", assignees: [] },
            deliveryReview: {
              status: "in-progress",
              state: "pending",
              url: reviewUrl,
            },
          });
          expect(replay.json().deliveryReviewUrl).toBe(reviewUrl);
          return;
        }
        if (action === "Retry delivery")
          expect(replay.json().deliveryError).toBeTruthy();
        else expect(replay.json().deliveryError).toBeUndefined();
        const resume = await app.inject({
          url: `${threads}/${created.json().id}`,
          headers: second,
        });
        expect(resume.json().thread).toMatchObject({ storyPath: path });
        if (action === "Retry delivery") {
          expect(head).toBe(original);
          expect((await change("start")).statusCode).toBe(200);
        }
      } else {
        const start = await change("start");
        expect(start.statusCode, start.body).toBe(200);
      }
      expect(git("--git-dir=origin.git", "log", "-1", "--format=%an %P")).toBe(
        `Administrator ${original}`,
      );
      expect(repositoryFiles[0]!.content).toContain("Independent Git edit");
      if (action !== "Start coding")
        expect(repositoryFiles[0]!.content).toContain("@lin@remote.example");
      await index(head, "", true);
      const result = (
        await app.inject({
          url: `${base}/artifact?path=${path}`,
          headers: second,
        })
      ).json();
      expect(result).toMatchObject({
        artifact: { owners: ["Product"], status },
        delivery: { status: "in-progress", assignees: ["@ada@team.example"] },
        deliveryHistory: [
          {
            cause: action === "Start coding" ? "coding" : "start",
            actor: "Administrator",
            at: expect.any(String),
            from: "not-started",
            to: "in-progress",
          },
        ],
      });
      expect((await read()).delivery).toEqual(result.delivery);
      expect((await change("done")).statusCode).toBe(409);
      if (coding) return;
      await signIn("other@example.com");
      const [member] = await database.db
        .select()
        .from(users)
        .where(eq(users.email, "other@example.com"));
      const userId = member!.id;
      await database.db
        .insert(workspaceMemberships)
        .values({ workspaceId, userId, roles: ["viewer"] });
      await database.db.insert(federationHandles).values({
        handle: "sam",
        userId,
        personalActorId: crypto.randomUUID(),
        origin: "https://team.example",
        enabled: false,
        signingKeyEncrypted: "",
      });
      const sam = "@sam@team.example";
      const assigned = await app.inject({
        method: "POST",
        url: `${base}/stories/delivery`,
        headers,
        payload: {
          path,
          action: "assign",
          assignees: ["@ada@team.example", sam],
          baseRevision: head,
        },
      });
      expect(assigned.statusCode, assigned.body).toBe(200);
      await index(head, "", true);
      expect(git("--git-dir=origin.git", "show", `main:${path}`)).toContain(
        sam,
      );
      const removed = await app.inject({
        method: "DELETE",
        url: `${base}/members/${userId}`,
        headers,
      });
      expect(removed.statusCode, removed.body).toBe(204);
      const published = git("--git-dir=origin.git", "show", `main:${path}`);
      expect(published).not.toContain(sam);
      expect(published).toContain("@lin@remote.example");
      await index(head, "", true);
      expect(await read()).toMatchObject({
        delivery: result.delivery,
        deliveryHistory: [
          { cause: "departure", actor: "Administrator", removed: [sam] },
          { cause: "assign", added: [sam] },
          { cause: "start" },
        ],
      });
    },
    60000,
  );

  test.each([
    ["direct", "start", ""],
    ["forge_review", "start", "early"],
    ["forge_review", "not-started", "reset"],
    ["forge_review", "start", "late"],
    ["forge_review", "start", "skipped"],
    ["forge_review", "start", "stale"],
    ["forge_review", "assign", ""],
    ["forge_review", "assign", "unplaced"],
    ["forge_review", "assign", "combined"],
    ["forge_review", "start", "superseded"],
    ["forge_review", "start", "unplaced"],
    ["forge_review", "start", "delayed"],
    ["forge_review", "reconcile", ""],
  ] as const)(
    "delivery respects %s policy and protected branches across sessions for %s %s",
    async (mode, action, timing) => {
      const placed =
        timing &&
        !["unplaced", "combined", "superseded", "delayed"].includes(timing);
      const reset = timing === "reset";
      const { index, workspaceId, headers, path, base, read, adminId } =
        await deliveryFixture(
          "approved",
          placed
            ? {
                alpha: reset ? "not-started" : "in-progress",
                beta: reset ? "not-started" : "in-progress",
              }
            : {},
        );
      const assigning = action === "assign";
      const replaceTeam = assigning && timing === "unplaced";
      const proposedTeam = replaceTeam ? ["@sam@team.example"] : [];
      if (replaceTeam) {
        await signIn("other@example.com");
        const [peer] = await database.db
          .select()
          .from(users)
          .where(eq(users.email, "other@example.com"));
        await database.db
          .insert(workspaceMemberships)
          .values({ workspaceId, userId: peer!.id, roles: ["engineer"] });
        await database.db.insert(federationHandles).values({
          handle: "sam",
          userId: peer!.id,
          personalActorId: crypto.randomUUID(),
          origin: "https://team.example",
          enabled: false,
          signingKeyEncrypted: "",
        });
      }
      const departing = action === "reconcile";
      const nextStatus = action === "start" ? "in-progress" : "not-started";
      await index(
        pinnedRevision,
        reset
          ? ""
          : departing
            ? `delivery: {status: not-started, assignees: ["@sam@team.example"]}`
            : assigning
              ? `delivery: {status: not-started, assignees: ["${timing === "unplaced" ? "@Ada@Team.Example" : "@ada@team.example"}"]}`
              : "delivery: {status: not-started}",
      );
      if (reset)
        await activeImplementation(workspaceId, adminId, path, "internal-0");
      const second = { origin, cookie: await signIn() };
      const positions = async (actor = second) => {
        const response = await app.inject({
          headers: actor,
          url: `${base}/artifacts?type=story&storyWork=true`,
        });
        return (
          response.json().artifacts as {
            id: string;
            priority: { version: string; position: number };
          }[]
        ).sort((a, b) => a.priority.position - b.priority.position);
      };
      const initial = placed ? await positions() : [];
      const placement = placed
        ? {
            version: initial[2]!.priority.version,
            side: "after",
            anchor: "alpha",
            anchorVersion: initial[0]!.priority.version,
          }
        : undefined;
      const forge = await connectDeliveryForge(workspaceId);
      await database.db
        .update(workspaces)
        .set({ contextPublicationMode: mode })
        .where(eq(workspaces.id, workspaceId));
      const change = () =>
        app.inject({
          method: "POST",
          url: `${base}/stories/delivery`,
          headers,
          payload: {
            path,
            action,
            baseRevision: pinnedRevision,
            ...(placement && { placement }),
            ...(assigning && { assignees: proposedTeam }),
          },
        });
      let protectedBranch = mode === "direct";
      let offline = true;
      let closed = false;
      let merged = false;
      let changedHead = false;
      const acceptedRevision = "c".repeat(40);
      let submissions = 0;
      let lostLookup = mode === "forge_review";
      let writes = 0;
      repositoryFiles[0]!.content += "\nIndependent Git edit\n";
      const reviewUrl = "https://git.example/team/context/pulls/1";
      const revision = "d".repeat(40);
      let proposal: { head: string; body: string } | undefined;
      let reviewPayload: unknown;
      vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
        if (offline) return new Response(null, { status: 401 });
        const endpoint = new URL(url).pathname;
        if (endpoint.endsWith("/branches/main"))
          return Response.json({ name: "main", protected: protectedBranch });
        const pull = proposal && {
          id: 1,
          number: 1,
          title: "Delivery",
          body: proposal.body,
          html_url: reviewUrl,
          head: {
            ref: proposal.head,
            sha: changedHead ? "f".repeat(40) : revision,
          },
          base: { ref: "main", sha: pinnedRevision },
          state: closed ? "closed" : "open",
          merged,
          merge_commit_sha: merged
            ? [
                "skipped",
                "unplaced",
                "combined",
                "superseded",
                "delayed",
              ].includes(timing)
              ? "f".repeat(40)
              : acceptedRevision
            : null,
          updated_at: new Date().toISOString(),
        };
        if (endpoint.endsWith("/pulls/1")) {
          reviewPayload = pull;
          return Response.json(pull);
        }
        if (endpoint.endsWith("/pulls") && init.method === "POST") {
          submissions++;
          if (departing && submissions === 1)
            return new Response(null, { status: 422 });
          proposal = JSON.parse(String(init.body));
          throw new Error("Lost review response");
        }
        if (endpoint.endsWith("/pulls") && pull && lostLookup) {
          lostLookup = false;
          throw new Error("Cannot check the submission yet");
        }
        if (endpoint.endsWith("/pulls"))
          return Response.json(pull ? [pull] : []);
        throw new Error(endpoint);
      });
      onTestFinished(() => {
        vi.unstubAllGlobals();
      });
      publishStory = async (input) => {
        writes++;
        expect(input.advanceSource).toBe(!protectedBranch && mode === "direct");
        expect(input.files).toHaveLength(1);
        expect(input.files[0]!.content).toContain("Independent Git edit");
        expect(input.files[0]!.content).toContain(`status: ${nextStatus}`);
        expect(input.files[0]!.content.includes("@ada@team.example")).toBe(
          action === "start",
        );
        return { revision, branch: input.branch, filesWritten: 1 };
      };
      if (mode === "direct") {
        expect((await change()).statusCode).toBe(503);
        expect(writes).toBe(0);
      }
      offline = false;
      if (departing) {
        await signIn("other@example.com");
        const [member] = await database.db
          .select()
          .from(users)
          .where(eq(users.email, "other@example.com"));
        const userId = member!.id;
        const join = () =>
          database.db
            .insert(workspaceMemberships)
            .values({ workspaceId, userId, roles: ["viewer"] });
        await join();
        await database.db.insert(federationHandles).values({
          handle: "sam",
          userId,
          personalActorId: crypto.randomUUID(),
          origin: "https://team.example",
          enabled: false,
          signingKeyEncrypted: "",
        });
        const remove = () =>
          app.inject({
            method: "DELETE",
            url: `${base}/members/${userId}`,
            headers,
          });
        expect((await remove()).statusCode).toBe(204);
        await join();
        const departed = await read();
        expect(departed).toMatchObject({
          delivery: { assignees: [] },
          deliveryCleanup: ["@sam@team.example"],
          deliveryReview: { state: "rejected" },
          deliveryHistory: [
            { cause: "departure", removed: ["@sam@team.example"] },
          ],
        });
        expect((await remove()).statusCode).toBe(204);
        await join();
        expect((await read()).deliveryHistory).toEqual(
          departed.deliveryHistory,
        );
        expect(submissions).toBe(1);
        lostLookup = false;
        const retry = await change();
        expect(retry.statusCode, retry.body).toBe(200);
        expect((await remove()).statusCode).toBe(204);
        await join();
        expect(await read()).toMatchObject({
          delivery: { assignees: [] },
          deliveryCleanup: ["@sam@team.example"],
          deliveryReview: { state: "pending", assignees: [] },
          deliveryHistory: departed.deliveryHistory,
        });
        expect((await change()).statusCode).toBe(200);
        expect(submissions).toBe(2);
        closed = true;
        expect((await read()).deliveryReview.state).toBe("closed");
        expect(submissions).toBe(2);
        return;
      }
      if (mode === "forge_review")
        expect((await change()).statusCode).toBe(503);
      const response = await change();
      expect(response.statusCode, response.body).toBe(200);
      expect(response.json()).toMatchObject({ reviewUrl });
      expect((await change()).json()).toMatchObject({ reviewUrl });
      expect(submissions).toBe(1);
      expect(writes).toBe(1);
      const other = async () =>
        (
          await app.inject({
            url: `${base}/artifact?path=${path}`,
            headers: second,
          })
        ).json();
      expect(await other()).toMatchObject({
        delivery: {
          status: reset ? "in-progress" : "not-started",
          assignees: assigning ? ["@ada@team.example"] : [],
        },
        deliveryReview: {
          state: "pending",
          status: nextStatus,
          assignees: assigning || reset ? proposedTeam : ["@ada@team.example"],
          url: reviewUrl,
        },
        deliveryHistory: [],
      });
      const notify = (merged: boolean, action?: string) =>
        notifyReview(forge!.id, reviewPayload, merged, action);
      if (mode === "direct") {
        await notify(false);
        expect((await read()).deliveryReview.state).toBe("changes-requested");
        expect((await other()).deliveryReview.state).toBe("changes-requested");
      }
      changedHead = true;
      expect((await read()).deliveryReview.state).toBe("conflict");
      expect((await change()).statusCode).toBe(409);
      changedHead = false;
      closed = true;
      expect((await read()).deliveryReview.state).toBe("closed");
      expect((await other()).delivery.status).toBe(
        reset ? "in-progress" : "not-started",
      );
      if (assigning) {
        const pending = async () =>
          (
            await app.inject({
              headers: second,
              url: `${base}/artifacts?type=story&storyWork=true`,
            })
          ).json().artifacts[0].delivery.pending;
        await notify(false, "closed");
        expect(await pending()).toBeFalsy();
        closed = false;
        expect((await read()).deliveryReview.state).toBe("pending");
        await notify(false, "reopened");
        expect(await pending()).toBe(true);
        closed = true;
      }
      if (mode === "direct") {
        protectedBranch = false;
        expect((await change()).json()).toMatchObject({ reviewUrl: null });
        expect(writes).toBe(2);
      } else {
        merged = true;
        expect((await read()).deliveryReview.state).toBe("merged");
        if (placed)
          expect((await positions()).map((row) => row.priority)).toEqual(
            initial.map((row) => row.priority),
          );
        if (timing === "stale") {
          const reordered = await app.inject({
            method: "POST",
            headers: second,
            url: `${base}/stories/priority`,
            payload: {
              id: "alpha",
              version: placement!.anchorVersion,
              status: "in-progress",
              side: "after",
              anchor: "beta",
            },
          });
          expect(reordered.statusCode, reordered.body).toBe(200);
        }
        if (timing !== "late" && timing !== "delayed") await notify(true);
        await index(
          acceptedRevision,
          timing === "combined"
            ? "delivery: {status: in-review, assignees: []}"
            : timing === "superseded"
              ? 'delivery: {status: in-review, assignees: ["@ada@team.example"]}'
              : replaceTeam
                ? 'delivery: {status: not-started, assignees: ["@Sam@Team.Example"]}'
                : assigning || reset
                  ? `delivery: {status: not-started, assignees: []}`
                  : `delivery: {status: in-progress, assignees: ["@ada@team.example"]}`,
        );
        if (timing === "late" || timing === "delayed") await notify(true);
        if (!placed && timing) {
          const detail = await read();
          expect(detail.deliveryReview).toBeUndefined();
          const reversible = timing === "unplaced" || timing === "delayed";
          if (reversible) {
            expect(detail.reviewedUndoUntil).toEqual(expect.any(String));
            expect(detail.deliveryHistory[0].cause).toBe(action);
          } else expect(detail.reviewedUndoUntil).toBeUndefined();
          expect(
            (
              await app.inject({
                headers,
                url: `${base}/artifacts?type=story&storyWork=true`,
              })
            ).json().artifacts[0].delivery.pending,
          ).toBeFalsy();
          const peer = { origin, cookie: await signIn("other@example.com") };
          const [member] = await database.db
            .select()
            .from(users)
            .where(eq(users.email, "other@example.com"));
          if (!replaceTeam)
            await database.db
              .insert(workspaceMemberships)
              .values({ workspaceId, userId: member!.id, roles: ["engineer"] });
          const teammate = await app.inject({
            headers: peer,
            url: `${base}/artifact?path=${path}`,
          });
          expect(teammate.json().reviewedUndoUntil).toBeUndefined();
          if (replaceTeam)
            expect(teammate.json().assignedBy).toBe("Administrator");
          const update = (actor: typeof headers, action: string) =>
            app.inject({
              method: "POST",
              headers: actor,
              url: `${base}/stories/delivery`,
              payload: { path, action, baseRevision: acceptedRevision },
            });
          expect((await update(peer, "undo")).statusCode).toBe(409);
          await database.db
            .update(workspaces)
            .set({ contextPublicationMode: "direct" })
            .where(eq(workspaces.id, workspaceId));
          publishStory = async (input) => {
            repositoryFiles = input.files;
            head = "e".repeat(40);
            return { revision: head, branch: input.branch, filesWritten: 1 };
          };
          if (!reversible)
            expect((await update(headers, "undo")).statusCode).toBe(409);
          const next = await update(
            headers,
            reversible ? "undo" : "in-progress",
          );
          expect(next.statusCode, next.body).toBe(200);
          await index(head, "", true);
          expect((await read()).delivery.status).toBe(
            reversible ? "not-started" : "in-progress",
          );
          if (timing === "unplaced" && assigning)
            expect((await read()).delivery.assignees).toEqual([
              "@ada@team.example",
            ]);
          return;
        }
        if (placed) {
          const ordered = await positions();
          expect((await read()).reviewedUndoUntil).toEqual(
            timing === "stale" ? undefined : expect.any(String),
          );
          expect(
            ordered.find((item) => item.id === "internal-0")?.priority,
          ).toMatchObject({
            reviewedPlacement: {
              version: response.json().placementVersion,
              applied: timing !== "stale",
              until: expect.any(String),
            },
          });
          expect(ordered.map((row) => row.id)).toEqual(
            timing === "stale"
              ? ["internal-0", "beta", "alpha"]
              : ["alpha", "internal-0", "beta"],
          );
          expect(await positions(headers)).toEqual(ordered);
          if (timing === "early") {
            const peer = { origin, cookie: await signIn("other@example.com") };
            const [member] = await database.db
              .select()
              .from(users)
              .where(eq(users.email, "other@example.com"));
            await database.db
              .insert(workspaceMemberships)
              .values({ workspaceId, userId: member!.id, roles: ["engineer"] });
            expect(
              (await positions(peer)).find((item) => item.id === "internal-0")
                ?.priority,
            ).not.toHaveProperty("reviewedPlacement");
            const otherDetail = await app.inject({
              headers: peer,
              url: `${base}/artifact?path=${path}`,
            });
            expect(otherDetail.statusCode).toBe(200);
            expect(otherDetail.json().reviewedUndoUntil).toBeUndefined();
          }
          if (timing === "stale") {
            expect(ordered[0]!.priority).toMatchObject({
              failedPlacement: response.json().placementVersion,
            });
            const undo = await app.inject({
              method: "POST",
              headers,
              url: `${base}/stories/delivery`,
              payload: { path, baseRevision: acceptedRevision, action: "undo" },
            });
            expect(undo.statusCode, undo.body).toBe(409);
            expect(writes).toBe(1);
          } else {
            expect(response.json().placementVersion).toBe(
              ordered[1]!.priority.version,
            );
            await database.db
              .update(workspaces)
              .set({ contextPublicationMode: "direct" })
              .where(eq(workspaces.id, workspaceId));
            protectedBranch = false;
            publishStory = async (input) => {
              expect(input.advanceSource).toBe(true);
              repositoryFiles = input.files;
              head = "e".repeat(40);
              return { revision: head, branch: input.branch, filesWritten: 1 };
            };
          }
        }
        for (const client of [read, other]) {
          const accepted = await client();
          expect(accepted.deliveryReview).toBeUndefined();
          expect(accepted.delivery).toEqual({
            status: nextStatus,
            assignees: assigning || reset ? [] : ["@ada@team.example"],
          });
          expect(accepted.deliveryHistory).toMatchObject([
            { cause: action, actor: "Administrator" },
          ]);
        }
        if (assigning) {
          expect((await read()).reviewedUndoUntil).toEqual(expect.any(String));
          publishStory = async (input) => {
            expect(input.advanceSource).toBe(false);
            expect(input.files[0]!.content).toContain("@ada@team.example");
            return {
              revision: "e".repeat(40),
              branch: input.branch,
              filesWritten: 1,
            };
          };
          const undo = await app.inject({
            method: "POST",
            headers,
            url: `${base}/stories/delivery`,
            payload: { path, baseRevision: acceptedRevision, action: "undo" },
          });
          expect(undo.statusCode, undo.body).toBe(200);
          expect(undo.json().reviewUrl).toBe(reviewUrl);
        }
        if (timing && timing !== "stale") {
          const undo = await app.inject({
            method: "POST",
            headers,
            url: `${base}/stories/delivery`,
            payload: { path, baseRevision: acceptedRevision, action: "undo" },
          });
          expect(undo.statusCode, undo.body).toBe(200);
          await index(head, "", true);
          expect((await positions()).map((row) => row.id)).toEqual(
            initial.map((row) => row.id),
          );
          expect((await other()).delivery.status).toBe(
            reset ? "in-progress" : "not-started",
          );
        }
      }
    },
    60000,
  );

  test("delivery enforces access and review, confirms open work and reconciles a lost push response", async () => {
    const { index, workspaceId, adminId, path, base, read } =
      await deliveryFixture();
    await index(
      pinnedRevision,
      `delivery: {status: in-progress, assignees: ["@ada@team.example"]}`,
    );
    const other = { origin, cookie: await signIn("other@example.com") };
    const [member] = await database.db
      .select()
      .from(users)
      .where(eq(users.email, "other@example.com"));
    const change = (action: string, confirmOpenWork = false) =>
      app.inject({
        method: "POST",
        url: `${base}/stories/delivery`,
        headers: other,
        payload: { path, action, baseRevision: head, confirmOpenWork },
      });
    expect((await change("in-review")).statusCode).toBe(404);
    const userId = member!.id;
    await database.db
      .insert(workspaceMemberships)
      .values({ workspaceId, userId, roles: ["viewer"] });
    expect((await change("in-review")).statusCode).toBe(403);
    await database.db
      .update(workspaceMemberships)
      .set({ roles: ["engineer"] })
      .where(eq(workspaceMemberships.userId, userId));
    const configure = (values: Partial<typeof workspaces.$inferInsert>) =>
      database.db
        .update(workspaces)
        .set(values)
        .where(eq(workspaces.id, workspaceId));
    await configure({ archivedAt: new Date() });
    expect((await change("in-review")).statusCode).toBe(403);
    await configure({
      archivedAt: null,
      contextPublicationMode: "forge_review",
    });
    expect((await change("in-review")).json().error.code).toBe(
      "review_required",
    );
    await configure({ contextPublicationMode: "direct" });
    const rejected = await change("in-review");
    expect(rejected.statusCode, rejected.body).toBe(503);
    expect((await read()).delivery.status).toBe("in-progress");
    let pushes = 0;
    publishStory = async (input) => {
      repositoryFiles = input.files;
      head = (++pushes).toString().repeat(40);
      throw new Error("Lost response after push");
    };
    const accept = async (action: string, confirm = false) => {
      const result = await change(action, confirm);
      expect(result.statusCode, result.body).toBe(200);
      await index(head, "", true);
      return (await read()).delivery;
    };
    expect(await accept("in-review")).toMatchObject({ status: "in-review" });
    const [profile] = await database.db
      .insert(workspaceAgentProfiles)
      .values({
        workspaceId,
        createdByUserId: adminId,
        scope: "workspace_bot",
        name: "Implementation",
        provider: "fixture",
        model: "fixture",
      })
      .returning();
    await database.db.insert(interactiveThreads).values({
      workspaceId,
      createdByUserId: adminId,
      agentProfileId: profile!.id,
      title: "Implementation",
      branch: "impl",
      storyPath: path,
      storyRevision: head,
      storagePath: "unused",
      worktreePath: "unused",
    });
    const list = await app.inject({
      headers: other,
      url: `${base}/artifacts?type=story&storyWork=true`,
    });
    expect(list.json().artifacts[0]).toMatchObject({
      activeThread: expect.any(Number),
      delivery: { status: "in-review" },
    });
    expect((await change("done")).json().error.code).toBe("open_work");
    expect(pushes).toBe(1);
    await database.db
      .update(workspaceMemberships)
      .set({ roles: ["product_owner"] })
      .where(eq(workspaceMemberships.userId, userId));
    expect(await accept("done", true)).toMatchObject({ status: "done" });
    expect(await accept("reopen")).toEqual({
      status: "in-progress",
      assignees: ["@ada@team.example"],
    });
    expect(await accept("not-started")).toMatchObject({
      status: "not-started",
    });
    expect(
      (await read()).deliveryHistory.map(
        (event: { cause: string }) => event.cause,
      ),
    ).toEqual(["not-started", "reopen", "done", "in-review"]);
    expect(pushes).toBe(4);
  }, 60000);

  test.each(["keep-done", "reopen"])(
    "a Done Story requires a publication decision: %s",
    async (decision) => {
      const { read, index, headers, base, path } = await deliveryFixture();
      await index(
        pinnedRevision,
        'delivery: {status: done, assignees: ["@ada@team.example"]}',
      );
      const change = {
        requestId: crypto.randomUUID(),
        path,
        existing: true,
        baseRevision: pinnedRevision,
        artifact: {
          id: "internal-0",
          type: "story",
          title: "Checkout",
          status: "approved",
          owners: ["Product"],
          capabilities: ["product"],
          relationships: [],
          markdown:
            "## Description\nCheckout\n\n## Acceptance criteria\n- Refunded\n",
        },
      };
      const preview = await app.inject({
        method: "POST",
        headers,
        url: `${base}/changes/preview`,
        payload: change,
      });
      expect(preview.statusCode, preview.body).toBe(200);
      expect(preview.json().reopenDiff).toBeTruthy();
      const saved = await app.inject({
        method: "POST",
        headers,
        url: `${base}/drafts`,
        payload: { ...change, requestId: crypto.randomUUID() },
      });
      expect(saved.statusCode, saved.body).toBe(201);
      const { id, updatedAt } = saved.json();
      const shared = { ...change, savedDraft: { id, updatedAt } };
      const checked = await app.inject({
        method: "POST",
        headers,
        url: `${base}/changes/preview`,
        payload: shared,
      });
      expect(checked.statusCode, checked.body).toBe(200);
      const update = await app.inject({
        method: "PATCH",
        headers,
        url: `${base}/drafts/${id}`,
        payload: {
          ...change.artifact,
          title: "Revised checkout",
          expectedUpdatedAt: updatedAt,
        },
      });
      expect(update.statusCode, update.body).toBe(200);
      const conflict = await app.inject({
        method: "POST",
        headers,
        url: `${base}/changes/submit`,
        payload: {
          ...shared,
          contentHash: checked.json().contentHash,
          publicationMode: "direct",
          deliveryDecision: decision,
        },
      });
      expect(conflict.json().error.code).toBe("draft_changed");
      const submit = (deliveryDecision?: string) =>
        app.inject({
          method: "POST",
          headers,
          url: `${base}/changes/submit`,
          payload: {
            ...change,
            contentHash: preview.json().contentHash,
            publicationMode: "direct",
            deliveryDecision,
          },
        });
      expect((await submit()).statusCode).toBe(422);
      const submitted = await submit(decision);
      expect(submitted.statusCode, submitted.body).toBe(202);
      expect((await read()).delivery.status).toBe("done");
      const [queued] = await database.db
        .select()
        .from(jobOutbox)
        .where(eq(jobOutbox.id, change.requestId));
      const revision = "c".repeat(40);
      const published = execFileSync(
        process.execPath,
        [
          "--import",
          "tsx",
          "--input-type=module",
          "-e",
          `
      import {createDatabase} from "@werkli/database";
      import {processContextDraftPublication} from "./src/service.ts";
      const {db,pool}=createDatabase(process.env.TEST_DATABASE_URL);
      const {job,files,revision}=JSON.parse(process.argv[1]);
      await processContextDraftPublication(db,job,"publish",async input=>({revision:input.revision,files}),
        async input=>{process.stdout.write(input.content);return {branch:"main",revision,path:input.path,content:input.content}},"unused");
      await pool.end();
    `,
          JSON.stringify({
            job: queued!.payload,
            files: repositoryFiles,
            revision,
          }),
        ],
        {
          cwd: new URL("../../worker/", import.meta.url),
          encoding: "utf8",
          timeout: 15000,
        },
      );
      expect(published).toContain("Refunded");
      repositoryFiles = [{ path, content: published }];
      await index(revision, "", true);
      const detail = await read();
      expect(detail.deliveryHistory[0]).toMatchObject({
        cause: decision === "reopen" ? "reopen" : "done",
        actor: expect.any(String),
      });
      expect(detail.delivery).toEqual({
        status: decision === "reopen" ? "in-progress" : "done",
        assignees: ["@ada@team.example"],
      });
    },
    45000,
  );

  test.each(["done", "undo"])(
    "a stale editor cannot restore Done across new criteria with %s",
    async (action) => {
      const { index, headers, base, path } = await deliveryFixture();
      await index(
        pinnedRevision,
        `delivery: {status: ${action === "undo" ? "done" : "in-progress"}}`,
      );
      const change = (action: string) =>
        app.inject({
          method: "POST",
          headers,
          url: `${base}/stories/delivery`,
          payload: { path, baseRevision: head, action, confirmOpenWork: true },
        });
      publishStory = async (input) => {
        repositoryFiles = input.files;
        head = "c".repeat(40);
        return { revision: head, branch: input.branch, filesWritten: 1 };
      };
      if (action === "undo") {
        const response = await change("reopen");
        expect(response.statusCode, response.body).toBe(200);
        await index(head, "", true);
      }
      repositoryFiles[0]!.content = repositoryFiles[0]!.content.replace(
        "- Paid",
        "- Refunded",
      );
      const response = await change(action);
      expect(response.statusCode, response.body).toBe(409);
    },
    60000,
  );

  test("an assignment cannot hide a scope change carried into Done", async () => {
    const { read, index, headers, base, path } = await deliveryFixture();
    await index(pinnedRevision, "delivery: {status: done}");
    repositoryFiles[0]!.content = repositoryFiles[0]!.content.replace(
      "- Paid",
      "- Refunded",
    );
    publishStory = async (input) => {
      repositoryFiles = input.files;
      head = "c".repeat(40);
      return { revision: head, branch: input.branch, filesWritten: 1 };
    };
    const result = await app.inject({
      method: "POST",
      headers,
      url: `${base}/stories/delivery`,
      payload: {
        path,
        baseRevision: pinnedRevision,
        action: "assign",
        assignees: ["@ada@team.example"],
      },
    });
    expect(result.statusCode, result.body).toBe(200);
    await index(head, "", true);
    expect((await read()).delivery.scopeChanged).toBe(true);
  }, 30000);

  test.each([
    ["in-progress", "in-review"],
    ["in-review", "in-progress"],
  ])(
    "criteria changed alongside %s to %s still warn about scope",
    async (from, to) => {
      const { index, read, headers, base } = await deliveryFixture();
      await index(pinnedRevision, `delivery: {status: ${from}}`);
      await index(
        "c".repeat(40),
        `delivery: {status: ${to}}`,
        false,
        "Refunded",
      );
      expect
        .soft((await read()).delivery)
        .toMatchObject({ status: to, scopeChanged: true });
      expect(
        (
          await app.inject({
            headers,
            url: `${base}/artifacts?type=story&storyWork=true`,
          })
        ).json().artifacts[0],
      ).toMatchObject({ delivery: { status: to }, scopeChanged: true });
    },
    30000,
  );

  test("a changed Story keeps completion visible until an editor confirms the new scope", async () => {
    const { read, index, headers, base, path } = await deliveryFixture();
    const done = 'delivery: {status: done, assignees: ["@ada@team.example"]}';
    await index(pinnedRevision, done);
    await index("c".repeat(40), done, false, "Refunded");
    const list = await app.inject({ headers, url: `${base}/artifacts` });
    expect(list.json().artifacts[0].scopeChanged).toBe(true);
    const summaries = await app.inject({
      headers,
      url: `${base}/artifacts?type=story&storyWork=true`,
    });
    expect(summaries.json().artifacts[0].delivery).toEqual({
      status: "done",
      assignees: ["@ada@team.example"],
    });
    expect((await read()).delivery).toMatchObject({
      status: "done",
      scopeChanged: true,
      assignees: ["@ada@team.example"],
    });
    const revision = "d".repeat(40);
    await index(revision, done, false, "Refunded");
    expect((await read()).delivery.scopeChanged).toBe(true);
    const kept = await app.inject({
      method: "POST",
      headers,
      url: `${base}/stories/delivery`,
      payload: { path, baseRevision: revision, action: "done" },
    });
    expect(kept.statusCode, kept.body).toBe(200);
    expect((await read()).delivery.scopeChanged).toBeFalsy();
    await index("1".repeat(40), done, false, "Refunded", "archived");
    await index("2".repeat(40), done, false, "Refunded", "approved");
    expect(await read()).toMatchObject({
      delivery: { status: "done", assignees: ["@ada@team.example"] },
      deliveryHistory: [{ scopeChanged: false }, { scopeChanged: true }],
    });
    await index(
      "e".repeat(40),
      "delivery: {status: in-review}",
      false,
      "Refunded",
    );
    await index(
      "f".repeat(40),
      "delivery: {status: in-review}",
      false,
      "Paid twice",
    );
    expect((await read()).delivery).toMatchObject({
      status: "in-review",
      scopeChanged: true,
    });
  }, 60000);

  test("Story details follow indexed delivery and resolve only current personal Handles", async () => {
    const { read, index, workspaceId, path, base, delivery } =
      await deliveryFixture("archived");
    await index(pinnedRevision, "");
    expect((await read()).delivery).toEqual({
      status: "not-started",
      assignees: [],
    });
    const revision = "e".repeat(40);
    await index(
      revision,
      `delivery:
  status: in-review
  assignees: ["@ada@team.example", "@ada@remote.example"]`,
    );
    expect(await read()).toMatchObject({
      indexedRevision: revision,
      artifact: {
        status: "archived",
        owners: ["Product"],
        properties: { delivery },
      },
      delivery: { status: "in-review", assignees: ["@ada@team.example"] },
      deliveryHistory: [
        {
          cause: "git",
          actor: null,
          from: "not-started",
          to: "in-review",
          added: ["@ada@team.example", "@ada@remote.example"],
        },
      ],
    });
    expect(
      (await app.inject({ url: `${base}/artifact?path=${path}` })).statusCode,
    ).toBe(401);
    const lookup = createWorkspaceContextLookup(database.db, {
      workspaceId,
      latestContextRun: async () =>
        (
          await database.db
            .select()
            .from(contextIndexRuns)
            .where(
              and(
                eq(contextIndexRuns.workspaceId, workspaceId),
                eq(contextIndexRuns.current, true),
              ),
            )
        )[0],
    });
    const get = { action: "get", idOrPath: path } as const;
    expect((await lookup(get)).text).toContain("@ada@team.example");
    await database.db
      .update(workspaces)
      .set({ capabilities: ["core"] })
      .where(eq(workspaces.id, workspaceId));
    const denied = await lookup(get);
    expect(denied.isError).toBe(true);
    expect(denied.text).not.toContain("@ada@team.example");
  }, 30000);

  test("anonymous publication serves only the reviewed Story and its attachment without a session", async () => {
    const { preview, publish, story, base, headers } =
      await publicationFixture();
    await database.db
      .update(indexedContextArtifacts)
      .set({
        properties: {
          delivery: { status: "in-review", assignees: ["@ada@team.example"] },
        },
      })
      .where(eq(indexedContextArtifacts.id, story.id));
    const selection = [story.id];
    const approval = (await preview({ selection })).json().fingerprint;
    const input = { selection, approval, confirm: true };
    const result = await publish(input);
    expect(result.statusCode, result.body).toBe(200);
    const { url, revision } = result.json();
    expect(result.body).not.toMatch(/delivery|in-review|@ada@/i);
    expect(
      (await app.inject({ url: `${base}/public-stories`, headers })).json(),
    ).toEqual([result.json()]);
    const page = await app.inject(url);
    expect(page.statusCode).toBe(200);
    expect(page.headers["content-type"]).toContain("text/html");
    expect(page.headers["set-cookie"]).toBeUndefined();
    expect(page.headers["cache-control"]).toContain("no-store");
    expect(page.body).toContain("Pay now.");
    expect(page.body).toContain("Ada");
    expect(page.body).not.toMatch(
      /script|internal-|Billing|Private draft|example\.test|delivery|in-review|@ada@/i,
    );
    const attachment = `${url}/${revision}/attachments/0`;
    expect(page.body).toContain(attachment);
    expect((await app.inject(attachment)).body).toBe("Paid");
  });

  test.each(["story_comments", "document_suggestions"])(
    "anonymous publication hides a withdrawn Story while loading %s",
    async (table) => {
      const { url, revision, id, base, headers, load } =
        await suggestionFixture();
      const pending = await database.db.transaction(async (tx) => {
        await tx.execute(
          sql`lock table ${sql.identifier(table)} in access exclusive mode`,
        );
        const lock = await tx.execute<{ pid: number }>(
          sql`select pg_backend_pid() as pid`,
        );
        const read = table === "story_comments" ? app.inject({ url }) : load();
        const request = read.then((response) => response);
        await vi.waitFor(async () => {
          const blocked = await database.db.execute(sql`
          select 1 from pg_stat_activity
          where ${lock.rows[0]!.pid} = any(pg_blocking_pids(pid))
            and query like ${`%${table}%`}`);
          expect(blocked.rowCount).toBe(1);
        });
        const withdrawn = await app.inject({
          method: "DELETE",
          url: `${base}/public-stories/${id}/${revision}`,
          headers,
        });
        expect(withdrawn.statusCode).toBe(204);
        return { request };
      });
      const denied = await pending.request;
      expect(denied.statusCode).toBe(404);
      expect(denied.headers["cache-control"]).toContain("no-store");
      expect(denied.body).toBe("");
    },
  );

  test("anonymous publication rejects a context removed while waiting to publish", async () => {
    const { preview, publish, story, workspaceId, headers, base } =
      await publicationFixture();
    const selection = [story.id];
    const approval = (await preview({ selection })).json().fingerprint;
    const pending = await database.db.transaction(async (tx) => {
      const lock = await tx.execute<{ pid: number }>(
        sql`select pg_backend_pid() as pid from workspaces where id = ${workspaceId} for update`,
      );
      const request = publish({ selection, approval, confirm: true });
      await vi.waitFor(async () => {
        const blocked = await database.db.execute(sql`
          select 1 from pg_stat_activity
          where ${lock.rows[0]!.pid} = any(pg_blocking_pids(pid))
            and query like '%workspaces%for update%'`);
        expect(blocked.rowCount).toBe(1);
      });
      await tx
        .update(repositoryConnections)
        .set({ deletedAt: new Date() })
        .where(eq(repositoryConnections.workspaceId, workspaceId));
      return { request };
    });
    expect((await pending.request).statusCode).toBe(409);
    expect(
      (await app.inject({ url: `${base}/public-stories`, headers })).json(),
    ).toEqual([]);
  });

  test("workspace suspension withdraws Story attachments and project progress permanently", async () => {
    const {
      preview,
      story,
      workspaceId,
      headers,
      base,
      url,
      revision,
      policy,
      edit,
      load,
    } = await suggestionFixture();
    const selection = [story.id];
    await policy("immediate");
    const text = "Send a receipt.";
    expect((await edit({ action: "save", version: 0, text })).statusCode).toBe(
      200,
    );
    const submit = { action: "submit", version: 1, mode: "immediate", text };
    const project = { delivery: "In progress" };
    const result = await app.inject({
      method: "POST",
      url: `${base}/public-project`,
      headers,
      payload: {
        project,
        selection: [],
        approval: (await preview({ project, selection: [] })).json()
          .fingerprint,
        confirm: true,
      },
    });
    expect(result.statusCode, result.body).toBe(200);
    const pages = [url, `${url}/${revision}/attachments/0`, result.json().url];
    for (const page of pages)
      expect((await app.inject(page)).statusCode).toBe(200);
    for (const suspended of [true, false]) {
      const change = await app.inject({
        method: "POST",
        url: "/api/admin/suspensions",
        headers,
        payload: {
          scope: "workspace",
          id: workspaceId,
          suspended,
          reason: suspended ? "Spam" : "Appeal",
        },
      });
      expect(change.statusCode, change.body).toBe(204);
      expect((await load()).statusCode).toBe(404);
      expect((await edit(submit)).statusCode).toBe(404);
      for (const page of pages)
        expect((await app.inject(page)).statusCode).toBe(404);
    }
    const events = await database.db
      .select()
      .from(auditEvents)
      .where(eq(auditEvents.targetId, workspaceId));
    expect(events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          action: "admin.workspace_suspended",
          metadata: { reason: "Spam", workspaceCount: 1 },
        }),
        expect.objectContaining({
          action: "admin.workspace_restored",
          metadata: { reason: "Appeal", workspaceCount: 1 },
        }),
      ]),
    );
    expect((await preview({ selection })).statusCode).toBe(200);
  });

  test("anonymous publication rejects stale confirmations, concurrent duplicates and unauthorized publication", async () => {
    const { preview, publish, story, feature, workspaceId } =
      await publicationFixture();
    const visitor = await signIn("visitor@example.test");
    const [member] = await database.db
      .select()
      .from(users)
      .where(eq(users.email, "visitor@example.test"));
    await database.db
      .insert(workspaceMemberships)
      .values({ workspaceId, userId: member!.id, roles: ["viewer"] });
    const selection = [story.id];
    const approval = (await preview({ selection })).json().fingerprint;
    const input = { selection, approval, confirm: true };
    expect((await publish(input, visitor)).statusCode).toBe(403);
    expect((await publish(input, "")).statusCode).toBe(401);
    expect((await publish({ ...input, confirm: false })).statusCode).toBe(400);
    expect(
      (await publish({ ...input, selection: [feature.id] })).statusCode,
    ).toBe(409);
    const results = await Promise.all([publish(input), publish(input)]);
    expect(results.map((r) => r.statusCode).sort()).toEqual([200, 409]);
  });

  test("anonymous publication compares only public revisions and preserves private edits through withdrawal", async () => {
    const { preview, publish, story, base, headers } =
      await publicationFixture();
    const selection = [story.id];
    const review = async () => ({
      selection,
      approval: (await preview({ selection })).json().fingerprint,
      confirm: true,
    });
    const first = (await publish(await review())).json();
    const subscription = `/api/account/story-notifications/${first.id}`;
    expect(
      (
        await app.inject({
          method: "PUT",
          url: subscription,
          headers: { origin },
        })
      ).statusCode,
    ).toBe(401);
    for (let i = 0; i < 2; i++)
      expect(
        (await app.inject({ method: "PUT", url: subscription, headers }))
          .statusCode,
      ).toBe(204);
    await database.db
      .update(indexedContextArtifacts)
      .set({ markdown: "Pay later.", title: "Installments" })
      .where(eq(indexedContextArtifacts.id, story.id));
    expect((await app.inject(first.url)).body).not.toContain("Pay later.");
    const second = (await publish(await review())).json();
    expect(second.url).toEqual(first.url);
    const comparison = `${first.url}?revision=${second.revision}&compare=${first.revision}`;
    const page = await app.inject(comparison);
    expect(page.body).toContain("Pay now.");
    expect(page.body).toContain("Pay later.");
    expect(
      (await app.inject(`${first.url}?compare=${story.id}`)).statusCode,
    ).toBe(404);
    const withdraw = (revision: string, cookie = headers.cookie) =>
      app.inject({
        method: "DELETE",
        url: `${base}/public-stories/${first.id}/${revision}`,
        headers: { ...headers, cookie },
      });
    expect(
      (await withdraw(second.revision, await signIn("visitor@example.test")))
        .statusCode,
    ).toBe(404);
    expect((await withdraw(first.revision)).statusCode).toBe(409);
    const stale = await review();
    expect(
      await database.db
        .select()
        .from(jobOutbox)
        .where(eq(jobOutbox.queue, "public-story-notification")),
    ).toMatchObject([{ payload: { revision: second.revision } }]);
    expect((await withdraw(second.revision)).statusCode).toBe(204);
    expect(
      await database.db
        .select()
        .from(jobOutbox)
        .where(eq(jobOutbox.queue, "public-story-notification")),
    ).toEqual([]);
    const attachment = `${first.url}/${first.revision}/attachments/0`;
    for (const url of [first.url, comparison, attachment]) {
      const denied = await app.inject({
        url,
        headers: { "if-none-match": "*" },
      });
      expect(denied.statusCode).toBe(404);
      expect(denied.headers["cache-control"]).toContain("no-store");
      expect(denied.body).toBe("");
    }
    expect((await publish(stale)).statusCode).toBe(409);
    expect((await publish(await review())).json().url).toBe(first.url);
    expect((await app.inject(first.url)).body).toContain("Pay later.");
    expect((await app.inject(attachment)).statusCode).toBe(404);
    expect((await app.inject(comparison)).statusCode).toBe(404);
  });

  test.each(["follow", "report"])(
    "anonymous publication rejects a %s waiting behind withdrawal",
    async (action) => {
      const { workspaceId, id, revision, visitor } = await suggestionFixture();
      const pending = await database.db.transaction(async (tx) => {
        const lock = await tx.execute<{ pid: number }>(
          sql`select pg_backend_pid() as pid from workspaces where id = ${workspaceId} for update`,
        );
        if (action === "report")
          await tx.execute(sql`lock table abuse_reports in share mode`);
        const request = app
          .inject(
            action === "report"
              ? {
                  method: "POST",
                  url: "/api/reports",
                  headers: visitor,
                  payload: {
                    target: "contribution",
                    revision,
                    reason: "Private concern",
                  },
                }
              : {
                  method: "PUT",
                  url: `/api/account/story-notifications/${id}`,
                  headers: visitor,
                },
          )
          .then((response) => response);
        await vi.waitFor(async () => {
          const blocked = await database.db.execute(sql`
          select 1 from pg_stat_activity
          where ${lock.rows[0]!.pid} = any(pg_blocking_pids(pid))`);
          expect(blocked.rowCount).toBe(1);
        });
        await tx.execute(
          sql`update public_story_revisions set withdrawn_at = now() where id = ${revision}`,
        );
        return { request };
      });
      expect((await pending.request).statusCode).toBe(404);
      const saved = await database.db.execute(
        action === "report"
          ? sql`select 1 from abuse_reports where revision = ${revision}`
          : sql`select 1 from public_story_follows where story_id = ${id}`,
      );
      expect(saved.rowCount).toBe(0);
    },
  );

  test("anonymous publication delivers each public revision once and never revives dispatched notifications", async ({
    onTestFinished,
  }) => {
    const { preview, publish, story, base, headers, workspaceId } =
      await publicationFixture();
    const selection = [story.id];
    const release = async () => {
      const approval = (await preview({ selection })).json().fingerprint;
      const result = await publish({ selection, approval, confirm: true });
      expect(result.statusCode, result.body).toBe(200);
      return result.json();
    };
    const first = await release();
    const url = "/api/account/story-notifications";
    const reader = { origin, cookie: await signIn("visitor@example.test") };
    const follow = async (method: "PUT" | "DELETE") =>
      app.inject({ method, url: `${url}/${first.id}`, headers: reader });
    const inbox = async () =>
      (await app.inject({ url, headers: reader })).json();
    onTestFinished(async () => {
      await database.db.execute(
        sql`delete from pgboss.job where data->>'workspaceId'=${workspaceId}`,
      );
    });
    expect((await follow("PUT")).statusCode).toBe(204);
    const worker = (data?: object) =>
      JSON.parse(
        execFileSync(
          process.execPath,
          [
            "--import",
            "tsx",
            "--input-type=module",
            "-e",
            `
              import { createDatabase } from "@werkli/database";
              import { PgBoss } from "pg-boss";
              import { createWorkerQueues } from "./src/queue-bootstrap.ts";
              import { deliverStoryNotification } from "./src/story-notifications.ts";
              const database = createDatabase(process.env.TEST_DATABASE_URL);
              const data = JSON.parse(process.argv[1]);
              if (data) {
                const deliver = () => deliverStoryNotification(database.db, data);
                console.log(JSON.stringify(await Promise.all([deliver(), deliver()])));
              } else {
                const { dispatchOutbox } = await import("./src/service.ts");
                const boss = new PgBoss(process.env.TEST_DATABASE_URL);
                await boss.start();
                await createWorkerQueues(boss);
                await dispatchOutbox(database.db, boss, false, true);
                const [job] = await boss.fetch("public-story-notification");
                console.log(JSON.stringify(job.data));
                await boss.stop();
              }
              await database.pool.end();
            `,
            JSON.stringify(data ?? null),
          ],
          {
            cwd: new URL("../../worker/", import.meta.url),
            encoding: "utf8",
            timeout: 15000,
          },
        ),
      );
    const second = await release();
    const pending = worker();
    expect(pending).toEqual({
      workspaceId,
      storyId: first.id,
      revision: second.revision,
      followId: expect.any(String),
    });
    expect(
      (
        await app.inject({
          method: "DELETE",
          url: `${base}/public-stories/${first.id}/${second.revision}`,
          headers,
        })
      ).statusCode,
    ).toBe(204);
    expect(worker(pending)).toEqual([false, false]);
    expect(await inbox()).toEqual([]);
    const withdrawn = await follow("PUT");
    expect(withdrawn.statusCode).toBe(404);
    expect(withdrawn.body).toBe("");
    const third = await release();
    expect(worker(pending)).toEqual([false, false]);
    const current = worker();
    await database.db
      .update(workspaces)
      .set({ capabilities: ["core"] })
      .where(eq(workspaces.id, workspaceId));
    expect(worker(current)).toEqual([false, false]);
    await database.db
      .update(workspaces)
      .set({ capabilities: ["core", "product"] })
      .where(eq(workspaces.id, workspaceId));
    const suspendReader = (suspended: boolean) =>
      database.db
        .update(users)
        .set({ suspended, deactivatedAt: suspended ? new Date() : null })
        .where(eq(users.email, "visitor@example.test"));
    await suspendReader(true);
    expect(worker(current)).toEqual([false, false]);
    await suspendReader(false);
    expect(worker(current).sort()).toEqual([false, true]);
    expect(await inbox()).toEqual([
      { ...third, url: `${third.url}?revision=${third.revision}` },
    ]);
    expect((await app.inject({ url, headers })).json()).toEqual([]);
    expect(
      (
        await app.inject({
          method: "DELETE",
          url: `${base}/public-stories/${first.id}/${third.revision}`,
          headers,
        })
      ).statusCode,
    ).toBe(204);
    expect(await inbox()).toEqual([]);
    await release();
    const muted = worker();
    expect((await follow("DELETE")).statusCode).toBe(204);
    expect(worker(muted)).toEqual([false, false]);
    expect((await follow("PUT")).statusCode).toBe(204);
    expect(worker(muted)).toEqual([false, false]);
    expect(await inbox()).toEqual([]);
  }, 60000);

  test.each(["archive", "delete", "disable Product"])(
    "anonymous publication does not resume after workspace %s and recovery",
    async (action) => {
      const { preview, publish, story, base, headers } =
        await publicationFixture();
      const selection = [story.id];
      const approval = (await preview({ selection })).json().fingerprint;
      const input = { selection, approval, confirm: true };
      const { url, revision } = (await publish(input)).json();
      const attachment = `${url}/${revision}/attachments/0`;
      for (const disabled of [true, false]) {
        const response =
          action === "delete"
            ? await app.inject({
                method: disabled ? "DELETE" : "POST",
                url: disabled ? base : `${base}/recover`,
                headers,
              })
            : await app.inject({
                method: "PATCH",
                url: base,
                headers,
                payload:
                  action === "archive"
                    ? { archived: disabled }
                    : {
                        capabilities: disabled ? ["core"] : ["core", "product"],
                      },
              });
        expect(response.statusCode, response.body).toBe(200);
        expect((await app.inject(url)).statusCode).toBe(404);
        expect((await app.inject(attachment)).statusCode).toBe(404);
      }
      expect((await publish(input)).statusCode).toBe(409);
      const fresh = await preview({ selection });
      const republished = await publish({
        ...input,
        approval: fresh.json().fingerprint,
      });
      expect(republished.statusCode, republished.body).toBe(200);
      expect(republished.json().url).toBe(url);
      expect((await app.inject(url)).statusCode).toBe(200);
      expect((await app.inject(attachment)).statusCode).toBe(404);
    },
  );

  test("anonymous publication shows Ghost instead of a deleted contributor on old links", async () => {
    const { preview, publish, story, workspaceId } = await publicationFixture();
    const email = "contributor@example.test";
    const cookie = await signIn(email);
    const avatarDataUrl = "data:image/png;base64,YXZhdGFy";
    const [author] = await database.db
      .update(users)
      .set({ name: "Original author", avatarDataUrl })
      .where(eq(users.email, email))
      .returning();
    await database.db
      .update(contextDrafts)
      .set({ createdByUserId: author!.id })
      .where(eq(contextDrafts.workspaceId, workspaceId));
    const selection = [story.id];
    const reviewed = await preview({ selection });
    expect(reviewed.body).not.toContain(author!.id);
    const { url } = (
      await publish({
        selection,
        approval: reviewed.json().fingerprint,
        confirm: true,
      })
    ).json();
    const original = (await app.inject(url)).body;
    expect(original).toContain("Original author");
    expect(original).toContain(avatarDataUrl);
    expect(original).toContain("Report account: Original author");
    expect((await deleteAccount(cookie, email)).statusCode).toBe(204);
    const page = await app.inject(url);
    expect(page.body).toContain("Ghost");
    expect(page.body).not.toContain("Original author");
    expect(page.body).not.toContain(avatarDataUrl);
    expect(page.body).not.toContain("Report account:");
    expect(page.body).not.toContain(author!.id);
  });

  test("anonymous publication previews only selected parents' pinned images and rejects changed bytes", async () => {
    const { preview, story, feature } = await publicationFixture();
    await database.db
      .update(indexedContextArtifacts)
      .set({ markdown: "![Checkout chart](assets/private-name.png)" })
      .where(eq(indexedContextArtifacts.id, story.id));
    const path = "context/product/stories/assets/private-name.png";
    let background = "red";
    const read = vi.fn<RepositorySnapshotReader>(async ({ revision }) => ({
      revision,
      files: [],
      attachments: [
        {
          path,
          base64: (
            await sharp({
              create: { width: 12, height: 8, channels: 3, background },
            })
              .png()
              .toBuffer()
          ).toString("base64"),
        },
      ],
    }));
    attachmentReader = read;
    await preview({ selection: [feature.id] });
    expect(read).not.toHaveBeenCalled();
    const selection = [story.id];
    const result = await preview({ selection });
    expect(result.json().documents[0].attachments).toEqual([
      { label: "Checkout chart", text: "", png: expect.any(String) },
    ]);
    expect(read).toHaveBeenCalledWith(
      expect.objectContaining({
        revision: pinnedRevision,
        attachmentPaths: [path],
      }),
    );
    expect(result.body).not.toContain("private-name");
    const approval = result.json().fingerprint;
    expect(approval).toBeTruthy();
    background = "blue";
    expect((await preview({ selection, approval })).statusCode).toBe(409);
  });

  test("anonymous publication blocks unsafe or incomplete images without exposing paths or metadata", async () => {
    const { preview, story } = await publicationFixture();
    const selection = [story.id];
    let bytes = Buffer.from("<svg onload='alert(1)'/>");
    const reader = vi.fn<RepositorySnapshotReader>(
      async ({ revision, attachmentPaths }) => ({
        revision,
        files: [],
        attachments: [
          { path: attachmentPaths![0]!, base64: bytes.toString("base64") },
        ],
      }),
    );
    attachmentReader = reader;
    expect(
      (await preview({ selection, attachmentPaths: ["private.png"] }))
        .statusCode,
    ).toBe(400);
    for (const markdown of [
      "![](../private.png)",
      "![](https://example.test/private.png)",
      "[![Chart](private.svg)](https://example.test)",
      "[![Chart][image]][site]\n\n[image]: private.svg\n[site]: https://example.test",
      "[Manual](private.pdf)",
      "![[private.svg]]",
      "[Manual](data:text/plain;base64,====)",
      "[Manual][file]\n\n[file]: data:text/plain;base64,UGFpZA==",
      "![](private.png)\n".repeat(9),
      "![Chart](private.png)",
    ]) {
      await database.db
        .update(indexedContextArtifacts)
        .set({ markdown })
        .where(eq(indexedContextArtifacts.id, story.id));
      const result = await preview({ selection });
      expect(result.json()).toMatchObject({
        warnings: ["attachment"],
        documents: [],
        fingerprint: null,
      });
      expect(result.body).not.toContain("private.");
    }
    expect(reader).toHaveBeenCalledTimes(1);
    const image = () =>
      sharp({
        create: { width: 12, height: 8, channels: 3, background: "red" },
      });
    bytes = await image()
      .withExif({ IFD0: { Artist: "private-name" } })
      .png()
      .toBuffer();
    const allowed = (await preview({ selection })).json();
    const output = Buffer.from(
      allowed.documents[0].attachments[0].png,
      "base64",
    );
    expect((await sharp(output).metadata()).exif).toBeUndefined();
    expect(allowed.warnings).toContain("personal");
    const animation = Buffer.from(
      "000000086163544c000000020000000000000000",
      "hex",
    );
    animation.writeUInt32BE(crc32(animation.subarray(4, 16)), 16);
    bytes = Buffer.concat([
      output.subarray(0, 33),
      animation,
      output.subarray(33),
    ]);
    expect((await preview({ selection })).json()).toMatchObject({
      warnings: ["attachment"],
      documents: [],
      fingerprint: null,
    });
    bytes = await image()
      .withExif({ IFD0: { Artist: "password=private-value" } })
      .png()
      .toBuffer();
    expect((await preview({ selection })).json()).toMatchObject({
      warnings: ["secret"],
      documents: [],
      fingerprint: null,
    });
    bytes = await image().jpeg().toBuffer();
    expect((await preview({ selection })).json()).toMatchObject({
      warnings: ["attachment"],
      documents: [],
      fingerprint: null,
    });
  });

  test.each(["parent", "access", "revision", "visibility"])(
    "anonymous publication rejects loss of %s during the image read",
    async (change) => {
      const { preview, story } = await publicationFixture();
      await database.db
        .update(indexedContextArtifacts)
        .set({ markdown: "![Chart](chart.png)" })
        .where(eq(indexedContextArtifacts.id, story.id));
      attachmentReader = async ({ revision, attachmentPaths }) => {
        if (change === "parent")
          await database.db
            .update(indexedContextArtifacts)
            .set({ authoritative: false })
            .where(eq(indexedContextArtifacts.id, story.id));
        if (change === "access") personalUnavailable = true;
        if (change === "revision")
          await database.db
            .update(contextIndexRuns)
            .set({ current: false })
            .where(eq(contextIndexRuns.id, story.runId));
        if (change === "visibility") forgejoRepositories[0]!.public = true;
        return {
          revision,
          files: [],
          attachments: [
            {
              path: attachmentPaths![0]!,
              base64: (
                await sharp({
                  create: {
                    width: 1,
                    height: 1,
                    channels: 3,
                    background: "red",
                  },
                })
                  .png()
                  .toBuffer()
              ).toString("base64"),
            },
          ],
        };
      };
      const result = await preview({ selection: [story.id] });
      expect(result.statusCode).toBe(change === "access" ? 404 : 409);
      expect(result.body).not.toContain("Chart");
    },
  );

  test("anonymous publication preview includes an embedded document only with its parent and target selected", async () => {
    const { preview, story, feature } = await publicationFixture();
    const markdown =
      "![[../features/Billing.md|Private label]]\nref:internal-1 context/product/stories/Checkout.md";
    await database.db
      .update(indexedContextArtifacts)
      .set({ markdown })
      .where(eq(indexedContextArtifacts.id, story.id));
    await database.db.insert(indexedContextLinks).values({
      runId: story.runId,
      sourceArtifactId: story.id,
      resolvedTargetArtifactId: feature.id,
      key: "embed",
      kind: "embed",
      label: "Private label",
      target: "../features/Billing.md",
      start: 0,
      end: markdown.indexOf("\n"),
    });
    const single = await preview({ selection: [story.id] });
    expect(single.json().documents[0]).toMatchObject({
      text: "",
      attachments: [],
    });
    const both = await preview({ selection: [story.id, feature.id] });
    expect(both.json().documents).toContainEqual(
      expect.objectContaining({
        title: "Checkout",
        attachments: [{ label: "Billing", text: "Invoices" }],
      }),
    );
    expect(
      (await preview({ selection: [feature.id] })).json().documents,
    ).toMatchObject([{ title: "Billing", attachments: [] }]);
  });

  test("anonymous publication preview selects private context explicitly and projects only visible content", async () => {
    const { preview, story } = await publicationFixture();
    const initial = await preview();
    expect(initial.statusCode, initial.body).toBe(200);
    expect(initial.json()).toMatchObject({
      visibility: "private",
      publicContext: false,
      documents: [],
    });
    const result = await preview({ selection: [story.id] });
    expect(result.headers["cache-control"]).toContain("no-store");
    expect(result.json().documents).toEqual([
      {
        title: "Checkout",
        type: "story",
        status: "approved",
        text: "Pay now.\nContact [email removed]",
        contributors: [{ name: "Ada", avatarUrl: null }],
        attachments: [{ label: "Receipt", text: "Paid" }],
        relationships: [],
      },
    ]);
    expect(result.json().warnings).toEqual(
      expect.arrayContaining(["personal", "references"]),
    );
    expect((await preview()).json().documents).toEqual([]);
  });

  test("anonymous publication preview blocks secrets in attachments and titles without echoing them", async () => {
    const { preview, story } = await publicationFixture();
    const selection = [story.id];
    for (const fields of [
      {
        markdown: `[Details](data:text/plain;base64,${Buffer.from("password=private-value").toString("base64")})`,
      },
      { markdown: "All clear", title: "werkli_pat_private-value" },
    ]) {
      await database.db
        .update(indexedContextArtifacts)
        .set(fields)
        .where(eq(indexedContextArtifacts.id, story.id));
      const result = await preview({ selection });
      expect(result.body).not.toContain("private-value");
      expect(result.json()).toMatchObject({
        warnings: ["secret"],
        documents: [],
        fingerprint: null,
      });
    }
  });

  test("anonymous publication preview rechecks context visibility and admin access on review", async () => {
    const { preview, workspaceId, story } = await publicationFixture();
    const outsider = await signIn("visitor@example.test");
    const [visitor] = await database.db
      .select()
      .from(users)
      .where(eq(users.email, "visitor@example.test"));
    await database.db
      .insert(workspaceMemberships)
      .values({ workspaceId, userId: visitor!.id, roles: ["viewer"] });
    expect((await preview({}, outsider)).statusCode).toBe(403);
    expect((await preview({}, "")).statusCode).toBe(401);
    expect((await preview()).json().fingerprint).toBeNull();
    forgejoRepositories[0]!.public = true;
    forgejoRepositories[1]!.public = false;
    personalUnavailable = true;
    const result = await preview();
    expect(result.statusCode, result.body).toBe(200);
    expect(result.json().documents).toHaveLength(2);
    expect(result.json().documents).toContainEqual(
      expect.objectContaining({
        title: "Checkout",
        relationships: [{ type: "part-of", title: "Billing" }],
      }),
    );
    const selection = [story.id];
    const approval = (await preview({ selection })).json().fingerprint;
    expect(approval).toBeTruthy();
    expect((await preview({ selection, approval })).statusCode).toBe(200);
    forgejoRepositories[0]!.public = false;
    expect((await preview({ selection, approval })).statusCode).toBe(404);
    personalUnavailable = false;
    expect((await preview({ selection, approval })).statusCode).toBe(409);
    expect(
      (await preview({ selection: [crypto.randomUUID()] })).statusCode,
    ).toBe(409);
    expect((await preview({}, "")).statusCode).toBe(401);
  });

  test("project setup distinguishes credential reach from public choices and withholds private names", async () => {
    const cookie = await signIn();
    const headers = { cookie, origin };
    const workspaceId = (
      await app.inject({
        method: "POST",
        url: "/api/workspaces",
        headers,
        payload: { name: "Existing", slug: "existing", capabilities: ["core"] },
      })
    ).json().id;
    const url = `/api/workspaces/${workspaceId}/git-forge`;
    await app.inject({
      method: "PUT",
      url,
      headers,
      payload: {
        baseUrl: "https://forge.example.test",
        token: "selection-token",
      },
    });
    forgejoRepositories = ["app", "context", "private", "unknown"].map(
      (name, index) => ({
        id: index + 1,
        fullName: `team/${name}`,
        cloneUrl: `https://forge.example.test/team/${name}.git`,
        defaultBranch: "main",
        permissions: { push: index === 0, admin: false },
        ...(index === 3 ? {} : { public: index < 2 }),
      }),
    );
    const scope = await app.inject({
      method: "GET",
      url: `${url}/project`,
      headers,
    });
    expect(scope.statusCode, scope.body).toBe(200);
    expect(scope.json()).toMatchObject({
      accessible: 4,
      repositories: [
        { fullName: "team/app", push: true, admin: false },
        { fullName: "team/context", push: false, admin: false },
      ],
    });
    expect(scope.body).not.toMatch(/team\/(private|unknown)|selection-token/);
    const outsider = await signIn("unrelated@example.com");
    const denied = await app.inject({
      method: "GET",
      url: `${url}/project`,
      headers: { cookie: outsider },
    });
    expect(denied.statusCode).toBe(404);
    expect(denied.body).not.toContain("team/");
    const repositories = `/api/workspaces/${workspaceId}/repositories`;
    const connect = (kind: string, id: number) =>
      app.inject({
        method: "PUT",
        url: `${repositories}/${kind}`,
        headers,
        payload: {
          url: forgejoRepositories[id - 1]!.cloneUrl,
          ref: "main",
          project: {
            connectionId: scope.json().connectionId,
            generation: 1,
            externalRepositoryId: id,
          },
        },
      });
    for (const id of [3, 4])
      expect((await connect("context", id)).statusCode).toBe(404);
    const [first, replay] = await Promise.all([
      connect("primary_application", 1),
      connect("primary_application", 1),
    ]);
    expect(first.statusCode, first.body).toBe(202);
    expect(replay.json()).toMatchObject({ id: first.json().id, generation: 1 });
    expect((await connect("context", 1)).statusCode).toBe(409);
    expect((await connect("primary_application", 2)).statusCode).toBe(409);
    forgejoRepositories[1]!.public = false;
    expect((await connect("context", 2)).statusCode).toBe(404);
    const resume = async () =>
      (await app.inject({ method: "GET", url: repositories, headers })).json();
    expect(await resume()).toMatchObject([
      { kind: "primary_application", generation: 1 },
    ]);
    forgejoRepositories[0]!.public = false;
    expect((await app.inject({ url: repositories, headers })).statusCode).toBe(
      404,
    );
    forgejoRepositories[0]!.public = true;
    forgejoRepositories[1]!.public = true;
    expect((await connect("context", 2)).statusCode).toBe(202);
    expect(await resume()).toHaveLength(2);
    for (const kind of ["primary_application", "context"]) {
      expect(
        (
          await app.inject({
            method: "DELETE",
            url: `${repositories}/${kind}`,
            headers,
          })
        ).statusCode,
      ).toBe(204);
    }
    expect(await resume()).toEqual([]);
    const restored = await connect("context", 2);
    expect(restored.statusCode, restored.body).toBe(202);
    expect(restored.json()).toMatchObject({
      kind: "context",
      status: "never_synchronized",
      revision: null,
      provider: null,
    });
    expect(forgejoWebhookCalls).toEqual([]);
  });

  test("owners list only provider-visible Forgejo repositories and select one for synchronization", async () => {
    const ownerCookie = await signIn();
    const workspaceId = (
      await app.inject({
        method: "POST",
        url: "/api/workspaces",
        headers: { cookie: ownerCookie, origin },
        payload: {
          name: "Selection",
          slug: "selection",
          capabilities: ["core"],
        },
      })
    ).json<{ id: string }>().id;
    await signIn("viewer@example.com");
    const [viewer] = await database.db
      .select()
      .from(users)
      .where(eq(users.email, "viewer@example.com"));
    await database.db
      .insert(workspaceMemberships)
      .values({ workspaceId, userId: viewer!.id, roles: ["viewer"] });
    const viewerCookie = await signIn("viewer@example.com");
    forgejoRepositories = [
      {
        public: true,
        id: 101,
        fullName: "team/context",
        cloneUrl: "https://forge.example.test/team/context.git",
        defaultBranch: "main",
        permissions: { push: true, admin: false },
      },
      {
        public: true,
        id: 202,
        fullName: "team/application",
        cloneUrl: "https://forge.example.test/team/application.git",
        defaultBranch: "trunk",
        permissions: { push: false, admin: false },
      },
    ];
    await app.inject({
      method: "PUT",
      url: `/api/workspaces/${workspaceId}/git-forge`,
      headers: { cookie: ownerCookie, origin },
      payload: {
        baseUrl: "https://forge.example.test",
        token: "selection-token",
      },
    });

    const listed = await app.inject({
      method: "GET",
      url: `/api/workspaces/${workspaceId}/git-forge/repositories`,
      headers: { cookie: ownerCookie },
    });
    expect(listed.statusCode, listed.body).toBe(200);
    expect(listed.json()).toEqual([
      {
        externalRepositoryId: 101,
        fullName: "team/context",
        defaultBranch: "main",
      },
      {
        externalRepositoryId: 202,
        fullName: "team/application",
        defaultBranch: "trunk",
      },
    ]);
    expect(listed.body).not.toContain("cloneUrl");
    expect(
      (
        await app.inject({
          method: "GET",
          url: `/api/workspaces/${workspaceId}/git-forge/repositories`,
          headers: { cookie: viewerCookie },
        })
      ).statusCode,
    ).toBe(403);

    const missing = await app.inject({
      method: "POST",
      url: `/api/workspaces/${workspaceId}/git-forge/repositories`,
      headers: { cookie: ownerCookie, origin },
      payload: { kind: "context", externalRepositoryId: 999 },
    });
    expect(missing.statusCode).toBe(404);
    expect(missing.json()).toMatchObject({
      error: { code: "git_forge_repository_not_found" },
    });
    const selected = await app.inject({
      method: "POST",
      url: `/api/workspaces/${workspaceId}/git-forge/repositories`,
      headers: { cookie: ownerCookie, origin },
      payload: { kind: "context", externalRepositoryId: 101 },
    });
    expect(selected.statusCode, selected.body).toBe(202);
    expect(selected.body).not.toContain("selection-token");
    expect(selected.json()).toMatchObject({
      workspaceId,
      kind: "context",
      url: "https://forge.example.test/team/context.git",
      ref: "main",
      status: "never_synchronized",
      provider: {
        type: "forgejo",
        externalRepositoryId: 101,
        fullName: "team/context",
        defaultBranch: "main",
        connectionId: expect.any(String),
      },
    });
    const [stored] = await database.db.select().from(repositoryConnections);
    expect(stored).toMatchObject({
      gitForgeConnectionId: null,
      externalRepositoryId: null,
      fullName: null,
      defaultBranch: null,
      pendingGitForgeConnectionId: expect.any(String),
      pendingExternalRepositoryId: 101,
      pendingFullName: "team/context",
      pendingDefaultBranch: "main",
      pendingUrl: "https://forge.example.test/team/context.git",
      pendingRef: "main",
      generation: 1,
    });
    expect(stored?.pendingCredentialEncrypted).toBeTruthy();
    const [forgejoConnection] = await database.db
      .select()
      .from(gitForgeConnections)
      .where(eq(gitForgeConnections.workspaceId, workspaceId));
    const webhookSecret = decryptRepositoryCredential(
      forgejoConnection!.webhookSecretEncrypted,
      Buffer.alloc(32, 7).toString("base64"),
    ).token;
    expect(forgejoWebhookCalls).toEqual([
      {
        fullName: "team/context",
        callbackUrl: `https://api.example.test/base/api/webhooks/git-forge/${forgejoConnection!.webhookId}`,
        secret: webhookSecret,
      },
    ]);
    expect(
      await database.db
        .select()
        .from(jobOutbox)
        .where(eq(jobOutbox.queue, "repository-synchronize")),
    ).toHaveLength(1);
    expect(
      (
        await app.inject({
          method: "POST",
          url: `/api/workspaces/${workspaceId}/git-forge/repositories`,
          headers: { cookie: viewerCookie, origin },
          payload: { kind: "primary_application", externalRepositoryId: 202 },
        })
      ).statusCode,
    ).toBe(403);

    const publicList = await app.inject({
      method: "GET",
      url: `/api/workspaces/${workspaceId}/repositories`,
      headers: { cookie: viewerCookie },
    });
    expect(publicList.statusCode, publicList.body).toBe(200);
    expect(publicList.json()).toEqual([selected.json()]);
    forgejoRepositories.push({
      ...forgejoRepositories[1]!,
      id: 303,
      fullName: "team/mobile",
      cloneUrl: "https://forge.example.test/team/mobile.git",
    });
    const connectApplication = async (externalRepositoryId: number) => {
      const response = await app.inject({
        method: "POST",
        url: `/api/workspaces/${workspaceId}/git-forge/repositories`,
        headers: { cookie: ownerCookie, origin },
        payload: { kind: "application", externalRepositoryId },
      });
      expect(response.statusCode, response.body).toBe(202);
      return response.json<{ id: string }>().id;
    };
    const first = await connectApplication(202);
    expect(await connectApplication(303)).not.toBe(first);
    expect(await connectApplication(202)).toBe(first);
    const duplicate = await app.inject({
      method: "POST",
      url: `/api/workspaces/${workspaceId}/git-forge/repositories`,
      headers: { cookie: ownerCookie, origin },
      payload: { kind: "primary_application", externalRepositoryId: 202 },
    });
    expect(duplicate.statusCode, duplicate.body).toBe(409);
    expect(duplicate.json().error.code).toBe("repository_already_connected");
    const replacementUrl = "https://git.example.test/team/replacement.git";
    await database.db
      .update(repositoryConnections)
      .set({
        gitForgeConnectionId: forgejoConnection!.id,
        externalRepositoryId: 202,
        fullName: "team/application",
        defaultBranch: "trunk",
        url: forgejoRepositories[1]!.cloneUrl,
        ref: "trunk",
        pendingUrl: replacementUrl,
        pendingGitForgeConnectionId: null,
        pendingExternalRepositoryId: null,
        pendingFullName: null,
        pendingDefaultBranch: null,
      })
      .where(eq(repositoryConnections.id, first));
    const attemptedAdd = await app.inject({
      method: "POST",
      url: `/api/workspaces/${workspaceId}/git-forge/repositories`,
      headers: { cookie: ownerCookie, origin },
      payload: { kind: "application", externalRepositoryId: 202 },
    });
    expect(attemptedAdd.statusCode, attemptedAdd.body).toBe(409);
    const [unchanged] = await database.db
      .select()
      .from(repositoryConnections)
      .where(eq(repositoryConnections.id, first));
    expect(unchanged?.pendingUrl).toBe(replacementUrl);
    expect(selected.body).not.toContain(webhookSecret);
    expect(
      JSON.stringify(
        await database.db
          .select()
          .from(auditEvents)
          .where(eq(auditEvents.workspaceId, workspaceId)),
      ),
    ).not.toContain(webhookSecret);
    expect(
      JSON.stringify(await database.db.select().from(jobOutbox)),
    ).not.toContain(webhookSecret);
  });

  test("repository selection does not commit when Forgejo webhook registration fails", async () => {
    const cookie = await signIn();
    const workspaceId = (
      await app.inject({
        method: "POST",
        url: "/api/workspaces",
        headers: { cookie, origin },
        payload: {
          name: "Webhook failure",
          slug: "webhook-failure",
          capabilities: ["core"],
        },
      })
    ).json<{ id: string }>().id;
    forgejoRepositories = [
      {
        public: true,
        id: 101,
        fullName: "team/context",
        cloneUrl: "https://forge.example.test/team/context.git",
        defaultBranch: "main",
        permissions: { push: true, admin: false },
      },
    ];
    await app.inject({
      method: "PUT",
      url: `/api/workspaces/${workspaceId}/git-forge`,
      headers: { cookie, origin },
      payload: {
        baseUrl: "https://forge.example.test",
        token: "registration-token",
      },
    });
    forgejoWebhookFailure = new ForgejoError("git_forge_unavailable");

    const response = await app.inject({
      method: "POST",
      url: `/api/workspaces/${workspaceId}/git-forge/repositories`,
      headers: { cookie, origin },
      payload: { kind: "context", externalRepositoryId: 101 },
    });
    expect(response.statusCode).toBe(502);
    expect(response.json()).toMatchObject({
      error: { code: "git_forge_unavailable" },
    });
    expect(await database.db.select().from(repositoryConnections)).toHaveLength(
      0,
    );
    expect(
      await database.db
        .select()
        .from(jobOutbox)
        .where(eq(jobOutbox.queue, "repository-synchronize")),
    ).toHaveLength(0);
    expect(
      (
        await database.db
          .select()
          .from(gitForgeConnections)
          .where(eq(gitForgeConnections.workspaceId, workspaceId))
      )[0],
    ).toMatchObject({
      status: "unavailable",
      errorCode: "git_forge_unavailable",
    });
  });

  test.each([
    ["git_forge_credential_revoked", 502],
    ["git_forge_rate_limited", 429],
  ] as const)(
    "provider failure %s has a stable response and sanitized visible status",
    async (errorCode, statusCode) => {
      const cookie = await signIn();
      const workspaceId = (
        await app.inject({
          method: "POST",
          url: "/api/workspaces",
          headers: { cookie, origin },
          payload: {
            name: `Failure ${errorCode}`,
            slug: `failure-${errorCode.replaceAll("_", "-")}`,
            capabilities: ["core"],
          },
        })
      ).json<{ id: string }>().id;
      const token = "provider-failure-secret";
      await app.inject({
        method: "PUT",
        url: `/api/workspaces/${workspaceId}/git-forge`,
        headers: { cookie, origin },
        payload: { baseUrl: "https://forge.example.test", token },
      });
      forgejoFailure = new ForgejoError(errorCode);

      const response = await app.inject({
        method: "GET",
        url: `/api/workspaces/${workspaceId}/git-forge/repositories`,
        headers: { cookie },
      });
      expect(response.statusCode, response.body).toBe(statusCode);
      expect(response.json()).toMatchObject({
        error: {
          code: errorCode,
          message: "Git forge could not complete the request",
          requestId: expect.any(String),
        },
      });
      expect(response.body).not.toContain(token);
      const visible = await app.inject({
        method: "GET",
        url: `/api/workspaces/${workspaceId}/git-forge`,
        headers: { cookie },
      });
      expect(visible.json()).toMatchObject({
        status: "unavailable",
        errorCode,
      });
      const audits = await database.db
        .select()
        .from(auditEvents)
        .where(eq(auditEvents.workspaceId, workspaceId));
      expect(audits).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            action: "git_forge.provider_failed",
            outcome: "failed",
            metadata: { errorCode },
          }),
        ]),
      );
      expect(JSON.stringify(audits)).not.toContain(token);
    },
  );

  test("Forgejo webhooks verify exact bytes, sanitize failures, and deduplicate durable delivery", async () => {
    const cookie = await signIn();
    const workspaceId = (
      await app.inject({
        method: "POST",
        url: "/api/workspaces",
        headers: { cookie, origin },
        payload: { name: "Webhooks", slug: "webhooks", capabilities: ["core"] },
      })
    ).json<{ id: string }>().id;
    await app.inject({
      method: "PUT",
      url: `/api/workspaces/${workspaceId}/git-forge`,
      headers: { cookie, origin },
      payload: {
        baseUrl: "https://forge.example.test",
        token: "webhook-api-token",
      },
    });
    const [connection] = await database.db
      .select()
      .from(gitForgeConnections)
      .where(eq(gitForgeConnections.workspaceId, workspaceId));
    const webhookId = connection!.webhookId;
    const webhookSecret = decryptRepositoryCredential(
      connection!.webhookSecretEncrypted,
      Buffer.alloc(32, 7).toString("base64"),
    ).token;
    const rawBody =
      '{ "ref": "refs/heads/main", "repository": { "id": 101 } }\n';

    const invalid = await app.inject({
      method: "POST",
      url: `/api/webhooks/git-forge/${webhookId}`,
      headers: {
        "content-type": "application/json",
        "x-forgejo-delivery": "delivery-invalid",
        "x-forgejo-event": "push",
        "x-forgejo-signature": "sha256=" + "0".repeat(64),
      },
      payload: rawBody,
    });
    expect(invalid.statusCode).toBe(401);
    expect(invalid.json()).toMatchObject({
      error: { code: "git_forge_invalid_webhook_signature" },
    });
    expect(
      await database.db.select().from(gitForgeWebhookDeliveries),
    ).toHaveLength(0);
    const invalidAudit = (
      await database.db
        .select()
        .from(auditEvents)
        .where(eq(auditEvents.workspaceId, workspaceId))
    ).find(({ action }) => action === "git_forge.webhook_rejected");
    expect(invalidAudit).toMatchObject({
      actorId: null,
      outcome: "failed",
      metadata: { errorCode: "git_forge_invalid_webhook_signature" },
    });
    expect(JSON.stringify(invalidAudit)).not.toContain(rawBody.trim());
    expect(JSON.stringify(invalidAudit)).not.toContain("0".repeat(64));
    expect(await database.db.select().from(gitForgeConnections)).toMatchObject([
      { status: "current", errorCode: "git_forge_invalid_webhook_signature" },
    ]);

    const signature = `sha256=${createHmac("sha256", webhookSecret).update(rawBody).digest("hex")}`;
    const request = () =>
      app.inject({
        method: "POST" as const,
        url: `/api/webhooks/git-forge/${webhookId}`,
        headers: {
          "content-type": "application/json",
          "x-forgejo-delivery": "delivery-1",
          "x-forgejo-event": "push",
          "x-forgejo-signature": signature,
        },
        payload: rawBody,
      });
    const accepted = await request();
    expect(accepted.statusCode, accepted.body).toBe(202);
    expect(accepted.json()).toEqual({ accepted: true });
    expect((await request()).statusCode).toBe(202);
    const deliveries = await database.db
      .select()
      .from(gitForgeWebhookDeliveries);
    expect(deliveries).toMatchObject([
      {
        connectionId: connection!.id,
        deliveryId: "delivery-1",
        event: "push",
        rawBody,
        status: "pending",
      },
    ]);
    const outbox = await database.db
      .select()
      .from(jobOutbox)
      .where(eq(jobOutbox.queue, "git-forge-webhook"));
    expect(outbox).toHaveLength(1);
    expect(outbox[0]?.payload).toEqual({
      connectionId: connection!.id,
      deliveryId: "delivery-1",
    });

    await database.db
      .update(gitForgeConnections)
      .set({ status: "unavailable", errorCode: "git_forge_unavailable" })
      .where(eq(gitForgeConnections.id, connection!.id));
    const malformedBody = '{"ref":';
    const malformed = await app.inject({
      method: "POST",
      url: `/api/webhooks/git-forge/${webhookId}`,
      headers: {
        "content-type": "application/json",
        "x-forgejo-delivery": "delivery-malformed",
        "x-forgejo-event": "push",
        "x-forgejo-signature": createHmac("sha256", webhookSecret)
          .update(malformedBody)
          .digest("hex"),
      },
      payload: malformedBody,
    });
    expect(malformed.statusCode, malformed.body).toBe(202);
    expect(
      await database.db
        .select()
        .from(gitForgeWebhookDeliveries)
        .where(eq(gitForgeWebhookDeliveries.deliveryId, "delivery-malformed")),
    ).toMatchObject([{ rawBody: malformedBody, status: "pending" }]);
    expect(await database.db.select().from(gitForgeConnections)).toMatchObject([
      { status: "unavailable", errorCode: "git_forge_unavailable" },
    ]);

    const oversizedHeader = await app.inject({
      method: "POST",
      url: `/api/webhooks/git-forge/${webhookId}`,
      headers: {
        "content-type": "application/json",
        "x-forgejo-delivery": "x".repeat(256),
        "x-forgejo-event": "push",
        "x-forgejo-signature": signature,
      },
      payload: rawBody,
    });
    expect(oversizedHeader.statusCode).toBe(400);
    expect(oversizedHeader.json()).toMatchObject({
      error: { code: "invalid_git_forge_webhook_headers" },
    });
  });

  test("artifact browsing requires a completed current index and hides workspaces from outsiders", async () => {
    const ownerCookie = await signIn();
    const created = await app.inject({
      method: "POST",
      url: "/api/workspaces",
      headers: { cookie: ownerCookie, origin },
      payload: {
        name: "Context",
        slug: "context",
        capabilities: ["core", "product"],
      },
    });
    const workspaceId = created.json<{ id: string }>().id;
    const missing = await app.inject({
      method: "GET",
      url: `/api/workspaces/${workspaceId}/artifacts`,
      headers: { cookie: ownerCookie },
    });
    expect(missing.statusCode).toBe(409);
    expect(missing.json()).toMatchObject({
      error: { code: "context_not_indexed" },
    });

    const outsiderCookie = await signIn("outsider@example.com");
    expect(
      (
        await app.inject({
          method: "GET",
          url: `/api/workspaces/${workspaceId}/artifacts`,
          headers: { cookie: outsiderCookie },
        })
      ).statusCode,
    ).toBe(404);
  });

  test("code browsing requires a completed current application index and hides workspaces from outsiders", async () => {
    const ownerCookie = await signIn();
    const created = await app.inject({
      method: "POST",
      url: "/api/workspaces",
      headers: { cookie: ownerCookie, origin },
      payload: {
        name: "Application",
        slug: "application",
        capabilities: ["core"],
      },
    });
    const workspaceId = created.json<{ id: string }>().id;

    const missing = await app.inject({
      method: "GET",
      url: `/api/workspaces/${workspaceId}/code`,
      headers: { cookie: ownerCookie },
    });
    expect(missing.statusCode).toBe(409);
    expect(missing.json()).toMatchObject({
      error: { code: "application_not_indexed" },
    });

    const outsiderCookie = await signIn("code-outsider@example.com");
    expect(
      (
        await app.inject({
          method: "GET",
          url: `/api/workspaces/${workspaceId}/code`,
          headers: { cookie: outsiderCookie },
        })
      ).statusCode,
    ).toBe(404);
  });

  test("re-registering a removed application source does not expose its old index", async () => {
    const cookie = await signIn();
    const workspaceId = (
      await app.inject({
        method: "POST",
        url: "/api/workspaces",
        headers: { cookie, origin },
        payload: {
          name: "Removed application",
          slug: "removed-application",
          capabilities: ["core"],
        },
      })
    ).json<{ id: string }>().id;
    const [connection] = await database.db
      .insert(repositoryConnections)
      .values({
        workspaceId,
        kind: "primary_application",
        url: "https://git.example.test/old.git",
        ref: "main",
        status: "current",
        currentRevision: pinnedRevision,
      })
      .returning();
    const coverage = {
      totalFileCount: 0,
      indexedFileCount: 0,
      excludedFileCount: 0,
      exclusionCounts: {
        binary: 0,
        oversized: 0,
        generated: 0,
        ignored: 0,
        policyDenied: 0,
        symlink: 0,
      },
    };
    await database.db.insert(applicationIndexRuns).values({
      workspaceId,
      connectionId: connection!.id,
      revision: pinnedRevision,
      sourceUrl: connection!.url!,
      sourceRef: connection!.ref!,
      jobId: "removed-index",
      status: "completed",
      current: true,
      coverage,
      completedAt: new Date(),
    });
    await database.db.insert(repositoryRevisions).values({
      connectionId: connection!.id,
      operationId: crypto.randomUUID(),
      revision: pinnedRevision,
      url: connection!.url!,
      ref: connection!.ref!,
      sourceTimestamp: new Date(),
    });

    expect(
      (
        await app.inject({
          method: "DELETE",
          url: `/api/workspaces/${workspaceId}/repositories/primary_application`,
          headers: { cookie, origin },
        })
      ).statusCode,
    ).toBe(204);
    const primary = `/api/workspaces/${workspaceId}/repositories/primary_application`;
    const reconnected = await app.inject({
      method: "PUT",
      url: primary,
      headers: { cookie, origin },
      payload: { url: "https://git.example.test/replacement.git", ref: "main" },
    });
    expect(reconnected.statusCode, reconnected.body).toBe(202);
    expect(reconnected.json().id).not.toBe(connection!.id);
    const staleRemoval = await app.inject({
      method: "DELETE",
      url: `${primary}?connectionId=${connection!.id}&generation=${reconnected.json().generation}`,
      headers: { cookie, origin },
    });
    expect(staleRemoval.statusCode, staleRemoval.body).toBe(409);
    for (const key of ["primary_application", connection!.id]) {
      const historical = await app.inject({
        method: "GET",
        url: `/api/workspaces/${workspaceId}/repositories/${key}/revisions`,
        headers: { cookie },
      });
      expect(historical.statusCode, historical.body).toBe(200);
      expect(historical.json()).toMatchObject([
        { connectionId: connection!.id, revision: pinnedRevision },
      ]);
    }

    const response = await app.inject({
      method: "GET",
      url: `/api/workspaces/${workspaceId}/code`,
      headers: { cookie },
    });
    expect(response.statusCode).toBe(409);
    expect(response.json()).toMatchObject({
      error: { code: "application_not_indexed" },
    });
  });

  test("code collection searches paths, source, and symbols with normalized scopes and provenance", async () => {
    const cookie = await signIn();
    const workspaceId = (
      await app.inject({
        method: "POST",
        url: "/api/workspaces",
        headers: { cookie, origin },
        payload: {
          name: "Code search",
          slug: "code-search",
          capabilities: ["core"],
        },
      })
    ).json<{ id: string }>().id;
    const [connection] = await database.db
      .insert(repositoryConnections)
      .values({
        workspaceId,
        kind: "primary_application",
        url: "https://git.example.test/team/application.git",
        ref: "main",
        status: "current",
        currentRevision: pinnedRevision,
      })
      .returning();
    const coverage = {
      totalFileCount: 3,
      indexedFileCount: 3,
      excludedFileCount: 0,
      exclusionCounts: {
        binary: 0,
        oversized: 0,
        generated: 0,
        ignored: 0,
        policyDenied: 0,
        symlink: 0,
      },
    };
    const [run] = await database.db
      .insert(applicationIndexRuns)
      .values({
        workspaceId,
        connectionId: connection!.id,
        revision: pinnedRevision,
        sourceUrl: connection!.url!,
        sourceRef: connection!.ref!,
        sourceFullName: connection!.fullName,
        jobId: "code-search-index",
        status: "completed",
        current: true,
        fileCount: 3,
        symbolCount: 3,
        coverage,
        completedAt: new Date(),
      })
      .returning();
    const [literalPath, payment, readme] = await database.db
      .insert(indexedApplicationFiles)
      .values([
        {
          runId: run!.id,
          path: "src/account_100%.ts",
          language: "typescript",
          content: "export class AccountController {}",
          byteCount: 33,
          checksum: "1".repeat(64),
          searchDocument: "src/account_100%.ts export class AccountController",
        },
        {
          runId: run!.id,
          path: "src/payment.ts",
          language: "typescript",
          content: "export function settleInvoice() {}",
          byteCount: 34,
          checksum: "2".repeat(64),
          searchDocument: "src/payment.ts export function settleInvoice",
        },
        {
          runId: run!.id,
          path: "README.md",
          language: "markdown",
          content: "Settlement invoice guide",
          byteCount: 24,
          checksum: "3".repeat(64),
          searchDocument: "README.md Settlement invoice guide",
        },
      ])
      .returning();
    await database.db.insert(indexedApplicationSymbols).values([
      {
        runId: run!.id,
        fileId: literalPath!.id,
        name: "AccountController",
        kind: "class",
        startLine: 1,
        startColumn: 8,
        endLine: 1,
        endColumn: 34,
        searchDocument: "AccountController class src/account_100%.ts",
      },
      {
        runId: run!.id,
        fileId: payment!.id,
        name: "settleInvoice",
        kind: "function",
        startLine: 1,
        startColumn: 8,
        endLine: 1,
        endColumn: 35,
        searchDocument: "settleInvoice function src/payment.ts",
      },
      {
        runId: run!.id,
        fileId: payment!.id,
        name: "SettlementHandler",
        kind: "class",
        startLine: 3,
        startColumn: 1,
        endLine: 8,
        endColumn: 2,
        searchDocument: "SettlementHandler class src/payment.ts",
      },
    ]);

    const listed = await app.inject({
      method: "GET",
      url: `/api/workspaces/${workspaceId}/code?q=%20Settlement%20`,
      headers: { cookie },
    });
    expect(listed.statusCode, listed.body).toBe(200);
    expect(listed.json()).toMatchObject({
      repository: {
        connectionId: connection!.id,
        kind: "primary_application",
        url: connection!.url,
        ref: "main",
        fullName: null,
      },
      indexedRevision: pinnedRevision,
      sourceRevision: pinnedRevision,
      sourceStatus: "current",
      sourceErrorCode: null,
      indexStatus: "current",
      coverage,
      filters: {
        q: "Settlement",
      },
    });
    expect(
      listed.json<{
        files: { connectionId: string; revision: string; path: string }[];
      }>().files,
    ).toEqual([
      expect.objectContaining({
        connectionId: connection!.id,
        revision: pinnedRevision,
        path: readme!.path,
      }),
    ]);

    const cases = [
      ["q=ACCOUNT_100%25", [literalPath!.path]],
      ["q=export%20function", [payment!.path]],
    ] as const;
    for (const [query, paths] of cases) {
      const response = await app.inject({
        method: "GET",
        url: `/api/workspaces/${workspaceId}/code?${query}`,
        headers: { cookie },
      });
      expect(response.statusCode, response.body).toBe(200);
      expect(
        response
          .json<{ files: { path: string }[] }>()
          .files.map(({ path }) => path),
      ).toEqual(paths);
    }

    const unfiltered = await app.inject({
      method: "GET",
      url: `/api/workspaces/${workspaceId}/code`,
      headers: { cookie },
    });
    expect(
      unfiltered
        .json<{ files: { path: string }[] }>()
        .files.map(({ path }) => path),
    ).toEqual(["README.md", "src/account_100%.ts", "src/payment.ts"]);

    await database.db
      .update(repositoryConnections)
      .set({ sourceGeneration: 2 })
      .where(eq(repositoryConnections.id, connection!.id));
    expect(
      (
        await app.inject({
          method: "GET",
          url: `/api/workspaces/${workspaceId}/code`,
          headers: { cookie },
        })
      ).json(),
    ).toMatchObject({
      indexedRevision: pinnedRevision,
      sourceRevision: pinnedRevision,
      indexStatus: "stale",
    });
    await database.db
      .update(repositoryConnections)
      .set({ sourceGeneration: 1 })
      .where(eq(repositoryConnections.id, connection!.id));

    for (const query of [`q=${"x".repeat(201)}`, "q=one&q=two"]) {
      const invalid = await app.inject({
        method: "GET",
        url: `/api/workspaces/${workspaceId}/code?${query}`,
        headers: { cookie },
      });
      expect(invalid.statusCode).toBe(400);
      expect(invalid.json()).toMatchObject({
        error: { code: "invalid_code_filters" },
      });
    }

    await database.db
      .update(repositoryConnections)
      .set({ status: "unavailable", errorCode: "repository_unavailable" })
      .where(eq(repositoryConnections.id, connection!.id));
    expect(
      (
        await app.inject({
          method: "GET",
          url: `/api/workspaces/${workspaceId}/code`,
          headers: { cookie },
        })
      ).json(),
    ).toMatchObject({
      sourceStatus: "unavailable",
      sourceErrorCode: "repository_unavailable",
      indexStatus: "stale",
    });

    const sourceRevision = "b".repeat(40);
    await database.db
      .update(repositoryConnections)
      .set({
        currentRevision: sourceRevision,
        status: "current",
        errorCode: null,
      })
      .where(eq(repositoryConnections.id, connection!.id));
    expect(
      (
        await app.inject({
          method: "GET",
          url: `/api/workspaces/${workspaceId}/code`,
          headers: { cookie },
        })
      ).json(),
    ).toMatchObject({
      indexedRevision: pinnedRevision,
      sourceRevision,
      indexStatus: "stale",
    });
    await database.db.insert(applicationIndexRuns).values({
      workspaceId,
      connectionId: connection!.id,
      revision: sourceRevision,
      sourceUrl: connection!.url!,
      sourceRef: connection!.ref!,
      sourceFullName: connection!.fullName,
      jobId: "failed-code-index",
      status: "failed",
      current: false,
      attempts: 1,
      errorCode: "application_index_failed",
      updatedAt: new Date(Date.now() + 1_000),
    });
    expect(
      (
        await app.inject({
          method: "GET",
          url: `/api/workspaces/${workspaceId}/code`,
          headers: { cookie },
        })
      ).json(),
    ).toMatchObject({
      indexedRevision: pinnedRevision,
      sourceRevision,
      sourceStatus: "current",
      sourceErrorCode: null,
      indexStatus: "failed",
    });
  });

  test("code file detail stays revision-pinned and validates workspace-scoped identity", async () => {
    const cookie = await signIn();
    const workspaceId = (
      await app.inject({
        method: "POST",
        url: "/api/workspaces",
        headers: { cookie, origin },
        payload: {
          name: "Code detail",
          slug: "code-detail",
          capabilities: ["core"],
        },
      })
    ).json<{ id: string }>().id;
    const [connection] = await database.db
      .insert(repositoryConnections)
      .values({
        workspaceId,
        kind: "primary_application",
        url: "https://git.example.test/team/application.git",
        ref: "main",
        status: "current",
        currentRevision: pinnedRevision,
      })
      .returning();
    const coverage = {
      totalFileCount: 1,
      indexedFileCount: 1,
      excludedFileCount: 0,
      exclusionCounts: {
        binary: 0,
        oversized: 0,
        generated: 0,
        ignored: 0,
        policyDenied: 0,
        symlink: 0,
      },
    };
    const [oldRun] = await database.db
      .insert(applicationIndexRuns)
      .values({
        workspaceId,
        connectionId: connection!.id,
        revision: pinnedRevision,
        sourceUrl: connection!.url!,
        sourceRef: connection!.ref!,
        sourceFullName: connection!.fullName,
        jobId: "old-code-index",
        status: "completed",
        current: true,
        fileCount: 1,
        symbolCount: 2,
        coverage,
        completedAt: new Date(),
      })
      .returning();
    const [oldFile] = await database.db
      .insert(indexedApplicationFiles)
      .values({
        runId: oldRun!.id,
        path: "src/main.ts",
        language: "typescript",
        content: "old source",
        byteCount: 10,
        checksum: "4".repeat(64),
        searchDocument: "src/main.ts old source",
      })
      .returning();
    await database.db.insert(indexedApplicationSymbols).values([
      {
        runId: oldRun!.id,
        fileId: oldFile!.id,
        name: "later",
        kind: "function",
        startLine: 5,
        startColumn: 1,
        endLine: 6,
        endColumn: 2,
        searchDocument: "later function src/main.ts",
      },
      {
        runId: oldRun!.id,
        fileId: oldFile!.id,
        name: "first",
        kind: "class",
        startLine: 1,
        startColumn: 1,
        endLine: 3,
        endColumn: 2,
        searchDocument: "first class src/main.ts",
      },
    ]);
    const newRevision = "c".repeat(40);
    await database.db
      .update(applicationIndexRuns)
      .set({ current: false })
      .where(eq(applicationIndexRuns.id, oldRun!.id));
    await database.db
      .update(repositoryConnections)
      .set({ currentRevision: newRevision })
      .where(eq(repositoryConnections.id, connection!.id));
    const [newRun] = await database.db
      .insert(applicationIndexRuns)
      .values({
        workspaceId,
        connectionId: connection!.id,
        revision: newRevision,
        sourceUrl: connection!.url!,
        sourceRef: connection!.ref!,
        sourceFullName: connection!.fullName,
        jobId: "new-code-index",
        status: "completed",
        current: true,
        fileCount: 1,
        symbolCount: 0,
        coverage,
        completedAt: new Date(Date.now() + 1_000),
      })
      .returning();
    await database.db.insert(indexedApplicationFiles).values({
      runId: newRun!.id,
      path: "src/main.ts",
      language: "typescript",
      content: "new source",
      byteCount: 10,
      checksum: "5".repeat(64),
      searchDocument: "src/main.ts new source",
    });

    const pinnedQuery = `connectionId=${connection!.id}&sourceGeneration=1&revision=${pinnedRevision}`;
    const folderUrl = `/api/workspaces/${workspaceId}/code?${pinnedQuery}&directory=src`;
    const historicalFolder = await app.inject({
      method: "GET",
      url: folderUrl,
      headers: { cookie },
    });
    expect(historicalFolder.json()).toMatchObject({
      indexedRevision: pinnedRevision,
      files: [{ path: "src/main.ts", revision: pinnedRevision }],
    });
    const detailUrl = `/api/workspaces/${workspaceId}/code/file?${pinnedQuery}&path=src%2Fmain.ts`;
    const detail = await app.inject({
      method: "GET",
      url: detailUrl,
      headers: { cookie },
    });
    expect(detail.statusCode, detail.body).toBe(200);
    expect(detail.json()).toMatchObject({
      repository: {
        connectionId: connection!.id,
        kind: "primary_application",
        fullName: null,
      },
      indexedRevision: pinnedRevision,
      sourceRevision: newRevision,
      indexStatus: "stale",
      connectionId: connection!.id,
      revision: pinnedRevision,
      path: "src/main.ts",
      content: "old source",
      coverage,
    });
    expect(
      (
        await app.inject({
          method: "GET",
          url: `/api/workspaces/${workspaceId}/code`,
          headers: { cookie },
        })
      ).json<{ files: { revision: string }[] }>().files,
    ).toEqual([expect.objectContaining({ revision: newRevision })]);

    const invalidQueries = [
      `connectionId=not-a-uuid&sourceGeneration=1&revision=${pinnedRevision}&path=src%2Fmain.ts`,
      `connectionId=${connection!.id}&sourceGeneration=0&revision=${pinnedRevision}&path=src%2Fmain.ts`,
      `connectionId=${connection!.id}&sourceGeneration=2147483648&revision=${pinnedRevision}&path=src%2Fmain.ts`,
      `connectionId=${connection!.id}&sourceGeneration=1&revision=${"A".repeat(40)}&path=src%2Fmain.ts`,
      `connectionId=${connection!.id}&sourceGeneration=1&revision=${pinnedRevision}&path=..%2Fsecret`,
      `connectionId=${connection!.id}&sourceGeneration=1&revision=${pinnedRevision}&path=`,
    ];
    for (const query of invalidQueries)
      expect(
        (
          await app.inject({
            method: "GET",
            url: `/api/workspaces/${workspaceId}/code/file?${query}`,
            headers: { cookie },
          })
        ).statusCode,
      ).toBe(400);
    const missingFile = await app.inject({
      method: "GET",
      url: `/api/workspaces/${workspaceId}/code/file?connectionId=${connection!.id}&sourceGeneration=1&revision=${newRevision}&path=missing.ts`,
      headers: { cookie },
    });
    expect(missingFile.statusCode).toBe(404);
    expect(missingFile.json()).toMatchObject({
      error: { code: "code_file_not_found" },
    });
    expect(
      (
        await app.inject({
          method: "GET",
          url: `/api/workspaces/${workspaceId}/code/file?connectionId=${connection!.id}&sourceGeneration=1&revision=${"d".repeat(40)}&path=src%2Fmain.ts`,
          headers: { cookie },
        })
      ).json(),
    ).toMatchObject({ error: { code: "application_not_indexed" } });

    const otherWorkspaceId = (
      await app.inject({
        method: "POST",
        url: "/api/workspaces",
        headers: { cookie, origin },
        payload: {
          name: "Other code",
          slug: "other-code",
          capabilities: ["core"],
        },
      })
    ).json<{ id: string }>().id;
    const crossWorkspace = await app.inject({
      method: "GET",
      url: `/api/workspaces/${otherWorkspaceId}/code/file?connectionId=${connection!.id}&sourceGeneration=1&revision=${pinnedRevision}&path=src%2Fmain.ts`,
      headers: { cookie },
    });
    expect(crossWorkspace.statusCode).toBe(409);
    expect(crossWorkspace.json()).toMatchObject({
      error: { code: "application_not_indexed" },
    });

    await database.db
      .update(repositoryConnections)
      .set({ ref: "release", fullName: "replacement/application" })
      .where(eq(repositoryConnections.id, connection!.id));
    const persistedProvenance = await app.inject({
      method: "GET",
      url: detailUrl,
      headers: { cookie },
    });
    expect(persistedProvenance.statusCode, persistedProvenance.body).toBe(200);
    expect(persistedProvenance.json()).toMatchObject({
      repository: {
        url: "https://git.example.test/team/application.git",
        ref: "main",
        fullName: null,
      },
    });

    await database.db
      .update(repositoryConnections)
      .set({ url: "https://git.example.test/replacement/application.git" })
      .where(eq(repositoryConnections.id, connection!.id));
    const replaced = await app.inject({
      method: "GET",
      url: detailUrl,
      headers: { cookie },
    });
    expect(replaced.statusCode).toBe(409);
    expect(replaced.json()).toMatchObject({
      error: { code: "application_not_indexed" },
    });

    await database.db
      .update(repositoryConnections)
      .set({ url: connection!.url, deletedAt: new Date() })
      .where(eq(repositoryConnections.id, connection!.id));
    for (const url of [
      `/api/workspaces/${workspaceId}/code`,
      detailUrl,
      folderUrl,
    ]) {
      const removed = await app.inject({
        method: "GET",
        url,
        headers: { cookie },
      });
      expect(removed.statusCode).toBe(409);
      expect(removed.json()).toMatchObject({
        error: { code: "application_not_indexed" },
      });
    }
  });

  test("code collection returns deterministic bounded results with total match counts", async () => {
    const cookie = await signIn();
    const workspaceId = (
      await app.inject({
        method: "POST",
        url: "/api/workspaces",
        headers: { cookie, origin },
        payload: {
          name: "Code limits",
          slug: "code-limits",
          capabilities: ["core"],
        },
      })
    ).json<{ id: string }>().id;
    const [connection] = await database.db
      .insert(repositoryConnections)
      .values({
        workspaceId,
        kind: "primary_application",
        url: "https://git.example.test/large.git",
        ref: "main",
        status: "current",
        currentRevision: pinnedRevision,
      })
      .returning();
    const coverage = {
      totalFileCount: 501,
      indexedFileCount: 501,
      excludedFileCount: 0,
      exclusionCounts: {
        binary: 0,
        oversized: 0,
        generated: 0,
        ignored: 0,
        policyDenied: 0,
        symlink: 0,
      },
    };
    const [run] = await database.db
      .insert(applicationIndexRuns)
      .values({
        workspaceId,
        connectionId: connection!.id,
        revision: pinnedRevision,
        sourceUrl: connection!.url!,
        sourceRef: connection!.ref!,
        sourceFullName: connection!.fullName,
        jobId: "large-code-index",
        status: "completed",
        current: true,
        fileCount: 501,
        symbolCount: 1_001,
        coverage,
        completedAt: new Date(),
      })
      .returning();
    const files = await database.db
      .insert(indexedApplicationFiles)
      .values(
        Array.from({ length: 501 }, (_, index) => ({
          runId: run!.id,
          path: `src/file-${String(index).padStart(3, "0")}.ts`,
          language: "typescript",
          content: "",
          byteCount: 0,
          checksum: "6".repeat(64),
          searchDocument: `src file ${index}`,
        })),
      )
      .returning();
    await database.db.insert(indexedApplicationSymbols).values(
      Array.from({ length: 1_001 }, (_, index) => ({
        runId: run!.id,
        fileId: files[0]!.id,
        name: `symbol${String(index).padStart(4, "0")}`,
        kind: "function" as const,
        startLine: index + 1,
        startColumn: 1,
        endLine: index + 1,
        endColumn: 2,
        searchDocument: `symbol ${index}`,
      })),
    );

    const fileResults = await app.inject({
      method: "GET",
      url: `/api/workspaces/${workspaceId}/code`,
      headers: { cookie },
    });
    expect(fileResults.statusCode, fileResults.body).toBe(200);
    expect(
      fileResults.json<{
        fileMatchCount: number;
        files: { path: string }[];
      }>(),
    ).toMatchObject({ fileMatchCount: 501 });
    expect(
      fileResults.json<{ files: { path: string }[] }>().files,
    ).toHaveLength(500);
    expect(
      fileResults.json<{ files: { path: string }[] }>().files.at(-1)?.path,
    ).toBe("src/file-499.ts");

    const root = await app.inject({
      method: "GET",
      url: `/api/workspaces/${workspaceId}/code?directory=`,
      headers: { cookie },
    });
    expect(root.json()).toMatchObject({
      files: [],
      folders: ["src"],
      sourceGeneration: run!.sourceGeneration,
    });
    const directory = await app.inject({
      method: "GET",
      url: `/api/workspaces/${workspaceId}/code?directory=src&connectionId=${connection!.id}&revision=${pinnedRevision}&sourceGeneration=${run!.sourceGeneration}`,
      headers: { cookie },
    });
    expect(directory.json().files).toHaveLength(501);
    expect(directory.json().folders).toEqual([]);

    const narrowed = await app.inject({
      method: "GET",
      url: `/api/workspaces/${workspaceId}/code?q=file-500`,
      headers: { cookie },
    });
    expect(
      narrowed.json<{ fileMatchCount: number; files: { path: string }[] }>(),
    ).toMatchObject({
      fileMatchCount: 1,
      files: [expect.objectContaining({ path: "src/file-500.ts" })],
    });
  });

  test("code mentions return indexed files and symbols for autocomplete and empty list when unindexed", async () => {
    const cookie = await signIn();
    const workspaceId = (
      await app.inject({
        method: "POST",
        url: "/api/workspaces",
        headers: { cookie, origin },
        payload: {
          name: "Code mentions",
          slug: "code-mentions",
          capabilities: ["core"],
        },
      })
    ).json<{ id: string }>().id;

    const unindexed = await app.inject({
      method: "GET",
      url: `/api/workspaces/${workspaceId}/code/mentions?q=search`,
      headers: { cookie },
    });
    expect(unindexed.statusCode, unindexed.body).toBe(200);
    expect(unindexed.json()).toEqual({ items: [] });

    const [connection] = await database.db
      .insert(repositoryConnections)
      .values({
        workspaceId,
        kind: "primary_application",
        url: "https://git.example.test/team/mentions.git",
        ref: "main",
        status: "current",
        currentRevision: pinnedRevision,
      })
      .returning();
    const coverage = {
      totalFileCount: 2,
      indexedFileCount: 2,
      excludedFileCount: 0,
      exclusionCounts: {
        binary: 0,
        oversized: 0,
        generated: 0,
        ignored: 0,
        policyDenied: 0,
        symlink: 0,
      },
    };
    const [run] = await database.db
      .insert(applicationIndexRuns)
      .values({
        workspaceId,
        connectionId: connection!.id,
        revision: pinnedRevision,
        sourceUrl: connection!.url!,
        sourceRef: connection!.ref!,
        sourceFullName: connection!.fullName,
        jobId: "mentions-index",
        status: "completed",
        current: true,
        fileCount: 2,
        symbolCount: 2,
        coverage,
        completedAt: new Date(),
      })
      .returning();
    const [searchFile] = await database.db
      .insert(indexedApplicationFiles)
      .values([
        {
          runId: run!.id,
          path: "src/search.ts",
          language: "typescript",
          content: "export function searchIndex() {}",
          byteCount: 32,
          checksum: "7".repeat(64),
          searchDocument: "src/search.ts searchIndex",
        },
        {
          runId: run!.id,
          path: "src/other.ts",
          language: "typescript",
          content: "export const other = 1;",
          byteCount: 23,
          checksum: "8".repeat(64),
          searchDocument: "src/other.ts other",
        },
      ])
      .returning();
    await database.db.insert(indexedApplicationSymbols).values([
      {
        runId: run!.id,
        fileId: searchFile!.id,
        name: "searchIndex",
        kind: "function",
        startLine: 1,
        startColumn: 1,
        endLine: 1,
        endColumn: 32,
        searchDocument: "searchIndex function src/search.ts",
      },
      {
        runId: run!.id,
        fileId: searchFile!.id,
        name: "SearchOptions",
        kind: "interface",
        startLine: 3,
        startColumn: 1,
        endLine: 5,
        endColumn: 2,
        searchDocument: "SearchOptions interface src/search.ts",
      },
    ]);

    const matched = await app.inject({
      method: "GET",
      url: `/api/workspaces/${workspaceId}/code/mentions?q=search&limit=10`,
      headers: { cookie },
    });
    expect(matched.statusCode, matched.body).toBe(200);
    expect(matched.json()).toEqual({
      items: [
        { kind: "file", path: "src/search.ts", language: "typescript" },
        {
          kind: "symbol",
          name: "searchIndex",
          symbolKind: "function",
          path: "src/search.ts",
          startLine: 1,
        },
        {
          kind: "symbol",
          name: "SearchOptions",
          symbolKind: "interface",
          path: "src/search.ts",
          startLine: 3,
        },
      ],
    });

    const limited = await app.inject({
      method: "GET",
      url: `/api/workspaces/${workspaceId}/code/mentions?q=search&limit=2`,
      headers: { cookie },
    });
    expect(limited.statusCode, limited.body).toBe(200);
    expect(limited.json<{ items: unknown[] }>().items).toHaveLength(2);

    const [client] = await database.db
      .insert(repositoryConnections)
      .values({
        workspaceId,
        kind: "application",
        url: "https://git.example.test/team/client.git",
        ref: "main",
        currentRevision: pinnedRevision,
      })
      .returning();
    const [clientRun] = await database.db
      .insert(applicationIndexRuns)
      .values({
        workspaceId,
        connectionId: client!.id,
        revision: pinnedRevision,
        sourceUrl: client!.url!,
        sourceRef: "main",
        jobId: "client-mentions",
        status: "completed",
        current: true,
        coverage,
      })
      .returning();
    await database.db.insert(indexedApplicationFiles).values({
      runId: clientRun!.id,
      path: "client/search.ts",
      language: "typescript",
      content: "",
      byteCount: 0,
      checksum: "9".repeat(64),
      searchDocument: "client/search.ts",
    });
    const [owner] = await database.db
      .select()
      .from(users)
      .where(eq(users.email, "admin@example.com"));
    const [profile] = await database.db
      .insert(workspaceAgentProfiles)
      .values({
        workspaceId,
        createdByUserId: owner!.id,
        scope: "workspace_bot",
        name: "Mentions",
        provider: "fixture",
        model: "fixture",
      })
      .returning();
    const [thread] = await database.db
      .insert(interactiveThreads)
      .values({
        workspaceId,
        createdByUserId: owner!.id,
        agentProfileId: profile!.id,
        title: "Client",
        branch: "client",
        applicationConnectionId: client!.id,
        applicationSourceGeneration: client!.sourceGeneration,
        applicationRepositoryUrl:
          "https://internal-forge.example.test/team/client.git",
        baseRevision: pinnedRevision,
        worktreePath: "unused",
        storagePath: "unused",
      })
      .returning();
    const mentions = () =>
      app.inject({
        url: `/api/workspaces/${workspaceId}/code/mentions?q=search&threadId=${thread!.id}`,
        headers: { cookie },
      });
    const expectedMentions = {
      items: [
        { kind: "file", path: "client/search.ts", language: "typescript" },
      ],
    };
    expect((await mentions()).json()).toEqual(expectedMentions);
    const replacementUrl = client!.url!;
    await database.db
      .update(repositoryConnections)
      .set({ url: replacementUrl, sourceGeneration: 2 })
      .where(eq(repositoryConnections.id, client!.id));
    await database.db
      .update(applicationIndexRuns)
      .set({ current: false })
      .where(eq(applicationIndexRuns.id, clientRun!.id));
    const [replacementRun] = await database.db
      .insert(applicationIndexRuns)
      .values({
        workspaceId,
        connectionId: client!.id,
        sourceGeneration: 2,
        revision: pinnedRevision,
        sourceUrl: replacementUrl,
        sourceRef: "main",
        jobId: "replacement-mentions",
        status: "completed",
        current: true,
        coverage,
      })
      .returning();
    await database.db.insert(indexedApplicationFiles).values({
      runId: replacementRun!.id,
      path: "replacement/search.ts",
      language: "typescript",
      content: "",
      byteCount: 0,
      checksum: "9".repeat(64),
      searchDocument: "replacement/search.ts",
    });
    expect((await mentions()).json()).toEqual(expectedMentions);
    await database.db
      .update(interactiveThreads)
      .set({ applicationSourceGeneration: null })
      .where(eq(interactiveThreads.id, thread!.id));
    expect((await mentions()).json()).toEqual({ items: [] });
    await database.db
      .update(interactiveThreads)
      .set({ applicationRepositoryUrl: client!.url })
      .where(eq(interactiveThreads.id, thread!.id));
    expect((await mentions()).json()).toEqual({ items: [] });
    await database.db
      .update(interactiveThreads)
      .set({ baseRevision: "b".repeat(40) })
      .where(eq(interactiveThreads.id, thread!.id));
    expect((await mentions()).json()).toEqual({ items: [] });

    const invalid = await app.inject({
      method: "GET",
      url: `/api/workspaces/${workspaceId}/code/mentions?q=${"x".repeat(201)}`,
      headers: { cookie },
    });
    expect(invalid.statusCode).toBe(400);
    expect(invalid.json()).toMatchObject({
      error: { code: "invalid_code_filters" },
    });
  });

  test("delivery gap scans check merge receipts against published acceptance evidence", async () => {
    const owner = await signIn();
    const workspaceId = (
      await app.inject({
        method: "POST",
        url: "/api/workspaces",
        headers: { cookie: owner, origin },
        payload: {
          name: "Delivery checks",
          slug: "delivery-checks",
          capabilities: ["core", "product", "design", "delivery"],
        },
      })
    ).json<{ id: string }>().id;
    const [forge] = await database.db
      .insert(gitForgeConnections)
      .values({
        workspaceId,
        baseUrl: "https://git.example",
        apiTokenEncrypted: "fixture",
        webhookSecretEncrypted: "fixture",
        accountId: 42,
        accountUsername: "store",
      })
      .returning();
    const [context, web, mobile] = await database.db
      .insert(repositoryConnections)
      .values(
        ["context", "web", "mobile"].map((name, i) => ({
          workspaceId,
          ...(i && {
            gitForgeConnectionId: forge!.id,
            externalRepositoryId: i,
            defaultBranch: "main",
          }),
          kind:
            name === "context"
              ? ("context" as const)
              : ("application" as const),
          fullName: `store/${name}`,
          url: `https://git.example/store/${name}.git`,
          ref: "main",
          status: "current" as const,
          currentRevision: pinnedRevision,
        })),
      )
      .returning();
    const indexes = await database.db
      .insert(applicationIndexRuns)
      .values(
        [web!, mobile!].map((repo) => ({
          workspaceId,
          connectionId: repo.id,
          revision: pinnedRevision,
          sourceUrl: repo.url!,
          sourceRef: "main",
          sourceFullName: repo.fullName,
          jobId: repo.id,
          status: "completed" as const,
          current: true,
          fileCount: 1,
          coverage: {
            totalFileCount: 1,
            indexedFileCount: 1,
            excludedFileCount: 0,
            exclusionCounts: {
              binary: 0,
              oversized: 0,
              generated: 0,
              ignored: 0,
              policyDenied: 0,
              symlink: 0,
            },
          },
        })),
      )
      .returning();
    const content = "export const Checkout = () => null;";
    await database.db.insert(indexedApplicationFiles).values(
      indexes.map((index) => ({
        runId: index.id,
        path: "src/Checkout.tsx",
        language: "typescript",
        content,
        byteCount: content.length,
        checksum: "a".repeat(64),
        searchDocument: content,
      })),
    );
    await database.db.insert(repositoryRevisions).values({
      connectionId: context!.id,
      operationId: crypto.randomUUID(),
      revision: pinnedRevision,
      url: context!.url!,
      ref: "main",
      sourceTimestamp: new Date(),
    });
    const [run] = await database.db
      .insert(contextIndexRuns)
      .values({
        workspaceId,
        connectionId: context!.id,
        revision: pinnedRevision,
        jobId: "delivery",
        status: "completed",
        current: true,
        artifactCount: 4,
      })
      .returning();
    const stories = await database.db
      .insert(indexedContextArtifacts)
      .values(
        ["Download receipts", "Print receipts", "Share receipts"].map(
          (title, i) => ({
            runId: run!.id,
            path: `context/product/stories/receipt-${i}.md`,
            stableId: `story-receipt-${i}`,
            type: "story" as const,
            title,
            markdown: `## Description\n\n${title}\n\n## Acceptance criteria\n\n- Customers can ${title.toLowerCase()}.`,
            searchDocument: title,
            authoritative: true,
            status: "approved" as const,
            capabilities: ["product" as const],
          }),
        ),
      )
      .returning();
    const [proof] = await database.db
      .insert(indexedContextArtifacts)
      .values({
        runId: run!.id,
        path: "context/delivery/acceptance-evidence/print.md",
        stableId: "acceptance-evidence-print",
        type: "acceptance-evidence",
        title: "Print check",
        markdown: "The reviewer printed a receipt and checked the total.",
        searchDocument: "Print check",
        authoritative: true,
        status: "approved",
        capabilities: ["delivery"],
      })
      .returning();
    await database.db.insert(indexedContextRelationships).values({
      runId: run!.id,
      sourceArtifactId: stories[1]!.id,
      resolvedTargetArtifactId: proof!.id,
      key: "print-check",
      type: "verified-by",
      target: proof!.stableId!,
      targetPath: proof!.path,
    });
    for (const [i, story] of [...stories, stories[0]!].entries()) {
      const repo = i >= 2 ? mobile! : web!;
      await database.db.insert(auditEvents).values({
        workspaceId,
        action: "pull_request.merged_in_tandem",
        targetType: "repository_connection",
        targetId: repo.id,
        requestId: `receipt-${i}`,
        outcome: "succeeded",
        metadata: {
          connectionId: repo.id,
          sourceGeneration: 1,
          repositoryFullName: repo.fullName,
          pullRequestUrl: `https://git.example/${repo.fullName}/pulls/${7 + i}`,
          reviewedHead: pinnedRevision,
          merged: true,
          pullRequestNumber: 7 + i,
          mergeCommitSha: "b".repeat(40),
          contextUpdated: false,
          updatedStoryPath: null,
          linkedStoryPath: story.path,
          linkedStoryId: story.stableId,
          storyOutcome: "requires_review",
        },
      });
    }
    const url = `/api/workspaces/${workspaceId}`;
    const get = (path: string, cookie = owner) =>
      app.inject({ method: "GET", url: `${url}/${path}`, headers: { cookie } });
    const post = (path: string, payload: object, cookie = owner) =>
      app.inject({
        method: "POST",
        url: `${url}/gap-scans${path}`,
        headers: { cookie, origin },
        payload,
      });
    const queue = async (input: object, cookie = owner) => {
      const preview = await post("/preview", input, cookie);
      expect(preview.statusCode, preview.body).toBe(200);
      const response = await post(
        "",
        { ...input, previewId: preview.json().previewId },
        cookie,
      );
      expect(response.statusCode, response.body).toBe(202);
      return response.json<{ id: string }>().id;
    };
    const worker = gapScanWorker(15000);
    const finish = async (scanId: string) => {
      await worker(scanId);
      return (await get(`gap-scans/${scanId}`)).json();
    };
    const before = (await get("artifacts")).json();
    const scope = { repositoryIds: [web!.id] };
    const empty = { openCount: 0, items: [] };
    await finish(await queue({ ...scope, includeDelivery: false }));
    await finish(await queue({ ...scope, documentIds: [stories[1]!.id] }));
    expect((await get("gaps")).json()).toEqual(empty);
    const mobileScope = { repositoryIds: [mobile!.id] };
    const unavailable = await queue(mobileScope);
    const mixed = await queue({ repositoryIds: [web!.id, mobile!.id] });
    await database.db
      .update(repositoryConnections)
      .set({ status: "unavailable" })
      .where(eq(repositoryConnections.id, mobile!.id));
    expect(await finish(unavailable)).toMatchObject({
      status: "partial",
      errorCode: "repository_unavailable",
    });
    expect((await get("gaps")).json()).toEqual(empty);
    await database.db
      .update(repositoryConnections)
      .set({ status: "current" })
      .where(eq(repositoryConnections.id, mobile!.id));
    const failedRead = await queue(mobileScope);
    await database.db
      .update(gitForgeConnections)
      .set({ status: "unavailable", errorCode: "git_forge_permission_denied" })
      .where(eq(gitForgeConnections.id, forge!.id));
    expect(await finish(failedRead)).toMatchObject({
      status: "partial",
      errorCode: "delivery_unavailable",
    });
    expect((await get("gaps")).json()).toEqual(empty);
    await database.db
      .update(gitForgeConnections)
      .set({ status: "current", errorCode: null })
      .where(eq(gitForgeConnections.id, forge!.id));
    await database.db
      .update(repositoryConnections)
      .set({ pendingUrl: "https://git.example/replacement.git" })
      .where(eq(repositoryConnections.id, mobile!.id));
    expect(await finish(mixed)).toMatchObject({
      status: "partial",
      errorCode: "repository_unavailable",
    });
    expect((await get("gaps")).json().items).toMatchObject([
      { deliveryEvidence: [{ repository: "store/web" }] },
    ]);
    await database.db
      .update(repositoryConnections)
      .set({ pendingUrl: null })
      .where(eq(repositoryConnections.id, mobile!.id));
    const staleDesign = await queue(scope);
    await database.db
      .update(gapScans)
      .set({
        selection: {
          ...(await post("/preview", scope)).json<GapScanSelection>(),
          designs: [
            {
              id: crypto.randomUUID(),
              name: "Receipts",
              snapshotId: crypto.randomUUID(),
            },
          ],
        },
      })
      .where(eq(gapScans.id, staleDesign));
    expect(await finish(staleDesign)).toMatchObject({
      status: "partial",
      errorCode: "design_unavailable",
    });
    expect((await get("gaps")).json().items).toMatchObject([
      { deliveryEvidence: [{ repository: "store/web" }] },
    ]);
    const baseline = await finish(await queue(scope));
    expect(baseline).toMatchObject({
      status: "completed",
      comparison: { baselineId: null },
    });
    expect(await finish(await queue(scope))).toMatchObject({
      status: "completed",
      comparison: { baselineId: baseline.id, checked: 0 },
    });
    const gaps = (await get("gaps")).json();
    expect(gaps).toMatchObject({
      openCount: 1,
      items: [
        {
          kind: "missing",
          evidence: {
            stableId: "story-receipt-0",
            revision: pinnedRevision,
            quote: expect.stringContaining("Customers can download receipts."),
          },
          deliveryEvidence: [
            {
              repository: "store/web",
              pullRequestNumber: 7,
              revision: "b".repeat(40),
              receiptId: expect.any(Number),
            },
          ],
          reason: expect.stringContaining("acceptance-evidence-print"),
        },
      ],
    });
    expect((await get("artifacts")).json()).toEqual(before);
    const reviewer = await signIn("reviewer@example.com");
    const [member] = await database.db
      .select()
      .from(users)
      .where(eq(users.email, "reviewer@example.com"));
    await database.db.insert(workspaceMemberships).values({
      workspaceId,
      userId: member!.id,
      roles: ["product_owner", "engineer"],
    });
    expect((await get("gaps", reviewer)).json()).toEqual(gaps);
    const dismiss = (cookie: string) =>
      app.inject({
        method: "POST",
        url: `${url}/gaps/${gaps.items[0].id}/actions`,
        headers: { cookie, origin },
        payload: {
          version: gaps.items[0].version,
          action: { type: "dismiss", reason: "See store/web receipt." },
        },
      });
    const pending = await queue(mobileScope, reviewer);
    await database.db
      .update(workspaceMemberships)
      .set({ roles: ["product_owner"] })
      .where(
        and(
          eq(workspaceMemberships.workspaceId, workspaceId),
          eq(workspaceMemberships.userId, member!.id),
        ),
      );
    expect((await dismiss(reviewer)).statusCode).toBe(404);
    expect((await get("gaps", reviewer)).json()).toEqual(empty);
    expect(
      (await post("/preview", { includeDelivery: true }, reviewer)).statusCode,
    ).toBe(403);
    expect(await finish(pending)).toMatchObject({
      status: "failed",
      errorCode: "access_denied",
    });
    expect((await get("gaps")).json()).toEqual(gaps);
    expect((await dismiss(owner)).statusCode).toBe(200);
    expect((await dismiss(owner)).statusCode).toBe(409);
    expect((await get("gaps")).json()).toMatchObject({
      openCount: 0,
      items: [
        {
          status: "dismissed",
          deliveryEvidence: gaps.items[0].deliveryEvidence,
          activity: [
            { action: { type: "found" } },
            { action: { type: "dismiss" } },
          ],
        },
      ],
    });
    await database.db
      .update(repositoryConnections)
      .set({ sourceGeneration: 2 })
      .where(eq(repositoryConnections.id, web!.id));
    expect((await get("gaps")).json()).toEqual(empty);
    expect((await dismiss(owner)).statusCode).toBe(404);
    await finish(
      await queue({ ...mobileScope, documentIds: [stories[0]!.id] }),
    );
    const mobileGaps = await get("gaps");
    expect(mobileGaps.body).not.toContain("store/web");
    expect(mobileGaps.json()).toMatchObject({
      openCount: 1,
      items: [{ deliveryEvidence: [{ repository: "store/mobile" }] }],
    });
  }, 60000);

  test("published gap scans share cited discrepancies without editing context", async ({
    onTestFinished,
  }) => {
    const owner = await signIn();
    const viewer = await signIn("viewer@example.com");
    const outsider = await signIn("outsider@example.com");
    const workspaceId = (
      await app.inject({
        method: "POST",
        url: "/api/workspaces",
        headers: { cookie: owner, origin },
        payload: {
          name: "Coverage",
          slug: "coverage",
          capabilities: ["core", "product"],
        },
      })
    ).json<{ id: string }>().id;
    const [member] = await database.db
      .select()
      .from(users)
      .where(eq(users.email, "viewer@example.com"));
    await database.db
      .insert(workspaceMemberships)
      .values({ workspaceId, userId: member!.id, roles: ["viewer"] });
    const [connection] = await database.db
      .insert(repositoryConnections)
      .values({
        workspaceId,
        kind: "context",
        url: "https://git.example/context.git",
        ref: "main",
        status: "current",
        currentRevision: pinnedRevision,
      })
      .returning();
    await database.db.insert(repositoryRevisions).values({
      connectionId: connection!.id,
      operationId: crypto.randomUUID(),
      revision: pinnedRevision,
      url: connection!.url!,
      ref: "main",
      sourceTimestamp: new Date(),
    });
    const [run] = await database.db
      .insert(contextIndexRuns)
      .values({
        workspaceId,
        connectionId: connection!.id,
        revision: pinnedRevision,
        jobId: "published",
        status: "completed",
        current: true,
        artifactCount: 8,
      })
      .returning();
    const quote = "Customers must be able to download receipts.";
    const reference = "See decision-retention for the retention period.";
    const mention = "See decision-access for access rules.";
    const deadline = "Customers must request refunds within 30 days.";
    const confirmation = "Customers must receive a confirmation email.";
    const criterion = "Customers must request refunds within 60 days.";
    const [requirement, , feature, refund, request, , sky, music] =
      await database.db
        .insert(indexedContextArtifacts)
        .values(
          (
            [
              ["requirement", "receipt", "Download receipts", quote],
              [
                "decision",
                "access",
                "Access rules",
                "Only customers can download receipts.",
              ],
              [
                "feature",
                "receipts",
                "Receipts",
                `${reference}\n${mention}\nSee plan-private for details.\n\n~~~\nSee decision-example for details.\n~~~`,
              ],
              [
                "requirement",
                "refund",
                "Request refunds",
                `## Rule\n\n${deadline}\n${confirmation}`,
              ],
              [
                "story",
                "request",
                "Request refunds",
                `## Description\n\nAs a customer I can request refunds.\n\n## Acceptance criteria\n\n- ${criterion}`,
              ],
              [
                "requirement",
                "rewards",
                "Rewards",
                "Maybe add a rewards program.",
              ],
              [
                "persona",
                "observer",
                "Observer",
                "Astronomers track lunar eclipses.",
              ],
              ["persona", "choir", "Choir", "Singers rehearse harmonies."],
            ] as const
          ).map(([type, id, title, markdown]) => ({
            runId: run!.id,
            path: `context/product/${type === "story" ? "stories" : `${type}s`}/${id}.md`,
            stableId: `${type}-${id}`,
            type,
            title,
            markdown,
            searchDocument: markdown,
            authoritative: true,
            status:
              id === "rewards" ? ("proposed" as const) : ("approved" as const),
            capabilities: ["product" as const],
          })),
        )
        .returning();
    await database.db.insert(indexedContextRelationships).values({
      runId: run!.id,
      sourceArtifactId: request!.id,
      resolvedTargetArtifactId: refund!.id,
      key: "refund-coverage",
      type: "implements",
      target: "requirement-refund",
      targetPath: refund!.path,
    });
    await database.db.insert(indexedContextRelationships).values({
      runId: run!.id,
      sourceArtifactId: request!.id,
      resolvedTargetArtifactId: feature!.id,
      key: "refund-feature",
      type: "part-of",
      target: "feature-receipts",
      targetPath: feature!.path,
    });
    const url = `/api/workspaces/${workspaceId}`;
    const get = (path: string, cookie = owner) =>
      app.inject({ method: "GET", url: `${url}/${path}`, headers: { cookie } });
    const sources = () =>
      Promise.all(
        [
          "artifacts",
          "drafts",
          `artifacts/${requirement!.id}/neighborhood`,
        ].map(async (path) => {
          const response = await get(path);
          expect(response.statusCode, response.body).toBe(200);
          return response.json();
        }),
      );
    const before = await sources();
    const start = (
      cookie: string,
      payload = {},
      path = "gap-scans",
      headers = {},
    ) =>
      app.inject({
        method: "POST",
        url: `${url}/${path}`,
        headers: { cookie, origin, ...headers },
        payload,
      });
    const preview = (payload = {}) =>
      start(owner, payload, "gap-scans/preview");
    const scope = {
      documentIds: [requirement!.id],
      focus: "How do customers request refunds?",
    };
    const result = await preview(scope);
    expect((await start(viewer, {}, "gap-scans/preview")).statusCode).toBe(403);
    expect(result.statusCode, result.body).toBe(200);
    expect(result.json()).toMatchObject({
      documentCount: 0,
      repositories: [],
      designs: [],
      focus: scope.focus,
    });
    expect(result.json()).not.toHaveProperty("cost");
    const worker = gapScanWorker(30000);
    const processScan = async (id: string, deliver = worker) => {
      await deliver(id, forgejoRepositories);
      return (await get(`gap-scans/${id}`)).json();
    };
    const redeliverScan = (id: string) => processScan(id, gapScanWorker(30000));
    const scan = async (payload = {}) => {
      const response = await start(owner, payload);
      expect(response.statusCode, response.body).toBe(202);
      const { id } = response.json<{ id: string }>();
      const completed = await processScan(id);
      expect(completed).toMatchObject({
        status: "completed",
        revision: pinnedRevision,
        scope: "published",
        storyCount: 1,
      });
      return completed;
    };
    const [penpot] = await database.db
      .insert(penpotConnections)
      .values({
        workspaceId,
        baseUrl: "https://penpot.test",
        apiTokenEncrypted: "fixture",
        accountId: crypto.randomUUID(),
        accountName: "Atlas",
      })
      .returning();
    const [design] = await database.db
      .insert(penpotSources)
      .values({
        connectionId: penpot!.id,
        fileId: crypto.randomUUID(),
        name: "Checkout",
      })
      .returning();
    const board = {
      id: crypto.randomUUID(),
      kind: "board" as const,
      name: "Request refunds",
      pageId: crypto.randomUUID(),
      sourceUrl: "https://penpot.test/#/workspace?board=refunds",
    };
    const [snapshot] = await database.db
      .insert(penpotSnapshots)
      .values({
        sourceId: design!.id,
        sourceGeneration: 1,
        sourceRevision: "4:1",
        checksum: "a".repeat(64),
        sourceUrl: "https://penpot.test/#/workspace",
        sourceModifiedAt: new Date(),
        objects: [board],
        documentKey: "checkout",
        documentChecksum: "b".repeat(64),
        documentBytes: 1024,
      })
      .returning();
    await database.db
      .update(penpotSources)
      .set({ currentSnapshotId: snapshot!.id, status: "current" })
      .where(eq(penpotSources.id, design!.id));
    expect((await preview()).json().designs).toEqual([]);
    expect((await start(owner, { designIds: [design!.id] })).statusCode).toBe(
      403,
    );
    await database.db
      .update(workspaces)
      .set({ capabilities: ["core", "product", "design"] })
      .where(eq(workspaces.id, workspaceId));
    const repositories = await database.db
      .insert(repositoryConnections)
      .values(
        ["web", "mobile"].map((name) => ({
          workspaceId,
          kind: "application" as const,
          fullName: `store/${name}`,
          url: `https://git.example/${name}.git`,
          ref: "main",
          status: "current" as const,
          currentRevision: pinnedRevision,
        })),
      )
      .returning();
    const indexApp = async (
      repo: (typeof repositories)[number],
      revision: string,
      content: string,
      path = "src/Checkout.tsx",
    ) => {
      const [index] = await database.db
        .insert(applicationIndexRuns)
        .values({
          workspaceId,
          connectionId: repo.id,
          sourceGeneration: repo.sourceGeneration,
          revision,
          sourceUrl: repo.url!,
          sourceRef: "main",
          jobId: repo.id,
          status: "completed",
          current: true,
          fileCount: 1,
          coverage: {
            totalFileCount: 1,
            indexedFileCount: 1,
            excludedFileCount: 0,
            exclusionCounts: {
              binary: 0,
              oversized: 0,
              generated: 0,
              ignored: 0,
              policyDenied: 0,
              symlink: 0,
            },
          },
        })
        .returning();
      await database.db.insert(indexedApplicationFiles).values({
        runId: index!.id,
        path,
        language: "typescript",
        content,
        byteCount: content.length,
        checksum: "a".repeat(64),
        searchDocument: content,
      });
    };
    await indexApp(
      repositories[0]!,
      pinnedRevision,
      "export const Checkout = () => null;",
    );
    await indexApp(
      repositories[1]!,
      pinnedRevision,
      "export const Mobile = () => null;",
    );
    const all = (await preview()).json();
    expect(all.documentCount).toBe(8);
    expect(all.repositories).toHaveLength(2);
    expect(all.designs).toEqual([
      { id: design!.id, name: "Checkout", snapshotId: snapshot!.id },
    ]);
    const narrow = {
      repositoryIds: [repositories[0]!.id],
      designIds: [],
      focus: "How do customers request refunds?",
    };
    const selected = (await preview(narrow)).json();
    expect((await start(owner, narrow)).statusCode).toBe(409);
    expect(selected).toMatchObject({
      documentCount: 2,
      designs: [],
      repositories: [{ name: "store/web", revision: pinnedRevision }],
    });
    expect(
      (await start(owner, { ...narrow, previewId: all.previewId })).statusCode,
    ).toBe(409);
    for (const key of ["documentIds", "repositoryIds", "designIds"]) {
      const forbidden = { [key]: [crypto.randomUUID()] };
      expect((await preview(forbidden)).statusCode).toBe(403);
      expect((await start(owner, forbidden)).statusCode).toBe(403);
    }
    const completed = await scan({ ...narrow, previewId: selected.previewId });
    expect(completed.selection).toEqual(selected);
    expect(completed.comparison).toEqual({ checked: 2, baselineId: null });
    const repeated = await scan({ ...narrow, previewId: selected.previewId });
    expect(repeated.comparison).toEqual({
      checked: 0,
      baselineId: completed.id,
    });
    const full = { ...narrow, fullScan: true };
    expect(
      (await start(owner, { ...full, previewId: selected.previewId }))
        .statusCode,
    ).toBe(409);
    const forced = await scan({
      ...full,
      previewId: (await preview(full)).json().previewId,
    });
    expect(forced.comparison).toEqual({ checked: 2, baselineId: null });
    expect(
      (await get(`gap-scans/${completed.id}`, viewer)).json().selection,
    ).toBeNull();
    expect((await get("gaps")).json()).toMatchObject({
      openCount: 2,
      items: [
        { evidence: { stableId: "requirement-refund" } },
        { evidence: { stableId: "requirement-refund" } },
      ],
    });
    const linksPath = "stories/story-request/design-links";
    const mappings = async () => (await get(linksPath)).json();
    const originalMappings = await mappings();
    expect(originalMappings.links).toEqual([]);
    await scan();
    const suggestion = {
      kind: "unlinked",
      evidence: expect.objectContaining({ stableId: "story-request" }),
      designEvidence: {
        match: "suggested",
        sourceId: design!.id,
        snapshotId: snapshot!.id,
        revision: "4:1",
        object: board,
      },
    };
    const designItems = gapCollectionSchema.parse(
      (await get("gaps")).json(),
    ).items;
    expect(designItems).toContainEqual(expect.objectContaining(suggestion));
    const designGap = designItems.find((item) => item.designEvidence)!;
    const designComment = {
      type: "comment",
      text: "Check the board with design.",
    };
    const commentOnDesign = () =>
      start(
        owner,
        {
          version: designGap.version,
          action: designComment,
        },
        `gaps/${designGap.id}/actions`,
      );
    const expectHiddenDesign = async () => {
      const response = await commentOnDesign();
      expect(response.statusCode).toBe(404);
      expect(response.body).not.toContain(board.id);
      expect(response.body).not.toContain(snapshot!.id);
    };
    expect(await mappings()).toEqual(originalMappings);
    expect((await commentOnDesign()).statusCode).toBe(200);
    await database.db
      .update(penpotSources)
      .set({ status: "unavailable" })
      .where(eq(penpotSources.id, design!.id));
    const unavailable = await get("gaps");
    await expectHiddenDesign();
    expect(unavailable.json().openCount).toBe(5);
    expect(unavailable.body).not.toContain(board.id);
    expect(unavailable.body).not.toContain(snapshot!.id);
    expect(unavailable.body).not.toContain(designComment.text);
    await database.db
      .update(penpotSources)
      .set({ status: "current" })
      .where(eq(penpotSources.id, design!.id));
    await database.db
      .update(workspaces)
      .set({ capabilities: ["core", "product"] })
      .where(eq(workspaces.id, workspaceId));
    expect((await get("gaps", viewer)).json()).toEqual({
      items: [],
      openCount: 0,
    });
    expect((await get(linksPath)).statusCode).toBe(403);
    await expectHiddenDesign();
    await database.db
      .update(workspaces)
      .set({ capabilities: ["core", "product", "design"] })
      .where(eq(workspaces.id, workspaceId));
    const pending = await start(owner);
    const [changed] = await database.db
      .insert(penpotSnapshots)
      .values({
        ...snapshot!,
        id: crypto.randomUUID(),
        sourceRevision: "5:1",
        documentKey: "checkout-5",
        checksum: "c".repeat(64),
        documentChecksum: "d".repeat(64),
      })
      .returning();
    await database.db
      .update(penpotSources)
      .set({ currentSnapshotId: changed!.id })
      .where(eq(penpotSources.id, design!.id));
    expect(await processScan(pending.json().id)).toMatchObject({
      status: "partial",
      errorCode: "design_unavailable",
      selection: null,
    });
    await expectHiddenDesign();
    expect((await get("gaps")).json().openCount).toBe(5);
    await scan();
    expect((await get("gaps")).json().items).toContainEqual(
      expect.objectContaining({
        ...suggestion,
        activity: expect.arrayContaining([
          expect.objectContaining({ action: designComment }),
        ]),
        designEvidence: {
          ...suggestion.designEvidence,
          snapshotId: changed!.id,
          revision: "5:1",
        },
      }),
    );
    expect((await mappings()).links).toEqual([]);
    expect((await commentOnDesign()).statusCode).toBe(409);
    const confirmed = await start(
      owner,
      {
        penpotSourceId: design!.id,
        penpotObjectId: board.id,
        snapshotId: changed!.id,
        artifactRevision: pinnedRevision,
      },
      linksPath,
    );
    expect(confirmed.statusCode, confirmed.body).toBeLessThan(300);
    await expectHiddenDesign();
    expect((await get("gaps")).body).not.toContain(designComment.text);
    const linked = await mappings();
    expect(linked.links).toMatchObject([
      { penpotObjectId: board.id, pinnedSnapshotId: changed!.id, stale: false },
    ]);
    expect((await get("gaps")).json().openCount).toBe(5);
    await scan();
    expect((await get("gaps")).json().openCount).toBe(5);
    expect(await mappings()).toEqual(linked);
    const latest = (await preview()).json();
    const queued = await start(owner, { previewId: latest.previewId });
    expect(queued.statusCode, queued.body).toBe(202);
    const queuedGaps = `gaps?scanId=${queued.json().id}`;
    expect((await get(queuedGaps)).json()).toEqual({ items: [], openCount: 0 });
    expect((await get(queuedGaps, outsider)).statusCode).toBe(404);
    const history = async (cookie = owner) =>
      (await get("gap-scans", cookie)).json();
    expect((await history())[0]).toMatchObject({
      id: queued.json().id,
      status: "queued",
    });
    expect((await get("gap-scans", outsider)).statusCode).toBe(404);
    expect((await get("gap-scans", viewer)).statusCode).toBe(403);
    await database.db
      .update(penpotSources)
      .set({ status: "unavailable" })
      .where(eq(penpotSources.id, design!.id));
    const partial = await processScan(queued.json().id);
    expect(partial).toMatchObject({
      status: "partial",
      errorCode: "design_unavailable",
      selection: null,
    });
    expect(await redeliverScan(partial.id)).toEqual(partial);
    expect((await history(await signIn()))[0]).toMatchObject({
      id: partial.id,
      status: "partial",
      completedAt: expect.any(String),
      storyCount: 1,
    });
    expect(JSON.stringify(await history())).not.toContain("Checkout");
    expect((await get("gaps")).json().openCount).toBe(5);
    expect((await start(owner, { previewId: all.previewId })).statusCode).toBe(
      409,
    );
    await scan();
    const gaps = (await get("gaps")).json();
    expect(gaps).toMatchObject({
      openCount: 5,
      items: expect.arrayContaining([
        expect.objectContaining({
          kind: "incomplete",
          documentType: "requirement",
          feature: { id: "feature-receipts", title: "Receipts" },
          activity: [
            {
              action: { type: "found" },
              actor: { id: expect.any(String), name: "Administrator" },
              at: expect.any(String),
            },
          ],
          reason: expect.stringMatching(/acceptance criteria/i),
          impact: "Medium",
          impactReason: expect.stringMatching(/verify/i),
          uncertainty: expect.stringMatching(/other words/i),
          evidence: expect.objectContaining({
            stableId: "requirement-refund",
            quote: confirmation,
            revision: pinnedRevision,
          }),
          relatedEvidence: expect.objectContaining({
            stableId: "story-request",
            quote: `- ${criterion}`,
            revision: pinnedRevision,
          }),
        }),
        expect.objectContaining({
          kind: "inconsistent",
          impact: "High",
          impactReason: expect.stringMatching(/different/i),
          uncertainty: expect.stringMatching(/which rule/i),
          actions: ["Edit the requirement", "Draft a corrective story"],
          evidence: expect.objectContaining({
            stableId: "requirement-refund",
            quote: deadline,
            revision: pinnedRevision,
          }),
          relatedEvidence: expect.objectContaining({
            stableId: "story-request",
            quote: criterion,
            revision: pinnedRevision,
          }),
        }),
        expect.objectContaining({
          kind: "missing",
          reason: expect.stringMatching(
            /decision-retention.*published.*decisions/i,
          ),
          evidence: expect.objectContaining({
            stableId: "feature-receipts",
            quote: reference,
            revision: pinnedRevision,
          }),
        }),
        expect.objectContaining({
          kind: "unlinked",
          impact: "Low",
          impactReason: expect.stringMatching(/find/i),
          uncertainty: expect.any(String),
          evidence: expect.objectContaining({
            stableId: "feature-receipts",
            quote: mention,
          }),
          relatedEvidence: expect.objectContaining({
            stableId: "decision-access",
            path: "context/product/decisions/access.md",
            revision: pinnedRevision,
          }),
        }),
        expect.objectContaining({
          id: expect.any(String),
          kind: "missing",
          status: "open",
          impact: "Medium",
          impactReason: expect.stringMatching(/delivery/i),
          uncertainty: expect.stringMatching(/other words/i),
          reason: expect.stringMatching(/published stor/i),
          feature: null,
          evidence: expect.objectContaining({
            stableId: "requirement-receipt",
            path: requirement!.path,
            quote,
            revision: pinnedRevision,
          }),
          scope: "published",
          storyCount: 1,
        }),
      ]),
    });
    expect((await get("gaps", viewer)).json()).toEqual(gaps);
    const act = (id: string, action: "cancel" | "retry", cookie = owner) =>
      start(cookie, {}, `gap-scans/${id}/${action}`);
    const cancelled = (
      await start(owner, { ...narrow, previewId: selected.previewId })
    ).json().id;
    expect((await act(cancelled, "cancel", viewer)).statusCode).toBe(403);
    expect((await act(cancelled, "cancel")).statusCode).toBe(200);
    expect((await processScan(cancelled)).status).toBe("cancelled");
    const retries = await Promise.all([
      act(cancelled, "retry"),
      act(cancelled, "retry"),
    ]);
    expect(retries.map((r) => r.statusCode).sort()).toEqual([202, 409]);
    const retry = retries.find((r) => r.statusCode === 202)!.json().id;
    expect(retry).not.toBe(cancelled);
    await database.db
      .update(gapScans)
      .set({ status: "running" })
      .where(eq(gapScans.id, retry));
    expect((await history())[0]).toMatchObject({
      id: retry,
      status: "running",
    });
    expect(await processScan(retry)).toMatchObject({
      status: "completed",
      selection: selected,
      comparison: { baselineId: forced.id, checked: 0 },
    });
    expect((await act(retry, "cancel")).statusCode).toBe(409);
    const running = (await start(owner)).json().id;
    let delivery: ReturnType<typeof processScan> | undefined;
    await database.db.transaction(async (tx) => {
      await tx
        .select()
        .from(contextIndexRuns)
        .where(eq(contextIndexRuns.id, run!.id))
        .for("update");
      delivery = processScan(running);
      await expect
        .poll(async () => (await history())[0].status, {
          timeout: 10000,
          interval: 200,
        })
        .toBe("running");
      expect((await act(running, "cancel")).statusCode).toBe(200);
    });
    expect(await delivery).toMatchObject({ status: "cancelled" });
    expect((await get("gaps")).json()).toEqual(gaps);
    const failed = (await start(owner)).json().id;
    await database.db
      .update(contextIndexRuns)
      .set({ current: false })
      .where(eq(contextIndexRuns.id, run!.id));
    await processScan(failed);
    await database.db
      .update(contextIndexRuns)
      .set({ current: true })
      .where(eq(contextIndexRuns.id, run!.id));
    expect((await get(`gap-scans/${failed}`)).json()).toMatchObject({
      status: "failed",
      errorCode: "source_changed",
    });
    expect((await get("gaps")).json()).toEqual(gaps);
    const restarted = await act(failed, "retry");
    expect(restarted.statusCode).toBe(202);
    expect((await processScan(restarted.json().id)).status).toBe("completed");
    await scan();
    const prompts: string[] = [];
    const lunar = {
      title: "Plan an observation",
      description: "Suggest a reminder before a lunar eclipse.",
    };
    const choir = {
      title: "Rehearse one part",
      description: "Let singers isolate a harmony.",
    };
    let response: object | undefined;
    let releaseSuggestion!: () => void;
    const firstSuggestion = new Promise<void>((resolve) => {
      releaseSuggestion = resolve;
    });
    const provider = createServer(async (req, res) => {
      let prompt = "";
      for await (const chunk of req) prompt += chunk;
      prompts.push(prompt);
      if (prompts.length === 1) await firstSuggestion;
      const source = prompt.includes("lunar") ? sky! : music!;
      const content = JSON.stringify(
        response ?? {
          ideas: [
            {
              ...(source === sky ? lunar : choir),
              sourceId: source.id,
              quote: source.markdown,
            },
          ],
        },
      );
      const choice = {
        index: 0,
        delta: { role: "assistant", content },
        finish_reason: "stop",
      };
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.end(
        `data: ${JSON.stringify({ id: "idea", object: "chat.completion.chunk", created: 1, model: "test-model", choices: [choice], usage: { prompt_tokens: 12, completion_tokens: 10, total_tokens: 22 } })}\n\ndata: [DONE]\n\n`,
      );
    });
    await new Promise<void>((resolve) =>
      provider.listen(0, "127.0.0.1", resolve),
    );
    onTestFinished(() => {
      provider.close();
    });
    const bot = await start(
      owner,
      {
        scope: "workspace_bot",
        name: "Ideas",
        provider: "openai",
        model: "test-model",
        allowedCapabilities: ["core", "product"],
        baseUrl: `http://127.0.0.1:${(provider.address() as { port: number }).port}/v1`,
        credential: "fixture",
      },
      "agents",
    );
    expect(bot.statusCode, bot.body).toBe(201);
    const ideasScope = { documentIds: [sky!.id], includeIdeas: true };
    const ideasPreview = await preview(ideasScope);
    expect(ideasPreview.statusCode, ideasPreview.body).toBe(200);
    const { previewId } = ideasPreview.json();
    expect(
      (await start(owner, { documentIds: ideasScope.documentIds, previewId }))
        .statusCode,
    ).toBe(409);
    const opted = (await start(owner, { ...ideasScope, previewId })).json();
    expect((await act(opted.id, "cancel")).statusCode).toBe(200);
    const retried = await act(opted.id, "retry");
    expect(retried.json().selection.includeIdeas).toBe(false);
    expect((await processScan(retried.json().id)).ideas).toEqual([]);
    expect(prompts).toHaveLength(0);
    const exploring = (await start(owner, { ...ideasScope, previewId })).json();
    const generating = processScan(exploring.id);
    await expect.poll(() => prompts.length, { timeout: 8000 }).toBe(1);
    const duplicate = await redeliverScan(exploring.id);
    releaseSuggestion();
    const explored = await generating;
    expect(duplicate.status).toBe("running");
    expect((await history())[0]).toMatchObject({
      id: explored.id,
      includeIdeas: true,
    });
    expect(JSON.stringify(await history())).not.toContain(lunar.title);
    expect(explored.ideas).toEqual([
      {
        sourceTitle: "Observer",
        ...lunar,
      },
    ]);
    expect(
      (await get(`gap-scans/${explored.id}`, viewer)).json().ideas,
    ).toEqual([]);
    expect((await scan()).ideas).toEqual([]);
    expect((await get(`gap-scans/${explored.id}`)).json().ideas).toEqual(
      explored.ideas,
    );
    expect((await redeliverScan(explored.id)).ideas).toEqual(explored.ideas);
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toContain(sky!.markdown);
    expect(prompts[0]).not.toMatch(/harmonies|receipts|refunds/i);
    expect(
      (await get(`ai-usage?scope=workspace_bot&runId=${explored.id}`)).json(),
    ).toMatchObject({ totals: { calls: 1 }, runs: [{ kind: "authoring" }] });
    const next = { documentIds: [music!.id], includeIdeas: true };
    const second = await scan({
      ...next,
      previewId: (await preview(next)).json().previewId,
    });
    expect(second.ideas).toEqual([{ sourceTitle: "Choir", ...choir }]);
    expect(prompts[1]).not.toContain("lunar");
    response = { ideas: [] };
    expect(await scan({ ...ideasScope, previewId })).toMatchObject({
      ideas: [],
      ideasUnavailable: false,
    });
    response = {
      ideas: [
        {
          ...lunar,
          sourceId: sky!.id,
          quote: "Observers requested reminders.",
        },
      ],
    };
    expect(await scan({ ...ideasScope, previewId })).toMatchObject({
      ideas: [],
      ideasUnavailable: true,
    });
    const disable = await app.inject({
      method: "PATCH",
      url: `${url}/agents/${bot.json().id}`,
      headers: { cookie: owner, origin },
      payload: { allowedCapabilities: ["core"] },
    });
    expect(disable.statusCode, disable.body).toBe(200);
    expect(await scan({ ...ideasScope, previewId })).toMatchObject({
      ideas: [],
      ideasUnavailable: true,
    });
    expect(prompts).toHaveLength(4);
    expect((await get("gaps")).json()).toEqual(gaps);
    expect(await sources()).toEqual(before);
    expect((await start(viewer)).statusCode).toBe(403);
    expect((await start(outsider)).statusCode).toBe(404);
    expect((await get("gaps", outsider)).statusCode).toBe(404);
    const [idea] = explored.ideas;
    const ideaDraft = await start(
      owner,
      {
        requestId: crypto.randomUUID(),
        artifact: {
          title: idea.title,
          status: "proposed",
          owners: ["po@example.com"],
          relationships: [],
          markdown: `## Description\n\n${idea.description}\n\n## Acceptance criteria\n`,
        },
      },
      "stories/drafts",
    );
    expect(ideaDraft.statusCode, ideaDraft.body).toBe(201);
    expect((await get("gaps")).json()).toEqual(gaps);
    const saved = await app.inject({
      method: "POST",
      url: `${url}/stories/drafts`,
      headers: { cookie: owner, origin },
      payload: {
        requestId: crypto.randomUUID(),
        artifact: {
          title: "Keep a payment record",
          status: "proposed",
          owners: ["po@example.com"],
          relationships: [],
          markdown:
            "## Description\nI can download receipts and request refunds for my orders.",
        },
      },
    });
    expect(saved.statusCode, saved.body).toBe(201);
    const draft = saved.json();
    await scan();
    const progress = (await get("gaps")).json();
    const receipt = gaps.items.find(
      (item: { evidence: { stableId: string } }) =>
        item.evidence.stableId === "requirement-receipt",
    );
    expect(progress.openCount).toBe(4);
    expect(
      (
        await start(
          owner,
          {
            version: receipt.version,
            action: { type: "dismiss" },
          },
          `gaps/${receipt.id}/actions`,
        )
      ).statusCode,
    ).toBe(409);
    expect(progress.items).toContainEqual(
      expect.objectContaining({
        id: receipt.id,
        status: "in_progress",
        activity: expect.arrayContaining([
          {
            action: { type: "draft_created" },
            actor: { id: expect.any(String), name: "Administrator" },
            at: expect.any(String),
          },
        ]),
        storyCount: 1,
        evidence: receipt.evidence,
        proposal: {
          kind: "draft",
          draftNumber: draft.number,
          href: `/coverage/drafts/${draft.number}`,
          revision: draft.updatedAt,
        },
      }),
    );
    expect((await get("gaps", viewer)).json()).toEqual(gaps);
    const [forge] = await database.db
      .insert(gitForgeConnections)
      .values({
        workspaceId,
        baseUrl: "https://forge.example.test",
        apiTokenEncrypted: "token",
        webhookSecretEncrypted: "secret",
        accountId: 42,
        accountUsername: "author",
        status: "current",
      })
      .returning();
    const head = "b".repeat(40);
    await database.db
      .update(contextDrafts)
      .set({ status: "reviewing" })
      .where(eq(contextDrafts.id, draft.id));
    await database.db.insert(contextReviews).values({
      workspaceId,
      draftId: draft.id,
      connectionId: connection!.id,
      gitForgeConnectionId: forge!.id,
      operationId: crypto.randomUUID(),
      targetBranch: "main",
      targetRevision: pinnedRevision,
      headBranch: `concord/drafts/${draft.id}`,
      headRevision: head,
      state: "open",
      externalPullRequestId: 15,
      pullRequestNumber: 15,
      pullRequestUrl: "https://forge.example.test/context/pulls/15",
    });
    const changeRole = (role: "product_owner" | "viewer") =>
      database.db
        .update(workspaceMemberships)
        .set({ roles: [role] })
        .where(
          and(
            eq(workspaceMemberships.workspaceId, workspaceId),
            eq(workspaceMemberships.userId, member!.id),
          ),
        );
    await changeRole("product_owner");
    expect(await history(viewer)).toEqual([]);
    expect((await act(failed, "retry", viewer)).statusCode).toBe(404);
    const path = `drafts/${draft.number}`;
    expect((await get(path, viewer)).json()).toMatchObject({
      status: "reviewing",
      review: { head: { revision: head } },
    });
    const reviewing = (await get("gaps", viewer)).json();
    expect(reviewing.openCount).toBe(4);
    expect(reviewing.items).toContainEqual(
      expect.objectContaining({
        id: receipt.id,
        status: "in_progress",
        evidence: receipt.evidence,
        proposal: {
          kind: "review",
          draftNumber: draft.number,
          revision: head,
          href: `/coverage/${path}`,
        },
      }),
    );
    await changeRole("viewer");
    expect((await get(path, viewer)).statusCode).toBe(403);
    expect((await get("gaps", viewer)).json()).toEqual(gaps);
    await database.db
      .update(contextReviews)
      .set({ state: "closed" })
      .where(eq(contextReviews.draftId, draft.id));
    expect((await get("gaps")).json()).toEqual(gaps);
    const report = {
      artifactId: request!.id,
      quote: criterion,
      kind: "incomplete",
      reason: "The story omits the refund method.",
      impact: "Medium",
      impactReason: "Customers cannot choose where to receive the refund.",
    };
    expect(
      (await start(owner, { ...report, quote: " " }, "gaps")).statusCode,
    ).toBe(400);
    expect(
      (await start(owner, { ...report, quote: "Not in the story" }, "gaps"))
        .statusCode,
    ).toBe(400);
    expect((await start(viewer, report, "gaps")).statusCode).toBe(403);
    const reported = await start(owner, report, "gaps");
    expect(reported.statusCode, reported.body).toBe(201);
    const shared = (await get("gaps", viewer)).json();
    expect(shared.openCount).toBe(6);
    expect(shared.items).toContainEqual(
      expect.objectContaining({
        id: reported.json().id,
        reason: report.reason,
        evidence: expect.objectContaining({
          quote: criterion,
          revision: pinnedRevision,
        }),
        activity: [
          expect.objectContaining({
            action: { type: "report" },
            actor: expect.objectContaining({ id: expect.any(String) }),
          }),
        ],
      }),
    );
    const gap = async (id: string) =>
      (await get("gaps", viewer))
        .json()
        .items.find((item: { id: string }) => item.id === id);
    const decide = (
      item: { id: string; version: string },
      action: object,
      cookie = owner,
    ) =>
      start(
        cookie,
        { version: item.version, action },
        `gaps/${item.id}/actions`,
      );
    const manual = await gap(reported.json().id);
    expect((await decide(manual, { type: "resolve" }, viewer)).statusCode).toBe(
      403,
    );
    expect(
      (await decide(manual, { type: "assign", userId: crypto.randomUUID() }))
        .statusCode,
    ).toBe(400);
    expect(
      (await decide(manual, { type: "impact", impact: "High", reason: " " }))
        .statusCode,
    ).toBe(400);
    const assign = { type: "assign", userId: member!.id };
    const race = await Promise.all([
      decide(manual, assign),
      decide(manual, assign),
    ]);
    expect(race.map((r) => r.statusCode).sort()).toEqual([200, 409]);
    const assigned = await gap(manual.id);
    expect(assigned.assignee.id).toBe(member!.id);
    const comment = { type: "comment", text: "Ask support about refunds." };
    const impact = {
      type: "impact",
      impact: "High",
      reason: "Release blocker.",
    };
    for (const action of [comment, impact, { type: "resolve" }]) {
      expect((await decide(await gap(manual.id), action)).statusCode).toBe(200);
    }
    const resolved = await gap(manual.id);
    expect(resolved).toMatchObject({
      status: "resolved",
      impact: "High",
      impactReason: impact.reason,
    });
    expect(resolved.activity.map((a: { actor: object }) => a.actor)).toEqual(
      Array(5).fill(manual.activity[0].actor),
    );
    expect(
      resolved.activity.map((a: { action: object }) => a.action),
    ).toMatchObject([
      { type: "report" },
      { type: "assign" },
      comment,
      impact,
      { type: "resolve" },
    ]);
    expect((await decide(resolved, { type: "reopen" })).statusCode).toBe(200);
    expect((await gap(manual.id)).status).toBe("open");
    const [editor] = await database.db
      .select()
      .from(users)
      .where(eq(users.email, "outsider@example.com"));
    await database.db.insert(workspaceMemberships).values({
      workspaceId,
      userId: editor!.id,
      roles: ["product_owner"],
      aiValidationEnabled: false,
    });
    expect(
      (
        await decide(
          await gap(manual.id),
          { type: "assign", userId: null },
          outsider,
        )
      ).statusCode,
    ).toBe(200);
    const unassigned = await gap(manual.id);
    expect(unassigned.assignee).toBeNull();
    expect(unassigned.activity.at(-1)).toMatchObject({
      actor: { id: editor!.id },
      action: { type: "assign", member: null },
    });
    const dismissal = {
      type: "dismiss",
      reason: "Covered by a different team.",
    };
    expect((await decide(receipt, dismissal)).statusCode).toBe(200);
    await scan();
    expect(await gap(receipt.id)).toMatchObject({
      status: "dismissed",
      activity: [{ action: { type: "found" } }, { action: dismissal }],
    });
    expect(
      (await decide(await gap(receipt.id), { type: "reopen" })).statusCode,
    ).toBe(200);
    expect(
      (await decide(await gap(receipt.id), { type: "dismiss" })).statusCode,
    ).toBe(200);
    expect((await get("gaps")).json().openCount).toBe(5);
    expect((await sources())[0]).toEqual(before[0]);
    const triaged = (await get("gaps")).json();
    const mobileRevision = "c".repeat(40);
    await database.db
      .update(repositoryConnections)
      .set({ currentRevision: mobileRevision })
      .where(eq(repositoryConnections.id, repositories[1]!.id));
    const stale = (await start(owner)).json().id;
    expect(await processScan(stale)).toMatchObject({
      status: "partial",
      errorCode: "repository_unavailable",
    });
    expect((await get("gaps")).json()).toEqual(triaged);
    await database.db
      .update(applicationIndexRuns)
      .set({ current: false })
      .where(eq(applicationIndexRuns.connectionId, repositories[1]!.id));
    await indexApp(
      repositories[1]!,
      mobileRevision,
      `throw new Error("Never execute this module");
export const Checkout = () => <>
  <button>Download receipts</button>
  <button data-token="private">Email receipts</button>
  <button>Delete accounts</button>
</>;
export const requestRefundsWithinDays = 45;
export const requestReturnsWithinDays = 90;
export const requestRefundsWithinHours = 12;
export const requestRefundsAfterDays = 7;`,
    );
    const codeSources = async () => {
      const file = await get(
        `code/file?connectionId=${repositories[1]!.id}&sourceGeneration=1&revision=${mobileRevision}&path=src%2FCheckout.tsx`,
      );
      expect(file.statusCode, file.body).toBe(200);
      return [file.json(), await sources()];
    };
    const beforeCode = await codeSources();
    const webOnly = { repositoryIds: [repositories[0]!.id] };
    await scan({
      ...webOnly,
      previewId: (await preview(webOnly)).json().previewId,
    });
    expect((await get("gaps")).json()).toEqual(triaged);
    const receiptsOnly = { documentIds: [requirement!.id] };
    await scan({
      ...receiptsOnly,
      previewId: (await preview(receiptsOnly)).json().previewId,
    });
    expect((await get("gaps")).json().openCount).toBe(6);
    const code = await scan();
    expect(code.selection.repositories).toHaveLength(2);
    expect(await codeSources()).toEqual(beforeCode);
    expect((await get("gaps")).json()).toMatchObject({
      openCount: 7,
      items: expect.arrayContaining([
        expect.objectContaining({
          kind: "missing",
          evidence: expect.objectContaining({
            stableId: "requirement-receipt",
            revision: pinnedRevision,
            quote,
          }),
          relatedEvidence: {
            stableId: repositories[1]!.id,
            title: "store/mobile",
            path: "src/Checkout.tsx",
            code: { line: 4, generation: 1 },
            revision: mobileRevision,
            quote: "Email receipts",
          },
        }),
        expect.objectContaining({
          kind: "inconsistent",
          evidence: expect.objectContaining({
            stableId: "requirement-refund",
            revision: pinnedRevision,
            quote: deadline,
            path: refund!.path,
          }),
          relatedEvidence: {
            stableId: repositories[1]!.id,
            title: "store/mobile",
            path: "src/Checkout.tsx",
            code: { line: 7, generation: 1 },
            revision: mobileRevision,
            quote: "requestRefundsWithinDays = 45",
          },
          actions: ["Edit the requirement", "Draft a corrective story"],
          uncertainty: expect.stringMatching(/intended/),
        }),
      ]),
    });
    const mobileGap = (await get("gaps"))
      .json()
      .items.find(
        (item: { relatedEvidence?: { quote: string } }) =>
          item.relatedEvidence?.quote === "Email receipts",
      );
    const webRevision = "d".repeat(40);
    await database.db
      .update(repositoryConnections)
      .set({ currentRevision: webRevision })
      .where(eq(repositoryConnections.id, repositories[0]!.id));
    await database.db
      .update(applicationIndexRuns)
      .set({ current: false })
      .where(eq(applicationIndexRuns.connectionId, repositories[0]!.id));
    await indexApp(
      repositories[0]!,
      webRevision,
      `export const Controls = () => <>
  <a href="/private"><span>Share lunar eclipses</span></a>
  <input type="submit" value="Export harmonies" data-secret="private" />
  <button aria-label="Archive refunds"><Icon /></button>
</>`,
    );
    const queuedCode = (await start(owner)).json().id;
    const mobile = repositories[1]!;
    const restrictedRevision = "e".repeat(40);
    await database.db
      .update(repositoryConnections)
      .set({ currentRevision: restrictedRevision })
      .where(eq(repositoryConnections.id, mobile.id));
    await database.db
      .update(applicationIndexRuns)
      .set({ current: false })
      .where(eq(applicationIndexRuns.connectionId, mobile.id));
    await indexApp(
      mobile,
      restrictedRevision,
      `export const Restricted = () => <button>Print receipts</button>`,
    );
    const both = (await preview()).json();
    const revoked = (await start(owner)).json().id;
    await database.db
      .update(gitForgeConnections)
      .set({
        baseUrl: "https://git.example",
        apiTokenEncrypted: encryptRepositoryCredential(
          { token: "shared-token" },
          Buffer.alloc(32, 7).toString("base64"),
        ),
      })
      .where(eq(gitForgeConnections.id, forge!.id));
    forgejoRepositories = [connection!, ...repositories].map((repo, i) => ({
      id: i + 1,
      fullName: repo.fullName ?? "store/context",
      cloneUrl: repo.url!,
      defaultBranch: "main",
      permissions: { push: true, admin: true },
      public: i !== 2,
    }));
    const trackedSources = forgejoRepositories.map((repo) => ({
      workspaceId,
      baseUrl: "https://git.example",
      provider: "forgejo" as const,
      url: repo.cloneUrl,
      externalRepositoryId: repo.id,
    }));
    await database.db.insert(repositoryAccessSources).values(trackedSources);
    expect((await decide(mobileGap, dismissal)).statusCode).toBe(404);
    expect((await get("gaps", viewer)).json()).toEqual(triaged);
    const permitted = await preview();
    expect(permitted.statusCode, permitted.body).toBe(200);
    expect(permitted.json().repositories).toEqual([
      expect.objectContaining({ name: "store/web" }),
    ]);
    expect(permitted.body).not.toContain("store/mobile");
    expect((await start(owner, { previewId: both.previewId })).statusCode).toBe(
      409,
    );
    expect(
      (
        await start(owner, {
          repositoryIds: [mobile.id],
          previewId: both.previewId,
        })
      ).statusCode,
    ).toBe(403);
    expect(await processScan(revoked)).toMatchObject({
      status: "partial",
      errorCode: "repository_unavailable",
      selection: null,
    });
    expect((await act(revoked, "retry")).statusCode).toBe(409);
    const mixed = await get("gaps", viewer);
    expect(mixed.body).not.toMatch(/private|store\/mobile/);
    expect(mixed.json()).toMatchObject({
      openCount: 8,
      items: expect.arrayContaining(
        ["Share lunar eclipses", "Export harmonies", "Archive refunds"].map(
          (quote, i) =>
            expect.objectContaining({
              relatedEvidence: expect.objectContaining({
                quote,
                revision: webRevision,
                code: { line: i + 2, generation: 1 },
              }),
            }),
        ),
      ),
    });
    expect((await scan()).selection.repositories).toEqual(
      permitted.json().repositories,
    );
    expect(
      (await preview({ repositoryIds: [repositories[1]!.id] })).statusCode,
    ).toBe(403);
    await database.db
      .delete(repositoryAccessSources)
      .where(eq(repositoryAccessSources.workspaceId, workspaceId));
    const restored = await get("gaps", viewer);
    expect(restored.body).not.toContain("Print receipts");
    expect(restored.json().openCount).toBe(8);
    await database.db
      .update(applicationIndexRuns)
      .set({ current: false })
      .where(eq(applicationIndexRuns.connectionId, mobile.id));
    await database.db
      .update(applicationIndexRuns)
      .set({ current: true })
      .where(
        and(
          eq(applicationIndexRuns.connectionId, mobile.id),
          eq(applicationIndexRuns.revision, mobileRevision),
        ),
      );
    await database.db
      .update(repositoryConnections)
      .set({ currentRevision: mobileRevision })
      .where(eq(repositoryConnections.id, mobile.id));
    expect((await get("gaps", viewer)).json().openCount).toBe(10);
    await database.db.insert(repositoryAccessSources).values(trackedSources);
    const denied = await decide(mobileGap, comment);
    expect(denied.statusCode).toBe(404);
    expect(denied.body).not.toMatch(/store\/mobile|Email receipts|Checkout/);
    expect((await get("gaps", viewer)).json()).toEqual(mixed.json());
    const webGap = mixed
      .json()
      .items.find(
        (item: { relatedEvidence?: { quote: string } }) =>
          item.relatedEvidence?.quote === "Archive refunds",
      );
    expect((await decide(webGap, comment)).statusCode).toBe(200);
    expect((await get("gap-assignees")).statusCode).toBe(200);
    await database.db
      .delete(repositoryAccessSources)
      .where(eq(repositoryAccessSources.workspaceId, workspaceId));
    expect(await gap(mobileGap.id)).toEqual(mobileGap);
    expect((await decide(mobileGap, comment)).statusCode).toBe(200);
    expect((await decide(mobileGap, dismissal)).statusCode).toBe(409);
    await database.db.insert(applicationIndexRuns).values({
      workspaceId,
      connectionId: repositories[0]!.id,
      revision: webRevision,
      sourceUrl: repositories[0]!.url!,
      sourceRef: "main",
      jobId: crypto.randomUUID(),
      status: "failed",
      attempts: 2,
    });
    expect((await get("gaps", viewer)).json().openCount).toBe(7);
    const failedIndex = await start(owner, {
      ...webOnly,
      previewId: (await preview(webOnly)).json().previewId,
    });
    expect(await processScan(failedIndex.json().id)).toMatchObject({
      status: "partial",
      errorCode: "repository_unavailable",
    });
    await database.db
      .update(applicationIndexRuns)
      .set({ current: false })
      .where(eq(applicationIndexRuns.connectionId, repositories[0]!.id));
    expect((await get("gaps", viewer)).json().openCount).toBe(7);
    const unsupportedRevision = "f".repeat(40);
    await database.db
      .update(repositoryConnections)
      .set({ currentRevision: unsupportedRevision })
      .where(eq(repositoryConnections.id, repositories[0]!.id));
    await indexApp(
      repositories[0]!,
      unsupportedRevision,
      "raise RuntimeError()",
      "src/main.py",
    );
    const unsupported = await start(owner, {
      ...webOnly,
      previewId: (await preview(webOnly)).json().previewId,
    });
    expect(await processScan(unsupported.json().id)).toMatchObject({
      status: "partial",
      errorCode: "repository_unavailable",
    });
    await database.db
      .update(repositoryConnections)
      .set({ status: "unavailable" })
      .where(eq(repositoryConnections.id, repositories[1]!.id));
    expect(await processScan(queuedCode)).toMatchObject({
      status: "partial",
      errorCode: "repository_unavailable",
      selection: null,
    });
    expect(
      (await preview({ repositoryIds: [repositories[1]!.id] })).statusCode,
    ).toBe(403);
    expect((await get("gaps", viewer)).json()).toEqual(triaged);
    await database.db
      .update(repositoryConnections)
      .set({ status: "current", sourceGeneration: 2 })
      .where(eq(repositoryConnections.id, repositories[1]!.id));
    expect((await get("gaps", viewer)).json()).toEqual(triaged);
    await database.db
      .update(applicationIndexRuns)
      .set({ current: false })
      .where(eq(applicationIndexRuns.connectionId, mobile.id));
    await indexApp(
      { ...mobile, sourceGeneration: 2 },
      mobileRevision,
      `export const Replacement = () => <button>Email receipts</button>`,
    );
    const replacement = { repositoryIds: [mobile.id], designIds: [] };
    await scan({
      ...replacement,
      previewId: (await preview(replacement)).json().previewId,
    });
    expect(await gap(mobileGap.id)).toBeUndefined();
    expect((await get("gaps")).json().items).toContainEqual(
      expect.objectContaining({
        relatedEvidence: expect.objectContaining({
          quote: "Email receipts",
          code: { line: 1, generation: 2 },
        }),
        activity: [expect.objectContaining({ action: { type: "found" } })],
      }),
    );
    const conflict = gaps.items.find(
      (item: { kind: string }) => item.kind === "inconsistent",
    );
    const current = async () =>
      (await get("gaps"))
        .json()
        .items.find((item: { id: string }) => item.id === conflict.id);
    repositoryFiles = [
      {
        path: refund!.path,
        content: `---\nid: requirement-refund\ntype: requirement\ntitle: Request refunds\nstatus: approved\nowners: [po@example.com]\ncapabilities: [product]\nrelationships: []\n---\n${refund!.markdown}`,
      },
    ];
    const correction = {
      existing: true,
      path: refund!.path,
      baseRevision: pinnedRevision,
      gap: { id: conflict.id, version: conflict.version },
      artifact: {
        id: "requirement-refund",
        type: "requirement",
        title: "Request refunds",
        status: "approved",
        owners: ["po@example.com"],
        capabilities: ["product"],
        relationships: [],
        markdown: refund!.markdown.replace(deadline, criterion),
      },
    };
    expect((await start(viewer, correction, "drafts")).statusCode).toBe(403);
    const attempts = await Promise.all([
      start(owner, correction, "drafts"),
      start(outsider, correction, "drafts"),
    ]);
    expect(attempts.map((result) => result.statusCode).sort()).toEqual([
      201, 409,
    ]);
    const fix = attempts.find((result) => result.statusCode === 201)!;
    expect(await current()).toMatchObject({
      status: "in_progress",
      proposal: { draftNumber: fix.json().number },
    });
    expect((await start(owner, correction, "drafts")).statusCode).toBe(409);
    const story = await start(
      owner,
      {
        path: "context/product/stories/correct-refunds.md",
        baseRevision: pinnedRevision,
        gap: { id: conflict.id, version: (await current()).version },
        artifact: {
          ...correction.artifact,
          id: "story-correct-refunds",
          type: "story",
          status: "proposed",
          relationships: [{ type: "implements", target: "requirement-refund" }],
          markdown: `## Description\nCorrect refunds.\n\n## Acceptance criteria\n- ${deadline}`,
        },
      },
      "drafts",
    );
    expect(story.statusCode, story.body).toBe(201);
    await database.db
      .update(contextDrafts)
      .set({ status: "reviewing" })
      .where(eq(contextDrafts.id, fix.json().id));
    await database.db.insert(contextReviews).values({
      workspaceId,
      draftId: fix.json().id,
      connectionId: connection!.id,
      gitForgeConnectionId: forge!.id,
      operationId: crypto.randomUUID(),
      targetBranch: "main",
      targetRevision: pinnedRevision,
      headBranch: `concord/drafts/${fix.json().id}`,
      headRevision: head,
      state: "approved",
      externalPullRequestId: 16,
      pullRequestNumber: 16,
      pullRequestUrl: "https://forge.example.test/context/pulls/16",
    });
    for (const [work, status] of [
      [story, "in_progress"],
      [fix, "open"],
    ] as const) {
      expect(
        (
          await start(owner, {}, `drafts/${work.json().id}/abandon`, {
            "if-match": `"${work.json().updatedAt}"`,
          })
        ).statusCode,
      ).toBe(200);
      expect((await current()).status).toBe(status);
      if (status === "in_progress") {
        expect(await current()).toMatchObject({
          proposal: { kind: "review", revision: head },
          evidence: { revision: pinnedRevision },
        });
        expect(await gap(conflict.id)).toEqual(conflict);
      }
      expect((await current()).activity).toContainEqual(
        expect.objectContaining({
          action: { type: "draft_discarded", draftNumber: work.json().number },
          actor: expect.objectContaining({ name: "Administrator" }),
        }),
      );
    }
    await database.db
      .update(repositoryConnections)
      .set({ sourceGeneration: 2 })
      .where(eq(repositoryConnections.id, connection!.id));
    expect(await history()).toEqual([]);
    expect((await get("gaps", viewer)).json()).toEqual({
      items: [],
      openCount: 0,
    });
    expect((await decide(unassigned, comment)).statusCode).toBe(404);
    await database.db
      .update(repositoryRevisions)
      .set({ sourceGeneration: 2 })
      .where(eq(repositoryRevisions.connectionId, connection!.id));
    const reset = await scan({
      ...replacement,
      previewId: (await preview(replacement)).json().previewId,
    });
    expect(reset.comparison.baselineId).toBeNull();
    expect(await gap(receipt.id)).toMatchObject({
      status: "open",
      activity: [{ action: { type: "found" } }],
    });
    expect((await decide(await gap(conflict.id), dismissal)).statusCode).toBe(
      200,
    );
    const interrupted = (await start(owner)).json().id;
    await database.db
      .update(repositoryConnections)
      .set({ pendingUrl: "https://git.example/replacement.git" })
      .where(eq(repositoryConnections.id, repositories[0]!.id));
    expect(await processScan(interrupted)).toMatchObject({
      status: "partial",
      errorCode: "repository_unavailable",
    });
    expect((await gap(conflict.id)).status).toBe("dismissed");
    await database.db
      .update(repositoryConnections)
      .set({ pendingUrl: null })
      .where(eq(repositoryConnections.id, repositories[0]!.id));
    const originals = await database.db
      .select()
      .from(indexedContextArtifacts)
      .where(eq(indexedContextArtifacts.runId, run!.id));
    const revise = async (
      revision: string,
      days: number,
      linkReceipt: boolean,
    ) => {
      await database.db
        .update(contextIndexRuns)
        .set({ current: false })
        .where(eq(contextIndexRuns.connectionId, connection!.id));
      await database.db
        .update(repositoryConnections)
        .set({ currentRevision: revision })
        .where(eq(repositoryConnections.id, connection!.id));
      await database.db.insert(repositoryRevisions).values({
        connectionId: connection!.id,
        sourceGeneration: 2,
        operationId: crypto.randomUUID(),
        revision,
        url: connection!.url!,
        ref: "main",
        sourceTimestamp: new Date(),
      });
      const [next] = await database.db
        .insert(contextIndexRuns)
        .values({
          connectionId: connection!.id,
          workspaceId,
          revision,
          jobId: revision,
          status: "completed",
          current: true,
          artifactCount: originals.length,
        })
        .returning();
      const rows = await database.db
        .insert(indexedContextArtifacts)
        .values(
          originals.map((a) => ({
            ...a,
            id: crypto.randomUUID(),
            runId: next!.id,
            markdown:
              a.id === request!.id
                ? a.markdown.replace(
                    criterion,
                    `\n\n${criterion.replace("60", String(days))}`,
                  )
                : a.markdown,
          })),
        )
        .returning();
      const byId = (id: string) => rows.find((a) => a.stableId === id)!;
      for (const id of linkReceipt
        ? ["requirement-refund", "requirement-receipt"]
        : ["requirement-refund"]) {
        await database.db.insert(indexedContextRelationships).values({
          runId: next!.id,
          sourceArtifactId: byId("story-request").id,
          resolvedTargetArtifactId: byId(id).id,
          key: id,
          type: "implements",
          target: id,
          targetPath: byId(id).path,
        });
      }
      const nextScan = await start(owner, {
        ...replacement,
        previewId: (await preview(replacement)).json().previewId,
      });
      return processScan(nextScan.json().id);
    };
    const shifted = await revise("b".repeat(40), 60, false);
    expect(shifted.comparison.baselineId).toBe(reset.id);
    expect((await get("gaps")).json().items).toContainEqual(
      expect.objectContaining({
        evidence: expect.objectContaining({ revision: "b".repeat(40) }),
        relatedEvidence: expect.objectContaining({
          revision: mobileRevision,
          code: { line: 1, generation: 2 },
        }),
      }),
    );
    expect((await gap(conflict.id)).status).toBe("dismissed");
    const linkedScan = await revise("c".repeat(40), 60, true);
    expect(linkedScan.comparison).toEqual({
      baselineId: shifted.id,
      checked: 2,
    });
    expect(await gap(conflict.id)).toMatchObject({
      status: "dismissed",
      relatedEvidence: { revision: "c".repeat(40), quote: criterion },
    });
    expect((await get("gaps")).json().items).toContainEqual(
      expect.objectContaining({
        kind: "incomplete",
        evidence: expect.objectContaining({
          stableId: "requirement-receipt",
          revision: "c".repeat(40),
        }),
      }),
    );
    const changedScan = await revise("d".repeat(40), 90, true);
    expect(changedScan.comparison.baselineId).toBe(linkedScan.id);
    const reconsidered = await gap(conflict.id);
    expect(reconsidered.status).toBe("open");
    expect(reconsidered.activity.at(-1).action).toMatchObject({
      type: "evidence_changed",
      reason: expect.stringMatching(/60 days.*90 days/),
    });
    const incremental = (await get("gaps")).json();
    const force = { ...replacement, fullScan: true };
    const rescan = await start(owner, {
      ...force,
      previewId: (await preview(force)).json().previewId,
    });
    expect(
      (await processScan(rescan.json().id)).comparison.baselineId,
    ).toBeNull();
    expect((await get("gaps")).json()).toEqual(incremental);
    const revision = "e".repeat(40);
    await database.db
      .update(repositoryConnections)
      .set({ currentRevision: revision })
      .where(eq(repositoryConnections.id, connection!.id));
    await database.db.insert(repositoryRevisions).values({
      connectionId: connection!.id,
      operationId: crypto.randomUUID(),
      revision,
      url: connection!.url!,
      ref: "main",
      sourceTimestamp: new Date(),
      sourceGeneration: 2,
    });
    await database.db
      .update(contextIndexRuns)
      .set({ current: false })
      .where(eq(contextIndexRuns.connectionId, connection!.id));
    const [published] = await database.db
      .insert(contextIndexRuns)
      .values({
        workspaceId,
        connectionId: connection!.id,
        revision,
        jobId: "published-correction",
        status: "completed",
        current: true,
        artifactCount: 2,
      })
      .returning();
    const [policy, outcome] = await database.db
      .insert(indexedContextArtifacts)
      .values(
        [refund!, request!].map((a) => ({
          ...a,
          id: crypto.randomUUID(),
          runId: published!.id,
          markdown: a.markdown.replace(deadline, criterion),
        })),
      )
      .returning();
    await database.db.insert(indexedContextRelationships).values({
      runId: published!.id,
      sourceArtifactId: outcome!.id,
      resolvedTargetArtifactId: policy!.id,
      key: "refund-coverage",
      type: "implements",
      target: "requirement-refund",
      targetPath: policy!.path,
    });
    expect(await current()).toMatchObject({
      status: "resolved",
      verification: { revision, confirmed: true },
    });
    const incomplete = gaps.items.find(
      (item: { kind: string }) => item.kind === "incomplete",
    );
    expect(await gap(incomplete.id)).toMatchObject({
      status: "open",
      verification: { revision, confirmed: false },
    });
    expect((await decide(await current(), { type: "reopen" })).statusCode).toBe(
      200,
    );
    expect((await current()).status).toBe("open");
    await database.db
      .update(workspaces)
      .set({ capabilities: ["core", "product"] })
      .where(eq(workspaces.id, workspaceId));
    const restricted = await processScan((await start(owner)).json().id);
    expect(restricted.comparison.baselineId).toBeNull();
  }, 330000);

  test("artifact collection combines normalized search filters and rejects disabled capabilities", async () => {
    const ownerCookie = await signIn();
    const workspaceId = (
      await app.inject({
        method: "POST",
        url: "/api/workspaces",
        headers: { cookie: ownerCookie, origin },
        payload: {
          name: "Search",
          slug: "search",
          capabilities: ["core", "product"],
        },
      })
    ).json<{ id: string }>().id;
    await signIn("viewer@example.com");
    const [viewer] = await database.db
      .select()
      .from(users)
      .where(eq(users.email, "viewer@example.com"));
    await database.db
      .insert(workspaceMemberships)
      .values({ workspaceId, userId: viewer!.id, roles: ["viewer"] });
    const viewerCookie = await signIn("viewer@example.com");
    const [connection] = await database.db
      .insert(repositoryConnections)
      .values({
        workspaceId,
        kind: "context",
        url: "https://git.example/context.git",
        ref: "main",
        status: "current",
        currentRevision: pinnedRevision,
      })
      .returning();
    const [run] = await database.db
      .insert(contextIndexRuns)
      .values({
        workspaceId,
        connectionId: connection!.id,
        revision: pinnedRevision,
        jobId: "search-index",
        status: "completed",
        current: true,
        completedAt: new Date(),
      })
      .returning();
    await database.db.insert(indexedContextArtifacts).values([
      {
        runId: run!.id,
        path: "context/product/requirements/checkout.md",
        stableId: "requirement-checkout",
        type: "requirement",
        title: "Checkout",
        status: "approved",
        owners: ["VIEWER@example.com", "@sam@remote.example"],
        capabilities: ["product"],
        properties: {},
        markdown: "Checkout flow",
        authoritative: true,
        validationErrors: [],
        searchDocument:
          "requirement-checkout Checkout checkout flow alice@example.com",
      },
      {
        runId: run!.id,
        path: "context/product/requirements/other.md",
        stableId: "requirement-other",
        type: "requirement",
        title: "Other",
        status: "approved",
        owners: ["bob@example.com"],
        capabilities: ["product"],
        properties: {},
        markdown: "Checkout alternative",
        authoritative: true,
        validationErrors: [],
        searchDocument:
          "requirement-other Other checkout alternative bob@example.com",
      },
      {
        runId: run!.id,
        path: "context/product/features/checkout.md",
        stableId: "feature-checkout",
        type: "feature",
        title: "Checkout feature",
        status: "approved",
        owners: ["alice@example.com"],
        capabilities: ["product"],
        properties: {},
        markdown: "Checkout",
        authoritative: true,
        validationErrors: [],
        searchDocument: "feature-checkout Checkout feature alice@example.com",
      },
    ]);

    const listed = await app.inject({
      method: "GET",
      url: `/api/workspaces/${workspaceId}/artifacts?q=%20checkout%20&type=requirement&status=approved&owner=${viewer!.id}&capability=product`,
      headers: { cookie: viewerCookie },
    });
    expect(listed.statusCode, listed.body).toBe(200);
    expect(listed.json()).toMatchObject({
      revision: pinnedRevision,
      indexedRevision: pinnedRevision,
      sourceRevision: pinnedRevision,
      sourceStatus: "current",
      sourceErrorCode: null,
      indexStatus: "current",
      filters: {
        q: "checkout",
        types: ["requirement"],
        statuses: ["approved"],
        owners: [viewer!.id],
        capabilities: ["product"],
      },
      artifacts: [
        {
          path: "context/product/requirements/checkout.md",
          artifactId: expect.any(String),
          id: "requirement-checkout",
          owners: [viewer!.id, "@sam@remote.example"],
          links: [],
          relationships: [],
        },
      ],
    });
    expect(listed.body).not.toContain("VIEWER@example.com");
    const legacy = await app.inject({
      url: `/api/workspaces/${workspaceId}/artifacts?owner=bob%40example.com`,
      headers: { cookie: viewerCookie },
    });
    expect(legacy.statusCode, legacy.body).toBe(200);
    expect(legacy.body).not.toContain("bob@example.com");
    const [legacyRef] = legacy.json().artifacts[0].owners;
    expect(legacyRef).toMatch(/^legacy-owner:[0-9a-f]{64}$/);

    const cases = [
      ["q=alternative", ["context/product/requirements/other.md"]],
      ["type=feature", ["context/product/features/checkout.md"]],
      [
        "status=approved",
        [
          "context/product/features/checkout.md",
          "context/product/requirements/checkout.md",
          "context/product/requirements/other.md",
        ],
      ],
      ["owner=bob%40example.com", ["context/product/requirements/other.md"]],
      [`owner=${legacyRef}`, ["context/product/requirements/other.md"]],
      [
        "owner=%40sam%40remote.example",
        ["context/product/requirements/checkout.md"],
      ],
      ["owner=%40sam%40team.example", []],
      [
        "capability=product",
        [
          "context/product/features/checkout.md",
          "context/product/requirements/checkout.md",
          "context/product/requirements/other.md",
        ],
      ],
    ] as const;
    for (const [query, paths] of cases) {
      const response = await app.inject({
        method: "GET",
        url: `/api/workspaces/${workspaceId}/artifacts?${query}`,
        headers: { cookie: viewerCookie },
      });
      expect(response.statusCode, response.body).toBe(200);
      expect(
        response
          .json<{ artifacts: { path: string }[] }>()
          .artifacts.map(({ path }) => path),
      ).toEqual(paths);
    }
    const rankedAgain = await app.inject({
      method: "GET",
      url: `/api/workspaces/${workspaceId}/artifacts?q=checkout`,
      headers: { cookie: viewerCookie },
    });
    const rankedOnce = await app.inject({
      method: "GET",
      url: `/api/workspaces/${workspaceId}/artifacts?q=checkout`,
      headers: { cookie: viewerCookie },
    });
    expect(
      rankedAgain
        .json<{ artifacts: { path: string }[] }>()
        .artifacts.map(({ path }) => path),
    ).toEqual(
      rankedOnce
        .json<{ artifacts: { path: string }[] }>()
        .artifacts.map(({ path }) => path),
    );

    const disabled = await app.inject({
      method: "GET",
      url: `/api/workspaces/${workspaceId}/artifacts?capability=design`,
      headers: { cookie: viewerCookie },
    });
    expect(disabled.statusCode).toBe(400);
    expect(disabled.json()).toMatchObject({
      error: { code: "capability_disabled" },
    });
    expect(
      (
        await app.inject({
          method: "GET",
          url: `/api/workspaces/${workspaceId}/artifacts?type=unknown`,
          headers: { cookie: viewerCookie },
        })
      ).statusCode,
    ).toBe(400);
    expect(
      (
        await app.inject({
          method: "GET",
          url: `/api/workspaces/${workspaceId}/artifacts?q=${"x".repeat(201)}`,
          headers: { cookie: viewerCookie },
        })
      ).statusCode,
    ).toBe(400);

    await database.db
      .update(repositoryConnections)
      .set({ status: "unavailable", errorCode: "repository_unavailable" })
      .where(eq(repositoryConnections.id, connection!.id));
    const unavailable = await app.inject({
      method: "GET",
      url: `/api/workspaces/${workspaceId}/artifacts`,
      headers: { cookie: viewerCookie },
    });
    expect(unavailable.json()).toMatchObject({
      sourceStatus: "unavailable",
      sourceErrorCode: "repository_unavailable",
      indexStatus: "stale",
      indexedRevision: pinnedRevision,
      sourceRevision: pinnedRevision,
    });

    await database.db.insert(indexedContextArtifacts).values(
      Array.from({ length: 498 }, (_, index) => ({
        runId: run!.id,
        path: `context/product/features/generated-${String(index).padStart(3, "0")}.md`,
        stableId: `generated-${index}`,
        type: "feature" as const,
        title: `Generated ${index}`,
        status: "active" as const,
        owners: [],
        capabilities: ["product" as const],
        properties: {},
        markdown: "",
        authoritative: true,
        validationErrors: [],
        searchDocument: `Generated ${index}`,
      })),
    );
    const oversized = await app.inject({
      method: "GET",
      url: `/api/workspaces/${workspaceId}/artifacts`,
      headers: { cookie: viewerCookie },
    });
    expect(oversized.statusCode).toBe(409);
    expect(oversized.json()).toMatchObject({
      error: { code: "context_artifact_limit" },
    });
  });

  test("Product filters combine fields with resolved feature membership in one index run", async () => {
    const cookie = await signIn();
    const workspaceId = (
      await app.inject({
        method: "POST",
        url: "/api/workspaces",
        headers: { cookie, origin },
        payload: {
          name: "Story filters",
          slug: "story-filters",
          capabilities: ["core", "product"],
        },
      })
    ).json().id;
    const [connection] = await database.db
      .insert(repositoryConnections)
      .values({
        workspaceId,
        kind: "context",
        url: "https://git.example/context.git",
        ref: "main",
        status: "current",
        currentRevision: pinnedRevision,
      })
      .returning();
    const [run, oldRun] = await database.db
      .insert(contextIndexRuns)
      .values([
        {
          workspaceId,
          connectionId: connection!.id,
          revision: pinnedRevision,
          jobId: "stories-current",
          status: "completed",
          current: true,
        },
        {
          workspaceId,
          connectionId: connection!.id,
          revision: "b".repeat(40),
          jobId: "stories-old",
          status: "completed",
          current: false,
        },
      ])
      .returning();
    const common = {
      runId: run!.id,
      status: "active" as const,
      owners: ["po@example.com"],
      capabilities: ["product" as const],
      properties: {},
      markdown: "",
      authoritative: true,
      validationErrors: [],
      searchDocument: "Payment outcome",
    };
    const [feature, linked, _unlinked, broken, oldFeature, oldStory] =
      await database.db
        .insert(indexedContextArtifacts)
        .values([
          {
            ...common,
            path: "context/product/features/payments.md",
            stableId: "feature-payments",
            type: "feature",
            title: "Payments",
          },
          {
            ...common,
            path: "context/product/stories/linked.md",
            stableId: "story-linked",
            type: "story",
            title: "Payment outcome",
          },
          {
            ...common,
            path: "context/product/stories/unlinked.md",
            stableId: "story-unlinked",
            type: "story",
            title: "Payment outcome",
          },
          {
            ...common,
            path: "context/product/stories/broken.md",
            stableId: "story-broken",
            type: "story",
            title: "Payment outcome",
            authoritative: false,
          },
          {
            ...common,
            runId: oldRun!.id,
            path: "context/product/features/old.md",
            stableId: "feature-payments",
            type: "feature",
            title: "Old feature",
          },
          {
            ...common,
            runId: oldRun!.id,
            path: "context/product/stories/unlinked.md",
            stableId: "story-unlinked",
            type: "story",
            title: "Old linked outcome",
          },
        ])
        .returning();
    await database.db.insert(indexedContextRelationships).values([
      {
        runId: run!.id,
        sourceArtifactId: linked!.id,
        resolvedTargetArtifactId: feature!.id,
        key: "linked-parent",
        type: "part-of",
        target: "../features/payments.md",
        targetPath: feature!.path,
      },
      {
        runId: run!.id,
        sourceArtifactId: broken!.id,
        resolvedTargetArtifactId: null,
        key: "broken-parent",
        type: "part-of",
        target: "missing",
        targetPath: null,
      },
      {
        runId: oldRun!.id,
        sourceArtifactId: oldStory!.id,
        resolvedTargetArtifactId: oldFeature!.id,
        key: "old-run-parent",
        type: "part-of",
        target: "feature-payments",
        targetPath: oldFeature!.path,
      },
    ]);
    const search = (query: string) =>
      app.inject({
        method: "GET",
        url: `/api/workspaces/${workspaceId}/artifacts?type=story&${query}`,
        headers: { cookie },
      });
    const linkedResult = await search(
      "q=payment&status=active&owner=po%40example.com&feature=feature-payments",
    );
    expect(linkedResult.statusCode, linkedResult.body).toBe(200);
    expect(linkedResult.json()).toMatchObject({
      indexedRevision: pinnedRevision,
      filters: { feature: "feature-payments" },
      artifacts: [{ id: "story-linked" }],
    });
    expect(
      (await search("feature=@unlinked"))
        .json()
        .artifacts.map((item: { id: string }) => item.id),
    ).toEqual(["story-unlinked"]);
    expect(
      (await search("feature=feature-payments&owner=other")).json().artifacts,
    ).toEqual([]);
    expect(
      (await search("feature=feature-payments&status=proposed")).json()
        .artifacts,
    ).toEqual([]);
    expect((await search("feature=../bad")).statusCode).toBe(400);
    const detail = await app.inject({
      method: "GET",
      url: `/api/workspaces/${workspaceId}/artifact?path=${feature!.path}`,
      headers: { cookie },
    });
    expect(detail.json().incomingRelationships).toMatchObject([
      { type: "part-of", sourcePath: linked!.path },
    ]);
    const retained = await app.inject({
      method: "GET",
      url: `/api/workspaces/${workspaceId}/artifact?path=context/product/features/old.md&revision=${oldRun!.revision}`,
      headers: { cookie },
    });
    expect(retained.statusCode, retained.body).toBe(200);
    expect(retained.json()).toMatchObject({
      indexedRevision: oldRun!.revision,
      historical: true,
      artifact: { title: "Old feature" },
      incomingRelationships: [{ type: "part-of", sourcePath: oldStory!.path }],
    });
    const outsider = await signIn("story-outsider@example.com");
    expect(
      (
        await app.inject({
          method: "GET",
          url: `/api/workspaces/${workspaceId}/artifacts?feature=@unlinked`,
          headers: { cookie: outsider },
        })
      ).statusCode,
    ).toBe(404);
  });

  test("artifact detail returns same-run backlinks and resolved and unresolved relationships", async () => {
    const cookie = await signIn();
    const workspaceId = (
      await app.inject({
        method: "POST",
        url: "/api/workspaces",
        headers: { cookie, origin },
        payload: {
          name: "Traceability",
          slug: "traceability",
          capabilities: ["core", "product"],
        },
      })
    ).json<{ id: string }>().id;
    const [connection] = await database.db
      .insert(repositoryConnections)
      .values({
        workspaceId,
        kind: "context",
        url: "https://git.example/context.git",
        ref: "main",
        status: "current",
        currentRevision: pinnedRevision,
      })
      .returning();
    const [run] = await database.db
      .insert(contextIndexRuns)
      .values({
        workspaceId,
        connectionId: connection!.id,
        revision: pinnedRevision,
        jobId: "detail-index",
        status: "completed",
        current: true,
        completedAt: new Date(),
      })
      .returning();
    const [feature, requirement] = await database.db
      .insert(indexedContextArtifacts)
      .values([
        {
          runId: run!.id,
          path: "context/product/features/payments.md",
          stableId: "feature-payments",
          type: "feature",
          title: "Payments",
          status: "active",
          owners: [],
          capabilities: ["product"],
          properties: {},
          markdown: "Payments",
          authoritative: true,
          validationErrors: [],
          searchDocument: "Payments",
        },
        {
          runId: run!.id,
          path: "context/product/requirements/checkout.md",
          stableId: "requirement-checkout",
          type: "requirement",
          title: "Checkout",
          status: "approved",
          owners: [],
          capabilities: ["product"],
          properties: {},
          markdown: "Checkout",
          authoritative: true,
          validationErrors: [],
          searchDocument: "Checkout",
        },
      ])
      .returning();
    await database.db.insert(indexedContextLinks).values([
      {
        runId: run!.id,
        sourceArtifactId: requirement!.id,
        resolvedTargetArtifactId: feature!.id,
        key: "link-back",
        kind: "wikilink",
        label: "Payments",
        target: "feature-payments",
        targetPath: feature!.path,
        start: 0,
        end: 10,
      },
      {
        runId: run!.id,
        sourceArtifactId: feature!.id,
        resolvedTargetArtifactId: null,
        key: "deleted-link",
        kind: "markdown",
        label: "Deleted",
        target: "../requirements/deleted.md",
        targetPath: "context/product/requirements/deleted.md",
        start: 0,
        end: 10,
      },
    ]);
    await database.db.insert(indexedContextRelationships).values([
      {
        runId: run!.id,
        sourceArtifactId: requirement!.id,
        resolvedTargetArtifactId: feature!.id,
        key: "incoming",
        type: "depends-on",
        target: "feature-payments",
        targetPath: feature!.path,
      },
      {
        runId: run!.id,
        sourceArtifactId: feature!.id,
        resolvedTargetArtifactId: requirement!.id,
        key: "outgoing",
        type: "implements",
        target: "requirement-checkout",
        targetPath: requirement!.path,
      },
      {
        runId: run!.id,
        sourceArtifactId: feature!.id,
        resolvedTargetArtifactId: null,
        key: "broken",
        type: "verified-by",
        target: "missing-evidence",
        targetPath: null,
      },
    ]);

    const detail = await app.inject({
      method: "GET",
      url: `/api/workspaces/${workspaceId}/artifact?path=${encodeURIComponent(feature!.path)}`,
      headers: { cookie },
    });
    expect(detail.statusCode, detail.body).toBe(200);
    expect(detail.json()).toMatchObject({
      revision: pinnedRevision,
      artifact: {
        artifactId: feature!.id,
        path: feature!.path,
        links: [
          expect.objectContaining({
            targetPath: "context/product/requirements/deleted.md",
            resolvedTargetArtifactId: null,
          }),
        ],
        relationships: expect.arrayContaining([
          expect.objectContaining({
            type: "implements",
            resolvedTargetArtifactId: requirement!.id,
          }),
          expect.objectContaining({
            type: "verified-by",
            targetPath: null,
            resolvedTargetArtifactId: null,
          }),
        ]),
      },
      backlinks: [
        {
          sourceArtifactId: requirement!.id,
          sourcePath: requirement!.path,
          kind: "wikilink",
        },
      ],
      incomingRelationships: [
        {
          sourceArtifactId: requirement!.id,
          sourcePath: requirement!.path,
          resolvedTargetArtifactId: feature!.id,
          type: "depends-on",
        },
      ],
      outgoingRelationships: expect.arrayContaining([
        expect.objectContaining({
          resolvedTargetArtifactId: requirement!.id,
          type: "implements",
        }),
        expect.objectContaining({
          resolvedTargetArtifactId: null,
          type: "verified-by",
          target: "missing-evidence",
        }),
      ]),
    });
  });

  test("artifact neighborhood bounds cyclic traversal and reports stale then failed index metadata", async () => {
    const cookie = await signIn();
    const sourceRevision = "b".repeat(40);
    const workspaceId = (
      await app.inject({
        method: "POST",
        url: "/api/workspaces",
        headers: { cookie, origin },
        payload: {
          name: "Neighborhood",
          slug: "neighborhood",
          capabilities: ["core", "product"],
        },
      })
    ).json<{ id: string }>().id;
    const [connection] = await database.db
      .insert(repositoryConnections)
      .values({
        workspaceId,
        kind: "context",
        url: "https://git.example/context.git",
        ref: "main",
        status: "current",
        currentRevision: sourceRevision,
      })
      .returning();
    const [run] = await database.db
      .insert(contextIndexRuns)
      .values({
        workspaceId,
        connectionId: connection!.id,
        revision: pinnedRevision,
        jobId: "neighborhood-index",
        status: "completed",
        current: true,
        completedAt: new Date(),
      })
      .returning();
    const [alpha, beta, gamma] = await database.db
      .insert(indexedContextArtifacts)
      .values([
        {
          runId: run!.id,
          path: "context/product/features/alpha.md",
          stableId: "alpha",
          type: "feature",
          title: "Alpha",
          status: "active",
          owners: [],
          capabilities: ["product"],
          properties: {},
          markdown: "",
          authoritative: true,
          validationErrors: [],
          searchDocument: "Alpha",
        },
        {
          runId: run!.id,
          path: "context/product/features/beta.md",
          stableId: "beta",
          type: "feature",
          title: "Beta",
          status: "active",
          owners: [],
          capabilities: ["product"],
          properties: {},
          markdown: "",
          authoritative: true,
          validationErrors: [],
          searchDocument: "Beta",
        },
        {
          runId: run!.id,
          path: "context/product/features/gamma.md",
          stableId: "gamma",
          type: "feature",
          title: "Gamma",
          status: "active",
          owners: [],
          capabilities: ["product"],
          properties: {},
          markdown: "",
          authoritative: true,
          validationErrors: [],
          searchDocument: "Gamma",
        },
      ])
      .returning();
    await database.db.insert(indexedContextRelationships).values([
      {
        runId: run!.id,
        sourceArtifactId: alpha!.id,
        resolvedTargetArtifactId: beta!.id,
        key: "alpha-beta",
        type: "depends-on",
        target: "beta",
        targetPath: beta!.path,
      },
      {
        runId: run!.id,
        sourceArtifactId: beta!.id,
        resolvedTargetArtifactId: alpha!.id,
        key: "beta-alpha",
        type: "depends-on",
        target: "alpha",
        targetPath: alpha!.path,
      },
      {
        runId: run!.id,
        sourceArtifactId: beta!.id,
        resolvedTargetArtifactId: gamma!.id,
        key: "beta-gamma",
        type: "implements",
        target: "gamma",
        targetPath: gamma!.path,
      },
      {
        runId: run!.id,
        sourceArtifactId: beta!.id,
        resolvedTargetArtifactId: null,
        key: "beta-missing",
        type: "verified-by",
        target: "missing",
        targetPath: null,
      },
    ]);

    const stale = await app.inject({
      method: "GET",
      url: `/api/workspaces/${workspaceId}/artifacts/${alpha!.id}/neighborhood?depth=1`,
      headers: { cookie },
    });
    expect(stale.statusCode, stale.body).toBe(200);
    expect(stale.json()).toMatchObject({
      indexedRevision: pinnedRevision,
      sourceRevision,
      indexStatus: "stale",
      rootArtifactId: alpha!.id,
      depth: 1,
      relationshipTypes: [],
    });
    expect(
      stale.json<{
        nodes: { artifact: { path: string }; distance: number }[];
      }>().nodes,
    ).toEqual([
      expect.objectContaining({
        artifact: expect.objectContaining({ path: alpha!.path }),
        distance: 0,
      }),
      expect.objectContaining({
        artifact: expect.objectContaining({ path: beta!.path }),
        distance: 1,
      }),
    ]);
    expect(
      stale.json<{ edges: { key: string }[] }>().edges.map(({ key }) => key),
    ).toEqual(["alpha-beta", "beta-alpha", "beta-missing"]);

    await database.db.insert(contextIndexRuns).values({
      workspaceId,
      connectionId: connection!.id,
      revision: sourceRevision,
      jobId: "failed-index",
      status: "failed",
      current: false,
      attempts: 1,
      errorCode: "context_index_failed",
      updatedAt: new Date(Date.now() + 1_000),
    });
    const failed = await app.inject({
      method: "GET",
      url: `/api/workspaces/${workspaceId}/artifacts/${alpha!.id}/neighborhood?depth=2&type=depends-on`,
      headers: { cookie },
    });
    expect(failed.statusCode, failed.body).toBe(200);
    expect(failed.json()).toMatchObject({
      indexStatus: "failed",
      relationshipTypes: ["depends-on"],
    });
    expect(
      (
        await app.inject({
          method: "GET",
          url: `/api/workspaces/${workspaceId}/artifacts/${alpha!.id}/neighborhood?depth=4`,
          headers: { cookie },
        })
      ).statusCode,
    ).toBe(400);
    expect(
      (
        await app.inject({
          method: "GET",
          url: `/api/workspaces/${workspaceId}/artifacts/not-a-uuid/neighborhood`,
          headers: { cookie },
        })
      ).statusCode,
    ).toBe(400);
    expect(
      (
        await app.inject({
          method: "GET",
          url: `/api/workspaces/${workspaceId}/artifacts/${crypto.randomUUID()}/neighborhood`,
          headers: { cookie },
        })
      ).statusCode,
    ).toBe(404);

    await database.db.insert(indexedContextRelationships).values(
      Array.from({ length: 999 }, (_, index) => ({
        runId: run!.id,
        sourceArtifactId: alpha!.id,
        resolvedTargetArtifactId: beta!.id,
        key: `limit-${String(index).padStart(3, "0")}`,
        type: "depends-on" as const,
        target: "beta",
        targetPath: beta!.path,
      })),
    );
    const oversized = await app.inject({
      method: "GET",
      url: `/api/workspaces/${workspaceId}/artifacts/${alpha!.id}/neighborhood?depth=1&type=depends-on`,
      headers: { cookie },
    });
    expect(oversized.statusCode).toBe(409);
    expect(oversized.json()).toMatchObject({
      error: { code: "context_neighborhood_limit" },
    });
  });

  test("story previews expire after a same-byte rebase and a no-op save", async () => {
    const cookie = await signIn();
    const workspaceId = (
      await app.inject({
        method: "POST",
        url: "/api/workspaces",
        headers: { cookie, origin },
        payload: {
          name: "Bound preview",
          slug: "bound-preview",
          capabilities: ["core", "product"],
        },
      })
    ).json().id;
    await database.db.insert(repositoryConnections).values({
      workspaceId,
      kind: "context",
      url: "https://git.example/context.git",
      ref: "main",
      status: "current",
      currentRevision: pinnedRevision,
    });
    const draft = (
      await app.inject({
        method: "POST",
        url: `/api/workspaces/${workspaceId}/stories/drafts`,
        headers: { cookie, origin },
        payload: {
          requestId: crypto.randomUUID(),
          artifact: {
            title: "Outcome",
            status: "proposed",
            owners: ["po@example.com"],
            relationships: [],
            markdown:
              "## Description\nOutcome\n\n## Acceptance criteria\n- Condition\n",
          },
        },
      })
    ).json();
    const url = `/api/workspaces/${workspaceId}/drafts/${draft.id}`;
    const preview = (
      await app.inject({
        method: "POST",
        url: `${url}/preview`,
        headers: { cookie, origin },
      })
    ).json();
    await database.db
      .update(repositoryConnections)
      .set({ currentRevision: "b".repeat(40) })
      .where(eq(repositoryConnections.workspaceId, workspaceId));
    const rebased = await app.inject({
      method: "POST",
      url: `${url}/rebase`,
      headers: { cookie, origin },
      payload: {},
    });
    expect(rebased.statusCode, rebased.body).toBe(200);
    expect(rebased.json().markdown).toBe(preview.markdown);
    expect(
      (
        await app.inject({
          method: "POST",
          url: `${url}/publish`,
          headers: { cookie, origin },
          payload: { contentHash: preview.contentHash },
        })
      ).statusCode,
    ).toBe(409);
    const next = (
      await app.inject({
        method: "POST",
        url: `${url}/preview`,
        headers: { cookie, origin },
      })
    ).json();
    expect(next.contentHash).not.toBe(preview.contentHash);
    await app.inject({
      method: "PATCH",
      url,
      headers: { cookie, origin },
      payload: {
        ...draft.artifact,
        expectedUpdatedAt: rebased.json().updatedAt,
      },
    });
    expect(
      (
        await app.inject({
          method: "POST",
          url: `${url}/publish`,
          headers: { cookie, origin },
          payload: { contentHash: next.contentHash },
        })
      ).statusCode,
    ).toBe(409);
  });

  test.each(["id", "type"])(
    "story rebase rejects replacement of its source %s without changing the preserved draft",
    async (field) => {
      const cookie = await signIn();
      const workspaceId = (
        await app.inject({
          method: "POST",
          url: "/api/workspaces",
          headers: { cookie, origin },
          payload: {
            name: "Replaced story",
            slug: "replaced-story",
            capabilities: ["core", "product"],
          },
        })
      ).json().id;
      await database.db.insert(repositoryConnections).values({
        workspaceId,
        kind: "context",
        url: "https://git.example/context.git",
        ref: "main",
        status: "current",
        currentRevision: pinnedRevision,
      });
      const path = "context/product/stories/replaced.md";
      const content =
        "---\nid: story-original\ntype: story\ntitle: Original\nstatus: proposed\nowners: [po@example.com]\ncapabilities: [product]\nrelationships: []\n---\n## Description\nOriginal outcome\n\n## Acceptance criteria\n- Condition\n";
      repositoryFiles = [{ path, content }];
      const draft = (
        await app.inject({
          method: "POST",
          url: `/api/workspaces/${workspaceId}/drafts`,
          headers: { cookie, origin },
          payload: { path },
        })
      ).json();
      const url = `/api/workspaces/${workspaceId}/drafts/${draft.id}`;
      const saved = (
        await app.inject({
          method: "PATCH",
          url,
          headers: { cookie, origin },
          payload: {
            ...draft.artifact,
            markdown: draft.artifact.markdown.replace(
              "Original outcome",
              "Local outcome",
            ),
            expectedUpdatedAt: draft.updatedAt,
          },
        })
      ).json();
      repositoryFiles = [
        {
          path,
          content:
            field === "id"
              ? content.replace("story-original", "story-replacement")
              : content.replace("type: story", "type: feature"),
        },
      ];
      await database.db
        .update(repositoryConnections)
        .set({ currentRevision: "b".repeat(40) })
        .where(eq(repositoryConnections.workspaceId, workspaceId));
      const rebase = await app.inject({
        method: "POST",
        url: `${url}/rebase`,
        headers: { cookie, origin },
        payload: {},
      });
      expect(rebase.statusCode, rebase.body).toBe(409);
      expect(rebase.json()).toMatchObject({
        error: { code: "story_source_replaced" },
      });
      const retained = (
        await app.inject({ method: "GET", url, headers: { cookie } })
      ).json();
      expect(retained).toMatchObject({
        baseRevision: pinnedRevision,
        artifact: saved.artifact,
        markdown: saved.markdown,
      });
    },
  );

  test("impact saves recover one draft and preserve earlier citations", async () => {
    const cookie = await signIn();
    const workspaceId = (
      await app.inject({
        method: "POST",
        url: "/api/workspaces",
        headers: { cookie, origin },
        payload: {
          name: "Impact",
          slug: "impact",
          capabilities: ["core", "delivery"],
        },
      })
    ).json().id;
    await database.db.insert(repositoryConnections).values({
      workspaceId,
      kind: "context",
      status: "current",
      url: "https://git.example/context.git",
      currentRevision: pinnedRevision,
    });
    const target = `${"r".repeat(179)}-refund-limit`;
    const save = (after: string, owners: string[] = []) =>
      app.inject({
        method: "POST",
        url: `/api/workspaces/${workspaceId}/impact-reports/drafts`,
        headers: { cookie, origin },
        payload: {
          target,
          title: `Requirement impact: ${target}`,
          owners,
          capabilities: ["delivery"],
          markdown: `Before: original\n\nAfter: ${after}`,
        },
      });
    const concurrent = await Promise.all([save("first"), save("first")]);
    for (const response of concurrent)
      expect(response.statusCode, response.body).toBe(201);
    const original = concurrent[0]!.json();
    const filename = original.path.split("/").at(-1);
    expect(filename).toMatch(/^impact-[a-z]+-[a-f0-9]{64}\.md$/);
    expect(Buffer.byteLength(filename)).toBeLessThanOrEqual(255);
    expect(concurrent[1]!.json()).toEqual(original);
    const changed = await save("second");
    expect(changed.statusCode, changed.body).toBe(201);
    expect(changed.json().number).not.toBe(original.number);
    expect(changed.json().path).not.toBe(original.path);
    await database.db
      .update(repositoryConnections)
      .set({ currentRevision: null })
      .where(eq(repositoryConnections.workspaceId, workspaceId));
    expect((await save("first", ["another-owner"])).json()).toEqual(original);
    expect(original).toMatchObject({
      status: "draft",
      publishedRevision: null,
      review: null,
      artifact: {
        markdown: "Before: original\n\nAfter: first",
        relationships: [{ type: "depends-on", target }],
      },
    });
    expect(await database.db.select().from(contextDrafts)).toHaveLength(2);
    expect(
      await database.db
        .select()
        .from(auditEvents)
        .where(eq(auditEvents.action, "context_draft.created")),
    ).toHaveLength(2);
    await database.db
      .update(workspaceMemberships)
      .set({ roles: ["viewer"] })
      .where(eq(workspaceMemberships.workspaceId, workspaceId));
    expect((await save("first")).statusCode).toBe(403);
  });

  test("a follow-up draft keeps its verified receipt across repository changes and member sessions", async () => {
    const cookie = await signIn();
    const reviewer = await signIn("reviewer@example.com");
    const [member] = await database.db
      .update(users)
      .set({ isAdministrator: false })
      .where(eq(users.email, "reviewer@example.com"))
      .returning();
    const workspaceId = (
      await app.inject({
        method: "POST",
        url: "/api/workspaces",
        headers: { cookie, origin },
        payload: {
          name: "Receipts",
          slug: "receipts",
          capabilities: ["core", "product", "delivery"],
        },
      })
    ).json().id;
    await database.db
      .insert(workspaceMemberships)
      .values({ workspaceId, userId: member!.id, roles: ["viewer"] });
    await database.db.insert(repositoryConnections).values({
      workspaceId,
      kind: "context",
      status: "current",
      url: "https://git.example/context.git",
      currentRevision: pinnedRevision,
    });
    const path = "context/product/stories/checkout.md";
    repositoryFiles = [
      {
        path,
        content:
          "---\nid: story-checkout\ntype: story\ntitle: Checkout\nstatus: proposed\nowners: []\ncapabilities: [product]\nrelationships: []\n---\n## Description\nCheckout\n\n## Acceptance criteria\n- Paid\n",
      },
    ];
    const receipts = [];
    for (const name of ["mobile", "web"]) {
      const [repo] = await database.db
        .insert(repositoryConnections)
        .values({ workspaceId, kind: "application", fullName: `team/${name}` })
        .returning();
      const metadata = {
        connectionId: repo!.id,
        sourceGeneration: 1,
        repositoryFullName: `team/${name}`,
        pullRequestUrl: `https://forge.example/team/${name}/pulls/7`,
        reviewedHead: pinnedRevision,
        merged: true,
        pullRequestNumber: 7,
        mergeCommitSha: null,
        contextUpdated: false,
        updatedStoryPath: null,
        linkedStoryPath: path,
        storyOutcome: "requires_review",
      };
      if (name === "web")
        await database.db.insert(auditEvents).values({
          workspaceId,
          action: "story.implementation_pr_opened",
          targetType: "repository_connection",
          targetId: repo!.id,
          requestId: "opened",
          outcome: "succeeded",
          metadata: {
            storyPath: path,
            storyRevision: pinnedRevision,
            storyArtifactId: "story-checkout",
            pullRequestUrl: metadata.pullRequestUrl,
            sourceGeneration: 1,
          },
        });
      const [event] = await database.db
        .insert(auditEvents)
        .values({
          workspaceId,
          action: "pull_request.merged_in_tandem",
          targetType: "repository_connection",
          targetId: repo!.id,
          requestId: name,
          outcome: "succeeded",
          metadata:
            name === "web"
              ? metadata
              : { ...metadata, linkedStoryId: "story-checkout" },
        })
        .returning();
      receipts.push({
        ...metadata,
        linkedStoryId: "story-checkout",
        receiptId: event!.id,
      });
    }
    const receipt = receipts[0]!;
    const historical = receipts[1]!;
    const url = `/api/workspaces/${workspaceId}/drafts`;
    const create = (
      actor: string,
      mergeReceiptId?: number,
      baseRevision = pinnedRevision,
    ) =>
      app.inject({
        method: "POST",
        url,
        headers: { cookie: actor, origin },
        payload: { path, baseRevision, mergeReceiptId },
      });
    const ordinary = await create(cookie);
    expect(ordinary.statusCode, ordinary.body).toBe(201);
    expect(ordinary.json()).not.toHaveProperty("mergeReceipt");
    const legacyDraft = await app.inject({
      method: "POST",
      url,
      headers: { cookie, origin },
      payload: { path, mergeReceiptId: historical.receiptId },
    });
    expect(legacyDraft.statusCode, legacyDraft.body).toBe(201);
    expect(legacyDraft.json().mergeReceipt).toEqual(historical);
    const [otherEvent] = await database.db
      .select({ id: auditEvents.id })
      .from(auditEvents)
      .where(eq(auditEvents.action, "workspace.created"))
      .limit(1);
    expect((await create(cookie, otherEvent!.id)).json().error.code).toBe(
      "invalid_merge_receipt",
    );
    expect((await create(reviewer, receipt.receiptId)).statusCode).toBe(403);
    expect(
      (await create(cookie, receipt.receiptId, "b".repeat(40))).statusCode,
    ).toBe(409);
    const created = await create(cookie, receipt.receiptId);
    expect(created.statusCode, created.body).toBe(201);
    const original = repositoryFiles[0]!;
    repositoryFiles = [
      {
        path,
        content: original.content.replace(
          "story-checkout",
          "story-replacement",
        ),
      },
    ];
    expect((await create(cookie, receipt.receiptId)).json().error.code).toBe(
      "invalid_merge_receipt",
    );
    repositoryFiles = [original];
    const draft = created.json();
    expect(draft).toMatchObject({
      mergeReceipt: receipt,
      status: "draft",
      review: null,
      publishedRevision: null,
    });
    const read = () =>
      app.inject({
        url: `${url}/${draft.number}`,
        headers: { cookie: reviewer },
      });
    expect((await read()).statusCode).toBe(403);
    await database.db
      .update(workspaceMemberships)
      .set({ roles: ["product_owner"] })
      .where(eq(workspaceMemberships.userId, member!.id));
    await database.db
      .update(repositoryConnections)
      .set({ sourceGeneration: 2 })
      .where(eq(repositoryConnections.id, receipt.connectionId));
    expect((await create(cookie, receipt.receiptId)).json().error.code).toBe(
      "repository_changed",
    );
    expect((await read()).json().mergeReceipt).toEqual(receipt);
    const list = await app.inject({
      url: `/api/workspaces/${workspaceId}/stories/drafts`,
      headers: { cookie: reviewer },
    });
    expect(list.json().drafts).toContainEqual(
      expect.objectContaining({ id: draft.id, mergeReceipt: receipt }),
    );
    const older = await app.inject({
      url: `${url}/${ordinary.json().number}`,
      headers: { cookie: reviewer },
    });
    expect(older.statusCode).toBe(200);
    expect(older.json()).not.toHaveProperty("mergeReceipt");
  });

  test("story revision rejects an outdated displayed base and preserves imported source through rebase and resolution", async () => {
    const cookie = await signIn();
    const workspaceId = (
      await app.inject({
        method: "POST",
        url: "/api/workspaces",
        headers: { cookie, origin },
        payload: {
          name: "Story revisions",
          slug: "story-revisions",
          capabilities: ["core", "product"],
        },
      })
    ).json().id;
    await database.db.insert(repositoryConnections).values({
      workspaceId,
      kind: "context",
      url: "https://git.example/context.git",
      ref: "main",
      status: "current",
      currentRevision: pinnedRevision,
    });
    const path = "context/product/stories/imported.md";
    const parents = ["a", "b", "c", "extra"].map((id) => ({
      path: `context/product/features/${id}.md`,
      content: `---\nid: feature-${id}\ntype: feature\ntitle: Feature ${id}\nstatus: active\nowners: [po@example.com]\ncapabilities: [product]\nrelationships: []\n---\nFeature\n`,
    }));
    const original =
      "---\n# imported comment\nid: story-imported\ntype: story\ntitle: Imported\nstatus: proposed\nowners: [one@example.com, two@example.com]\ncapabilities: [product, core]\ncustom: retained\nrelationships:\n  - type: part-of\n    target: feature-a\n  - type: depends-on # keep relation comment\n    target: feature-extra\n---\nPreamble\n\n## Description\nOriginal outcome\n\n## Notes\nKeep this comment <!-- note -->.\n\n## Acceptance criteria\n- Original condition\n\n# Appendix\nKeep this appendix.\n";
    const mixed = original.replace(
      "two@example.com]",
      'two@example.com, "Sam Lee", "@sam@team.example", "@sam@remote.example"]',
    );
    repositoryFiles = [{ path, content: mixed }, ...parents];
    const started = await app.inject({
      method: "POST",
      url: `/api/workspaces/${workspaceId}/drafts`,
      headers: { cookie, origin },
      payload: { path, baseRevision: pinnedRevision },
    });
    expect(started.statusCode, started.body).toBe(201);
    const draft = started.json<{ id: string; artifact: DraftArtifactInput }>();
    const edited = {
      ...draft.artifact,
      markdown: updateStoryMarkdown(draft.artifact.markdown, {
        description: "Contributor outcome",
        acceptanceCriteria: "- Original condition",
      }),
    };
    await app.inject({
      method: "PATCH",
      url: `/api/workspaces/${workspaceId}/drafts/${draft.id}`,
      headers: { cookie, origin },
      payload: { ...edited, expectedUpdatedAt: started.json().updatedAt },
    });
    const before = (
      await app.inject({
        method: "POST",
        url: `/api/workspaces/${workspaceId}/drafts/${draft.id}/preview`,
        headers: { cookie, origin },
      })
    ).json();
    const moved = "b".repeat(40);
    await database.db
      .update(repositoryConnections)
      .set({ currentRevision: moved })
      .where(eq(repositoryConnections.workspaceId, workspaceId));
    repositoryFiles = [
      {
        path,
        content: mixed
          .replace("custom: retained", "custom: retained\nupstream: preserved")
          .replace("status: proposed", "status: approved"),
      },
      ...parents,
    ];
    expect(
      (
        await app.inject({
          method: "POST",
          url: `/api/workspaces/${workspaceId}/drafts`,
          headers: { cookie, origin },
          payload: { path, baseRevision: pinnedRevision },
        })
      ).statusCode,
    ).toBe(409);
    const rebase = await app.inject({
      method: "POST",
      url: `/api/workspaces/${workspaceId}/drafts/${draft.id}/rebase`,
      headers: { cookie, origin },
      payload: {},
    });
    expect(rebase.statusCode, rebase.body).toBe(200);
    expect(rebase.json()).toMatchObject({
      status: "draft",
      baseRevision: moved,
      artifact: {
        id: "story-imported",
        status: "approved",
        owners: [
          expect.stringMatching(/^legacy-owner:[0-9a-f]{64}$/),
          expect.stringMatching(/^legacy-owner:[0-9a-f]{64}$/),
          "Sam Lee",
          "@sam@team.example",
          "@sam@remote.example",
        ],
      },
    });
    expect(rebase.json().markdown).toContain("upstream: preserved");
    expect(rebase.json().markdown).toContain(
      "## Notes\nKeep this comment <!-- note -->.",
    );
    expect(
      (
        await app.inject({
          method: "POST",
          url: `/api/workspaces/${workspaceId}/drafts/${draft.id}/publish`,
          headers: { cookie, origin },
          payload: { contentHash: before.contentHash },
        })
      ).statusCode,
    ).toBe(409);
    const latest = rebase.json().artifact;
    await app.inject({
      method: "PATCH",
      url: `/api/workspaces/${workspaceId}/drafts/${draft.id}`,
      headers: { cookie, origin },
      payload: {
        ...latest,
        expectedUpdatedAt: rebase.json().updatedAt,
        relationships: [
          { type: "part-of", target: "feature-c" },
          { type: "depends-on", target: "feature-extra" },
        ],
        markdown: latest.markdown.replace(
          "Contributor outcome",
          "Second contributor outcome",
        ),
      },
    });
    repositoryFiles[0]!.content = repositoryFiles[0]!.content
      .replace("Original outcome", "Upstream outcome")
      .replace(
        "upstream: preserved",
        "upstream: preserved\nnew_metadata: keep-after-resolution",
      )
      .replace("target: feature-a", "target: feature-b");
    const conflictRevision = "c".repeat(40);
    await database.db
      .update(repositoryConnections)
      .set({ currentRevision: conflictRevision })
      .where(eq(repositoryConnections.workspaceId, workspaceId));
    const conflict = await app.inject({
      method: "POST",
      url: `/api/workspaces/${workspaceId}/drafts/${draft.id}/rebase`,
      headers: { cookie, origin },
      payload: {},
    });
    expect(conflict.json()).toMatchObject({
      status: "conflicted",
      conflicts: [{ field: "relationships" }, { field: "markdown" }],
    });
    const resolved = await app.inject({
      method: "POST",
      url: `/api/workspaces/${workspaceId}/drafts/${draft.id}/resolve`,
      headers: { cookie, origin },
      payload: {
        targetRevision: conflictRevision,
        artifact: {
          ...latest,
          markdown: latest.markdown.replace(
            "Contributor outcome",
            "Explicitly resolved outcome",
          ),
        },
      },
    });
    expect(resolved.statusCode, resolved.body).toBe(200);
    expect(resolved.json().markdown).toContain(
      "new_metadata: keep-after-resolution",
    );
    expect(resolved.json().markdown).toContain("# keep relation comment");
    expect(resolved.json().markdown).toContain(
      "# Appendix\nKeep this appendix.",
    );
    const deletedRevision = "d".repeat(40);
    await database.db
      .update(repositoryConnections)
      .set({ currentRevision: deletedRevision })
      .where(eq(repositoryConnections.workspaceId, workspaceId));
    repositoryFiles = [
      { path: "context/product/stories/duplicate.md", content: original },
      ...parents,
    ];
    const deleted = await app.inject({
      method: "POST",
      url: `/api/workspaces/${workspaceId}/drafts/${draft.id}/rebase`,
      headers: { cookie, origin },
      payload: {},
    });
    expect(deleted.json()).toMatchObject({
      status: "conflicted",
      conflicts: [{ field: "artifact", current: null }],
    });
    const restore = {
      targetRevision: deletedRevision,
      artifact: resolved.json().artifact,
    };
    expect(
      (
        await app.inject({
          method: "POST",
          url: `/api/workspaces/${workspaceId}/drafts/${draft.id}/resolve`,
          headers: { cookie, origin },
          payload: restore,
        })
      ).statusCode,
    ).toBe(409);
    expect(
      (
        await app.inject({
          method: "POST",
          url: `/api/workspaces/${workspaceId}/drafts/${draft.id}/resolve`,
          headers: { cookie, origin },
          payload: { ...restore, restoreDeleted: true },
        })
      ).statusCode,
    ).toBe(422);
    const restoreRevision = "e".repeat(40);
    repositoryFiles = parents;
    await database.db
      .update(repositoryConnections)
      .set({ currentRevision: restoreRevision })
      .where(eq(repositoryConnections.workspaceId, workspaceId));
    await app.inject({
      method: "POST",
      url: `/api/workspaces/${workspaceId}/drafts/${draft.id}/rebase`,
      headers: { cookie, origin },
      payload: {},
    });
    const restored = await app.inject({
      method: "POST",
      url: `/api/workspaces/${workspaceId}/drafts/${draft.id}/resolve`,
      headers: { cookie, origin },
      payload: {
        ...restore,
        targetRevision: restoreRevision,
        restoreDeleted: true,
      },
    });
    expect(restored.statusCode, restored.body).toBe(200);
    expect(restored.json().markdown).toContain(
      "new_metadata: keep-after-resolution",
    );
    await database.db
      .update(repositoryConnections)
      .set({ currentRevision: "f".repeat(40) })
      .where(eq(repositoryConnections.workspaceId, workspaceId));
    const rebasedRestoration = await app.inject({
      method: "POST",
      url: `/api/workspaces/${workspaceId}/drafts/${draft.id}/rebase`,
      headers: { cookie, origin },
      payload: {},
    });
    expect(rebasedRestoration.statusCode, rebasedRestoration.body).toBe(200);
    expect(rebasedRestoration.json().markdown).toContain(
      "new_metadata: keep-after-resolution",
    );
    expect(rebasedRestoration.json().markdown).toContain(
      "# keep relation comment",
    );
    const [persisted] = await database.db
      .select({ artifact: contextDrafts.artifact })
      .from(contextDrafts)
      .where(eq(contextDrafts.id, draft.id));
    expect(persisted?.artifact.owners).toEqual([
      "one@example.com",
      "two@example.com",
      "Sam Lee",
      "@sam@team.example",
      "@sam@remote.example",
    ]);
  });

  test("an incomplete story can rebase after another publication, finish, and publish", async () => {
    await database.db.insert(jobOutbox).values(
      Array.from({ length: 25 }, () => ({
        queue: "analysis-session",
        payload: { workspaceId: crypto.randomUUID() },
      })),
    );
    const cookie = await signIn();
    const workspaceId = (
      await app.inject({
        method: "POST",
        url: "/api/workspaces",
        headers: { cookie, origin },
        payload: {
          name: "Incomplete story",
          slug: "incomplete-story",
          capabilities: ["core", "product"],
        },
      })
    ).json().id;
    await database.db.insert(repositoryConnections).values({
      workspaceId,
      kind: "context",
      url: "https://git.example/context.git",
      ref: "main",
      status: "current",
      currentRevision: pinnedRevision,
    });
    const draft = (
      await app.inject({
        method: "POST",
        url: `/api/workspaces/${workspaceId}/stories/drafts`,
        headers: { cookie, origin },
        payload: {
          requestId: crypto.randomUUID(),
          artifact: {
            title: "",
            status: "proposed",
            owners: [],
            relationships: [],
            markdown: "## Description\nOutcome\n\n## Acceptance criteria\n",
          },
        },
      })
    ).json();
    const revision = "b".repeat(40);
    await database.db
      .update(repositoryConnections)
      .set({ currentRevision: revision })
      .where(eq(repositoryConnections.workspaceId, workspaceId));
    expect(
      (
        await app.inject({
          method: "GET",
          url: `/api/workspaces/${workspaceId}/drafts/${draft.id}`,
          headers: { cookie },
        })
      ).json().status,
    ).toBe("stale");
    const rebase = await app.inject({
      method: "POST",
      url: `/api/workspaces/${workspaceId}/drafts/${draft.id}/rebase`,
      headers: { cookie, origin },
      payload: {},
    });
    expect(rebase.statusCode, rebase.body).toBe(200);
    expect(rebase.json()).toMatchObject({
      status: "draft",
      baseRevision: revision,
      artifact: draft.artifact,
    });
    const preview = await app.inject({
      method: "POST",
      url: `/api/workspaces/${workspaceId}/drafts/${draft.id}/preview`,
      headers: { cookie, origin },
    });
    expect(
      (
        await app.inject({
          method: "POST",
          url: `/api/workspaces/${workspaceId}/drafts/${draft.id}/publish`,
          headers: { cookie, origin },
          payload: { contentHash: preview.json().contentHash },
        })
      ).statusCode,
    ).toBe(422);
    await app.inject({
      method: "PATCH",
      url: `/api/workspaces/${workspaceId}/drafts/${draft.id}`,
      headers: { cookie, origin },
      payload: {
        ...draft.artifact,
        title: "Finished",
        expectedUpdatedAt: rebase.json().updatedAt,
        owners: ["po@example.com"],
        markdown:
          "## Description\nOutcome\n\n## Acceptance criteria\n- Condition\n",
      },
    });
    const valid = await app.inject({
      method: "POST",
      url: `/api/workspaces/${workspaceId}/drafts/${draft.id}/preview`,
      headers: { cookie, origin },
    });
    expect(
      (
        await app.inject({
          method: "POST",
          url: `/api/workspaces/${workspaceId}/drafts/${draft.id}/publish`,
          headers: { cookie, origin },
          payload: { contentHash: valid.json().contentHash },
        })
      ).statusCode,
    ).toBe(202);
  });

  test("Story owners exclude Workspace identities and grant no access", async () => {
    const headers = { origin, cookie: await signIn() };
    const outsider = await signIn("sam@example.com");
    const [sam] = await database.db
      .update(users)
      .set({ isAdministrator: false })
      .where(eq(users.email, "sam@example.com"))
      .returning();
    const workspaceId = (
      await app.inject({
        method: "POST",
        url: "/api/workspaces",
        headers,
        payload: {
          name: "Team",
          slug: "team",
          capabilities: ["core", "product"],
        },
      })
    ).json().id;
    await database.db.insert(repositoryConnections).values({
      workspaceId,
      kind: "context",
      url: "https://git.example/context.git",
      ref: "main",
      status: "current",
      currentRevision: pinnedRevision,
    });
    const identity = {
      origin: "https://team.example",
      enabled: false,
      signingKeyEncrypted: "",
    };
    await database.db.insert(federationHandles).values([
      { ...identity, handle: "team", workspaceId },
      {
        ...identity,
        handle: "sam",
        userId: sam!.id,
        personalActorId: crypto.randomUUID(),
      },
    ]);
    const base = `/api/workspaces/${workspaceId}`;
    const create = (owner: string) =>
      app.inject({
        method: "POST",
        url: `${base}/stories/drafts`,
        headers,
        payload: {
          requestId: crypto.randomUUID(),
          artifact: {
            title: "Checkout",
            status: "proposed",
            relationships: [],
            markdown: "",
            owners: ["Sam Lee", owner, "@team@elsewhere.example"],
          },
        },
      });
    const invalid = await create("@team@team.example");
    expect(invalid.statusCode, invalid.body).toBe(422);
    const created = await create("Sam");
    expect(created.statusCode, created.body).toBe(201);
    const url = `${base}/drafts/${created.json().id}`;
    const mapped = await app.inject({
      method: "PATCH",
      url,
      headers,
      payload: {
        ...created.json().artifact,
        expectedUpdatedAt: created.json().updatedAt,
        owners: ["Sam Lee", "@sam@team.example", "@team@elsewhere.example"],
      },
    });
    expect(mapped.statusCode, mapped.body).toBe(200);
    const loaded = await app.inject({ url, headers });
    expect(loaded.json().artifact.owners).toEqual([
      "Sam Lee",
      "@sam@team.example",
      "@team@elsewhere.example",
    ]);
    expect(loaded.json().markdown).toContain('"@sam@team.example"');
    const edited = await app.inject({
      method: "PATCH",
      url,
      headers,
      payload: {
        ...loaded.json().artifact,
        expectedUpdatedAt: loaded.json().updatedAt,
        owners: ["@team@team.example"],
      },
    });
    expect(edited.statusCode, edited.body).toBe(422);
    expect(
      (await app.inject({ url, headers: { cookie: outsider } })).statusCode,
    ).toBe(404);
  });

  test("Product story creation is retry-safe and saved drafts are discoverable only with Product access", async () => {
    const cookie = await signIn();
    const workspaceId = (
      await app.inject({
        method: "POST",
        url: "/api/workspaces",
        headers: { cookie, origin },
        payload: {
          name: "Stories",
          slug: "stories",
          capabilities: ["core", "product"],
        },
      })
    ).json<{ id: string }>().id;
    await database.db.insert(repositoryConnections).values({
      workspaceId,
      kind: "context",
      url: "https://git.example/context.git",
      ref: "main",
      status: "current",
      currentRevision: pinnedRevision,
    });
    const payload = {
      requestId: "10d1474c-07d2-43ac-9535-1be2a7472101",
      artifact: {
        title: "",
        status: "proposed",
        owners: [],
        relationships: [],
        markdown: "",
      },
    };
    const create = () =>
      app.inject({
        method: "POST",
        url: `/api/workspaces/${workspaceId}/stories/drafts`,
        headers: { cookie, origin },
        payload,
      });
    const [response, concurrent] = await Promise.all([create(), create()]);
    expect(response.statusCode, response.body).toBe(201);
    expect(concurrent.json()).toEqual(response.json());
    const draft = response.json<{
      id: string;
      path: string;
      artifact: DraftArtifactInput;
    }>();
    expect(draft.artifact.id).toMatch(/^story-[0-9a-f-]{36}$/);
    expect(draft.path).toBe("context/product/stories/story.md");
    expect((await create()).json()).toMatchObject({
      id: draft.id,
      path: draft.path,
    });
    const list = await app.inject({
      method: "GET",
      url: `/api/workspaces/${workspaceId}/stories/drafts`,
      headers: { cookie },
    });
    expect(list.statusCode, list.body).toBe(200);
    expect(list.json()).toMatchObject({
      drafts: [{ id: draft.id, artifact: { title: "" } }],
    });
    const preview = await app.inject({
      method: "POST",
      url: `/api/workspaces/${workspaceId}/drafts/${draft.id}/preview`,
      headers: { cookie, origin },
    });
    expect(preview.json().errors).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ field: `${draft.path}:description` }),
        expect.objectContaining({ field: `${draft.path}:acceptanceCriteria` }),
      ]),
    );
    expect(
      (
        await app.inject({
          method: "POST",
          url: `/api/workspaces/${workspaceId}/drafts/${draft.id}/publish`,
          headers: { cookie, origin },
          payload: { contentHash: preview.json().contentHash },
        })
      ).statusCode,
    ).toBe(422);
    const updated = {
      ...draft.artifact,
      title: "Retained outcome",
      targetRepositoryId: crypto.randomUUID(),
      owners: [crypto.randomUUID(), crypto.randomUUID()],
      markdown:
        "## Description\nA retained outcome.\n\n## Acceptance criteria\n- A retained condition.\n",
    };
    expect(
      (
        await app.inject({
          method: "PATCH",
          url: `/api/workspaces/${workspaceId}/drafts/${draft.id}`,
          headers: { cookie, origin },
          payload: { ...updated, expectedUpdatedAt: response.json().updatedAt },
        })
      ).statusCode,
    ).toBe(200);
    expect(
      (
        await app.inject({
          method: "POST",
          url: `/api/workspaces/${workspaceId}/drafts/${draft.id}/publish`,
          headers: { cookie, origin },
          payload: { contentHash: preview.json().contentHash },
        })
      ).statusCode,
    ).toBe(409);
    const validPreview = await app.inject({
      method: "POST",
      url: `/api/workspaces/${workspaceId}/drafts/${draft.id}/preview`,
      headers: { cookie, origin },
    });
    expect(validPreview.json()).toMatchObject({
      errors: [],
      markdown: expect.stringContaining("A retained condition."),
    });
    expect(validPreview.json().markdown).toContain(
      `target_repository_id: ${updated.targetRepositoryId}`,
    );
    expect(
      (
        await app.inject({
          method: "GET",
          url: `/api/workspaces/${workspaceId}/drafts/${draft.id}`,
          headers: { cookie },
        })
      ).json(),
    ).toMatchObject({ path: draft.path, artifact: updated });
    expect(
      (
        await app.inject({
          method: "PATCH",
          url: `/api/workspaces/${workspaceId}/drafts/${draft.id}`,
          headers: { cookie, origin },
          payload: {
            ...updated,
            id: "changed-identity",
            expectedUpdatedAt: response.json().updatedAt,
          },
        })
      ).statusCode,
    ).toBe(409);
    expect(
      (
        await app.inject({
          method: "POST",
          url: `/api/workspaces/${workspaceId}/stories/drafts`,
          headers: { cookie, origin: "https://other.example" },
          payload,
        })
      ).statusCode,
    ).toBe(403);
    expect(
      (
        await app.inject({
          method: "POST",
          url: `/api/workspaces/${workspaceId}/stories/drafts`,
          headers: { cookie, origin },
          payload: {
            ...payload,
            artifact: { ...payload.artifact, capabilities: ["design"] },
          },
        })
      ).statusCode,
    ).toBe(400);
    const outsider = await signIn("outsider@example.com");
    for (const suffix of [
      "stories/drafts",
      `drafts/${draft.id}`,
      "drafts/00000000-0000-4000-8000-000000000000",
    ]) {
      expect(
        (
          await app.inject({
            method: "GET",
            url: `/api/workspaces/${workspaceId}/${suffix}`,
            headers: { cookie: outsider },
          })
        ).statusCode,
      ).toBe(404);
    }
    const published = await app.inject({
      method: "POST",
      url: `/api/workspaces/${workspaceId}/drafts/${draft.id}/publish`,
      headers: { cookie, origin },
      payload: { contentHash: validPreview.json().contentHash },
    });
    expect(published.statusCode).toBe(202);
    expect(published.json()).toMatchObject({
      status: "publishing",
      artifact: updated,
    });
    const [user] = await database.db
      .select()
      .from(users)
      .where(eq(users.email, "admin@example.com"));
    await database.db
      .update(workspaceMemberships)
      .set({ roles: ["viewer"] })
      .where(eq(workspaceMemberships.userId, user!.id));
    expect((await create()).statusCode).toBe(403);
    expect(
      (
        await app.inject({
          method: "GET",
          url: `/api/workspaces/${workspaceId}/stories/drafts`,
          headers: { cookie },
        })
      ).statusCode,
    ).toBe(403);
    expect(
      (
        await app.inject({
          method: "GET",
          url: `/api/workspaces/${workspaceId}/drafts/${draft.id}`,
          headers: { cookie },
        })
      ).statusCode,
    ).toBe(403);
    await database.db
      .update(workspaceMemberships)
      .set({ roles: ["admin"] })
      .where(eq(workspaceMemberships.userId, user!.id));
    await database.db
      .update(workspaces)
      .set({ capabilities: ["core"] })
      .where(eq(workspaces.id, workspaceId));
    expect((await create()).statusCode).toBe(403);
    expect(
      (
        await app.inject({
          method: "GET",
          url: `/api/workspaces/${workspaceId}/stories/drafts`,
          headers: { cookie },
        })
      ).statusCode,
    ).toBe(403);
    await database.db
      .delete(workspaceMemberships)
      .where(eq(workspaceMemberships.userId, user!.id));
    expect(
      (
        await app.inject({
          method: "GET",
          url: `/api/workspaces/${workspaceId}/drafts/${draft.id}`,
          headers: { cookie },
        })
      ).statusCode,
    ).toBe(404);
  });

  test("workspace draft listing enforces RBAC, capabilities, and type/status filters", async () => {
    const cookie = await signIn();
    const workspaceId = (
      await app.inject({
        method: "POST",
        url: "/api/workspaces",
        headers: { cookie, origin },
        payload: {
          name: "All Drafts",
          slug: "all-drafts",
          capabilities: ["core", "product", "design", "delivery"],
        },
      })
    ).json<{ id: string }>().id;
    await database.db.insert(repositoryConnections).values({
      workspaceId,
      kind: "context",
      url: "https://git.example/context.git",
      ref: "main",
      status: "current",
      currentRevision: pinnedRevision,
    });

    const story = (
      await app.inject({
        method: "POST",
        url: `/api/workspaces/${workspaceId}/stories/drafts`,
        headers: { cookie, origin },
        payload: {
          requestId: crypto.randomUUID(),
          artifact: {
            title: "Story draft",
            status: "proposed",
            owners: ["po@example.com"],
            relationships: [],
            markdown:
              "## Description\nStory\n\n## Acceptance criteria\n- Done\n",
          },
        },
      })
    ).json<{ id: string }>();
    const feature = (
      await app.inject({
        method: "POST",
        url: `/api/workspaces/${workspaceId}/drafts`,
        headers: { cookie, origin },
        payload: {
          path: "context/product/features/checkout.md",
          artifact: {
            id: "feature-checkout",
            type: "feature",
            title: "Checkout",
            status: "proposed",
            owners: ["po@example.com"],
            capabilities: ["product"],
            relationships: [],
            markdown: "Feature body.\n",
          },
        },
      })
    ).json<{ id: string }>();
    const designFlow = (
      await app.inject({
        method: "POST",
        url: `/api/workspaces/${workspaceId}/drafts`,
        headers: { cookie, origin },
        payload: {
          path: "context/design/flows/onboarding.md",
          artifact: {
            id: "flow-onboarding",
            type: "flow",
            title: "Onboarding flow",
            status: "proposed",
            owners: ["design@example.com"],
            capabilities: ["design"],
            relationships: [],
            markdown: "Flow body.\n",
          },
        },
      })
    ).json<{ id: string }>();
    const plan = (
      await app.inject({
        method: "POST",
        url: `/api/workspaces/${workspaceId}/drafts`,
        headers: { cookie, origin },
        payload: {
          path: "context/delivery/plans/rollout.md",
          artifact: {
            id: "plan-rollout",
            type: "plan",
            title: "Rollout plan",
            status: "proposed",
            owners: ["eng@example.com"],
            capabilities: ["delivery"],
            relationships: [],
            markdown: "Plan body.\n",
          },
        },
      })
    ).json<{ id: string }>();

    expect(
      (
        await app.inject({
          method: "POST",
          url: `/api/workspaces/${workspaceId}/drafts/${plan.id}/abandon`,
          headers: { cookie, origin },
        })
      ).statusCode,
    ).toBe(200);

    const all = await app.inject({
      method: "GET",
      url: `/api/workspaces/${workspaceId}/drafts`,
      headers: { cookie },
    });
    expect(all.statusCode, all.body).toBe(200);
    expect(
      all
        .json<{ drafts: Array<{ id: string }> }>()
        .drafts.map((d) => d.id)
        .sort(),
    ).toEqual([story.id, feature.id, designFlow.id, plan.id].sort());

    const onlyFeatures = await app.inject({
      method: "GET",
      url: `/api/workspaces/${workspaceId}/drafts?type=feature`,
      headers: { cookie },
    });
    expect(onlyFeatures.statusCode).toBe(200);
    expect(
      onlyFeatures
        .json<{ drafts: Array<{ id: string }> }>()
        .drafts.map((d) => d.id),
    ).toEqual([feature.id]);

    const onlyAbandoned = await app.inject({
      method: "GET",
      url: `/api/workspaces/${workspaceId}/drafts?status=abandoned`,
      headers: { cookie },
    });
    expect(onlyAbandoned.statusCode).toBe(200);
    expect(
      onlyAbandoned
        .json<{ drafts: Array<{ id: string }> }>()
        .drafts.map((d) => d.id),
    ).toEqual([plan.id]);

    const movedRevision = "b".repeat(40);
    await database.db
      .update(repositoryConnections)
      .set({ currentRevision: movedRevision })
      .where(eq(repositoryConnections.workspaceId, workspaceId));
    const staleList = await app.inject({
      method: "GET",
      url: `/api/workspaces/${workspaceId}/drafts?status=stale`,
      headers: { cookie },
    });
    expect(staleList.statusCode).toBe(200);
    expect(
      staleList
        .json<{ drafts: Array<{ id: string; status: string }> }>()
        .drafts.map((d) => d.id)
        .sort(),
    ).toEqual([story.id, feature.id, designFlow.id].sort());
    const activeDraftsList = await app.inject({
      method: "GET",
      url: `/api/workspaces/${workspaceId}/drafts?status=draft`,
      headers: { cookie },
    });
    expect(activeDraftsList.statusCode).toBe(200);
    expect(activeDraftsList.json<{ drafts: unknown[] }>().drafts).toEqual([]);

    const outsider = await signIn("outsider-drafts@example.com");
    expect(
      (
        await app.inject({
          method: "GET",
          url: `/api/workspaces/${workspaceId}/drafts`,
          headers: { cookie: outsider },
        })
      ).statusCode,
    ).toBe(404);

    const [user] = await database.db
      .select()
      .from(users)
      .where(eq(users.email, "admin@example.com"));
    await database.db
      .update(workspaceMemberships)
      .set({ roles: ["designer"] })
      .where(eq(workspaceMemberships.userId, user!.id));
    expect(
      (
        await app.inject({
          method: "GET",
          url: `/api/workspaces/${workspaceId}/drafts`,
          headers: { cookie },
        })
      )
        .json<{ drafts: Array<{ id: string }> }>()
        .drafts.map((d) => d.id),
    ).toEqual([designFlow.id]);

    await database.db
      .update(workspaceMemberships)
      .set({ roles: ["engineer"] })
      .where(eq(workspaceMemberships.userId, user!.id));
    expect(
      (
        await app.inject({
          method: "GET",
          url: `/api/workspaces/${workspaceId}/drafts`,
          headers: { cookie },
        })
      )
        .json<{ drafts: Array<{ id: string }> }>()
        .drafts.map((d) => d.id),
    ).toEqual([plan.id]);

    await database.db
      .update(workspaceMemberships)
      .set({ roles: ["product_owner"] })
      .where(eq(workspaceMemberships.userId, user!.id));
    expect(
      (
        await app.inject({
          method: "GET",
          url: `/api/workspaces/${workspaceId}/drafts`,
          headers: { cookie },
        })
      )
        .json<{ drafts: Array<{ id: string }> }>()
        .drafts.map((d) => d.id)
        .sort(),
    ).toEqual([story.id, feature.id].sort());

    await database.db
      .update(workspaceMemberships)
      .set({ roles: ["viewer"] })
      .where(eq(workspaceMemberships.userId, user!.id));
    expect(
      (
        await app.inject({
          method: "GET",
          url: `/api/workspaces/${workspaceId}/drafts`,
          headers: { cookie },
        })
      ).statusCode,
    ).toBe(403);

    await database.db
      .update(workspaceMemberships)
      .set({ roles: ["admin"] })
      .where(eq(workspaceMemberships.userId, user!.id));
    await database.db
      .update(workspaces)
      .set({ capabilities: ["core", "product"] })
      .where(eq(workspaces.id, workspaceId));
    expect(
      (
        await app.inject({
          method: "GET",
          url: `/api/workspaces/${workspaceId}/drafts`,
          headers: { cookie },
        })
      )
        .json<{ drafts: Array<{ id: string }> }>()
        .drafts.map((d) => d.id)
        .sort(),
    ).toEqual([story.id, feature.id].sort());

    await database.db
      .update(workspaces)
      .set({ capabilities: ["core"] })
      .where(eq(workspaces.id, workspaceId));
    expect(
      (
        await app.inject({
          method: "GET",
          url: `/api/workspaces/${workspaceId}/drafts`,
          headers: { cookie },
        })
      ).statusCode,
    ).toBe(403);
  });

  test("replaying a saved draft submission returns that attempt after another editor retries", async () => {
    const cookie = await signIn();
    const editor = await signIn("editor@example.com");
    await database.db
      .update(users)
      .set({ name: "First Editor" })
      .where(eq(users.email, "admin@example.com"));
    await database.db
      .update(users)
      .set({ name: "Second Editor" })
      .where(eq(users.email, "editor@example.com"));
    const workspace = await app.inject({
      method: "POST",
      url: "/api/workspaces",
      headers: { cookie, origin },
      payload: {
        name: "Receipts",
        slug: "receipts",
        capabilities: ["core", "product"],
      },
    });
    const workspaceId = workspace.json().id;
    const post = (
      path: string,
      payload: Record<string, unknown>,
      actor = cookie,
    ) =>
      app.inject({
        method: "POST",
        url: `/api/workspaces/${workspaceId}/${path}`,
        headers: { cookie: actor, origin },
        payload,
      });
    expect(
      (
        await post("members", {
          email: "editor@example.com",
          roles: ["product_owner"],
        })
      ).statusCode,
    ).toBe(201);
    await database.db.insert(repositoryConnections).values({
      workspaceId,
      kind: "context",
      url: "https://git.example/context.git",
      ref: "main",
      status: "current",
      currentRevision: pinnedRevision,
    });
    const path = "context/product/features/refunds.md";
    const artifact = {
      id: "feature-refunds",
      type: "feature",
      title: "Refunds",
      status: "proposed",
      owners: [crypto.randomUUID()],
      capabilities: ["product"],
      relationships: [],
      markdown: "Refund policy.",
    };
    const saved = await post("drafts", { path, artifact });
    expect(saved.statusCode, saved.body).toBe(201);
    const draftId = saved.json().id;
    const prepare = async (updatedAt: string, title: string, actor: string) => {
      const input = {
        requestId: crypto.randomUUID(),
        path,
        existing: false,
        baseRevision: pinnedRevision,
        artifact: { ...artifact, title },
        savedDraft: { id: draftId, updatedAt },
      };
      const preview = await post("changes/preview", input, actor);
      expect(preview.statusCode, preview.body).toBe(200);
      return {
        ...input,
        publicationMode: "direct",
        contentHash: preview.json().contentHash,
      };
    };
    const first = await prepare(
      saved.json().updatedAt,
      "First proposal",
      cookie,
    );
    const accepted = await post("changes/submit", first);
    expect(accepted.statusCode, accepted.body).toBe(202);
    const [failed] = await database.db
      .update(contextDrafts)
      .set({
        status: "draft",
        publicationError: "repository_unavailable",
        updatedAt: new Date(),
      })
      .where(eq(contextDrafts.id, draftId))
      .returning();
    const second = await prepare(
      failed!.updatedAt.toISOString(),
      "Second proposal",
      editor,
    );
    const [retry, repeated] = await Promise.all([
      post("changes/submit", second, editor),
      post("changes/submit", second, editor),
    ]);
    expect(retry.statusCode, retry.body).toBe(202);
    expect(repeated.statusCode, repeated.body).toBe(202);
    expect(repeated.json()).toEqual(retry.json());
    expect(retry.json()).toMatchObject({
      savedBy: "Second Editor",
      publicationOperationId: second.requestId,
    });
    const replay = await post("changes/submit", first);
    expect(replay.statusCode, replay.body).toBe(202);
    const lookup = await app.inject({
      method: "GET",
      url: `/api/workspaces/${workspaceId}/changes/submissions/${first.requestId}`,
      headers: { cookie },
    });
    expect(lookup.json()).toEqual({
      number: accepted.json().number,
    });
    expect(replay.json()).toMatchObject({
      id: draftId,
      savedBy: "First Editor",
      artifact: first.artifact,
      publicationOperationId: first.requestId,
      status: "draft",
      publicationError: "repository_unavailable",
    });
    expect(
      (await post("changes/submit", first, editor)).json().error.code,
    ).toBe("request_id_conflict");
    expect(
      (
        await post("changes/submit", { ...first, artifact: second.artifact })
      ).json().error.code,
    ).toBe("request_id_conflict");
    expect(
      await database.db
        .select()
        .from(jobOutbox)
        .where(eq(jobOutbox.queue, "context-draft-publish")),
    ).toHaveLength(2);
    expect(
      await database.db
        .select()
        .from(auditEvents)
        .where(eq(auditEvents.action, "context_draft.publication_requested")),
    ).toHaveLength(2);
  });

  test("drafts a cited story and documents privately and records assistance only on explicit save", async () => {
    const headers = { cookie: await signIn(), origin };
    const created = await app.inject({
      method: "POST",
      url: "/api/workspaces",
      headers,
      payload: {
        name: "Writing",
        slug: "writing",
        capabilities: ["core", "product", "design", "delivery"],
      },
    });
    const workspaceId = created.json().id;
    const base = `/api/workspaces/${workspaceId}`;
    const [connection] = await database.db
      .insert(repositoryConnections)
      .values({
        workspaceId,
        kind: "context",
        url: "https://git.example/context.git",
        ref: "main",
        status: "current",
        currentRevision: pinnedRevision,
      })
      .returning();
    await database.db.insert(repositoryRevisions).values({
      connectionId: connection!.id,
      operationId: crypto.randomUUID(),
      revision: pinnedRevision,
      url: connection!.url!,
      ref: "main",
      sourceTimestamp: new Date(),
    });
    const [run] = await database.db
      .insert(contextIndexRuns)
      .values({
        workspaceId,
        connectionId: connection!.id,
        revision: pinnedRevision,
        jobId: "writing",
        status: "completed",
        current: true,
        artifactCount: 2,
      })
      .returning();
    const path = "context/product/features/refunds.md";
    const extra = "context/product/features/ledger.md";
    await database.db.insert(indexedContextArtifacts).values(
      [
        {
          path,
          title: "Refunds",
          markdown: "Show the refunded amount.\nTODO: Specify the currency.",
        },
        { path: extra, title: "Ledger", markdown: "Amounts include tax." },
      ].map((item) => ({
        ...item,
        runId: run!.id,
        stableId: `feature-${item.title.toLowerCase()}`,
        type: "feature" as const,
        searchDocument: item.markdown,
        authoritative: true,
        status: "approved" as const,
        capabilities: ["product" as const],
      })),
    );
    repositoryFiles = [
      {
        path: extra,
        content:
          "---\nid: feature-ledger\ntype: feature\ntitle: Ledger\nstatus: approved\nowners: [product@example.com]\ncapabilities: [product]\n---\nAmounts include tax.\n",
      },
      {
        path,
        content:
          "---\nid: feature-refunds\ntype: feature\ntitle: Refunds\nstatus: approved\nowners: [product@example.com]\ncapabilities: [product]\n---\nShow the refunded amount.\nTODO: Specify the currency.\n",
      },
    ];
    const requestId = crypto.randomUUID();
    const generate = (references: string[] = []) =>
      app.inject({
        method: "POST",
        url: `${base}/changes/draft-story`,
        headers,
        payload: {
          requestId,
          baseRevision: pinnedRevision,
          title: "",
          description: "Show a receipt for refunds",
          references,
          acceptanceCriteria: "",
        },
      });
    expect((await generate()).statusCode).toBe(403);
    const suggestion = {
      title: "Refund receipt",
      description: "Show the customer a receipt.",
      acceptanceCriteria: "The receipt shows the refunded amount.",
      questions: ["Which currency should appear?"],
      citations: [path],
    };
    let response: object = suggestion;
    let beforeResponse: (() => Promise<void>) | undefined;
    const provider = createServer(async (req, res) => {
      let body = "";
      for await (const chunk of req) body += chunk;
      const requestText = JSON.parse(body).messages.at(-1).content;
      const answer = [
        suggestion.questions[0]!,
        "Use euros.",
        suggestion.description,
      ].every((value) => JSON.stringify(requestText).includes(value));
      await beforeResponse?.();
      const choice = {
        index: 0,
        delta: {
          role: "assistant",
          content: JSON.stringify(
            answer
              ? {
                  edits: [
                    {
                      field: "acceptanceCriteria",
                      before: "amount",
                      after: "amount in euros",
                    },
                  ],
                  questions: [],
                  citations: [path],
                }
              : response,
          ),
        },
        finish_reason: "stop",
      };
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.end(
        `data: ${JSON.stringify({ id: "story", object: "chat.completion.chunk", created: 1, model: "test-model", choices: [choice], usage: { prompt_tokens: 12, completion_tokens: 10, total_tokens: 22 } })}\n\ndata: [DONE]\n\n`,
      );
    });
    await new Promise<void>((resolve) =>
      provider.listen(0, "127.0.0.1", resolve),
    );
    try {
      const bot = await app.inject({
        method: "POST",
        url: `${base}/agents`,
        headers,
        payload: {
          scope: "workspace_bot",
          name: "Story writer",
          provider: "openai",
          model: "test-model",
          allowedCapabilities: ["core"],
          baseUrl: `http://127.0.0.1:${(provider.address() as { port: number }).port}/v1`,
          credential: "fixture",
        },
      });
      expect(bot.statusCode, bot.body).toBe(201);
      expect((await generate()).statusCode).toBe(403);
      const enabled = await app.inject({
        method: "PATCH",
        url: `${base}/agents/${bot.json().id}`,
        headers,
        payload: { allowedCapabilities: ["core", "product"] },
      });
      expect(enabled.statusCode, enabled.body).toBe(200);
      const suggest = () =>
        app.inject({
          method: "POST",
          url: `${base}/changes/suggest`,
          headers,
          payload: {
            type: "story",
            requestId,
            baseRevision: pinnedRevision,
            fields: { description: "See refunds. See receipts." },
          },
        });
      const edit = {
        field: "description",
        before: "See refunds",
        after: "View refunds",
      };
      response = { edits: [edit], citations: [path] };
      const edits = await suggest();
      expect(edits.statusCode, edits.body).toBe(200);
      expect(edits.json()).toMatchObject(response);
      for (const before of ["See", "missing", "refunds. See"]) {
        response = { edits: [edit, { ...edit, before }], citations: [] };
        expect((await suggest()).statusCode).toBe(502);
      }
      response = suggestion;
      const choices = await app.inject({
        method: "POST",
        url: `${base}/changes/authoring-context`,
        headers,
        payload: { type: "story", baseRevision: pinnedRevision },
      });
      expect(choices.statusCode, choices.body).toBe(200);
      expect(choices.json().references).toContainEqual({
        path: extra,
        title: "Ledger",
      });
      expect(
        (await generate(["context/design/screens/private.md"])).statusCode,
      ).toBe(403);
      const selected = await generate([extra]);
      expect(selected.json().assistance).toMatchObject({
        revision: pinnedRevision,
        sources: [extra, path],
      });
      const result = await generate();
      expect(result.statusCode, result.body).toBe(200);
      expect(result.json()).toMatchObject(suggestion);
      const gaps = [
        { path, title: "Refunds", quote: "TODO: Specify the currency." },
      ];
      expect(result.json().related.gaps).toEqual(gaps);
      const refine = (instruction: string) =>
        app.inject({
          method: "POST",
          url: `${base}/changes/suggest`,
          headers,
          payload: {
            type: "story",
            requestId,
            baseRevision: pinnedRevision,
            fields: { acceptanceCriteria: suggestion.acceptanceCriteria },
            refinement: {
              instruction,
              questions: result.json().questions,
              current: {
                title: suggestion.title,
                description: suggestion.description,
              },
            },
          },
        });
      const refined = await refine("Use euros.");
      expect(refined.statusCode, refined.body).toBe(200);
      expect(refined.json()).toMatchObject({
        questions: [],
        edits: [
          {
            field: "acceptanceCriteria",
            before: "amount",
            after: "amount in euros",
          },
        ],
        assistance: { revision: pinnedRevision },
      });
      response = {
        edits: [{ field: "description", before: "customer", after: "buyer" }],
        questions: [],
        citations: [],
      };
      expect((await refine("Clarify the amount.")).statusCode).toBe(502);
      response = suggestion;
      const get = async (suffix: string) =>
        (await app.inject({ url: `${base}/${suffix}`, headers })).json();
      expect(await get("drafts")).toMatchObject({ drafts: [] });
      expect(await get("workbench/threads")).toEqual([]);
      response = {
        ...suggestion,
        breakdown: [
          {
            type: "feature",
            title: "Receipt history",
            description: "List receipts.",
          },
          {
            type: "story",
            title: "Download receipt",
            description: "Download a receipt.",
            criteria: "The receipt opens.",
            feature: 0,
          },
          {
            type: "story",
            title: "Print a copy",
            description: "Open the print dialog.",
            feature: 0,
          },
        ],
      };
      const split = await generate();
      expect(split.statusCode, split.body).toBe(200);
      expect(split.json().breakdown).toMatchObject([
        { type: "feature", title: "Receipt history" },
        { type: "story", feature: 0 },
        { type: "story", feature: 0 },
      ]);
      expect(await get("drafts")).toMatchObject({ drafts: [] });
      response = suggestion;
      const { assistance } = result.json();
      expect(
        await get(`ai-usage?scope=workspace_bot&runId=${assistance.runId}`),
      ).toMatchObject({ totals: { calls: 1 }, runs: [{ kind: "authoring" }] });
      const save = (proof: typeof assistance) =>
        app.inject({
          method: "POST",
          url: `${base}/drafts`,
          headers,
          payload: {
            requestId,
            path: `context/product/stories/story-${requestId}.md`,
            baseRevision: pinnedRevision,
            assistance: proof,
            confirmedRelated: result.json().related.version,
            artifact: {
              id: `story-${requestId}`,
              type: "story",
              title: suggestion.title,
              status: "proposed",
              owners: ["product@example.com"],
              capabilities: ["product"],
              relationships: [],
              markdown: `## Description\n\n${suggestion.description}\n\n## Acceptance criteria\n\n${suggestion.acceptanceCriteria}`,
            },
          },
        });
      expect((await save({ ...assistance, sources: [] })).statusCode).toBe(400);
      const saved = await save(assistance);
      expect(saved.statusCode, saved.body).toBe(201);
      expect(await get(`drafts/${requestId}`)).toMatchObject({
        assistance: {
          requester: "Administrator",
          sources: [path],
          revision: pinnedRevision,
        },
      });
      await database.db
        .update(auditEvents)
        .set({
          metadata: {
            assistance: {
              requester: "admin@example.com",
              runId: assistance.runId,
              sources: [path],
              revision: pinnedRevision,
            },
          },
        })
        .where(
          and(
            eq(auditEvents.targetId, requestId),
            eq(auditEvents.action, "context_draft.created"),
          ),
        );
      expect(await get(`drafts/${requestId}`)).toMatchObject({
        assistance: { requester: "Administrator" },
      });
      suggestion.citations = ["context/design/private.md"];
      expect((await generate()).statusCode).toBe(502);
      const documentId = crypto.randomUUID();
      const document = (type: string) =>
        app.inject({
          method: "POST",
          url: `${base}/changes/draft-document`,
          headers,
          payload: {
            requestId: documentId,
            baseRevision: pinnedRevision,
            type,
            title: "",
            markdown: "Show refunds in order history.",
          },
        });
      expect((await document("screen")).statusCode).toBe(403);
      response = {
        title: "Refunds",
        sections: [
          { heading: "Context", quotes: ["Show the refunded amount."] },
          { heading: "Decision", quotes: ["Show refunds in order history."] },
          { heading: "Consequences", quotes: ["Customers prefer it."] },
        ],
        questions: [],
      };
      const decision = await document("decision");
      expect(decision.statusCode, decision.body).toBe(200);
      expect(decision.json().markdown).toBe(
        "## Context\n\nShow the refunded amount.\n\n## Decision\n\nShow refunds in order history.\n\n## Consequences\n",
      );
      expect(decision.json().citations).toEqual([path]);
      expect(decision.json().related.gaps).toEqual(gaps);
      const viewer = await signIn("viewer@example.com");
      const [member] = await database.db
        .select()
        .from(users)
        .where(eq(users.email, "viewer@example.com"));
      await database.db
        .insert(workspaceMemberships)
        .values({ workspaceId, userId: member!.id, roles: ["viewer"] });
      const shared = () =>
        app.inject({ url: `${base}/gaps`, headers: { cookie: viewer } });
      const evidence = { path, revision: pinnedRevision };
      const share = (payload: object, cookie = headers.cookie) =>
        app.inject({
          method: "POST",
          url: `${base}/gaps`,
          headers: { cookie, origin },
          payload,
        });
      expect(await get("gap-scans")).toEqual([]);
      expect((await shared()).json().items).toEqual([]);
      expect((await share(evidence, viewer)).statusCode).toBe(403);
      expect(
        (await share({ ...evidence, reason: "Show refunds in order history." }))
          .statusCode,
      ).toBe(400);
      expect(
        (await share({ ...evidence, revision: "f".repeat(40) })).statusCode,
      ).toBe(409);
      expect((await share({ ...evidence, path: extra })).statusCode).toBe(400);
      const reported = await share(evidence);
      expect(reported.statusCode, reported.body).toBe(201);
      expect((await share(evidence)).statusCode).toBe(409);
      const seen = await shared();
      expect(seen.json()).toMatchObject({
        openCount: 1,
        items: [
          {
            kind: "incomplete",
            evidence: { path, quote: "TODO: Specify the currency." },
          },
        ],
      });
      expect(seen.body).not.toContain("Show refunds in order history.");
      expect(seen.body).not.toContain("Show a receipt for refunds");
      expect(await get("gap-scans")).toEqual([]);
      expect(decision.json().questions).toHaveLength(1);
      const refineDecision = () =>
        app.inject({
          method: "POST",
          url: `${base}/changes/suggest`,
          headers,
          payload: {
            type: "decision",
            requestId: documentId,
            baseRevision: pinnedRevision,
            fields: { markdown: "## Consequences" },
            refinement: {
              instruction:
                "Customers can check the amount without contacting support.",
              questions: decision.json().questions,
              current: { title: "Refunds", markdown: decision.json().markdown },
            },
          },
        });
      response = {
        edits: [
          {
            field: "markdown",
            before: "## Consequences",
            after:
              "## Consequences\n\nCustomers can check the amount without contacting support.",
          },
        ],
        questions: [],
        citations: [],
      };
      const updatedDecision = await refineDecision();
      expect(updatedDecision.statusCode, updatedDecision.body).toBe(200);
      expect(updatedDecision.json()).toMatchObject(response);
      response = {
        edits: [
          {
            field: "markdown",
            before: "order history",
            after: "the dashboard",
          },
        ],
        questions: [],
        citations: [],
      };
      expect((await refineDecision()).statusCode).toBe(502);
      const expanded = await app.inject({
        method: "PATCH",
        url: `${base}/agents/${bot.json().id}`,
        headers,
        payload: {
          allowedCapabilities: ["core", "product", "design", "delivery"],
        },
      });
      expect(expanded.statusCode, expanded.body).toBe(200);
      for (const type of ["research", "acceptance-evidence"]) {
        response = {
          title: "Tests passed",
          sections: [
            { heading: "Overview", quotes: ["Show refunds in order history."] },
            {
              heading: "Details",
              quotes: ["All tests passed.", "Five participants preferred it."],
            },
          ],
          questions: [],
        };
        const result = await document(type);
        expect(result.statusCode, result.body).toBe(200);
        expect(result.json()).toMatchObject({
          title: "Show refunds in order history.",
          markdown:
            "## Overview\n\nShow refunds in order history.\n\n## Details\n",
          citations: [],
          questions: [
            expect.stringMatching(type === "research" ? /observ/i : /verif/i),
          ],
        });
      }
      expect(await get("drafts")).toMatchObject({
        drafts: [{ id: requestId }],
      });
      const saveDocument = await app.inject({
        method: "POST",
        url: `${base}/drafts`,
        headers,
        payload: {
          requestId: documentId,
          baseRevision: pinnedRevision,
          path: "context/product/decisions/refunds.md",
          assistance: decision.json().assistance,
          confirmedRelated: decision.json().related.version,
          artifact: {
            id: "decision-refunds",
            type: "decision",
            title: decision.json().title,
            status: "proposed",
            owners: ["product@example.com"],
            capabilities: ["product"],
            relationships: [],
            markdown: decision.json().markdown,
          },
        },
      });
      expect(saveDocument.statusCode, saveDocument.body).toBe(201);
      expect(await get(`drafts/${documentId}`)).toMatchObject({
        assistance: { requester: "Administrator", sources: [path] },
        artifact: { type: "decision", markdown: decision.json().markdown },
      });
      const check = () =>
        app.inject({
          method: "POST",
          url: `${base}/changes/authoring-context`,
          headers,
          payload: {
            type: "story",
            baseRevision: pinnedRevision,
            outcome: {
              title: "Refund receipt",
              markdown: "Show the refunded amount.",
            },
          },
        });
      const matches = await check();
      expect(matches.statusCode, matches.body).toBe(200);
      expect(matches.json().related.matches).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ kind: "published", path }),
          expect.objectContaining({ kind: "draft", title: "Refund receipt" }),
        ]),
      );
      const separateId = crypto.randomUUID();
      const separate = (confirmedRelated?: string) =>
        app.inject({
          method: "POST",
          url: `${base}/drafts`,
          headers,
          payload: {
            requestId: separateId,
            path: `context/product/stories/story-${separateId}.md`,
            baseRevision: pinnedRevision,
            assistance: separateProof,
            confirmedRelated,
            artifact: {
              id: `story-${separateId}`,
              type: "story",
              title: "Refund receipt",
              status: "proposed",
              owners: ["product@example.com"],
              capabilities: ["product"],
              relationships: [],
              markdown: "Show the refunded amount.",
            },
          },
        });
      response = { ...suggestion, citations: [path] };
      const another = await app.inject({
        method: "POST",
        url: `${base}/changes/draft-story`,
        headers,
        payload: {
          requestId: separateId,
          baseRevision: pinnedRevision,
          title: "Refund receipt",
          description: "Show the refunded amount.",
          acceptanceCriteria: "",
        },
      });
      const separateProof = another.json().assistance;
      expect(another.json().related.matches).toContainEqual(
        expect.objectContaining({ kind: "draft", title: "Refund receipt" }),
      );
      expect((await separate()).statusCode).toBe(409);
      const [reviewing] = await database.db
        .update(contextDrafts)
        .set({ status: "reviewing" })
        .where(eq(contextDrafts.id, requestId))
        .returning();
      const [forge] = await database.db
        .insert(gitForgeConnections)
        .values({
          workspaceId,
          baseUrl: "https://forge.example.test",
          apiTokenEncrypted: "fixture",
          webhookSecretEncrypted: "fixture",
          accountId: 42,
          accountUsername: "writer",
        })
        .returning();
      await database.db.insert(contextReviews).values({
        workspaceId,
        draftId: requestId,
        connectionId: reviewing!.connectionId,
        gitForgeConnectionId: forge!.id,
        operationId: crypto.randomUUID(),
        targetBranch: "main",
        targetRevision: pinnedRevision,
        headBranch: `concord/${requestId}`,
        headRevision: "b".repeat(40),
        state: "open",
      });
      expect((await separate(matches.json().related.version)).statusCode).toBe(
        409,
      );
      const refreshed = (await check()).json().related;
      expect(refreshed.matches).toContainEqual(
        expect.objectContaining({
          kind: "review",
          number: saved.json().number,
        }),
      );
      const confirmed = await separate(refreshed.version);
      expect(confirmed.statusCode, confirmed.body).toBe(201);
      expect((await separate(refreshed.version)).json().id).toBe(separateId);
      await database.db
        .update(contextReviews)
        .set({ state: "closed" })
        .where(eq(contextReviews.draftId, requestId));
      expect((await check()).json().related.matches).not.toContainEqual(
        expect.objectContaining({ kind: "review" }),
      );
      const [parent, child] = split.json().breakdown;
      const createLinked = (item: typeof parent, targets: string[]) =>
        app.inject({
          method: "POST",
          url: `${base}/drafts`,
          headers,
          payload: {
            requestId: item.requestId,
            path: `context/product/${item.type === "feature" ? "features" : "stories"}/${item.type}-${item.requestId}.md`,
            baseRevision: pinnedRevision,
            assistance: {
              ...split.json().assistance,
              signature: item.signature,
            },
            artifact: {
              id: `${item.type}-${item.requestId}`,
              type: item.type,
              title: item.title,
              status: "proposed",
              owners: [],
              capabilities: ["product"],
              relationships: targets.map((target) => ({
                type: "part-of",
                target,
              })),
              markdown: item.description,
            },
          },
        });
      const target = `feature-${parent.requestId}`;
      await database.db
        .update(workspaces)
        .set({ capabilities: ["core"] })
        .where(eq(workspaces.id, workspaceId));
      expect((await createLinked(parent, [])).statusCode).toBe(403);
      expect((await shared()).json()).toEqual({ items: [], openCount: 0 });
      expect((await share(evidence)).statusCode).toBe(403);
      const restricted = await app.inject({
        url: `${base}/artifact?path=${path}`,
        headers: { cookie: viewer },
      });
      expect(restricted.statusCode).toBe(404);
      expect(restricted.body).not.toContain("Specify the currency");
      await database.db
        .update(workspaces)
        .set({ capabilities: ["core", "product", "design", "delivery"] })
        .where(eq(workspaces.id, workspaceId));
      expect((await createLinked(child, [target])).statusCode).toBe(409);
      expect((await createLinked(parent, [])).statusCode).toBe(201);
      expect((await createLinked(child, [target, target])).statusCode).toBe(
        409,
      );
      const linked = await createLinked(child, [target]);
      expect(linked.statusCode, linked.body).toBe(201);
      expect((await createLinked(child, [target])).json().id).toBe(
        child.requestId,
      );
      expect(await get(`drafts/${child.requestId}`)).toMatchObject({
        artifact: { relationships: [{ type: "part-of", target }] },
        assistance: { requester: "Administrator", sources: [path] },
      });
      await database.db
        .update(contextDrafts)
        .set({ updatedAt: new Date() })
        .where(eq(contextDrafts.id, parent.requestId));
      const print = split.json().breakdown[2];
      expect((await createLinked(print, [target])).statusCode).toBe(409);
      expect((await createLinked(print, [])).statusCode).toBe(201);
      expect(await get(`drafts/${print.requestId}`)).toMatchObject({
        artifact: { relationships: [] },
      });
      beforeResponse = async () => {
        await app.inject({
          method: "PATCH",
          url: `${base}/agents/${bot.json().id}`,
          headers,
          payload: { allowedCapabilities: ["core"] },
        });
      };
      const revoked = await generate([extra]);
      expect(revoked.statusCode, revoked.body).toBe(403);
      expect(revoked.body).not.toContain(extra);
      expect((await check()).statusCode).toBe(403);
    } finally {
      provider.close();
    }
  }, 30000);

  test("contributors edit lossless drafts, preview full-snapshot validation, and queue valid publication", async () => {
    const cookie = await signIn();
    const created = await app.inject({
      method: "POST",
      url: "/api/workspaces",
      headers: { cookie, origin },
      payload: {
        name: "Drafts",
        slug: "drafts",
        capabilities: ["core", "product"],
      },
    });
    const workspaceId = created.json<{ id: string }>().id;
    await database.db.insert(repositoryConnections).values({
      workspaceId,
      kind: "context",
      url: "https://git.example/context.git",
      ref: "main",
      status: "current",
      currentRevision: pinnedRevision,
    });
    repositoryFiles = [
      {
        path: "context/product/requirements/checkout.md",
        content:
          "---\nid: requirement-checkout\ntype: requirement\ntitle: Checkout\nstatus: approved\nowners: [product@example.com]\ncapabilities: [product]\n---\nCheckout requirement.\n",
      },
      {
        path: "context/product/features/payments.md",
        content:
          "---\n# retained comment\nid: feature-payments\ntype: feature\ntitle: Payments\nstatus: proposed\nowners: [product@example.com]\ncapabilities: [product]\ncustom: retained\n---\nOriginal body.\n",
      },
      {
        path: "context/product/features/legacy.md",
        content: "This unrelated legacy artifact is not canonical yet.\n",
      },
    ];

    const unsaved = {
      requestId: crypto.randomUUID(),
      path: "context/product/features/payments.md",
      baseRevision: pinnedRevision,
      existing: true,
      artifact: {
        id: "feature-payments",
        type: "feature",
        title: "Payment methods",
        status: "proposed",
        owners: ["product@example.com"],
        capabilities: ["product"],
        relationships: [],
        markdown: "Unsaved change.\n",
      },
    };
    const checked = await app.inject({
      method: "POST",
      url: `/api/workspaces/${workspaceId}/changes/preview`,
      headers: { cookie, origin },
      payload: unsaved,
    });
    expect(checked.statusCode, checked.body).toBe(200);
    expect(checked.json().markdown).toContain("custom: retained");
    const snapshot = () =>
      app.inject({
        method: "POST",
        url: `/api/workspaces/${workspaceId}/changes/ai-review-input`,
        headers: { cookie, origin },
        payload: unsaved,
      });
    const input = await snapshot();
    expect(input.statusCode, input.body).toBe(201);
    expect((await snapshot()).json().id).toBe(input.json().id);
    const colleague = await signIn("draft-editor@example.com");
    const membership = await app.inject({
      method: "POST",
      url: `/api/workspaces/${workspaceId}/members`,
      headers: { cookie, origin },
      payload: { email: "draft-editor@example.com", roles: ["product_owner"] },
    });
    expect(membership.statusCode, membership.body).toBe(201);
    const reportUrl = `/api/workspaces/${workspaceId}/drafts/${input.json().id}/ai-review`;
    expect(
      (await app.inject({ method: "GET", url: reportUrl, headers: { cookie } }))
        .statusCode,
    ).toBe(200);
    expect(
      (
        await app.inject({
          method: "GET",
          url: reportUrl,
          headers: { cookie: colleague },
        })
      ).statusCode,
    ).toBe(404);
    const unfinished = await app.inject({
      method: "GET",
      url: `/api/workspaces/${workspaceId}/drafts`,
      headers: { cookie },
    });
    expect(unfinished.json().drafts).toEqual([]);
    const submission = {
      ...unsaved,
      publicationMode: "direct",
      contentHash: checked.json().contentHash,
    };
    const submit = (body: typeof submission) =>
      app.inject({
        method: "POST",
        url: `/api/workspaces/${workspaceId}/changes/submit`,
        headers: { cookie, origin },
        payload: body,
      });
    const accepted = await submit(submission);
    expect(accepted.statusCode, accepted.body).toBe(202);
    expect(accepted.json()).toMatchObject({
      id: unsaved.requestId,
      status: "publishing",
      submitted: true,
    });
    expect((await submit(submission)).json().number).toBe(
      accepted.json().number,
    );
    expect(
      (
        await submit({
          ...submission,
          artifact: { ...unsaved.artifact, title: "Unconfirmed replacement" },
        })
      ).statusCode,
    ).toBe(409);
    const newDraft = await app.inject({
      method: "POST",
      url: `/api/workspaces/${workspaceId}/drafts`,
      headers: { cookie, origin },
      payload: {
        path: "context/product/features/refunds.md",
        artifact: {
          id: "feature-refunds",
          type: "feature",
          title: "Refunds",
          status: "proposed",
          owners: ["product@example.com"],
          capabilities: ["product"],
          relationships: [],
          markdown: "Refund policy.\n",
        },
      },
    });
    expect(newDraft.statusCode, newDraft.body).toBe(201);
    expect(newDraft.json()).toMatchObject({
      baseRevision: pinnedRevision,
      status: "draft",
      artifact: { id: "feature-refunds" },
      markdown: expect.stringContaining("Refund policy."),
      review: null,
    });

    const started = await app.inject({
      method: "POST",
      url: `/api/workspaces/${workspaceId}/drafts`,
      headers: { cookie, origin },
      payload: { path: "context/product/features/payments.md" },
    });
    expect(started.statusCode, started.body).toBe(201);
    const draftId = started.json<{ id: string }>().id;
    const edited = await app.inject({
      method: "PATCH",
      url: `/api/workspaces/${workspaceId}/drafts/${draftId}`,
      headers: { cookie, origin },
      payload: {
        expectedUpdatedAt: started.json().updatedAt,
        id: "feature-payments",
        type: "feature",
        title: "Payment methods",
        status: "active",
        owners: ["product@example.com"],
        capabilities: ["product"],
        relationships: [{ type: "implements", target: "missing-requirement" }],
        markdown: "Edited body.\n",
      },
    });
    expect(edited.statusCode, edited.body).toBe(200);
    expect(edited.json()).toMatchObject({ review: null });
    const competingSave = await app.inject({
      method: "PATCH",
      url: `/api/workspaces/${workspaceId}/drafts/${draftId}`,
      headers: { cookie, origin },
      payload: {
        ...unsaved.artifact,
        expectedUpdatedAt: started.json().updatedAt,
      },
    });
    expect(competingSave.statusCode).toBe(409);
    expect(competingSave.json().error.code).toBe("draft_changed");
    expect(edited.json<{ markdown: string }>().markdown).toContain(
      "# retained comment",
    );
    expect(edited.json<{ markdown: string }>().markdown).toContain(
      "custom: retained",
    );

    const invalidPreview = await app.inject({
      method: "POST",
      url: `/api/workspaces/${workspaceId}/drafts/${draftId}/preview`,
      headers: { cookie, origin },
    });
    expect(invalidPreview.statusCode, invalidPreview.body).toBe(200);
    expect(invalidPreview.json()).toMatchObject({
      markdown: expect.stringContaining("Edited body."),
      diff: expect.stringContaining("exact preview"),
      errors: [expect.objectContaining({ code: "unresolved_relationship" })],
    });
    expect(
      (
        await app.inject({
          method: "POST",
          url: `/api/workspaces/${workspaceId}/drafts/${draftId}/publish`,
          headers: { cookie, origin },
          payload: {
            contentHash: invalidPreview.json<{ contentHash: string }>()
              .contentHash,
          },
        })
      ).statusCode,
    ).toBe(422);

    await app.inject({
      method: "PATCH",
      url: `/api/workspaces/${workspaceId}/drafts/${draftId}`,
      headers: { cookie, origin },
      payload: {
        id: "feature-payments",
        type: "feature",
        title: "Payment methods",
        status: "active",
        owners: ["product@example.com"],
        capabilities: ["product"],
        relationships: [{ type: "implements", target: "requirement-checkout" }],
        expectedUpdatedAt: edited.json().updatedAt,
        markdown: "Edited body.\n",
      },
    });
    expect(
      (
        await app.inject({
          method: "POST",
          url: `/api/workspaces/${workspaceId}/drafts/${draftId}/publish`,
          headers: { cookie, origin },
          payload: {
            contentHash: invalidPreview.json<{ contentHash: string }>()
              .contentHash,
          },
        })
      ).statusCode,
    ).toBe(409);
    const validPreview = await app.inject({
      method: "POST",
      url: `/api/workspaces/${workspaceId}/drafts/${draftId}/preview`,
      headers: { cookie, origin },
    });
    const publication = await app.inject({
      method: "POST",
      url: `/api/workspaces/${workspaceId}/drafts/${draftId}/publish`,
      headers: { cookie, origin },
      payload: {
        contentHash: validPreview.json<{ contentHash: string }>().contentHash,
      },
    });
    expect(publication.statusCode, publication.body).toBe(202);
    expect(publication.json()).toMatchObject({
      id: draftId,
      baseRevision: pinnedRevision,
      status: "publishing",
      publicationOperationId: expect.any(String),
      review: null,
    });
    const repeatedPublication = await app.inject({
      method: "POST",
      url: `/api/workspaces/${workspaceId}/drafts/${draftId}/publish`,
      headers: { cookie, origin },
      payload: {
        contentHash: validPreview.json<{ contentHash: string }>().contentHash,
      },
    });
    expect(repeatedPublication.statusCode).toBe(202);
    expect(repeatedPublication.json()).toMatchObject({
      publicationOperationId: publication.json<{
        publicationOperationId: string;
      }>().publicationOperationId,
    });
    const [outbox] = await database.db
      .select()
      .from(jobOutbox)
      .where(
        and(
          eq(jobOutbox.queue, "context-draft-publish"),
          eq(jobOutbox.id, publication.json().publicationOperationId),
        ),
      );
    expect(outbox).toBeDefined();
    expect(outbox!.payload).toMatchObject({
      workspaceId,
      draftId,
      operationId: outbox!.id,
      action: "product.use",
    });
    const url = `/api/workspaces/${workspaceId.toUpperCase()}`;
    const headers = { cookie, origin };
    expect(
      (await app.inject({ method: "DELETE", url, headers })).statusCode,
    ).toBe(200);
    const recovered = await app.inject({
      method: "POST",
      url: `${url}/recover`,
      headers,
    });
    expect(recovered.statusCode).toBe(200);
    expect(
      await database.db
        .select()
        .from(jobOutbox)
        .where(eq(jobOutbox.id, outbox!.id)),
    ).toEqual([]);
    expect(
      await database.db
        .select()
        .from(contextDrafts)
        .where(eq(contextDrafts.id, draftId)),
    ).toMatchObject([
      {
        status: "draft",
        publicationOperationId: null,
        publishRequestedAt: null,
      },
    ]);
  });

  test("saving an update keeps the existing review and requires reconfirmation against that head", async () => {
    const cookie = await signIn();
    const headers = { cookie, origin };
    const workspaceId = (
      await app.inject({
        method: "POST",
        url: "/api/workspaces",
        headers,
        payload: {
          name: "Edit review",
          slug: "edit-review",
          capabilities: ["core", "product"],
        },
      })
    ).json().id;
    const [forge] = await database.db
      .insert(gitForgeConnections)
      .values({
        workspaceId,
        baseUrl: "https://forge.example.test",
        apiTokenEncrypted: "token",
        webhookSecretEncrypted: "secret",
        accountId: 42,
        accountUsername: "author",
        status: "current",
      })
      .returning();
    const [connection] = await database.db
      .insert(repositoryConnections)
      .values({
        workspaceId,
        kind: "context",
        url: "https://git.example/context.git",
        ref: "main",
        status: "current",
        currentRevision: pinnedRevision,
      })
      .returning();
    const path = "context/product/features/refund.md";
    repositoryFiles = [
      {
        path,
        content:
          "---\nid: feature-refund\ntype: feature\ntitle: Refund\nstatus: proposed\nowners: [author]\ncapabilities: [product]\nrelationships: []\n---\nRefund outcome.\n",
      },
    ];
    const url = `/api/workspaces/${workspaceId}`;
    const prior = (
      await app.inject({
        method: "POST",
        url: `${url}/drafts`,
        headers,
        payload: { path },
      })
    ).json();
    await database.db
      .update(contextDrafts)
      .set({ status: "reviewing" })
      .where(eq(contextDrafts.id, prior.id));
    const head = "c".repeat(40);
    await database.db.insert(contextReviews).values({
      workspaceId,
      draftId: prior.id,
      connectionId: connection!.id,
      gitForgeConnectionId: forge!.id,
      operationId: crypto.randomUUID(),
      targetBranch: "main",
      targetRevision: pinnedRevision,
      headBranch: `concord/drafts/${prior.id}`,
      headRevision: head,
      state: "open",
      externalPullRequestId: 15,
      pullRequestNumber: 15,
      pullRequestUrl: "https://forge.example.test/context/pulls/15",
    });
    const change = {
      requestId: crypto.randomUUID(),
      path,
      existing: true,
      artifact: { ...prior.artifact, title: "Revised refund" },
      baseRevision: pinnedRevision,
      reviewUpdate: { draftId: prior.id, head },
    };
    const saved = await app.inject({
      method: "POST",
      url: `${url}/drafts`,
      headers,
      payload: change,
    });
    expect(saved.statusCode, saved.body).toBe(201);
    expect(saved.json().reviewUpdate).toEqual(change.reviewUpdate);
    const resumed = {
      ...change,
      requestId: crypto.randomUUID(),
      savedDraft: { id: saved.json().id, updatedAt: saved.json().updatedAt },
    };
    const check = () =>
      app.inject({
        method: "POST",
        url: `${url}/changes/preview`,
        headers,
        payload: resumed,
      });
    expect((await check()).json()).toMatchObject({
      previousArtifact: { title: "Refund" },
      errors: [],
    });
    await database.db
      .update(contextReviews)
      .set({ headRevision: "d".repeat(40) })
      .where(eq(contextReviews.draftId, prior.id));
    expect((await check()).json().error.code).toBe("review_changed");
    const [review] = await database.db
      .select()
      .from(contextReviews)
      .where(eq(contextReviews.draftId, prior.id));
    await database.db.insert(auditEvents).values({
      workspaceId,
      targetType: "context_review",
      targetId: review!.id,
      action: "context_review.updated",
      outcome: "succeeded",
      requestId: crypto.randomUUID(),
      metadata: { previousHead: head },
    });
    await database.db
      .update(contextDrafts)
      .set({
        renderedMarkdown: repositoryFiles[0]!.content.replace(
          "Refund outcome.",
          "A colleague's wording.",
        ),
      })
      .where(eq(contextDrafts.id, prior.id));
    const reconciled = await app.inject({
      method: "POST",
      url: `${url}/changes/rebase`,
      headers,
      payload: resumed,
    });
    expect(reconciled.json()).toMatchObject({
      reviewUpdate: { draftId: prior.id, head: "d".repeat(40) },
      conflicts: [],
      artifact: {
        title: "Revised refund",
        markdown: expect.stringContaining("A colleague's wording."),
      },
    });
    expect(
      (
        await app.inject({
          method: "POST",
          url: `${url}/changes/preview`,
          headers,
          payload: {
            ...resumed,
            artifact: reconciled.json().artifact,
            reviewUpdate: reconciled.json().reviewUpdate,
          },
        })
      ).json().errors,
    ).toEqual([]);
  });

  test.each(["closed", "stale"] as const)(
    "restarting a %s story review uses current source and requires explicit deleted-story restoration",
    async (state) => {
      const cookie = await signIn();
      const workspaceId = (
        await app.inject({
          method: "POST",
          url: "/api/workspaces",
          headers: { cookie, origin },
          payload: {
            name: "Restart review",
            slug: "restart-review",
            capabilities: ["core", "product"],
          },
        })
      ).json().id;
      const [forgejo] = await database.db
        .insert(gitForgeConnections)
        .values({
          workspaceId,
          baseUrl: "https://forge.example.test",
          apiTokenEncrypted: "encrypted-token",
          webhookSecretEncrypted: "encrypted-secret",
          accountId: 42,
          accountUsername: "acceptance",
          status: "current",
        })
        .returning();
      const [repository] = await database.db
        .insert(repositoryConnections)
        .values({
          workspaceId,
          kind: "context",
          url: "https://git.example/context.git",
          ref: "main",
          status: "current",
          currentRevision: pinnedRevision,
        })
        .returning();
      const path = "context/product/stories/restart.md";
      const content =
        "---\n# retained comment\nid: story-restart\ntype: story\ntitle: Original\nstatus: proposed\nowners: [one, two]\ncapabilities: [product, core]\ncustom: retained\nrelationships: []\n---\n## Description\nOriginal outcome\n\n## Acceptance criteria\n- Condition\n";
      repositoryFiles = [{ path, content }];
      const prior = (
        await app.inject({
          method: "POST",
          url: `/api/workspaces/${workspaceId}/drafts`,
          headers: { cookie, origin },
          payload: { path },
        })
      ).json();
      await app.inject({
        method: "PATCH",
        url: `/api/workspaces/${workspaceId}/drafts/${prior.id}`,
        headers: { cookie, origin },
        payload: {
          ...prior.artifact,
          title: "Old proposal",
          expectedUpdatedAt: prior.updatedAt,
        },
      });
      await database.db
        .update(contextDrafts)
        .set({ status: "reviewing" })
        .where(eq(contextDrafts.id, prior.id));
      await database.db.insert(contextReviews).values({
        workspaceId,
        draftId: prior.id,
        connectionId: repository!.id,
        gitForgeConnectionId: forgejo!.id,
        operationId: crypto.randomUUID(),
        targetBranch: "main",
        targetRevision: pinnedRevision,
        headBranch: `concord/${prior.id}`,
        state,
      });
      const revision = "b".repeat(40);
      await database.db
        .update(repositoryConnections)
        .set({ currentRevision: revision })
        .where(eq(repositoryConnections.id, repository!.id));
      repositoryFiles = [
        {
          path,
          content: content.replace(
            "title: Original",
            "title: Current canonical",
          ),
        },
      ];
      const restart = () =>
        app.inject({
          method: "POST",
          url: `/api/workspaces/${workspaceId}/drafts`,
          headers: { cookie, origin },
          payload: { path, sourceDraftId: prior.id },
        });
      const current = await restart();
      expect(current.statusCode, current.body).toBe(201);
      expect(current.json()).toMatchObject({
        baseRevision: revision,
        artifact: { title: "Current canonical" },
        review: null,
      });
      expect(current.json().id).not.toBe(prior.id);
      for (const [field, nextRevision] of [
        ["id", "c"],
        ["type", "d"],
      ]) {
        repositoryFiles = [
          {
            path,
            content:
              field === "id"
                ? content.replace("story-restart", "story-replacement")
                : content.replace("type: story", "type: feature"),
          },
        ];
        await database.db
          .update(repositoryConnections)
          .set({ currentRevision: nextRevision!.repeat(40) })
          .where(eq(repositoryConnections.id, repository!.id));
        const replaced = await restart();
        expect(replaced.statusCode, replaced.body).toBe(409);
        expect(replaced.json()).toMatchObject({
          error: { code: "story_source_replaced" },
        });
      }
      repositoryFiles = [];
      await database.db
        .update(repositoryConnections)
        .set({ currentRevision: "e".repeat(40) })
        .where(eq(repositoryConnections.id, repository!.id));
      expect((await restart()).json()).toMatchObject({
        error: { code: "restore_confirmation_required" },
      });
      const restored = await app.inject({
        method: "POST",
        url: `/api/workspaces/${workspaceId}/drafts`,
        headers: { cookie, origin },
        payload: { path, sourceDraftId: prior.id, restoreDeleted: true },
      });
      expect(restored.statusCode, restored.body).toBe(201);
      expect(restored.json().markdown).toContain("custom: retained");
      expect(restored.json().markdown).toContain("# retained comment");
      expect(restored.json().artifact.title).toBe("Old proposal");
      await database.db
        .update(repositoryConnections)
        .set({ currentRevision: "f".repeat(40) })
        .where(eq(repositoryConnections.id, repository!.id));
      const rebased = await app.inject({
        method: "POST",
        url: `/api/workspaces/${workspaceId}/drafts/${restored.json().id}/rebase`,
        headers: { cookie, origin },
        payload: {},
      });
      expect(rebased.statusCode, rebased.body).toBe(200);
      expect(rebased.json().markdown).toContain("custom: retained");
      expect(rebased.json().markdown).toContain("# retained comment");
      const history = await app.inject({
        method: "GET",
        url: `/api/workspaces/${workspaceId}/drafts/${prior.id}`,
        headers: { cookie },
      });
      expect(history.json()).toMatchObject({
        status: "reviewing",
        review: { state },
        artifact: { title: "Old proposal" },
      });
    },
  );

  test("review-routed publication keeps one generic receipt and exposes a sanitized current review", async () => {
    const cookie = await signIn();
    const [owner] = await database.db
      .select()
      .from(users)
      .where(eq(users.email, "admin@example.com"));
    const workspaceId = (
      await app.inject({
        method: "POST",
        url: "/api/workspaces",
        headers: { cookie, origin },
        payload: {
          name: "Reviewed drafts",
          slug: "reviewed-drafts",
          capabilities: ["core", "product"],
        },
      })
    ).json<{ id: string }>().id;
    const [forgejo] = await database.db
      .insert(gitForgeConnections)
      .values({
        workspaceId,
        baseUrl: "https://forge.example.test",
        apiTokenEncrypted: "encrypted-token",
        webhookSecretEncrypted: "encrypted-secret",
        accountId: 42,
        accountUsername: "acceptance",
        status: "current",
      })
      .returning();
    const [repository] = await database.db
      .insert(repositoryConnections)
      .values({
        workspaceId,
        gitForgeConnectionId: forgejo!.id,
        externalRepositoryId: 101,
        fullName: "team/context",
        defaultBranch: "main",
        kind: "context",
        url: "https://forge.example.test/team/context.git",
        ref: "main",
        status: "current",
        currentRevision: pinnedRevision,
        synchronizedAt: new Date(),
      })
      .returning();
    await app.inject({
      method: "PATCH",
      url: `/api/workspaces/${workspaceId}`,
      headers: { cookie, origin },
      payload: { contextPublicationMode: "forge_review" },
    });
    const path = "context/product/features/payments.md";
    repositoryFiles = [
      {
        path,
        content:
          "---\nid: feature-payments\ntype: feature\ntitle: Payments\nstatus: proposed\nowners: [product@example.com]\ncapabilities: [product]\n---\nOriginal body.\n",
      },
    ];
    const created = await app.inject({
      method: "POST",
      url: `/api/workspaces/${workspaceId}/drafts`,
      headers: { cookie, origin },
      payload: { path },
    });
    expect(created.statusCode, created.body).toBe(201);
    const draft = created.json<{ id: string; artifact: DraftArtifactInput }>();
    const edited = await app.inject({
      method: "PATCH",
      url: `/api/workspaces/${workspaceId}/drafts/${draft.id}`,
      headers: { cookie, origin },
      payload: {
        ...draft.artifact,
        markdown: "Reviewed body.\n",
        expectedUpdatedAt: created.json().updatedAt,
      },
    });
    expect(edited.statusCode, edited.body).toBe(200);
    const preview = await app.inject({
      method: "POST",
      url: `/api/workspaces/${workspaceId}/drafts/${draft.id}/preview`,
      headers: { cookie, origin },
    });
    expect(preview.statusCode, preview.body).toBe(200);
    const publishing = await app.inject({
      method: "POST",
      url: `/api/workspaces/${workspaceId}/drafts/${draft.id}/publish`,
      headers: { cookie, origin },
      payload: {
        contentHash: preview.json<{ contentHash: string }>().contentHash,
      },
    });
    expect(publishing.statusCode, publishing.body).toBe(202);
    const operationId = publishing.json<{ publicationOperationId: string }>()
      .publicationOperationId;
    const [outbox] = await database.db
      .select()
      .from(jobOutbox)
      .where(eq(jobOutbox.id, operationId));
    expect(outbox).toMatchObject({
      queue: "context-draft-publish",
      payload: { workspaceId, draftId: draft.id, operationId },
    });
    expect(outbox!.payload).not.toHaveProperty("contextPublicationMode");

    await database.db
      .update(contextDrafts)
      .set({ status: "reviewing" })
      .where(eq(contextDrafts.id, draft.id));
    const [review] = await database.db
      .insert(contextReviews)
      .values({
        workspaceId,
        draftId: draft.id,
        connectionId: repository!.id,
        gitForgeConnectionId: forgejo!.id,
        operationId,
        targetBranch: "main",
        targetRevision: pinnedRevision,
        headBranch: `concord/${draft.id}`,
        state: "unavailable",
        errorCode: "git_forge_unavailable",
        errorMessage: "Git forge review is temporarily unavailable",
        errorDetails: {
          token: "super-secret-token",
          response: { authorization: "Bearer super-secret-token" },
        },
      })
      .returning();
    const reviewing = await app.inject({
      method: "GET",
      url: `/api/workspaces/${workspaceId}/drafts/${draft.id}`,
      headers: { cookie },
    });
    expect(reviewing.statusCode, reviewing.body).toBe(200);
    expect(reviewing.json()).toMatchObject({
      status: "reviewing",
      publicationOperationId: operationId,
      review: {
        id: review!.id,
        state: "unavailable",
        target: { branch: "main", revision: pinnedRevision },
        head: { branch: `concord/${draft.id}`, revision: null },
        pullRequest: null,
        error: {
          code: "git_forge_unavailable",
          message: "Git forge review is temporarily unavailable",
          details: null,
        },
      },
    });
    expect(
      (
        await app.inject({
          method: "POST",
          url: `/api/workspaces/${workspaceId}/drafts/${draft.id}/rebase`,
          headers: { cookie, origin },
          payload: {},
        })
      ).statusCode,
    ).toBe(409);
    expect(reviewing.body).not.toContain("super-secret-token");
    const reviewingRetry = await app.inject({
      method: "POST",
      url: `/api/workspaces/${workspaceId}/drafts/${draft.id}/publish`,
      headers: { cookie, origin },
      payload: {
        contentHash: preview.json<{ contentHash: string }>().contentHash,
      },
    });
    expect(reviewingRetry.statusCode).toBe(202);
    expect(reviewingRetry.json()).toEqual(reviewing.json());
    const [openingRetry] = await database.db
      .select()
      .from(jobOutbox)
      .where(eq(jobOutbox.queue, "context-review-open"));
    expect(openingRetry).toMatchObject({
      id: review!.id,
      payload: {
        workspaceId,
        draftId: draft.id,
        reviewId: review!.id,
        generation: review!.generation,
        operationId,
        requestedByUserId: owner!.id,
        action: "product.use",
      },
      dispatchedAt: null,
    });

    await app.inject({
      method: "POST",
      url: `/api/workspaces/${workspaceId}/drafts/${draft.id}/publish`,
      headers: { cookie, origin },
      payload: {
        contentHash: preview.json<{ contentHash: string }>().contentHash,
      },
    });
    expect(
      await database.db
        .select()
        .from(jobOutbox)
        .where(eq(jobOutbox.queue, "context-review-open")),
    ).toHaveLength(1);

    const mergeDeliveryId = "failed-merge-delivery";
    await database.db
      .update(contextReviews)
      .set({
        externalPullRequestId: 91,
        pullRequestNumber: 12,
        pullRequestUrl: "https://forge.example.test/team/context/pulls/12",
        errorDetails: { deliveryId: mergeDeliveryId },
      })
      .where(eq(contextReviews.id, review!.id));
    await database.db.insert(gitForgeWebhookDeliveries).values({
      connectionId: forgejo!.id,
      deliveryId: mergeDeliveryId,
      event: "pull_request",
      rawBody: "{}",
      checksum: "f".repeat(64),
      status: "failed",
      attempts: 3,
      errorCode: "git_forge_unavailable",
      processedAt: new Date(),
    });
    const [mergeOutbox] = await database.db
      .insert(jobOutbox)
      .values({
        queue: "git-forge-webhook",
        payload: { connectionId: forgejo!.id, deliveryId: mergeDeliveryId },
        dispatchedAt: new Date(),
      })
      .returning();
    await app.inject({
      method: "POST",
      url: `/api/workspaces/${workspaceId}/drafts/${draft.id}/publish`,
      headers: { cookie, origin },
      payload: {
        contentHash: preview.json<{ contentHash: string }>().contentHash,
      },
    });
    expect(
      await database.db
        .select()
        .from(gitForgeWebhookDeliveries)
        .where(eq(gitForgeWebhookDeliveries.deliveryId, mergeDeliveryId)),
    ).toMatchObject([
      { status: "pending", attempts: 0, errorCode: null, processedAt: null },
    ]);
    expect(
      await database.db
        .select()
        .from(jobOutbox)
        .where(eq(jobOutbox.id, mergeOutbox!.id)),
    ).toMatchObject([{ dispatchedAt: null }]);

    const publishedRevision = "b".repeat(40);
    const mergedAt = new Date();
    await database.db
      .update(contextReviews)
      .set({
        state: "merged",
        headRevision: publishedRevision,
        externalPullRequestId: 91,
        pullRequestNumber: 12,
        pullRequestUrl: "https://forge.example.test/team/context/pulls/12",
        mergedRevision: publishedRevision,
        mergedAt,
        errorCode: null,
        errorMessage: null,
        errorDetails: null,
        updatedAt: mergedAt,
      })
      .where(eq(contextReviews.id, review!.id));
    await database.db
      .update(contextDrafts)
      .set({
        status: "published",
        branch: `concord/${draft.id}`,
        publishedRevision,
        publishedMarkdown: "Reviewed body.\n",
        updatedAt: mergedAt,
      })
      .where(eq(contextDrafts.id, draft.id));
    const published = await app.inject({
      method: "POST",
      url: `/api/workspaces/${workspaceId}/drafts/${draft.id}/publish`,
      headers: { cookie, origin },
      payload: {
        contentHash: preview.json<{ contentHash: string }>().contentHash,
      },
    });
    expect(published.statusCode, published.body).toBe(202);
    expect(published.json()).toMatchObject({
      status: "published",
      publicationOperationId: operationId,
      review: {
        id: review!.id,
        state: "merged",
        pullRequest: {
          id: 91,
          number: 12,
          url: "https://forge.example.test/team/context/pulls/12",
        },
        merge: {
          revision: publishedRevision,
          mergedAt: mergedAt.toISOString(),
        },
        error: null,
      },
    });
    expect(
      await database.db
        .select()
        .from(jobOutbox)
        .where(eq(jobOutbox.queue, "context-draft-publish")),
    ).toHaveLength(1);
  });

  test.each(["failed", "verified"])(
    "a pending replacement preserves a failed draft and fences publication and rebase: %s",
    async (outcome) => {
      const cookie = await signIn();
      const headers = { cookie, origin };
      const workspace = await app.inject({
        method: "POST",
        url: "/api/workspaces",
        headers,
        payload: {
          name: "Pending source",
          slug: "pending-source",
          capabilities: ["core", "product"],
        },
      });
      const workspaceId = workspace.json().id;
      await database.db.insert(repositoryConnections).values({
        workspaceId,
        kind: "context",
        url: "https://git.example/current.git",
        ref: "main",
        status: "current",
        currentRevision: pinnedRevision,
      });
      const prefix = `/api/workspaces/${workspaceId}`;
      const started = await app.inject({
        method: "POST",
        url: `${prefix}/drafts`,
        headers,
        payload: {
          path: "context/product/stories/checkout.md",
          artifact: {
            id: "story-checkout",
            type: "story",
            title: "Checkout",
            status: "proposed",
            owners: ["product@example.com"],
            capabilities: ["product"],
            relationships: [],
            markdown:
              "## Description\nCheckout.\n\n## Acceptance criteria\n- Checkout succeeds.\n",
          },
        },
      });
      expect(started.statusCode, started.body).toBe(201);
      const draftId = started.json().id;
      const url = `${prefix}/drafts/${draftId}`;
      await database.db
        .update(contextDrafts)
        .set({
          publicationOperationId: crypto.randomUUID(),
          publicationError: "branch_unavailable",
          publicationFailureCode: "publication_conflict",
        })
        .where(eq(contextDrafts.id, draftId));
      const preview = await app.inject({
        method: "POST",
        url: `${url}/preview`,
        headers,
      });
      expect(preview.statusCode, preview.body).toBe(200);
      const publish = () =>
        app.inject({
          method: "POST",
          url: `${url}/publish`,
          headers,
          payload: { contentHash: preview.json().contentHash },
        });
      duringDraftPreview = async () => {
        await database.db
          .update(repositoryConnections)
          .set({
            generation: 2,
            pendingSourceGeneration: 2,
            pendingUrl: "https://git.example/replacement.git",
            pendingRef: "next",
            status: "stale",
          })
          .where(eq(repositoryConnections.workspaceId, workspaceId));
      };
      const pending = { error: { code: "repository_change_pending" } };
      expect((await publish()).json()).toMatchObject(pending);
      duringDraftPreview = undefined;
      for (const action of ["preview", "rebase"]) {
        const response = await app.inject({
          method: "POST",
          url: `${url}/${action}`,
          headers,
          ...(action === "rebase" ? { payload: {} } : {}),
        });
        expect(response.statusCode, response.body).toBe(409);
        expect(response.json()).toMatchObject(pending);
      }
      expect((await publish()).json()).toMatchObject(pending);
      const preserved = {
        id: draftId,
        status: "draft",
        publicationError: "branch_unavailable",
        conflictRevision: null,
      };
      expect((await app.inject({ url, headers })).json()).toMatchObject(
        preserved,
      );
      for (const list of ["drafts?status=draft", "stories/drafts"]) {
        expect(
          (await app.inject({ url: `${prefix}/${list}`, headers })).json()
            .drafts,
        ).toMatchObject([preserved]);
      }
      expect(
        await database.db
          .select()
          .from(jobOutbox)
          .where(eq(jobOutbox.queue, "context-draft-publish")),
      ).toHaveLength(0);
      const retry = await app.inject({
        method: "POST",
        url: `${url}/check-source`,
        headers,
      });
      expect(retry.statusCode, retry.body).toBe(202);
      await database.db
        .update(repositoryConnections)
        .set({
          ...(outcome === "verified"
            ? {
                url: "https://git.example/replacement.git",
                ref: "next",
                sourceGeneration: 2,
              }
            : { errorCode: "repository_unavailable" }),
          pendingUrl: null,
          pendingRef: null,
          pendingSourceGeneration: null,
          status: "current",
        })
        .where(eq(repositoryConnections.workspaceId, workspaceId));
      if (outcome === "failed") {
        expect((await app.inject({ url, headers })).json().status).toBe(
          "draft",
        );
        const retriedPreview = await app.inject({
          method: "POST",
          url: `${url}/preview`,
          headers,
        });
        expect(retriedPreview.statusCode, retriedPreview.body).toBe(200);
        const queued = await app.inject({
          method: "POST",
          url: `${url}/publish`,
          headers,
          payload: { contentHash: retriedPreview.json().contentHash },
        });
        expect(queued.statusCode, queued.body).toBe(202);
        return;
      }
      expect((await app.inject({ url, headers })).json().status).toBe("stale");
      expect((await publish()).json()).toMatchObject({
        error: { code: "stale_base" },
      });
    },
  );

  test("a clean rebase adopts the current source without publishing and can be abandoned", async () => {
    const cookie = await signIn();
    const workspaceId = (
      await app.inject({
        method: "POST",
        url: "/api/workspaces",
        headers: { cookie, origin },
        payload: {
          name: "Rebase",
          slug: "rebase",
          capabilities: ["core", "product"],
        },
      })
    ).json<{ id: string }>().id;
    const path = "context/product/features/payments.md";
    const base =
      "---\nid: feature-payments\ntype: feature\ntitle: Payments\nstatus: proposed\nowners: [product@example.com]\ncapabilities: [product]\n---\nOriginal body.\n";
    await database.db.insert(repositoryConnections).values({
      workspaceId,
      kind: "context",
      url: "https://git.example/context.git",
      ref: "main",
      status: "current",
      currentRevision: pinnedRevision,
    });
    repositoryFiles = [{ path, content: base }];
    const started = await app.inject({
      method: "POST",
      url: `/api/workspaces/${workspaceId}/drafts`,
      headers: { cookie, origin },
      payload: { path },
    });
    const draftId = started.json<{ id: string }>().id;
    const checkSource = () =>
      app.inject({
        method: "POST",
        url: `/api/workspaces/${workspaceId}/drafts/${draftId}/check-source`,
        headers: { cookie, origin },
      });
    expect((await checkSource()).statusCode).toBe(409);
    await app.inject({
      method: "PATCH",
      url: `/api/workspaces/${workspaceId}/drafts/${draftId}`,
      headers: { cookie, origin },
      payload: {
        ...started.json<{ artifact: Record<string, unknown> }>().artifact,
        expectedUpdatedAt: started.json().updatedAt,
        markdown: "Contributor body.\n",
      },
    });

    await database.db
      .update(contextDrafts)
      .set({
        publicationError: "branch_unavailable",
        publicationOperationId: crypto.randomUUID(),
      })
      .where(eq(contextDrafts.id, draftId));
    await database.db
      .update(repositoryConnections)
      .set({ currentRevision: "b".repeat(40), synchronizedAt: new Date(0) })
      .where(eq(repositoryConnections.workspaceId, workspaceId));
    const unavailable = await app.inject({
      url: `/api/workspaces/${workspaceId}/drafts/${draftId}`,
      headers: { cookie },
    });
    expect(unavailable.json()).toMatchObject({
      status: "draft",
      publicationError: "branch_unavailable",
    });
    const [checking, concurrent] = await Promise.all([
      checkSource(),
      checkSource(),
    ]);
    expect(checking.statusCode, checking.body).toBe(202);
    expect(checking.json().publicationError).toBe("checking_branch");
    expect(concurrent.statusCode).toBe(202);
    const jobs = () =>
      database.db
        .select()
        .from(jobOutbox)
        .where(eq(jobOutbox.queue, "draft-branch-check"));
    const queued = await jobs();
    expect(queued).toHaveLength(1);
    expect(queued[0]!.payload).toEqual({
      draftId,
      publicationOperationId: checking.json().publicationOperationId,
      requestId: queued[0]!.id,
    });
    await database.db
      .update(contextDrafts)
      .set({ branchCheckExpiresAt: new Date(0) })
      .where(eq(contextDrafts.id, draftId));
    const expired = await app.inject({
      method: "GET",
      url: `/api/workspaces/${workspaceId}/drafts/${draftId}`,
      headers: { cookie },
    });
    expect(expired.json().publicationError).toBe("branch_unavailable");
    expect((await checkSource()).json().publicationError).toBe(
      "checking_branch",
    );
    expect(await jobs()).toHaveLength(2);
    const currentRevision = "b".repeat(40);
    repositoryFiles = [
      {
        path,
        content: base.replace("title: Payments", "title: Payment platform"),
      },
    ];
    await database.db
      .update(repositoryConnections)
      .set({ currentRevision })
      .where(eq(repositoryConnections.workspaceId, workspaceId));
    const previewAfterCheck = () =>
      app.inject({
        method: "POST",
        url: `/api/workspaces/${workspaceId}/drafts/${draftId}/preview`,
        headers: { cookie, origin },
      });
    expect((await previewAfterCheck()).json().error.code).toBe(
      "branch_check_required",
    );
    const unverifiedRebase = await app.inject({
      method: "POST",
      url: `/api/workspaces/${workspaceId}/drafts/${draftId}/rebase`,
      headers: { cookie, origin },
      payload: {},
    });
    expect(unverifiedRebase.json().error.code).toBe("branch_check_required");
    await database.db
      .update(contextDrafts)
      .set({ publicationError: "branch_unavailable" })
      .where(eq(contextDrafts.id, draftId));
    await database.db
      .update(repositoryConnections)
      .set({ synchronizedAt: new Date() })
      .where(eq(repositoryConnections.workspaceId, workspaceId));
    const stalePreview = await previewAfterCheck();
    expect(stalePreview.statusCode).toBe(409);
    expect(stalePreview.json()).toMatchObject({
      error: { code: "stale_base" },
    });

    const rebased = await app.inject({
      method: "POST",
      url: `/api/workspaces/${workspaceId}/drafts/${draftId}/rebase`,
      headers: { cookie, origin },
      payload: {},
    });
    expect(rebased.statusCode, rebased.body).toBe(200);
    expect(rebased.json()).toMatchObject({
      status: "draft",
      baseRevision: currentRevision,
      artifact: { title: "Payment platform", markdown: "Contributor body.\n" },
      conflicts: [],
    });
    expect(
      await database.db
        .select()
        .from(jobOutbox)
        .where(eq(jobOutbox.queue, "context-draft-publish")),
    ).toHaveLength(0);

    const abandoned = await app.inject({
      method: "POST",
      url: `/api/workspaces/${workspaceId}/drafts/${draftId}/abandon`,
      headers: { cookie, origin },
      payload: {},
    });
    expect(abandoned.statusCode).toBe(200);
    expect(abandoned.json()).toMatchObject({
      status: "abandoned",
      markdown: expect.stringContaining("Contributor body."),
    });
    expect(
      (
        await database.db
          .select()
          .from(auditEvents)
          .where(eq(auditEvents.workspaceId, workspaceId))
      ).map(({ action }) => action),
    ).toEqual([
      "workspace.created",
      "context_draft.created",
      "context_draft.source_check_requested",
      "context_draft.source_check_requested",
      "context_draft.rebased",
      "context_draft.abandoned",
    ]);
  });

  test("a conflicting rebase preserves both sides and validates explicit resolution", async () => {
    const cookie = await signIn();
    const workspaceId = (
      await app.inject({
        method: "POST",
        url: "/api/workspaces",
        headers: { cookie, origin },
        payload: {
          name: "Conflicts",
          slug: "conflicts",
          capabilities: ["core", "product"],
        },
      })
    ).json<{ id: string }>().id;
    const path = "context/product/features/payments.md";
    const requirement = (id: string) =>
      `---\nid: ${id}\ntype: requirement\ntitle: Requirement\nstatus: approved\nowners: [product@example.com]\ncapabilities: [product]\n---\nRequirement.\n`;
    const base =
      "---\nid: feature-payments\ntype: feature\ntitle: Payments\nstatus: proposed\nowners: [product@example.com]\ncapabilities: [product]\nrelationships:\n  - type: implements\n    target: requirement-old\n---\nOriginal body.\n";
    await database.db.insert(repositoryConnections).values({
      workspaceId,
      kind: "context",
      url: "https://git.example/context.git",
      ref: "main",
      status: "current",
      currentRevision: pinnedRevision,
    });
    repositoryFiles = [
      { path, content: base },
      {
        path: "context/product/requirements/old.md",
        content: requirement("requirement-old"),
      },
    ];
    const started = await app.inject({
      method: "POST",
      url: `/api/workspaces/${workspaceId}/drafts`,
      headers: { cookie, origin },
      payload: { path },
    });
    const draft = started.json<{ id: string; artifact: DraftArtifactInput }>();
    await app.inject({
      method: "PATCH",
      url: `/api/workspaces/${workspaceId}/drafts/${draft.id}`,
      headers: { cookie, origin },
      payload: {
        ...draft.artifact,
        relationships: [{ type: "implements", target: "requirement-draft" }],
        expectedUpdatedAt: started.json().updatedAt,
        markdown: "Contributor body.\n",
      },
    });

    const currentRevision = "c".repeat(40);
    repositoryFiles = [
      {
        path,
        content: base
          .replace("title: Payments", "title: Payment platform")
          .replace("requirement-old", "requirement-current")
          .replace("Original body.", "Upstream body."),
      },
      {
        path: "context/product/requirements/current.md",
        content: requirement("requirement-current"),
      },
    ];
    await database.db
      .update(repositoryConnections)
      .set({ currentRevision })
      .where(eq(repositoryConnections.workspaceId, workspaceId));
    const conflicted = await app.inject({
      method: "POST",
      url: `/api/workspaces/${workspaceId}/drafts/${draft.id}/rebase`,
      headers: { cookie, origin },
      payload: {},
    });
    expect(conflicted.statusCode, conflicted.body).toBe(200);
    expect(conflicted.json()).toMatchObject({
      status: "conflicted",
      baseRevision: pinnedRevision,
      conflictRevision: currentRevision,
      artifact: {
        title: "Payment platform",
        markdown: "Contributor body.\n",
        relationships: [
          { type: "implements", target: "requirement-draft" },
          { type: "implements", target: "requirement-current" },
        ],
      },
    });
    expect(
      conflicted.json<{ conflicts: { field: string }[] }>().conflicts,
    ).toEqual([expect.objectContaining({ field: "markdown" })]);

    const invalid = await app.inject({
      method: "POST",
      url: `/api/workspaces/${workspaceId}/drafts/${draft.id}/resolve`,
      headers: { cookie, origin },
      payload: {
        targetRevision: currentRevision,
        artifact: {
          ...draft.artifact,
          title: "Payment platform",
          relationships: [{ type: "implements", target: "missing" }],
          markdown: "Resolved body.\n",
        },
      },
    });
    expect(invalid.statusCode).toBe(422);
    expect(invalid.json()).toMatchObject({
      error: { code: "validation_failed" },
    });
    const resolved = await app.inject({
      method: "POST",
      url: `/api/workspaces/${workspaceId}/drafts/${draft.id}/resolve`,
      headers: { cookie, origin },
      payload: {
        targetRevision: currentRevision,
        artifact: {
          ...draft.artifact,
          title: "Payment platform",
          relationships: [
            { type: "implements", target: "requirement-current" },
          ],
          markdown: "Resolved body.\n",
        },
      },
    });
    expect(resolved.statusCode, resolved.body).toBe(200);
    expect(resolved.json()).toMatchObject({
      status: "draft",
      baseRevision: currentRevision,
      conflictRevision: null,
      conflicts: [],
      artifact: { markdown: "Resolved body.\n" },
    });
  });

  test("an upstream deletion becomes an explicit restore conflict", async () => {
    const cookie = await signIn();
    const workspaceId = (
      await app.inject({
        method: "POST",
        url: "/api/workspaces",
        headers: { cookie, origin },
        payload: {
          name: "Deletion",
          slug: "deletion",
          capabilities: ["core", "product"],
        },
      })
    ).json<{ id: string }>().id;
    const path = "context/product/features/payments.md";
    const base =
      "---\nid: feature-payments\ntype: feature\ntitle: Payments\nstatus: proposed\nowners: [product@example.com]\ncapabilities: [product]\n---\nOriginal body.\n";
    await database.db.insert(repositoryConnections).values({
      workspaceId,
      kind: "context",
      url: "https://git.example/context.git",
      ref: "main",
      status: "current",
      currentRevision: pinnedRevision,
    });
    repositoryFiles = [{ path, content: base }];
    const started = await app.inject({
      method: "POST",
      url: `/api/workspaces/${workspaceId}/drafts`,
      headers: { cookie, origin },
      payload: { path },
    });
    const draft = started.json<{ id: string; artifact: DraftArtifactInput }>();
    await app.inject({
      method: "PATCH",
      url: `/api/workspaces/${workspaceId}/drafts/${draft.id}`,
      headers: { cookie, origin },
      payload: {
        ...draft.artifact,
        markdown: "Restore this content.\n",
        expectedUpdatedAt: started.json().updatedAt,
      },
    });

    const deletedRevision = "d".repeat(40);
    repositoryFiles = [];
    await database.db
      .update(repositoryConnections)
      .set({ currentRevision: deletedRevision })
      .where(eq(repositoryConnections.workspaceId, workspaceId));
    const loaded = await app.inject({
      method: "GET",
      url: `/api/workspaces/${workspaceId}/drafts/${draft.id}`,
      headers: { cookie },
    });
    expect(loaded.json()).toMatchObject({
      status: "stale",
      conflictRevision: deletedRevision,
      artifact: { markdown: "Restore this content.\n" },
    });
    const conflicted = await app.inject({
      method: "POST",
      url: `/api/workspaces/${workspaceId}/drafts/${draft.id}/rebase`,
      headers: { cookie, origin },
      payload: {},
    });
    expect(conflicted.json()).toMatchObject({
      status: "conflicted",
      conflicts: [{ field: "artifact", current: null }],
    });
    const restored = await app.inject({
      method: "POST",
      url: `/api/workspaces/${workspaceId}/drafts/${draft.id}/resolve`,
      headers: { cookie, origin },
      payload: {
        targetRevision: deletedRevision,
        artifact: { ...draft.artifact, markdown: "Restore this content.\n" },
      },
    });
    expect(restored.statusCode, restored.body).toBe(200);
    expect(restored.json()).toMatchObject({
      status: "draft",
      baseRevision: deletedRevision,
      artifact: { markdown: "Restore this content.\n" },
    });
  });

  test("explicit resolution can replace malformed upstream front matter", async () => {
    const cookie = await signIn();
    const workspaceId = (
      await app.inject({
        method: "POST",
        url: "/api/workspaces",
        headers: { cookie, origin },
        payload: {
          name: "Malformed",
          slug: "malformed",
          capabilities: ["core", "product"],
        },
      })
    ).json<{ id: string }>().id;
    const path = "context/product/features/payments.md";
    const base =
      "---\nid: feature-payments\ntype: feature\ntitle: Payments\nstatus: proposed\nowners: [product@example.com]\ncapabilities: [product]\n---\nOriginal body.\n";
    await database.db.insert(repositoryConnections).values({
      workspaceId,
      kind: "context",
      url: "https://git.example/context.git",
      ref: "main",
      status: "current",
      currentRevision: pinnedRevision,
    });
    repositoryFiles = [{ path, content: base }];
    const started = await app.inject({
      method: "POST",
      url: `/api/workspaces/${workspaceId}/drafts`,
      headers: { cookie, origin },
      payload: { path },
    });
    const draft = started.json<{ id: string; artifact: DraftArtifactInput }>();
    const malformedRevision = "e".repeat(40);
    repositoryFiles = [
      { path, content: "---\nid: [unterminated\n---\nUpstream body.\n" },
    ];
    await database.db
      .update(repositoryConnections)
      .set({ currentRevision: malformedRevision })
      .where(eq(repositoryConnections.workspaceId, workspaceId));

    const conflicted = await app.inject({
      method: "POST",
      url: `/api/workspaces/${workspaceId}/drafts/${draft.id}/rebase`,
      headers: { cookie, origin },
      payload: {},
    });
    expect(conflicted.json()).toMatchObject({
      status: "conflicted",
      conflicts: [
        { field: "artifact", current: expect.stringContaining("unterminated") },
      ],
    });
    const resolved = await app.inject({
      method: "POST",
      url: `/api/workspaces/${workspaceId}/drafts/${draft.id}/resolve`,
      headers: { cookie, origin },
      payload: {
        targetRevision: malformedRevision,
        artifact: {
          ...draft.artifact,
          title: "Resolved payments",
          markdown: "Resolved body.\n",
        },
      },
    });
    expect(resolved.statusCode, resolved.body).toBe(200);
    expect(resolved.json()).toMatchObject({
      status: "draft",
      baseRevision: malformedRevision,
      artifact: { title: "Resolved payments" },
      markdown: expect.stringContaining("Resolved body."),
    });
    const edited = await app.inject({
      method: "PATCH",
      url: `/api/workspaces/${workspaceId}/drafts/${draft.id}`,
      headers: { cookie, origin },
      payload: {
        ...draft.artifact,
        title: "Edited after resolution",
        expectedUpdatedAt: resolved.json().updatedAt,
        markdown: "Edited body.\n",
      },
    });
    expect(edited.statusCode, edited.body).toBe(200);
    expect(edited.json()).toMatchObject({
      artifact: { title: "Edited after resolution" },
      markdown: expect.stringContaining("Edited body."),
    });
  });

  test("administrators manage local users, passwords, admin roles, and OIDC identities with audit logs and fail-closed checks", async () => {
    const adminCookie = await signIn("admin@example.com");

    const unauthenticated = await app.inject({
      method: "GET",
      url: "/api/admin/users",
    });
    expect(unauthenticated.statusCode).toBe(401);

    const listedInitial = await app.inject({
      method: "GET",
      url: "/api/admin/users",
      headers: { cookie: adminCookie },
    });
    expect(listedInitial.statusCode).toBe(200);
    const initialBody = listedInitial.json();
    expect(initialBody.configuredOidcIssuer).toBeNull();
    expect(initialBody.users).toHaveLength(1);
    expect(initialBody.users[0]).toMatchObject({
      email: "admin@example.com",
      isAdministrator: true,
      oidcIdentities: [],
    });
    expect(initialBody.users[0]).not.toHaveProperty("passwordHash");
    const adminId = initialBody.users[0].id as string;

    const demoteLast = await app.inject({
      method: "PATCH",
      url: `/api/admin/users/${adminId}`,
      headers: { cookie: adminCookie, origin },
      payload: { isAdministrator: false },
    });
    expect(demoteLast.statusCode).toBe(409);
    expect(demoteLast.json()).toMatchObject({
      error: { code: "last_administrator" },
    });

    const initialUserPassword = "initial-user-password-123";
    const createdResponse = await app.inject({
      method: "POST",
      url: "/api/admin/users",
      headers: { cookie: adminCookie, origin },
      payload: {
        name: "Ada Lovelace",
        email: "Ada@Example.com",
        handle: "ada",
        password: initialUserPassword,
        isAdministrator: false,
      },
    });
    expect(createdResponse.statusCode).toBe(201);
    const createdUser = createdResponse.json();
    expect(createdUser).toMatchObject({
      name: "Ada Lovelace",
      email: "ada@example.com",
      isAdministrator: false,
      oidcIdentities: [],
    });
    expect(createdUser).not.toHaveProperty("passwordHash");

    const duplicate = await app.inject({
      method: "POST",
      url: "/api/admin/users",
      headers: { cookie: adminCookie, origin },
      payload: {
        name: "Ada Duplicate",
        handle: "duplicate",
        email: "ada@example.com",
        password: "another-long-password",
      },
    });
    expect(duplicate.statusCode).toBe(409);
    expect(duplicate.json()).toMatchObject({
      error: { code: "email_already_exists" },
    });

    const memberLogin = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      headers: { origin },
      payload: { email: "ada@example.com", password: initialUserPassword },
    });
    expect(memberLogin.statusCode).toBe(200);
    const memberSetCookie = memberLogin.headers["set-cookie"];
    const memberCookie = (
      Array.isArray(memberSetCookie) ? memberSetCookie[0] : memberSetCookie
    )!.split(";")[0]!;

    expect(
      (
        await app.inject({
          method: "GET",
          url: "/api/admin/users",
          headers: { cookie: memberCookie },
        })
      ).statusCode,
    ).toBe(403);
    expect(
      (
        await app.inject({
          method: "POST",
          url: "/api/admin/users",
          headers: { cookie: memberCookie, origin },
          payload: {
            name: "X",
            handle: "x",
            email: "x@example.com",
            password: "long-enough-password",
          },
        })
      ).statusCode,
    ).toBe(403);
    expect(
      (
        await app.inject({
          method: "PATCH",
          url: `/api/admin/users/${adminId}`,
          headers: { cookie: memberCookie, origin },
          payload: { isAdministrator: false },
        })
      ).statusCode,
    ).toBe(403);
    expect(
      (
        await app.inject({
          method: "POST",
          url: `/api/admin/users/${adminId}/oidc-identities`,
          headers: { cookie: memberCookie, origin },
          payload: { issuer: "https://id.example.org", subject: "sub-1" },
        })
      ).statusCode,
    ).toBe(403);
    expect(
      (
        await app.inject({
          method: "POST",
          url: `/api/admin/users/${adminId}/oidc-identities/unlink`,
          headers: { cookie: memberCookie, origin },
          payload: { issuer: "https://id.example.org", subject: "sub-1" },
        })
      ).statusCode,
    ).toBe(403);

    const resetPassword = "reset-user-password-456";
    const resetResponse = await app.inject({
      method: "PATCH",
      url: `/api/admin/users/${createdUser.id}`,
      headers: { cookie: adminCookie, origin },
      payload: { password: resetPassword },
    });
    expect(resetResponse.statusCode).toBe(200);
    expect(
      (
        await app.inject({
          method: "GET",
          url: "/api/session",
          headers: { cookie: memberCookie },
        })
      ).statusCode,
    ).toBe(401);
    expect(
      (
        await app.inject({
          method: "POST",
          url: "/api/auth/login",
          headers: { origin },
          payload: { email: "ada@example.com", password: initialUserPassword },
        })
      ).statusCode,
    ).toBe(401);
    expect(
      (
        await app.inject({
          method: "POST",
          url: "/api/auth/login",
          headers: { origin },
          payload: { email: "ada@example.com", password: resetPassword },
        })
      ).statusCode,
    ).toBe(200);

    const promoted = await app.inject({
      method: "PATCH",
      url: `/api/admin/users/${createdUser.id}`,
      headers: { cookie: adminCookie, origin },
      payload: { isAdministrator: true },
    });
    expect(promoted.statusCode).toBe(200);
    expect(promoted.json()).toMatchObject({
      id: createdUser.id,
      isAdministrator: true,
    });

    const demotedFirst = await app.inject({
      method: "PATCH",
      url: `/api/admin/users/${adminId}`,
      headers: { cookie: adminCookie, origin },
      payload: { isAdministrator: false },
    });
    expect(demotedFirst.statusCode).toBe(200);
    expect(demotedFirst.json()).toMatchObject({
      id: adminId,
      isAdministrator: false,
    });

    expect(
      (
        await app.inject({
          method: "GET",
          url: "/api/admin/users",
          headers: { cookie: adminCookie },
        })
      ).statusCode,
    ).toBe(403);

    const secondAdminLogin = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      headers: { origin },
      payload: { email: "ada@example.com", password: resetPassword },
    });
    const secondSetCookie = secondAdminLogin.headers["set-cookie"];
    const secondAdminCookie = (
      Array.isArray(secondSetCookie) ? secondSetCookie[0] : secondSetCookie
    )!.split(";")[0]!;

    const linked = await app.inject({
      method: "POST",
      url: `/api/admin/users/${adminId}/oidc-identities`,
      headers: { cookie: secondAdminCookie, origin },
      payload: {
        issuer: "https://identity.example.org",
        subject: "provider-subject-1",
      },
    });
    expect(linked.statusCode).toBe(201);
    expect(linked.json()).toEqual({
      issuer: "https://identity.example.org",
      subject: "provider-subject-1",
    });

    const duplicateLink = await app.inject({
      method: "POST",
      url: `/api/admin/users/${createdUser.id}/oidc-identities`,
      headers: { cookie: secondAdminCookie, origin },
      payload: {
        issuer: "https://identity.example.org",
        subject: "provider-subject-1",
      },
    });
    expect(duplicateLink.statusCode).toBe(409);
    expect(duplicateLink.json()).toMatchObject({
      error: { code: "oidc_identity_already_linked" },
    });

    const listedWithOidc = await app.inject({
      method: "GET",
      url: "/api/admin/users",
      headers: { cookie: secondAdminCookie },
    });
    expect(listedWithOidc.statusCode).toBe(200);
    const adminRow = listedWithOidc
      .json()
      .users.find((u: { id: string }) => u.id === adminId);
    expect(adminRow.oidcIdentities).toEqual([
      { issuer: "https://identity.example.org", subject: "provider-subject-1" },
    ]);

    const unlinked = await app.inject({
      method: "POST",
      url: `/api/admin/users/${adminId}/oidc-identities/unlink`,
      headers: { cookie: secondAdminCookie, origin },
      payload: {
        issuer: "https://identity.example.org",
        subject: "provider-subject-1",
      },
    });
    expect(unlinked.statusCode).toBe(204);

    const unlinkMissing = await app.inject({
      method: "POST",
      url: `/api/admin/users/${adminId}/oidc-identities/unlink`,
      headers: { cookie: secondAdminCookie, origin },
      payload: {
        issuer: "https://identity.example.org",
        subject: "provider-subject-1",
      },
    });
    expect(unlinkMissing.statusCode).toBe(404);
    expect(unlinkMissing.json()).toMatchObject({
      error: { code: "oidc_identity_not_found" },
    });

    const audits = await database.db
      .select()
      .from(auditEvents)
      .orderBy(asc(auditEvents.id));
    expect(audits.map((a) => a.action)).toEqual([
      "admin.user_created",
      "admin.user_password_reset",
      "admin.user_role_changed",
      "admin.user_role_changed",
      "admin.user_oidc_linked",
      "admin.user_oidc_unlinked",
    ]);
    const serializedAudits = JSON.stringify(audits);
    expect(serializedAudits).not.toContain(initialUserPassword);
    expect(serializedAudits).not.toContain(resetPassword);
  });
});
