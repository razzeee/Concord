import { createServer } from "node:http";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { randomUUID } from "node:crypto";
import { penpotReviewTarget } from "@werkli/contracts";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import * as workbench from "./interactive-workbench.js";
import * as piDurable from "@werkli/agents/pi-durable";
import { ContextSkills } from "./context-skills.js";
import { openInteractivePiSession } from "@werkli/agents/interactive";
import { interactiveThreads } from "@werkli/database";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  truncate,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { and, eq, sql } from "drizzle-orm";
import {
  analysisSessions,
  auditEvents,
  jobOutbox,
  contextIndexRuns,
  indexedContextArtifacts,
  indexedContextRelationships,
  penpotConnections,
  penpotSources,
  penpotSnapshots,
  storyDesignLinks,
  proposalReviewInputs,
} from "@werkli/database";
import {
  contextDrafts,
  codeReviews,
  codeReviewFindings,
  createDatabase,
  gitForgeConnections,
  migrateDatabase,
  recordProfileUsage,
  repositoryConnections,
  repositoryRevisions,
  users,
  workspaceAgentProfiles,
  workspaceAgentSkills,
  visibleWorkspaceSkills,
  workspaceMemberships,
  workspaces,
} from "@werkli/database";
import {
  decryptRepositoryCredential,
  encryptRepositoryCredential,
} from "@werkli/git";
import {
  bootstrapAdministrator,
  createSession,
  sessionCookieName,
} from "@werkli/auth";
import { createApp } from "./app.js";
import { loadThreadSystemContext } from "./workbench-context.js";

const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)(
  "Platform extensions: Agents, MCP, Code Reviews, Session Analytics",
  () => {
    const encryptionKey = Buffer.alloc(32, 9).toString("base64");
    const database = createDatabase(
      url ?? "postgres://unused@localhost/unused",
    );
    let app: Awaited<ReturnType<typeof createApp>>;
    const ownerEmail = `owner-${randomUUID()}@example.test`;
    const engineerEmail = `eng-${randomUUID()}@example.test`;
    const password = "correct-horse-battery-staple";
    let ownerCookie = "";
    let engineerCookie = "";
    let workspaceId = "";
    let otherWorkspaceId = "";
    const productEmail = `product-${randomUUID()}@example.test`;

    beforeAll(async () => {
      await migrateDatabase(url!);
      await bootstrapAdministrator(database.db, ownerEmail, password);
      const [owner] = await database.db
        .select()
        .from(users)
        .where(eq(users.email, ownerEmail));
      const [engineer] = await database.db
        .insert(users)
        .values({
          name: "Engineer",
          email: engineerEmail,
          passwordHash: owner!.passwordHash,
          isAdministrator: false,
        })
        .returning();
      const [ws] = await database.db
        .insert(workspaces)
        .values({
          name: "Ext WS",
          slug: `ext-${randomUUID().slice(0, 8)}`,
          capabilities: ["core", "product", "design"],
        })
        .returning();
      const [other] = await database.db
        .insert(workspaces)
        .values({
          name: "Other WS",
          slug: `other-${randomUUID().slice(0, 8)}`,
          capabilities: ["core"],
        })
        .returning();
      workspaceId = ws!.id;
      otherWorkspaceId = other!.id;
      await database.db.insert(workspaceMemberships).values([
        { workspaceId, userId: owner!.id, roles: ["admin"] },
        { workspaceId, userId: engineer!.id, roles: ["engineer"] },
        { workspaceId: otherWorkspaceId, userId: owner!.id, roles: ["admin"] },
      ]);

      app = await createApp({
        databaseUrl: url!,
        webOrigin: "http://web.test",
        publicApiUrl: "https://api.test",
        cookieSecure: false,
        repositoryEncryptionKey: encryptionKey,
        gitForgeProviderFactory: () => {
          throw new Error("unused");
        },
        logger: false,
      });

      const ownerSession = await createSession(database.db, owner!.id);
      ownerCookie = `${sessionCookieName}=${ownerSession.token}`;
      const engineerSession = await createSession(database.db, engineer!.id);
      engineerCookie = `${sessionCookieName}=${engineerSession.token}`;
    });

    afterAll(async () => {
      await app?.close();
      if (workspaceId)
        await database.db
          .delete(workspaces)
          .where(eq(workspaces.id, workspaceId));
      if (otherWorkspaceId)
        await database.db
          .delete(workspaces)
          .where(eq(workspaces.id, otherWorkspaceId));
      await database.db.delete(users).where(eq(users.email, ownerEmail));
      await database.db.delete(users).where(eq(users.email, engineerEmail));
      await database.db.delete(users).where(eq(users.email, productEmail));
      await database.pool.end();
    });

    test("serves current avatar images within the workspace", async () => {
      const [owner] = await database.db
        .select({ id: users.id })
        .from(users)
        .where(eq(users.email, ownerEmail));
      const ownerId = owner!.id;
      const png = Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aS+kAAAAASUVORK5CYII=",
        "base64",
      );
      const updateAvatar = (avatarDataUrl: string | null) =>
        app.inject({
          method: "PATCH",
          url: "/api/account/avatar",
          headers: { cookie: ownerCookie },
          payload: { avatarDataUrl },
        });
      const readAvatar = (workspace: string, identity: string) =>
        app.inject({
          method: "GET",
          url: `/api/workspaces/${workspace}/avatars/${encodeURIComponent(identity)}`,
          headers: { cookie: engineerCookie },
        });

      expect(
        (await updateAvatar(`data:image/png;base64,${png.toString("base64")}`))
          .statusCode,
      ).toBe(200);
      try {
        for (const identity of [ownerId, ownerEmail.toUpperCase()]) {
          const response = await readAvatar(workspaceId, identity);
          expect(response.statusCode).toBe(200);
          expect(response.headers["content-type"]).toBe("image/png");
          expect(response.rawPayload).toEqual(png);
        }
        expect((await readAvatar(otherWorkspaceId, ownerId)).statusCode).toBe(
          404,
        );
        expect((await readAvatar(workspaceId, engineerEmail)).statusCode).toBe(
          404,
        );
      } finally {
        expect((await updateAvatar(null)).statusCode).toBe(200);
      }
      expect((await readAvatar(workspaceId, ownerId)).statusCode).toBe(404);
    });

    test("repository descriptions are available on demand in agent context", async () => {
      const url = "https://git.example.test/team/context.git";
      const revision = "a".repeat(40);
      const [repo] = await database.db
        .insert(repositoryConnections)
        .values({
          workspaceId,
          kind: "context",
          url,
          ref: "main",
          currentRevision: revision,
        })
        .returning();
      const threadContext = () =>
        loadThreadSystemContext(database.db, {
          workspaceId,
          thread: {
            id: repo!.id,
            branch: "feature",
            baseBranch: "main",
            storyArtifactId: null,
            storyPath: null,
          },
          latestContextRun: async () => null,
        });
      try {
        const before = await threadContext();
        const description = "Product decisions about notification preferences.";
        const saved = await app.inject({
          method: "PUT",
          url: `/api/workspaces/${workspaceId}/repositories/context/description`,
          headers: { cookie: ownerCookie },
          payload: {
            connectionId: repo!.id,
            url,
            previousDescription: null,
            description,
          },
        });
        expect(saved.statusCode).toBe(204);
        const overview = await app.inject({
          method: "POST",
          url: `/api/workspaces/${workspaceId}/mcp`,
          headers: { cookie: engineerCookie },
          payload: {
            jsonrpc: "2.0",
            id: 1,
            method: "tools/call",
            params: { name: "workspace_overview", arguments: {} },
          },
        });
        expect(overview.statusCode).toBe(200);
        expect(
          JSON.parse(overview.json().result.content[0].text).repositories,
        ).toContainEqual(
          expect.objectContaining({ kind: "context", revision, description }),
        );
        expect(await threadContext()).toBe(before);
      } finally {
        await database.db
          .delete(repositoryConnections)
          .where(eq(repositoryConnections.id, repo!.id));
      }
    });

    test("question responses require engineering access and reject duplicate or closed tasks", async () => {
      const [owner] = await database.db
        .select()
        .from(users)
        .where(eq(users.email, ownerEmail));
      const [engineer] = await database.db
        .select()
        .from(users)
        .where(eq(users.email, engineerEmail));
      const [profile] = await database.db
        .insert(workspaceAgentProfiles)
        .values({
          workspaceId: otherWorkspaceId,
          scope: "workspace_bot",
          name: "Questions",
          provider: "local",
          model: "test",
          createdByUserId: owner!.id,
        })
        .returning();
      const dir = await mkdtemp(join(tmpdir(), "workbench-question-"));
      const session = await openInteractivePiSession({
        storageDir: dir,
        worktreeDir: dir,
        model: "fixture",
        provider: "fixture",
      });
      const open = vi
        .spyOn(workbench, "getOrOpenInteractiveSession")
        .mockResolvedValue(session);
      try {
        const [thread] = await database.db
          .insert(interactiveThreads)
          .values({
            workspaceId: otherWorkspaceId,
            agentProfileId: profile!.id,
            createdByUserId: owner!.id,
            title: "Questions",
            branch: "main",
            worktreePath: dir,
            storagePath: dir,
          })
          .returning();
        const url = `/api/workspaces/${otherWorkspaceId}/workbench/threads/${thread!.id}/questions/7/respond`;
        const post = (cookie: string, payload: object) =>
          app.inject({ method: "POST", url, headers: { cookie }, payload });
        await database.db.insert(workspaceMemberships).values({
          workspaceId: otherWorkspaceId,
          userId: engineer!.id,
          roles: ["viewer"],
        });
        for (const payload of [
          { kind: "dismissed" },
          { kind: "answered", answers: [{ id: "color", values: ["blue"] }] },
        ]) {
          expect((await post(engineerCookie, payload)).statusCode).toBe(403);
        }
        expect(open).not.toHaveBeenCalled();
        const respond = vi.spyOn(session, "respond");
        for (const result of ["duplicate", "closed"] as const) {
          respond.mockResolvedValueOnce(result);
          expect(
            (await post(ownerCookie, { kind: "dismissed" })).statusCode,
          ).toBe(409);
        }
      } finally {
        open.mockRestore();
        await session.close();
        await rm(dir, { recursive: true, force: true });
        await database.db
          .delete(workspaceAgentProfiles)
          .where(eq(workspaceAgentProfiles.id, profile!.id));
        await database.db
          .delete(workspaceMemberships)
          .where(
            and(
              eq(workspaceMemberships.workspaceId, otherWorkspaceId),
              eq(workspaceMemberships.userId, engineer!.id),
            ),
          );
      }
    });

    test("story PR lookup retrieves recorded implementations beyond the feed by revision and repository URL", async () => {
      const storyPath = "context/product/stories/checkout.md";
      const storyRevision = "a".repeat(40);
      const oldRevision = "b".repeat(40);
      const otherPath = "context/product/stories/other.md";
      const branch = (number: number, slug = "checkout") =>
        `${number === 11 ? "concord" : "werkli"}/impl-${slug}-${number.toString(16).padStart(6, "0")}`;
      const requested: number[] = [];
      let merged = false;
      let ready = false;
      const head = "c".repeat(40);
      const merge = "d".repeat(40);
      const makePr = (number: number) => ({
        number,
        title: `PR ${number}`,
        draft:
          number === 1
            ? !ready
            : number === 99 || number === 98
              ? false
              : undefined,
        html_url: `https://forge.test/team/app/pulls/${number}`,
        state: merged ? "closed" : "open",
        merged: merged && number === 1,
        merge_commit_sha: merged && number === 1 ? merge : null,
        head: {
          sha: head,
          ref: number === 14 ? "changed-branch" : branch(number),
        },
        body: `Summary\n\n---\nGenerated by Concord Pi Durable (local/fixture)\nStory: \`${number === 12 ? otherPath : storyPath}\`\nContext revision: \`${number === 13 || number === 99 ? oldRevision : storyRevision}\``,
      });
      const forge = createServer((req, res) => {
        const path = req.url?.split("?")[0];
        res.writeHead(200, { "content-type": "application/json" });
        if (path?.endsWith("/pulls")) {
          res.end(
            JSON.stringify(
              Array.from({ length: 30 }, (_, i) => makePr(100 - i)),
            ),
          );
        } else {
          const number = Number(path?.split("/").at(-1));
          requested.push(number);
          res.end(JSON.stringify(makePr(number)));
        }
      });
      await new Promise<void>((resolve) =>
        forge.listen(0, "127.0.0.1", resolve),
      );
      const encrypted = encryptRepositoryCredential(
        { token: "test-token" },
        encryptionKey,
      );
      const [owner] = await database.db
        .select()
        .from(users)
        .where(eq(users.email, ownerEmail));
      const [ws] = await database.db
        .insert(workspaces)
        .values({
          name: "Story associations",
          slug: randomUUID(),
          capabilities: ["core", "product"],
        })
        .returning();
      const workspaceId = ws!.id;
      await database.db
        .insert(workspaceMemberships)
        .values({ workspaceId, userId: owner!.id, roles: ["admin"] });
      const [connection] = await database.db
        .insert(gitForgeConnections)
        .values({
          workspaceId,
          baseUrl: `http://127.0.0.1:${(forge.address() as { port: number }).port}`,
          accountId: 7,
          accountUsername: "test",
          apiTokenEncrypted: encrypted,
          webhookSecretEncrypted: encrypted,
        })
        .returning();
      try {
        const [repository] = await database.db
          .insert(repositoryConnections)
          .values({
            workspaceId,
            gitForgeConnectionId: connection!.id,
            fullName: "team/app",
            externalRepositoryId: 22,
            defaultBranch: "main",
            kind: "primary_application",
          })
          .returning();
        const record = (
          number: number,
          overrides: Record<string, unknown> = {},
          targetId = repository!.id,
        ) => ({
          workspaceId,
          targetType: "repository_connection",
          targetId,
          action: "story.implementation_pr_opened",
          requestId: randomUUID(),
          outcome: "succeeded",
          metadata: {
            storyPath,
            storyRevision,
            pullRequestNumber: number,
            pullRequestUrl: makePr(number).html_url,
            ...overrides,
          },
        });
        await database.db.insert(auditEvents).values([
          record(1),
          record(2, { storyRevision: oldRevision }),
          record(3, {
            pullRequestUrl: "https://forge.test/another/app/pulls/3",
          }),
          record(4, { storyPath: otherPath }),
          record(5, {}, randomUUID()),
          ...[11, 12, 13, 14, 15, 16, 99].map((number) => ({
            ...record(
              number,
              {},
              number === 15 ? randomUUID() : repository!.id,
            ),
            metadata: {
              pullRequestNumber: number,
              branch: branch(number, number === 16 ? "unrelated" : "checkout"),
            },
          })),
        ]);
        const [context] = await database.db
          .insert(repositoryConnections)
          .values({
            workspaceId,
            kind: "context",
            status: "current",
            currentRevision: storyRevision,
          })
          .returning();
        for (const revision of [oldRevision, storyRevision]) {
          const [run] = await database.db
            .insert(contextIndexRuns)
            .values({
              workspaceId,
              connectionId: context!.id,
              status: "completed",
              current: revision === storyRevision,
              revision,
              jobId: randomUUID(),
              completedAt: new Date(),
            })
            .returning();
          await database.db.insert(indexedContextArtifacts).values({
            runId: run!.id,
            path: storyPath,
            stableId: "checkout",
            type: "story",
            title: "Checkout",
            markdown: revision,
            authoritative: true,
            searchDocument: "Checkout",
          });
        }
        const [profile] = await database.db
          .insert(workspaceAgentProfiles)
          .values({
            workspaceId,
            scope: "workspace_bot",
            name: "Implementation",
            provider: "local",
            model: "fixture",
            createdByUserId: owner!.id,
          })
          .returning();
        await database.db.insert(interactiveThreads).values(
          [6, 7, 8, 9, 10].map((number) => ({
            workspaceId,
            createdByUserId: owner!.id,
            agentProfileId: profile!.id,
            title: `Thread ${number}`,
            branch: `thread-${number}`,
            storagePath: "unused",
            worktreePath: "unused",
            storyPath,
            storyRevision: number === 9 ? oldRevision : storyRevision,
            applicationRepositoryUrl:
              number === 10
                ? "https://forge.test/another/app.git"
                : `${connection!.baseUrl}/team/app.git`,
            pullRequestNumber: number,
            pullRequestUrl:
              number === 8
                ? "https://forge.test/another/app/pulls/8"
                : makePr(number).html_url,
          })),
        );
        const read = async (query: string) => {
          const res = await app.inject({
            url: `/api/workspaces/${workspaceId}/pull-requests${query}`,
            headers: { cookie: ownerCookie },
          });
          expect(res.statusCode, res.body).toBe(200);
          return res.json().pullRequests as {
            number: number;
            storyRevision: string | null;
          }[];
        };
        const feed = await read("");
        expect(feed).toHaveLength(30);
        expect(feed.find((pr) => pr.number === 98)).toMatchObject({
          storyPath: null,
          storyRevision: null,
        });
        expect(feed.find((pr) => pr.number === 99)).toMatchObject({
          storyPath,
          storyRevision: oldRevision,
          storyMatchesCurrent: false,
        });
        expect(requested).toEqual([]);
        for (const historical of ["", "&historical=true"]) {
          requested.length = 0;
          const prs = await read(
            `?storyPath=${storyPath}&storyRevision=${storyRevision}${historical}`,
          );
          const older = prs.filter((pr) => pr.number < 71);
          expect(older.map((pr) => pr.number).sort((a, b) => a - b)).toEqual([
            1, 6, 7, 11,
          ]);
          for (const pr of older)
            expect(pr).toMatchObject({ storyPath, storyRevision });
          expect(older.find((pr) => pr.number === 7)).toMatchObject({
            workbenchThreadId: expect.any(String),
          });
          expect(requested).not.toContain(15);
          expect(requested).not.toContain(16);
        }
        expect((await read("?include=1")).at(-1)).toMatchObject({
          number: 1,
          storyPath,
          storyRevision,
        });
        const batch = await read(
          `?storyPath=${storyPath}&storyPath=context/product/stories/other.md&storyRevision=${storyRevision}`,
        );
        expect(batch.map((pr) => pr.number)).toEqual(
          expect.arrayContaining([1, 4]),
        );
        expect(batch).toHaveLength(36);
        const historical = await read(
          `?storyPath=${storyPath}&storyRevision=${oldRevision}&historical=true`,
        );
        expect(
          historical
            .filter((pr) => pr.number < 71)
            .map((pr) => pr.number)
            .sort((a, b) => a - b),
        ).toEqual([2, 9, 13]);
        const delivery = async () => {
          const res = await app.inject({
            url: `/api/workspaces/${workspaceId}/artifact?path=${storyPath}`,
            headers: { cookie: ownerCookie },
          });
          expect(res.statusCode, res.body).toBe(200);
          return res.json().delivery;
        };
        expect(await delivery()).toMatchObject({ status: "in-progress" });
        await database.db
          .update(interactiveThreads)
          .set({ reviewHandoff: true })
          .where(eq(interactiveThreads.workspaceId, workspaceId));
        expect(await delivery()).toMatchObject({ status: "not-started" });
        await database.db
          .update(workspaces)
          .set({ capabilities: ["core", "product", "delivery"] })
          .where(eq(workspaces.id, workspaceId));
        expect(await delivery()).toMatchObject({ status: "in-progress" });
        ready = true;
        expect(await delivery()).toMatchObject({ status: "in-review" });
        merged = true;
        expect(await delivery()).toMatchObject({
          status: "in-progress",
          uncertain: true,
        });
        await database.db.insert(auditEvents).values({
          ...record(1),
          action: "pull_request.merged_in_tandem",
          metadata: {
            connectionId: repository!.id,
            sourceGeneration: 1,
            repositoryFullName: "team/app",
            pullRequestUrl: makePr(1).html_url,
            pullRequestNumber: 1,
            reviewedHead: head,
            merged: true,
            mergeCommitSha: merge,
            contextUpdated: false,
            updatedStoryPath: null,
            linkedStoryPath: storyPath,
            linkedStoryId: "checkout",
            storyOutcome: "requires_review",
          },
        });
        expect(await delivery()).toEqual({ status: "done", assignees: [] });
        await database.db
          .update(interactiveThreads)
          .set({ reviewHandoff: false })
          .where(
            and(
              eq(interactiveThreads.workspaceId, workspaceId),
              eq(interactiveThreads.pullRequestNumber, 6),
            ),
          );
        expect(await delivery()).toMatchObject({ status: "in-progress" });
      } finally {
        forge.close();
        await database.db
          .delete(workspaces)
          .where(eq(workspaces.id, workspaceId));
      }
    });

    test("returns the application merge and linked story outcomes separately", async () => {
      const storyPath = "context/product/stories/checkout.md";
      const storyRevision = "a".repeat(40);
      const mergeCommitSha = "b".repeat(40);
      const pullRequestUrl = "https://forge.test/team/app/pulls/7";
      let head = "c".repeat(40);
      let inspected = head;
      let pushDuringMerge = false;
      let mergeOnHost = false;
      const mergeTargets: string[] = [];
      let mergeStatus: string | undefined;
      let rejectMerge = true;
      let merged = false;
      let currentBlob = "changed";
      let protectedBranch = true;
      let rejectWrite = false;
      let story =
        "---\nid: story-checkout\ntype: story\ntitle: Checkout\nstatus: proposed\nowners: [Product]\ncapabilities: [product]\n---\n\n## Description\nPay at checkout.\n\n## Acceptance criteria\nCheckout records the payment.\n";
      story += "\n## Delivery";
      const original = story;
      const forge = createServer(async (req, res) => {
        res.setHeader("content-type", "application/json");
        if (req.url?.endsWith("/branches/main"))
          return void res.end(
            JSON.stringify({ name: "main", protected: protectedBranch }),
          );
        if (req.url?.endsWith("/merge_requests/7/merge")) {
          res.statusCode = 405;
          return void res.end('{"message":"405 Method Not Allowed"}');
        }
        if (req.url?.endsWith("/merge_requests/7"))
          return void res.end(
            JSON.stringify({
              iid: 7,
              web_url: pullRequestUrl,
              sha: head,
              state: "opened",
              detailed_merge_status: mergeStatus,
            }),
          );
        if (req.url === "/swagger.v1.json")
          return void res.end(
            JSON.stringify({
              definitions: {
                MergePullRequestOption: {
                  properties: { head_commit_id: { type: "string" } },
                },
              },
            }),
          );
        if (req.url?.endsWith("/merge")) {
          mergeTargets.push(req.url);
          let payload = "";
          for await (const chunk of req) payload += chunk;
          if (pushDuringMerge) head = "e".repeat(40);
          if (mergeOnHost) merged = true;
          if (
            rejectMerge ||
            merged ||
            JSON.parse(payload).head_commit_id !== head
          )
            res.statusCode = 409;
          else merged = true;
          res.end("{}");
        } else if (
          req.url?.endsWith("/pulls/7") ||
          req.url?.split("?")[0]?.endsWith("/pulls")
        ) {
          const pr = {
            number: 7,
            title: "Checkout",
            html_url: req.url.includes("team/primary")
              ? pullRequestUrl.replace("team/app", "team/primary")
              : pullRequestUrl,
            head: { sha: head, ref: "implementation" },
            state:
              merged && !req.url.includes("team/primary") ? "closed" : "open",
            merged: merged && !req.url.includes("team/primary"),
            merge_commit_sha: merged ? mergeCommitSha : null,
          };
          res.end(JSON.stringify(req.url.endsWith("/pulls/7") ? pr : [pr]));
        } else if (req.method === "PUT") {
          if (rejectWrite) res.statusCode = 409;
          else {
            let body = "";
            for await (const chunk of req) body += chunk;
            story = Buffer.from(JSON.parse(body).content, "base64").toString();
          }
          res.end("{}");
        } else {
          res.end(
            JSON.stringify({
              sha: req.url?.endsWith("ref=main") ? currentBlob : "original",
              content: Buffer.from(story).toString("base64"),
              encoding: "base64",
            }),
          );
        }
      });
      await new Promise<void>((resolve) =>
        forge.listen(0, "127.0.0.1", resolve),
      );
      const encrypted = encryptRepositoryCredential(
        { token: "fixture" },
        encryptionKey,
      );
      const [ws] = await database.db
        .insert(workspaces)
        .values({
          name: "Merge receipt",
          slug: randomUUID(),
          capabilities: ["core", "product", "delivery"],
          contextPublicationMode: "forge_review",
        })
        .returning();
      const workspaceId = ws!.id;
      try {
        const [owner] = await database.db
          .select()
          .from(users)
          .where(eq(users.email, ownerEmail));
        const [viewer] = await database.db
          .select()
          .from(users)
          .where(eq(users.email, engineerEmail));
        await database.db.insert(workspaceMemberships).values([
          { workspaceId, userId: owner!.id, roles: ["admin"] },
          { workspaceId, userId: viewer!.id, roles: ["viewer"] },
        ]);
        const [connection] = await database.db
          .insert(gitForgeConnections)
          .values({
            workspaceId,
            provider: "gitlab",
            baseUrl: `http://127.0.0.1:${(forge.address() as { port: number }).port}`,
            accountId: 7,
            accountUsername: "test",
            apiTokenEncrypted: encrypted,
            webhookSecretEncrypted: encrypted,
          })
          .returning();
        const [repo] = await database.db
          .insert(repositoryConnections)
          .values(
            (["application", "context", "primary_application"] as const).map(
              (kind, i) => ({
                workspaceId,
                kind,
                fullName: ["team/app", "team/context", "team/primary"][i],
                externalRepositoryId: i + 1,
                gitForgeConnectionId: connection!.id,
                defaultBranch: "main",
              }),
            ),
          )
          .returning();
        await database.db.insert(auditEvents).values({
          workspaceId,
          targetId: repo!.id,
          targetType: "repository_connection",
          action: "story.implementation_pr_opened",
          requestId: randomUUID(),
          outcome: "succeeded",
          metadata: {
            storyPath,
            storyRevision,
            pullRequestNumber: 7,
            pullRequestUrl,
            storyArtifactId: "story-checkout",
          },
        });
        const [discussionProfile] = await database.db
          .insert(workspaceAgentProfiles)
          .values({
            workspaceId,
            createdByUserId: owner!.id,
            scope: "workspace_bot",
            name: "Review agent",
            provider: "anthropic",
            model: "test",
          })
          .returning();
        await database.db.insert(interactiveThreads).values({
          workspaceId,
          createdByUserId: owner!.id,
          agentProfileId: discussionProfile!.id,
          applicationConnectionId: repo!.id,
          applicationSourceGeneration: 1,
          pullRequestNumber: 7,
          pullRequestUrl,
          reviewHandoff: true,
          title: "Discuss a finding",
          branch: "review-discussion",
          worktreePath: join(tmpdir(), randomUUID()),
          storagePath: join(tmpdir(), randomUUID()),
        });
        const merge = async (expectedStatus = 200, recordHostMerge = false) => {
          const response = await app.inject({
            method: "POST",
            url: `/api/workspaces/${workspaceId}/pull-requests/7/merge`,
            headers: { cookie: ownerCookie },
            payload: {
              connectionId: repo!.id,
              sourceGeneration: 1,
              recordHostMerge,
              expectedHeadRevision: inspected,
              expectedPullRequestUrl: pullRequestUrl,
            },
          });
          expect(response.statusCode, response.body).toBe(expectedStatus);
          return response.json();
        };
        expect((await merge(409)).error.message).toMatch(
          /open the merge request/i,
        );
        mergeStatus = "checking";
        expect((await merge(409)).error.message).toMatch(/try again/i);
        mergeStatus = "not_approved";
        expect((await merge(409)).error.message).toMatch(/approval/i);
        await database.db
          .update(gitForgeConnections)
          .set({ provider: "forgejo" })
          .where(eq(gitForgeConnections.id, connection!.id));
        expect((await merge(409, true)).error.code).toBe(
          "pull_request_not_merged",
        );
        expect((await merge(502)).error.code).toBe("git_forge_merge_failed");
        rejectMerge = false;
        head = "d".repeat(40);
        expect((await merge(409)).error.code).toBe("review_head_changed");
        expect(mergeTargets).toHaveLength(1);
        inspected = head;
        pushDuringMerge = true;
        expect((await merge(409)).error.code).toBe("review_head_changed");
        expect(merged).toBe(false);
        inspected = head;
        pushDuringMerge = false;
        const reviewReceipt = await merge();
        expect(mergeTargets).toEqual(
          Array(3).fill("/api/v1/repos/team/app/pulls/7/merge"),
        );
        expect(reviewReceipt).toMatchObject({
          receiptId: expect.any(Number),
          linkedStoryId: "story-checkout",
          connectionId: repo!.id,
          sourceGeneration: 1,
          repositoryFullName: "team/app",
          pullRequestUrl,
          reviewedHead: head,
        });
        expect(reviewReceipt).toMatchObject({
          merged: true,
          mergeCommitSha,
          linkedStoryPath: storyPath,
          storyOutcome: "requires_review",
        });
        const readDelivery = async (sourceGeneration = 1) => {
          const response = await app.inject({
            url: `/api/workspaces/${workspaceId}/pull-requests?delivery=true&connectionId=${repo!.id}&sourceGeneration=${sourceGeneration}`,
            headers: { cookie: engineerCookie },
          });
          expect(response.statusCode, response.body).toBe(200);
          return response.json().pullRequests;
        };
        expect(await readDelivery()).toMatchObject([
          { number: 7, mergeReceipt: reviewReceipt },
        ]);
        await database.db
          .update(auditEvents)
          .set({ metadata: sql`${auditEvents.metadata} - 'linkedStoryId'` })
          .where(eq(auditEvents.id, reviewReceipt.receiptId));
        expect(await readDelivery()).toMatchObject([
          { number: 7, mergeReceipt: reviewReceipt },
        ]);
        merged = false;
        mergeOnHost = true;
        expect(await merge()).toEqual(reviewReceipt);
        mergeOnHost = false;
        expect(story).toBe(original);
        await database.db
          .update(workspaces)
          .set({ contextPublicationMode: "direct" })
          .where(eq(workspaces.id, workspaceId));
        expect((await merge()).storyOutcome).toBe("requires_review");
        expect(story).toBe(original);
        protectedBranch = false;
        const changedReceipt = await merge();
        expect(changedReceipt.receiptId).not.toBe(reviewReceipt.receiptId);
        expect(changedReceipt).toMatchObject({
          merged: true,
          storyOutcome: "story_changed",
        });
        expect(await readDelivery()).toMatchObject([
          { number: 7, mergeReceipt: changedReceipt },
        ]);
        expect(story).toBe(original);
        story = "---\nid: *missing_anchor\n---\n";
        expect(await merge()).toMatchObject({
          merged: true,
          storyOutcome: "story_changed",
        });
        expect(story).toContain("*missing_anchor");
        story = original;
        rejectWrite = true;
        currentBlob = "original";
        expect(await merge()).toMatchObject({
          merged: true,
          storyOutcome: "write_failed",
        });
        expect(story).toBe(original);
        rejectWrite = false;
        story =
          original.slice(0, original.lastIndexOf("## Delivery")) +
          "<!-- internal notes";
        const hidden = story;
        expect((await merge()).storyOutcome).toBe("unchanged");
        expect(story).toBe(hidden);
        story = original;
        expect(await merge()).toMatchObject({
          merged: true,
          storyOutcome: "updated",
          updatedStoryPath: storyPath,
        });
        expect((await merge(200, true)).storyOutcome).toBe("updated");
        expect(story).toContain("status: active");
        expect(story).toContain("Merged PR #7");
        expect(story).toContain(pullRequestUrl);
        expect(story).toContain(mergeCommitSha);
        currentBlob = "recorded";
        const recorded = story;
        expect(await merge()).toMatchObject({
          merged: true,
          storyOutcome: "already_recorded",
        });
        expect(story).toBe(recorded);
        story = recorded.replace(`(\`${mergeCommitSha}\`) `, "");
        expect((await merge(200, true)).storyOutcome).toBe("already_recorded");
        story = recorded.replace(
          pullRequestUrl,
          "https://forge.test/old/app/pulls/7",
        );
        currentBlob = "original";
        expect((await merge()).storyOutcome).toBe("updated");
        currentBlob = "recorded";
        story = original + "\n- Merged PR #7 (`cccccccc`) on 2026-01-01\n";
        expect(await merge()).toMatchObject({
          merged: true,
          storyOutcome: "story_changed",
        });
        const [brokenContextForge] = await database.db
          .insert(gitForgeConnections)
          .values({
            workspaceId,
            managed: true,
            baseUrl: "https://context.example.test",
            accountId: 8,
            accountUsername: "context",
            apiTokenEncrypted: "invalid",
            webhookSecretEncrypted: encrypted,
          })
          .returning();
        await database.db
          .update(repositoryConnections)
          .set({ gitForgeConnectionId: brokenContextForge!.id })
          .where(
            and(
              eq(repositoryConnections.workspaceId, workspaceId),
              eq(repositoryConnections.kind, "context"),
            ),
          );
        expect(await merge()).toMatchObject({
          merged: true,
          storyOutcome: "unchanged",
        });
        await database.db
          .update(repositoryConnections)
          .set({ sourceGeneration: 2 })
          .where(eq(repositoryConnections.id, repo!.id));
        expect((await merge(409)).error.code).toBe("repository_changed");
        const legacyReceipt = {
          merged: true,
          mergeCommitSha,
          pullRequestNumber: 7,
          pullRequestUrl,
          contextUpdated: false,
          updatedStoryPath: null,
          linkedStoryPath: storyPath,
          storyOutcome: "requires_review",
        };
        const recordLegacyReceipt = () =>
          database.db.insert(auditEvents).values({
            workspaceId,
            action: "pull_request.merged_in_tandem",
            targetType: "repository_connection",
            targetId: repo!.id,
            requestId: randomUUID(),
            outcome: "succeeded",
            metadata: legacyReceipt,
          });
        await recordLegacyReceipt();
        expect(await readDelivery(2)).toMatchObject([
          { number: 7, unverifiedMergeReceipt: true },
        ]);
        await database.db.insert(repositoryRevisions).values({
          connectionId: repo!.id,
          operationId: randomUUID(),
          revision: head,
          url: pullRequestUrl.split("/pulls/")[0]!,
          ref: "main",
          sourceGeneration: 2,
          sourceTimestamp: new Date(),
        });
        await recordLegacyReceipt();
        expect(await readDelivery(2)).toMatchObject([
          { number: 7, mergeReceipt: { linkedStoryPath: storyPath } },
        ]);
        for (const suffix of ["", "/7/diff"]) {
          const stale = await app.inject({
            url: `/api/workspaces/${workspaceId}/pull-requests${suffix}?connectionId=${repo!.id}&sourceGeneration=1`,
            headers: { cookie: ownerCookie },
          });
          expect(stale.statusCode).toBe(409);
        }
        const primary = await app.inject({
          url: `/api/workspaces/${workspaceId}/pull-requests?delivery=true`,
          headers: { cookie: ownerCookie },
        });
        expect(primary.json().pullRequests[0]).toMatchObject({
          number: 7,
          url: pullRequestUrl.replace("team/app", "team/primary"),
          state: "open",
        });
        expect(primary.json().pullRequests[0].mergeReceipt).toBeUndefined();
      } finally {
        forge.close();
        await database.db
          .delete(workspaces)
          .where(eq(workspaces.id, workspaceId));
      }
    });

    test("reports PR head CI with Delivery enabled and forge outages with Delivery disabled", async () => {
      const head = "b".repeat(40);
      let available = true;
      const forge = createServer((req, res) => {
        if (!available) {
          res.writeHead(503);
          res.end();
          return;
        }
        const path = req.url?.split("?")[0];
        const json = path?.endsWith("/pulls")
          ? [
              {
                number: 2,
                title: "Changes",
                state: "open",
                head: { sha: head },
              },
            ]
          : path?.endsWith(`/commits/${head}/status`)
            ? {
                sha: head,
                state: "pending",
                total_count: 1,
                statuses: [{ status: "pending" }],
              }
            : null;
        res.writeHead(json && req.method === "GET" ? 200 : 404, {
          "content-type": "application/json",
        });
        res.end(JSON.stringify(json));
      });
      await new Promise<void>((resolve) =>
        forge.listen(0, "127.0.0.1", resolve),
      );
      const [ws] = await database.db
        .insert(workspaces)
        .values({
          name: "Delivery",
          slug: randomUUID(),
          capabilities: ["core", "delivery"],
        })
        .returning();
      const root = `/api/workspaces/${ws!.id}`;
      const headers = { cookie: ownerCookie };
      try {
        const [owner] = await database.db
          .select()
          .from(users)
          .where(eq(users.email, ownerEmail));
        const [viewer] = await database.db
          .select()
          .from(users)
          .where(eq(users.email, engineerEmail));
        await database.db.insert(workspaceMemberships).values([
          { workspaceId: ws!.id, userId: owner!.id, roles: ["admin"] },
          { workspaceId: ws!.id, userId: viewer!.id, roles: ["viewer"] },
        ]);
        const encrypted = encryptRepositoryCredential(
          { token: "test-token" },
          encryptionKey,
        );
        const [connection] = await database.db
          .insert(gitForgeConnections)
          .values({
            workspaceId: ws!.id,
            baseUrl: `http://127.0.0.1:${(forge.address() as { port: number }).port}`,
            accountId: 7,
            accountUsername: "test",
            apiTokenEncrypted: encrypted,
            webhookSecretEncrypted: encrypted,
          })
          .returning();
        await database.db.insert(repositoryConnections).values({
          workspaceId: ws!.id,
          gitForgeConnectionId: connection!.id,
          fullName: "team/app",
          externalRepositoryId: 22,
          defaultBranch: "main",
          kind: "primary_application",
        });
        const read = () =>
          app.inject({
            url: `${root}/pull-requests?delivery=true`,
            headers: { cookie: engineerCookie },
          });
        const details = await read();
        expect(details.statusCode, details.body).toBe(200);
        expect(details.json()).toMatchObject({
          pullRequests: [{ headSha: head, commitStatus: "pending" }],
          delivery: { unavailable: false },
        });
        expect(details.json().delivery).not.toHaveProperty("issueLinks");
        expect(
          (
            await app.inject({
              method: "POST",
              url: `${root}/delivery/issue-links`,
              headers,
            })
          ).statusCode,
        ).toBe(404);
        expect(
          (
            await app.inject({
              method: "DELETE",
              url: `${root}/delivery/issue-links/${randomUUID()}`,
              headers,
            })
          ).statusCode,
        ).toBe(404);
        await database.db
          .update(workspaces)
          .set({ capabilities: ["core"] })
          .where(eq(workspaces.id, ws!.id));
        expect((await read()).statusCode).toBe(403);
        available = false;
        const unavailable = await app.inject({
          url: `${root}/pull-requests`,
          headers: { cookie: engineerCookie },
        });
        expect(unavailable.statusCode).toBe(200);
        expect(unavailable.json()).toMatchObject({
          pullRequests: [],
          delivery: { unavailable: true },
        });
      } finally {
        forge.close();
        await database.db.delete(workspaces).where(eq(workspaces.id, ws!.id));
      }
    });

    test("renames, settles, reopens, and deletes workbench threads", async () => {
      const [owner] = await database.db
        .select()
        .from(users)
        .where(eq(users.email, ownerEmail));
      const [engineer] = await database.db
        .select()
        .from(users)
        .where(eq(users.email, engineerEmail));
      const [profile] = await database.db
        .insert(workspaceAgentProfiles)
        .values({
          workspaceId: otherWorkspaceId,
          scope: "workspace_bot",
          name: "Lifecycle",
          provider: "local",
          model: "test",
          createdByUserId: owner!.id,
        })
        .returning();
      const dir = await mkdtemp(join(tmpdir(), "workbench-lifecycle-"));
      vi.stubEnv("WERKLI_WORKTREE_ROOT", dir);
      vi.stubEnv("AGENTSVIEW_WORKSPACE_ID", otherWorkspaceId);
      try {
        await database.db.insert(workspaceMemberships).values({
          workspaceId: otherWorkspaceId,
          userId: engineer!.id,
          roles: ["viewer"],
        });
        const [thread] = await database.db
          .insert(interactiveThreads)
          .values({
            workspaceId: otherWorkspaceId,
            agentProfileId: profile!.id,
            createdByUserId: owner!.id,
            title: "Original title",
            branch: "concord/impl-original",
            worktreePath: join(dir, "wt"),
            storagePath: join(dir, "storage"),
          })
          .returning();
        const url = `/api/workspaces/${otherWorkspaceId}/workbench/threads/${thread!.id}`;
        const archive = join(dir, "scoped-agentsview", otherWorkspaceId);
        const transcript = join(archive, `${thread!.id}.jsonl`);
        await mkdir(archive, { recursive: true });
        await writeFile(
          transcript,
          `${JSON.stringify({ type: "session", id: thread!.id, name: thread!.title })}\n`,
        );

        expect(
          (
            await app.inject({
              method: "PATCH",
              url,
              headers: { cookie: engineerCookie },
              payload: { status: "settled" },
            })
          ).statusCode,
        ).toBe(403);
        expect(
          (
            await app.inject({
              method: "DELETE",
              url,
              headers: { cookie: engineerCookie },
            })
          ).statusCode,
        ).toBe(403);

        expect(
          (
            await app.inject({
              method: "PATCH",
              url,
              headers: { cookie: ownerCookie },
              payload: {},
            })
          ).statusCode,
        ).toBe(400);

        const renamed = await app.inject({
          method: "PATCH",
          url,
          headers: { cookie: ownerCookie },
          payload: { title: "Renamed thread" },
        });
        expect(renamed.statusCode, renamed.body).toBe(200);
        expect(renamed.json()).toMatchObject({
          id: thread!.id,
          title: "Renamed thread",
          status: "active",
          permissionMode: "supervised",
        });
        await vi.waitFor(async () =>
          expect(JSON.parse(await readFile(transcript, "utf8")).name).toBe(
            "Renamed thread",
          ),
        );

        const fullAccess = await app.inject({
          method: "PATCH",
          url,
          headers: { cookie: ownerCookie },
          payload: { permissionMode: "full_access" },
        });
        expect(fullAccess.statusCode, fullAccess.body).toBe(200);
        expect(fullAccess.json()).toMatchObject({
          id: thread!.id,
          permissionMode: "full_access",
        });

        const backToSupervised = await app.inject({
          method: "PATCH",
          url,
          headers: { cookie: ownerCookie },
          payload: { permissionMode: "supervised" },
        });
        expect(backToSupervised.statusCode, backToSupervised.body).toBe(200);
        expect(backToSupervised.json()).toMatchObject({
          id: thread!.id,
          permissionMode: "supervised",
        });

        for (const status of ["settled", "active"] as const) {
          const response = await app.inject({
            method: "PATCH",
            url,
            headers: { cookie: ownerCookie },
            payload: { status },
          });
          expect(response.statusCode, response.body).toBe(200);
          expect(response.json()).toMatchObject({ id: thread!.id, status });
          if (status === "settled") {
            const changeMode = await app.inject({
              method: "PATCH",
              url,
              headers: { cookie: ownerCookie },
              payload: { permissionMode: "full_access" },
            });
            expect(changeMode.statusCode).toBe(409);
          }
        }
        const statusChanges = await database.db
          .select()
          .from(auditEvents)
          .where(
            and(
              eq(auditEvents.targetId, thread!.id),
              eq(auditEvents.action, "workbench.thread_status_changed"),
            ),
          );
        expect(statusChanges).toHaveLength(2);
        expect(statusChanges).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              actorId: owner!.id,
              metadata: { oldStatus: "active", newStatus: "settled" },
            }),
            expect.objectContaining({
              actorId: owner!.id,
              metadata: { oldStatus: "settled", newStatus: "active" },
            }),
          ]),
        );

        const archived = await app.inject({
          method: "PATCH",
          url,
          headers: { cookie: ownerCookie },
          payload: { status: "archived" },
        });
        expect(archived.statusCode, archived.body).toBe(400);

        const wsDefaultUpdated = await app.inject({
          method: "PATCH",
          url: `/api/workspaces/${otherWorkspaceId}`,
          headers: { cookie: ownerCookie },
          payload: { workbenchPermissionMode: "full_access" },
        });
        expect(wsDefaultUpdated.statusCode, wsDefaultUpdated.body).toBe(200);
        expect(wsDefaultUpdated.json()).toMatchObject({
          id: otherWorkspaceId,
          workbenchPermissionMode: "full_access",
        });
        await app.inject({
          method: "PATCH",
          url: `/api/workspaces/${otherWorkspaceId}`,
          headers: { cookie: ownerCookie },
          payload: { workbenchPermissionMode: "supervised" },
        });

        await database.db
          .update(interactiveThreads)
          .set({ status: "merged" })
          .where(eq(interactiveThreads.id, thread!.id));
        for (const status of ["settled", "active"] as const) {
          expect(
            (
              await app.inject({
                method: "PATCH",
                url,
                headers: { cookie: ownerCookie },
                payload: { status },
              })
            ).statusCode,
          ).toBe(409);
        }

        const deleted = await app.inject({
          method: "DELETE",
          url,
          headers: { cookie: ownerCookie },
        });
        expect(deleted.statusCode, deleted.body).toBe(204);

        const remaining = await database.db
          .select()
          .from(interactiveThreads)
          .where(eq(interactiveThreads.id, thread!.id));
        expect(remaining).toHaveLength(0);
      } finally {
        vi.unstubAllEnvs();
        await rm(dir, { recursive: true, force: true });
        await database.db
          .delete(workspaceAgentProfiles)
          .where(eq(workspaceAgentProfiles.id, profile!.id));
        await database.db
          .delete(workspaceMemberships)
          .where(
            and(
              eq(workspaceMemberships.workspaceId, otherWorkspaceId),
              eq(workspaceMemberships.userId, engineer!.id),
            ),
          );
      }
    });

    test("personal agent writes wait for account deletion and cannot restore credentials", async () => {
      const [writer] = await database.db
        .insert(users)
        .values({
          name: "Writer",
          email: `${randomUUID()}@example.test`,
        })
        .returning();
      const userId = writer!.id;
      await database.db
        .insert(workspaceMemberships)
        .values({ workspaceId, userId, roles: ["engineer"] });
      const headers = {
        cookie: `${sessionCookieName}=${(await createSession(database.db, userId)).token}`,
      };
      const url = `/api/workspaces/${workspaceId}/agents`;
      const create = (name: string) =>
        app.inject({
          method: "POST",
          url,
          headers,
          payload: {
            name,
            scope: "user_agent",
            provider: "openrouter",
            model: "openai/gpt-5",
            credential: "secret",
          },
        });
      const profile = await create("Original");
      expect(profile.statusCode).toBe(201);
      const pending = await database.db.transaction(async (tx) => {
        const [blocker] = (
          await tx.execute<{ pid: number }>(sql`select pg_backend_pid() as pid`)
        ).rows;
        const now = new Date();
        await tx
          .update(users)
          .set({ name: "Ghost", deletedAt: now, deactivatedAt: now })
          .where(eq(users.id, userId));
        await tx
          .update(workspaceAgentProfiles)
          .set({ encryptedCredential: null, enabled: false })
          .where(eq(workspaceAgentProfiles.ownerUserId, userId));
        const writes = [
          create("New").then((response) => response.statusCode),
          app
            .inject({
              method: "PATCH",
              url: `${url}/${profile.json().id}`,
              headers,
              payload: { name: "Changed" },
            })
            .then((response) => response.statusCode),
        ];
        await expect
          .poll(
            async () =>
              (
                await database.pool.query(
                  "select pid from pg_stat_activity where $1 = any(pg_blocking_pids(pid))",
                  [blocker!.pid],
                )
              ).rowCount,
          )
          .toBe(2);
        return writes;
      });
      expect(await Promise.all(pending)).toEqual([401, 401]);
      expect(
        await database.db
          .select()
          .from(workspaceAgentProfiles)
          .where(eq(workspaceAgentProfiles.ownerUserId, userId)),
      ).toMatchObject([
        { name: "Original", enabled: false, encryptedCredential: null },
      ]);
      await database.db.delete(users).where(eq(users.id, userId));
    });

    test("manages workspace bot and user-specific agents with encrypted credentials and cross-user isolation", async () => {
      // Engineer cannot create workspace_bot
      const forbiddenBot = await app.inject({
        method: "POST",
        url: `/api/workspaces/${workspaceId}/agents`,
        headers: { cookie: engineerCookie },
        payload: {
          scope: "workspace_bot",
          name: "Bot",
          provider: "anthropic",
          model: "claude-sonnet",
          credential: "sk-bot-secret",
        },
      });
      expect(forbiddenBot.statusCode).toBe(403);

      // Owner creates workspace_bot
      const createdBot = await app.inject({
        method: "POST",
        url: `/api/workspaces/${workspaceId}/agents`,
        headers: { cookie: ownerCookie },
        payload: {
          scope: "workspace_bot",
          name: "Workspace Bot",
          provider: "anthropic",
          model: "claude-sonnet",
          credential: "sk-bot-secret",
        },
      });
      expect(createdBot.statusCode).toBe(201);
      const bot = createdBot.json();
      expect(bot.hasCredential).toBe(true);
      expect(JSON.stringify(bot)).not.toContain("sk-bot-secret");

      // Verify encrypted at rest
      const [storedBot] = await database.db
        .select()
        .from(workspaceAgentProfiles)
        .where(eq(workspaceAgentProfiles.id, bot.id));
      expect(
        decryptRepositoryCredential(
          storedBot!.encryptedCredential!,
          encryptionKey,
        ).token,
      ).toBe("sk-bot-secret");

      // Engineer creates personal user_agent
      const createdPersonal = await app.inject({
        method: "POST",
        url: `/api/workspaces/${workspaceId}/agents`,
        headers: { cookie: engineerCookie },
        payload: {
          scope: "user_agent",
          name: "My Personal Agent",
          provider: "openrouter",
          model: "openai/gpt-5",
          credential: "sk-user-secret",
        },
      });
      expect(createdPersonal.statusCode).toBe(201);
      const personal = createdPersonal.json();

      // Owner sees workspace_bot, but NEVER engineer's personal agent
      const ownerList = await app.inject({
        method: "GET",
        url: `/api/workspaces/${workspaceId}/agents`,
        headers: { cookie: ownerCookie },
      });
      expect(ownerList.statusCode).toBe(200);
      expect(ownerList.json().map((a: { id: string }) => a.id)).toEqual([
        bot.id,
      ]);

      // Engineer sees both workspace_bot and their own personal agent
      const engList = await app.inject({
        method: "GET",
        url: `/api/workspaces/${workspaceId}/agents`,
        headers: { cookie: engineerCookie },
      });
      expect(engList.statusCode).toBe(200);
      expect(engList.json().map((a: { id: string }) => a.id)).toEqual([
        personal.id,
        bot.id,
      ]);

      // Owner cannot edit or delete engineer's personal agent
      const ownerDeletePersonal = await app.inject({
        method: "DELETE",
        url: `/api/workspaces/${workspaceId}/agents/${personal.id}`,
        headers: { cookie: ownerCookie },
      });
      expect(ownerDeletePersonal.statusCode).toBe(404);
    });

    test("accounts for repeated provider calls and restricts workspace and personal usage independently", async () => {
      const [engineer] = await database.db
        .select()
        .from(users)
        .where(eq(users.email, engineerEmail));
      const runId = randomUUID();
      await database.db.insert(analysisSessions).values({
        id: runId,
        workspaceId,
        requestedByUserId: engineer!.id,
        operationId: randomUUID(),
        origin: { kind: "task", taskId: "usage" },
        instruction: "Review usage",
        capabilities: ["core"],
        executionProvenance: {
          agent: "pi-durable",
          adapter: "pi-durable",
          provider: "local",
          model: "test",
        },
      });
      const bot = { id: randomUUID(), workspaceId, ownerUserId: null };
      const save = recordProfileUsage(database.db, bot, "analysis", runId);
      const report = {
        callId: randomUUID(),
        revision: 1,
        cacheReadTokens: null,
        cacheWriteTokens: null,
        provider: "local",
        model: "test",
        inputTokens: 5,
        outputTokens: 0,
        costUsd: 0,
      };
      await save(report);
      await save({
        ...report,
        revision: 3,
        inputTokens: 10,
        cacheReadTokens: 4,
        cacheWriteTokens: 0,
      });
      await save({ ...report, revision: 3, inputTokens: 99 });
      await save({ ...report, revision: 2, outputTokens: 99, costUsd: 99 });
      await expect(
        recordProfileUsage(
          database.db,
          { ...bot, workspaceId: otherWorkspaceId },
          "analysis",
          runId,
        )({ ...report, revision: 4 }),
      ).rejects.toThrow();
      await save({
        ...report,
        callId: randomUUID(),
        costUsd: null,
        outputTokens: null,
      });
      await recordProfileUsage(
        database.db,
        { ...bot, ownerUserId: engineer!.id },
        "workbench",
        runId,
      )({ ...report, callId: randomUUID() });
      await recordProfileUsage(
        database.db,
        { ...bot, workspaceId: otherWorkspaceId },
        "analysis",
        runId,
      )({ ...report, callId: randomUUID() });

      const endpoint = `/api/workspaces/${workspaceId}/ai-usage`;
      const get = (scope: string, cookie: string, id?: string) =>
        app.inject({
          url: `${endpoint}?scope=${scope}${id ? `&runId=${id}` : ""}`,
          headers: { cookie },
        });
      const workspace = await get("workspace_bot", ownerCookie, runId);
      expect(workspace.statusCode, workspace.body).toBe(200);
      expect(workspace.json()).toMatchObject({
        totals: {
          calls: 2,
          inputTokens: 15,
          cacheReadTokens: 4,
          cacheWriteTokens: 0,
          missingCacheRead: 1,
          missingCacheWrite: 1,
          outputTokens: 0,
          missingOutput: 1,
          costUsd: 0,
          missingCost: 1,
        },
        runs: [{ runId, kind: "analysis", calls: 2, models: ["local/test"] }],
      });
      expect(
        (await get("workspace_bot", ownerCookie, randomUUID())).json(),
      ).toMatchObject({ totals: { calls: 0, costUsd: null }, runs: [] });
      expect((await get("workspace_bot", engineerCookie)).statusCode).toBe(403);
      expect((await get("user_agent", engineerCookie)).json()).toMatchObject({
        totals: { calls: 1, costUsd: 0, missingCost: 0 },
        runs: [{ kind: "workbench" }],
      });
      expect((await get("user_agent", ownerCookie)).json().runs).toEqual([]);
      expect(
        (
          await app.inject({
            url: `${endpoint.replace(workspaceId, otherWorkspaceId)}?scope=user_agent`,
            headers: { cookie: engineerCookie },
          })
        ).statusCode,
      ).toBe(404);
      expect((await get("workspace_bot", "")).statusCode).toBe(401);
      await database.db
        .delete(analysisSessions)
        .where(eq(analysisSessions.id, runId));
    });

    test("AI mockups read design guidance at the story pin and recheck it before writing", async () => {
      const revision = "c".repeat(40);
      const newRevision = "d".repeat(40);
      const [owner] = await database.db
        .select()
        .from(users)
        .where(eq(users.email, ownerEmail));
      const [profile] = await database.db
        .insert(workspaceAgentProfiles)
        .values({
          workspaceId,
          name: "Mockup designer",
          scope: "workspace_bot",
          provider: "local",
          model: "test",
          createdByUserId: owner!.id,
        })
        .returning();
      const [repo] = await database.db
        .insert(repositoryConnections)
        .values({
          workspaceId,
          kind: "context",
          url: "https://design.test/context.git",
          ref: "main",
          currentRevision: revision,
          status: "current",
        })
        .returning();
      const [run] = await database.db
        .insert(contextIndexRuns)
        .values({
          workspaceId,
          connectionId: repo!.id,
          revision,
          current: true,
          status: "completed",
          jobId: randomUUID(),
        })
        .returning();
      await database.db.insert(indexedContextArtifacts).values({
        runId: run!.id,
        type: "story",
        stableId: "refund",
        path: "stories/refund.md",
        markdown: "Confirm the refund.",
        authoritative: true,
        searchDocument: "refund",
      });
      const catalog = new ContextSkills(
        workspaceId,
        repo!.id,
        [],
        new Date().toISOString(),
      );
      catalog.save({
        name: "Labels",
        description: "",
        enabled: true,
        useCases: ["design"],
        instructions: "Label every refund action.",
      });
      catalog.save({
        name: "Review",
        description: "",
        enabled: true,
        useCases: ["review"],
        instructions: "Review-only rule.",
      });
      const snapshot = vi.fn(
        async ({ revision: pin }: { revision: string }) => ({
          revision: pin,
          files: [
            { path: "DESIGN.md", content: "Use the workspace palette." },
            ...[...catalog.writes].map(([path, content]) => ({
              path,
              content,
            })),
          ],
        }),
      );
      const designApp = await createApp({
        repositoryEncryptionKey: encryptionKey,
        databaseUrl: url!,
        webOrigin: "http://web.test",
        cookieSecure: false,
        logger: false,
        repositorySnapshotReader: snapshot,
        skillResolver: async () => ({
          revision: newRevision,
          sourceTimestamp: new Date().toISOString(),
        }),
      });
      const model = vi
        .spyOn(piDurable, "generateModelText")
        .mockImplementation(async () => {
          await database.db
            .update(repositoryConnections)
            .set({ currentRevision: newRevision })
            .where(eq(repositoryConnections.id, repo!.id));
          return "{}";
        });
      try {
        const response = await designApp.inject({
          method: "POST",
          url: `/api/workspaces/${workspaceId}/stories/refund/penpot-mockup`,
          headers: { cookie: ownerCookie },
          payload: {
            artifactRevision: revision,
            agentProfileId: profile!.id,
            sourceId: randomUUID(),
          },
        });
        expect(snapshot).toHaveBeenCalledWith(
          expect.objectContaining({ guidanceRepositoryId: repo!.id, revision }),
        );
        const prompt = model.mock.calls[0]?.[0].prompt;
        expect(prompt).toContain("Confirm the refund.");
        expect(prompt).toContain("Use the workspace palette.");
        expect(prompt).toContain("Label every refund action.");
        expect(prompt).not.toContain("Review-only rule.");
        expect(response.statusCode, response.body).toBe(409);
        expect(response.json().error.code).toBe(
          "artifact_revision_unavailable",
        );
      } finally {
        model.mockRestore();
        await designApp.close();
        await database.db
          .delete(repositoryConnections)
          .where(eq(repositoryConnections.id, repo!.id));
        await database.db
          .delete(workspaceAgentProfiles)
          .where(eq(workspaceAgentProfiles.id, profile!.id));
      }
    });

    test("a second member can read the recovered mockup after snapshot storage fails", async () => {
      const artifactRevision = "c".repeat(40);
      const storyArtifactId = "mockup-story";
      const root = `/api/workspaces/${workspaceId}/stories/${storyArtifactId}`;
      const headers = { cookie: ownerCookie };
      const [repo] = await database.db
        .insert(repositoryConnections)
        .values({
          workspaceId,
          kind: "context",
          currentRevision: artifactRevision,
          status: "current",
        })
        .returning();
      const [run] = await database.db
        .insert(contextIndexRuns)
        .values({
          workspaceId,
          connectionId: repo!.id,
          revision: artifactRevision,
          status: "completed",
          current: true,
          jobId: randomUUID(),
        })
        .returning();
      await database.db.insert(indexedContextArtifacts).values({
        runId: run!.id,
        path: "stories/mockup-story.md",
        type: "story",
        stableId: storyArtifactId,
        markdown: "A refund",
        authoritative: true,
        searchDocument: "refund",
      });
      const [connection] = await database.db
        .insert(penpotConnections)
        .values({
          workspaceId,
          baseUrl: "https://design.test",
          accountId: randomUUID(),
          accountName: "Designer",
          apiTokenEncrypted: encryptRepositoryCredential(
            { token: "fixture" },
            encryptionKey,
          ),
        })
        .returning();
      const sources = await database.db
        .insert(penpotSources)
        .values(
          ["First", "Second"].map((name) => ({
            connectionId: connection!.id,
            fileId: randomUUID(),
            name,
          })),
        )
        .returning();
      const target = sources[1]!;
      const pageId = randomUUID();
      const objects: Record<
        string,
        { id: string; type: string; name: string }
      > = {};
      const pathRoot = `/api/workspaces/${workspaceId}/stories/${encodeURIComponent("stories/mockup-story.md")}`;
      let rejectWrite = false;
      let loseWriteResponse = false;
      const writes: string[] = [];
      const rpc = vi
        .spyOn(globalThis, "fetch")
        .mockImplementation(async (url, init) => {
          const body = JSON.parse(String(init?.body));
          expect(body.id).toBe(target.fileId);
          if (String(url).endsWith("/update-file")) {
            if (rejectWrite) return Response.json({}, { status: 403 });
            writes.push(body.id);
            for (const change of body.changes) {
              if (change.type === "del-obj") delete objects[change.id];
              else objects[change.id] = change.obj;
            }
            if (loseWriteResponse)
              throw new Error("connection closed after update");
            return Response.json({ revn: 2 });
          }
          return Response.json({
            id: target.fileId,
            name: target.name,
            projectId: target.fileId,
            revn: writes.length + 1,
            vern: 1,
            version: 1,
            modifiedAt: "2026-01-01T00:00:00Z",
            data: {
              pages: [pageId],
              pagesIndex: { [pageId]: { id: pageId, name: "Page", objects } },
            },
          });
        });
      const dir = await mkdtemp(join(tmpdir(), "mockup-storage-"));
      try {
        const blocked = join(dir, "file");
        await writeFile(blocked, "blocked");
        vi.stubEnv("WERKLI_ARTIFACT_DIR", blocked);
        const generate = (revision: string, replaceBoardId?: string) =>
          app.inject({
            method: "POST",
            url: `${pathRoot}/penpot-mockup`,
            headers,
            payload: {
              sourceId: target.id,
              artifactRevision: revision,
              replaceBoardId,
              board: {
                name: "Refund confirmation",
                width: 400,
                height: 300,
                fill: "#ffffff",
                elements: [
                  {
                    kind: "text",
                    name: "Title",
                    text: "Refund",
                    x: 20,
                    y: 20,
                    width: 100,
                    height: 30,
                    fill: "#000000",
                  },
                ],
              },
            },
          });
        expect((await generate("b".repeat(40))).statusCode).toBe(409);
        expect(rpc).not.toHaveBeenCalled();
        const created = await generate(artifactRevision);
        expect(created.statusCode, created.body).toBe(201);
        const { boardId, resultId } = created.json();
        expect(created.json()).toMatchObject({
          sourceId: target.id,
          fileId: target.fileId,
          snapshotId: null,
          linkId: null,
        });
        const read = async () =>
          (
            await app.inject({
              url: `${root}/design-links`,
              headers: { cookie: engineerCookie },
            })
          ).json();
        expect((await read()).links).toMatchObject([
          {
            id: resultId,
            penpotObjectId: boardId,
            artifactRevision,
            mockupSnapshotPending: true,
          },
        ]);
        vi.stubEnv("WERKLI_ARTIFACT_DIR", dir);
        vi.stubEnv("WERKLI_STORAGE_WARNINGS", "true");
        const captures = join(dir, "workspaces", workspaceId);
        await mkdir(captures, { recursive: true });
        const capture = join(captures, "capture");
        await writeFile(capture, "");
        await truncate(capture, 1_000_000_001);
        const usage = async () =>
          (
            await app.inject({
              method: "GET",
              url: `/api/workspaces/${workspaceId}/storage`,
              headers,
            })
          ).json();
        expect(await usage()).toEqual({
          bytes: 1_000_000_001,
          warning: "reached",
        });
        const complete = () =>
          app.inject({
            method: "POST",
            url: `${pathRoot}/penpot-mockup/${resultId}/complete`,
            headers,
          });
        const completed = await complete();
        expect(completed.statusCode, completed.body).toBe(200);
        const { snapshotId } = completed.json();
        const stored = await usage();
        expect(stored.bytes).toBeGreaterThan(1_000_000_001);
        expect((await complete()).json()).toEqual({ snapshotId });
        expect(await usage()).toEqual(stored);
        expect((await read()).links).toMatchObject([
          {
            penpotSourceId: target.id,
            penpotObjectId: boardId,
            pinnedSnapshotId: snapshotId,
            artifactRevision,
            mockupSnapshotPending: false,
          },
        ]);
        expect(writes).toEqual([target.fileId]);
        const modelFailure = vi
          .spyOn(piDurable, "generateModelText")
          .mockRejectedValueOnce(new Error("Provider unavailable"));
        const fallback = await app.inject({
          method: "POST",
          url: `${pathRoot}/penpot-mockup`,
          headers,
          payload: {
            sourceId: target.id,
            artifactRevision,
            replaceBoardId: boardId,
          },
        });
        modelFailure.mockRestore();
        expect(fallback.statusCode, fallback.body).toBe(409);
        expect(fallback.json().error.code).toBe(
          "mockup_replacement_needs_model",
        );
        expect(writes).toEqual([target.fileId]);
        await database.db
          .update(storyDesignLinks)
          .set({
            storyArtifactId: "stories/mockup-story.md",
            mockupSourceGeneration: null,
          })
          .where(eq(storyDesignLinks.id, resultId));
        const history = await app.inject({
          url: `/api/workspaces/${workspaceId}/penpot/sources/${target.id}/snapshots`,
          headers,
        });
        expect(history.statusCode, history.body).toBe(200);
        expect(history.json().linkedArtifacts).toContainEqual(
          expect.objectContaining({
            artifactId: storyArtifactId,
            objectId: boardId,
            snapshotId,
          }),
        );
        const designs = await app.inject({
          method: "POST",
          url: `/api/workspaces/${workspaceId}/mcp`,
          headers,
          payload: {
            jsonrpc: "2.0",
            id: 1,
            method: "tools/call",
            params: {
              name: "list_penpot_designs",
              arguments: { storyArtifactId },
            },
          },
        });
        expect(
          JSON.parse(designs.json().result.content[0].text).storyLinks,
        ).toMatchObject([{ id: resultId, pinnedSnapshotId: snapshotId }]);
        const repinLatest = () =>
          app.inject({
            method: "POST",
            url: `${root}/design-links`,
            headers,
            payload: {
              artifactRevision,
              penpotSourceId: target.id,
              penpotObjectId: boardId,
              snapshotId,
            },
          });
        const repin = await repinLatest();
        expect(repin.statusCode, repin.body).toBe(201);
        expect(repin.json().id).toBe(resultId);
        expect((await read()).links).toHaveLength(1);
        const [original] = await database.db
          .select()
          .from(storyDesignLinks)
          .where(eq(storyDesignLinks.id, resultId));
        await database.db.insert(storyDesignLinks).values({
          ...original!,
          id: randomUUID(),
          storyArtifactId: "stories/mockup-story.md",
          pinnedSnapshotId: null,
        });
        expect((await repinLatest()).json().id).toBe(resultId);
        expect((await read()).links).toMatchObject([
          { id: resultId, pinnedSnapshotId: snapshotId },
        ]);
        await database.db
          .update(storyDesignLinks)
          .set({ mockupSourceGeneration: 1000 })
          .where(eq(storyDesignLinks.id, resultId));
        const staleReceipt = await repinLatest();
        expect(staleReceipt.statusCode).toBe(409);
        expect(staleReceipt.json().error.code).toBe("penpot_source_changed");
        const staleReplacement = await generate(artifactRevision, boardId);
        expect(staleReplacement.statusCode).toBe(409);
        expect(staleReplacement.json().error.code).toBe(
          "penpot_source_changed",
        );
        expect(writes).toEqual([target.fileId]);
        expect((await read()).links).toMatchObject([
          { id: resultId, pinnedSnapshotId: snapshotId },
        ]);
        await database.db
          .update(storyDesignLinks)
          .set({ mockupSourceGeneration: null })
          .where(eq(storyDesignLinks.id, resultId));
        const replacement = await generate(artifactRevision, boardId);
        expect(replacement.statusCode, replacement.body).toBe(201);
        const next = replacement.json();
        expect(next.boardId).not.toBe(boardId);
        expect(next.snapshotId).toBeTruthy();
        expect((await read()).links).toMatchObject([
          {
            penpotObjectId: next.boardId,
            pinnedSnapshotId: next.snapshotId,
            unavailable: false,
          },
        ]);
        expect(
          (
            await app.inject({ url: `${pathRoot}/design-links`, headers })
          ).json().links,
        ).toMatchObject([{ penpotObjectId: next.boardId }]);
        expect(writes).toEqual([target.fileId, target.fileId]);
        loseWriteResponse = true;
        vi.stubEnv("WERKLI_ARTIFACT_DIR", blocked);
        const ambiguous = await generate(artifactRevision);
        expect(ambiguous.json()).toMatchObject({
          boardWriteConfirmed: false,
          snapshotId: null,
        });
        const uncertain = ambiguous.json();
        expect((await read()).links).toContainEqual(
          expect.objectContaining({
            id: uncertain.resultId,
            penpotObjectId: uncertain.boardId,
            mockupWriteUnconfirmed: true,
          }),
        );
        vi.stubEnv("WERKLI_ARTIFACT_DIR", dir);
        const recovered = await app.inject({
          method: "POST",
          url: `${root}/penpot-mockup/${uncertain.resultId}/complete`,
          headers,
        });
        expect(recovered.statusCode, recovered.body).toBe(200);
        expect((await read()).links).toContainEqual(
          expect.objectContaining({
            id: uncertain.resultId,
            pinnedSnapshotId: recovered.json().snapshotId,
            mockupWriteUnconfirmed: false,
          }),
        );
        expect(writes).toHaveLength(3);
        rejectWrite = true;
        const rejected = await generate(artifactRevision);
        expect(rejected.statusCode).toBe(409);
        expect(rejected.json().error.code).toBe("penpot_write_rejected");
        expect((await read()).links).toHaveLength(2);
        const unlink = () =>
          app.inject({
            method: "DELETE",
            url: `${pathRoot}/design-links/${uncertain.resultId}`,
            headers,
          });
        expect((await unlink()).json()).toEqual({ deleted: true });
        expect((await read()).links).toHaveLength(1);
        expect((await unlink()).statusCode).toBe(404);
        const unlinkAudits = await database.db
          .select({ email: users.email })
          .from(auditEvents)
          .innerJoin(users, eq(users.id, auditEvents.actorId))
          .where(
            and(
              eq(auditEvents.targetId, uncertain.resultId),
              eq(auditEvents.action, "design_mapping.unlinked"),
            ),
          );
        expect(unlinkAudits).toEqual([{ email: ownerEmail }]);
        rejectWrite = false;
        loseWriteResponse = false;
        const unlinked = await generate(artifactRevision, uncertain.boardId);
        expect(unlinked.statusCode, unlinked.body).toBe(409);
        expect(unlinked.json().error.code).toBe("mockup_predecessor_unlinked");
        expect(writes).toHaveLength(3);
        const overview = await app.inject({
          method: "POST",
          url: `/api/workspaces/${workspaceId}/mcp`,
          headers,
          payload: {
            jsonrpc: "2.0",
            id: 1,
            method: "tools/call",
            params: { name: "workspace_overview", arguments: {} },
          },
        });
        expect(
          JSON.parse(overview.json().result.content[0].text).designSources,
        ).toContainEqual(
          expect.objectContaining({
            fileId: target.fileId,
            sourceId: target.id,
          }),
        );
      } finally {
        rpc.mockRestore();
        vi.unstubAllEnvs();
        await rm(dir, { recursive: true, force: true });
        await database.db
          .delete(penpotConnections)
          .where(eq(penpotConnections.id, connection!.id));
        await database.db
          .delete(repositoryConnections)
          .where(eq(repositoryConnections.id, repo!.id));
      }
    });

    test("mapping a requirement binds the displayed artifact revision and design object snapshot", async () => {
      const [ws] = await database.db
        .insert(workspaces)
        .values({
          name: "Design mappings",
          slug: `design-${randomUUID()}`,
          capabilities: ["core", "design"],
        })
        .returning();
      const [owner] = await database.db
        .select()
        .from(users)
        .where(eq(users.email, ownerEmail));
      const workspaceId = ws!.id;
      try {
        await database.db
          .insert(workspaceMemberships)
          .values({ workspaceId, userId: owner!.id, roles: ["designer"] });
        const artifactRevision = "b".repeat(40);
        const [repo] = await database.db
          .insert(repositoryConnections)
          .values({
            workspaceId,
            kind: "context",
            currentRevision: artifactRevision,
            status: "current",
          })
          .returning();
        const [run] = await database.db
          .insert(contextIndexRuns)
          .values({
            workspaceId,
            connectionId: repo!.id,
            revision: artifactRevision,
            status: "completed",
            current: true,
            jobId: randomUUID(),
          })
          .returning();
        const [artifact] = await database.db
          .insert(indexedContextArtifacts)
          .values({
            runId: run!.id,
            path: "context/design/refunds.md",
            type: "requirement",
            stableId: "refunds",
            markdown: "Refund dialog",
            authoritative: true,
            searchDocument: "refunds",
          })
          .returning();
        const [conn] = await database.db
          .insert(penpotConnections)
          .values({
            workspaceId,
            baseUrl: "https://design.example",
            accountName: "Designer",
            accountId: randomUUID(),
            apiTokenEncrypted: "unused",
          })
          .returning();
        const [source] = await database.db
          .insert(penpotSources)
          .values({
            connectionId: conn!.id,
            fileId: randomUUID(),
            name: "Refunds",
            status: "current",
          })
          .returning();
        const board = {
          id: randomUUID(),
          kind: "board" as const,
          name: "Refund screen",
          pageId: null,
          sourceUrl: "https://design.example/board",
        };
        const snapshot = async (
          revision: string,
          objects: (typeof board)[],
        ) => {
          const [snap] = await database.db
            .insert(penpotSnapshots)
            .values({
              sourceId: source!.id,
              sourceGeneration: 1,
              sourceRevision: revision,
              checksum: "a".repeat(64),
              sourceUrl: board.sourceUrl,
              sourceModifiedAt: new Date(),
              objects,
              documentKey: revision,
              documentChecksum: "c".repeat(64),
              documentBytes: 2,
            })
            .returning();
          await database.db
            .update(penpotSources)
            .set({ currentSnapshotId: snap!.id })
            .where(eq(penpotSources.id, source!.id));
          return snap!.id;
        };
        const first = await snapshot("1", [board]);
        const headers = { cookie: ownerCookie };
        const url = `/api/workspaces/${workspaceId}/stories/refunds/design-links`;
        const link = (snapshotId: string) =>
          app.inject({
            method: "POST",
            url,
            headers,
            payload: {
              penpotSourceId: source!.id,
              penpotObjectId: board.id,
              snapshotId,
              artifactRevision,
            },
          });
        const added = await link(first);
        expect(added.statusCode, added.body).toBe(201);
        expect(added.json()).toMatchObject({
          artifactRevision,
          pinnedSnapshotId: first,
          createdByUserId: owner!.id,
        });
        const second = await snapshot("2", [board]);
        const getLinkedArtifacts = async () => {
          const response = await app.inject({
            url: `/api/workspaces/${workspaceId}/penpot/sources/${source!.id}/snapshots`,
            headers,
          });
          expect(response.statusCode, response.body).toBe(200);
          return response.json().linkedArtifacts;
        };
        expect(await getLinkedArtifacts()).toMatchObject([
          { source: "confirmed", objectId: board.id, snapshotId: first },
        ]);
        expect((await link(first)).statusCode).toBe(409);
        expect((await app.inject({ url, headers })).json().links).toMatchObject(
          [{ pinnedSnapshotId: first, stale: true, unavailable: false }],
        );
        expect((await link(second)).json()).toMatchObject({
          id: added.json().id,
          pinnedSnapshotId: second,
        });
        await database.db.insert(indexedContextRelationships).values({
          runId: run!.id,
          sourceArtifactId: artifact!.id,
          key: "refund-screen",
          type: "represented-by",
          target: penpotReviewTarget(randomUUID(), {
            snapshotId: first,
            objectId: board.id,
          }),
        });
        const repinnedLinks = await getLinkedArtifacts();
        expect(repinnedLinks).toHaveLength(2);
        expect(repinnedLinks).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              source: "confirmed",
              snapshotId: second,
            }),
            expect.objectContaining({ source: "reviewed", snapshotId: first }),
          ]),
        );
        await snapshot("3", []);
        expect((await app.inject({ url, headers })).json().links).toMatchObject(
          [{ pinnedSnapshotId: second, unavailable: true }],
        );
        await database.db
          .update(storyDesignLinks)
          .set({ pinnedSnapshotId: null })
          .where(eq(storyDesignLinks.id, added.json().id));
        const legacyLinks = await getLinkedArtifacts();
        expect(legacyLinks).toHaveLength(2);
        expect(legacyLinks).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ source: "confirmed", snapshotId: null }),
            expect.objectContaining({ source: "reviewed", snapshotId: first }),
          ]),
        );
        await database.db
          .update(repositoryConnections)
          .set({ currentRevision: "d".repeat(40) })
          .where(eq(repositoryConnections.id, repo!.id));
        expect((await link(second)).json().error.code).toBe(
          "artifact_revision_unavailable",
        );
        expect(
          (
            await app.inject({
              url: url.replace(workspaceId, otherWorkspaceId),
              headers,
            })
          ).statusCode,
        ).toBe(403);
        expect(
          (
            await app.inject({
              method: "DELETE",
              url: `${url}/${added.json().id}`,
              headers,
            })
          ).statusCode,
        ).toBe(200);
        expect((await app.inject({ url, headers })).json().links).toEqual([]);
      } finally {
        await database.db
          .delete(workspaces)
          .where(eq(workspaces.id, workspaceId));
      }
    });

    test("feature reviews retain only scoped requirement excerpts and require Product access", async () => {
      const [owner] = await database.db
        .select()
        .from(users)
        .where(eq(users.email, ownerEmail));
      const [ws] = await database.db
        .insert(workspaces)
        .values({
          name: "Proposal",
          slug: `proposal-${randomUUID()}`,
          capabilities: ["core", "product", "design"],
        })
        .returning();
      const workspaceId = ws!.id;
      const revision = "c".repeat(40);
      try {
        await database.db
          .insert(workspaceMemberships)
          .values({ workspaceId, userId: owner!.id, roles: ["product_owner"] });
        const [repo] = await database.db
          .insert(repositoryConnections)
          .values({
            workspaceId,
            kind: "context",
            currentRevision: revision,
            status: "current",
          })
          .returning();
        const [run] = await database.db
          .insert(contextIndexRuns)
          .values({
            workspaceId,
            connectionId: repo!.id,
            revision,
            status: "completed",
            current: true,
            jobId: randomUUID(),
          })
          .returning();
        await database.db.insert(indexedContextArtifacts).values(
          (["product", "design"] as const).map((capability) => ({
            runId: run!.id,
            path: `context/${capability}/requirements/refunds.md`,
            type: "requirement" as const,
            capabilities: [capability],
            markdown: `Only for ${capability}`,
            authoritative: true,
            searchDocument: "refunds",
          })),
        );
        const [draft] = await database.db
          .insert(contextDrafts)
          .values({
            workspaceId,
            connectionId: repo!.id,
            path: "context/product/features/refunds.md",
            baseRevision: revision,
            artifact: {
              id: "refunds",
              type: "feature",
              title: "Refunds",
              status: "proposed",
              capabilities: ["product"],
              owners: ["Payments"],
              relationships: [],
              markdown: "Partial refunds",
            },
            renderedMarkdown: "Partial refunds",
          })
          .returning();
        const designPath = "context/design/screens/confirmation.md";
        await database.db.insert(indexedContextArtifacts).values({
          runId: run!.id,
          path: designPath,
          type: "screen",
          capabilities: ["design"],
          markdown: "Refund confirmation",
          authoritative: true,
          searchDocument: "confirmation",
        });
        const [profile] = await database.db
          .insert(workspaceAgentProfiles)
          .values({
            workspaceId,
            scope: "workspace_bot",
            name: "Product",
            provider: "local",
            model: "test",
            allowedCapabilities: ["product"],
            createdByUserId: owner!.id,
          })
          .returning();
        const request = (preflightDigest?: string, preview = false) =>
          app.inject({
            method: "POST",
            url: `/api/workspaces/${workspaceId}/drafts/${draft!.id}/ai-review${preview ? "/preflight" : ""}`,
            headers: { cookie: ownerCookie },
            payload: { agentProfileId: profile!.id, preflightDigest },
          });
        await database.db
          .update(workspaces)
          .set({ capabilities: ["core", "product"] })
          .where(eq(workspaces.id, workspaceId));
        const product = await request(undefined, true);
        expect(product.statusCode, product.body).toBe(200);
        expect(product.json()).toMatchObject({
          baseRevision: revision,
          context: { revision, excerpts: 1 },
          code: {
            revision: null,
            excerpts: 0,
            note: "The selected profile cannot read application code.",
          },
          designs: [],
          designNotes: ["Design is not enabled in this workspace."],
        });
        expect((await request()).statusCode).toBe(409);
        expect(
          await database.db
            .select()
            .from(analysisSessions)
            .where(eq(analysisSessions.workspaceId, workspaceId)),
        ).toHaveLength(0);
        await database.db
          .update(contextDrafts)
          .set({
            renderedMarkdown: "Revised partial refunds",
            updatedAt: new Date(),
          })
          .where(eq(contextDrafts.id, draft!.id));
        expect((await request(product.json().digest)).statusCode).toBe(409);
        expect(
          await database.db
            .select()
            .from(analysisSessions)
            .where(eq(analysisSessions.workspaceId, workspaceId)),
        ).toHaveLength(0);
        const refreshed = await request(undefined, true);
        expect(refreshed.json().contentHash).not.toEqual(
          product.json().contentHash,
        );
        const queued = await request(refreshed.json().digest);
        expect(queued.statusCode, queued.body).toBe(202);
        const [input] = await database.db
          .select()
          .from(proposalReviewInputs)
          .where(eq(proposalReviewInputs.sessionId, queued.json().sessionId));
        expect(input?.evidence).toMatchObject({
          contextRevision: revision,
          codeRevision: null,
          designSnapshotIds: [],
          designTargets: [],
          contextExcerpts: [
            {
              path: "context/product/requirements/refunds.md",
              content: "Only for product",
            },
          ],
        });
        expect(input?.instruction).not.toContain("Only for design");
        await database.db
          .update(workspaces)
          .set({ capabilities: ["core", "product", "design"] })
          .where(eq(workspaces.id, workspaceId));
        expect((await request(undefined, true)).json().designNotes).toEqual([
          "The selected profile cannot read Design.",
        ]);
        await database.db
          .update(workspaceAgentProfiles)
          .set({ allowedCapabilities: ["core", "product", "design"] })
          .where(eq(workspaceAgentProfiles.id, profile!.id));
        const emptyDesign = await request(undefined, true);
        expect(emptyDesign.json()).toMatchObject({
          code: { revision: null, note: "code repository is not configured" },
          designNotes: ["No Penpot snapshots available."],
        });
        const [connection] = await database.db
          .insert(penpotConnections)
          .values({
            workspaceId,
            baseUrl: "https://design.example",
            accountName: "Designer",
            accountId: randomUUID(),
            apiTokenEncrypted: "unused",
            status: "current",
          })
          .returning();
        const [source] = await database.db
          .insert(penpotSources)
          .values({
            connectionId: connection!.id,
            fileId: randomUUID(),
            name: "Refund screen",
            status: "current",
          })
          .returning();
        const [snapshot] = await database.db
          .insert(penpotSnapshots)
          .values({
            sourceId: source!.id,
            sourceGeneration: 1,
            sourceRevision: "7",
            checksum: "a".repeat(64),
            sourceUrl: "https://design.example/refund",
            sourceModifiedAt: new Date(),
            objects: [],
            documentKey: "fixture",
            documentChecksum: "c".repeat(64),
            documentBytes: 2,
          })
          .returning();
        await database.db
          .update(penpotSources)
          .set({ currentSnapshotId: snapshot!.id })
          .where(eq(penpotSources.id, source!.id));
        expect((await request(emptyDesign.json().digest)).statusCode).toBe(409);
        const design = await request(undefined, true);
        expect(design.json()).toMatchObject({
          designs: [
            { name: "Refund screen", revision: "7", snapshotId: snapshot!.id },
          ],
          designNotes: [
            expect.stringContaining("Only indexed object metadata"),
          ],
        });
        const designReview = await request(design.json().digest);
        expect(designReview.statusCode, designReview.body).toBe(202);
        const [withDesign] = await database.db
          .select()
          .from(proposalReviewInputs)
          .where(
            eq(proposalReviewInputs.sessionId, designReview.json().sessionId),
          );
        expect(withDesign?.evidence.designTargets).toEqual([designPath]);
        expect(withDesign?.evidence.designSnapshotIds).toEqual([snapshot!.id]);
        await database.db
          .update(workspaces)
          .set({ capabilities: ["core"] })
          .where(eq(workspaces.id, workspaceId));
        expect((await request()).statusCode).toBe(403);
        expect((await request(undefined, true)).statusCode).toBe(403);
      } finally {
        await database.db
          .delete(analysisSessions)
          .where(eq(analysisSessions.workspaceId, workspaceId));
        await database.db
          .delete(workspaces)
          .where(eq(workspaces.id, workspaceId));
      }
    });

    test("recovers a completed story review after worker exit without calling the provider twice", async () => {
      const [repo] = await database.db
        .insert(repositoryConnections)
        .values({ workspaceId, kind: "context" })
        .returning();
      const [draft] = await database.db
        .insert(contextDrafts)
        .values({
          workspaceId,
          connectionId: repo!.id,
          path: "context/product/stories/refund.md",
          baseRevision: "a".repeat(40),
          artifact: {
            id: "refund",
            title: "Refund",
            type: "story",
            status: "proposed",
            capabilities: ["product"],
            relationships: [],
            owners: [],
            markdown: "Require a payment reference.",
          },
          renderedMarkdown: "Require a payment reference.",
        })
        .returning();
      const findings = {
        feasibility: "needs_clarification",
        summary: "Define the missing-reference case.",
        affectedFiles: [] as { path: string; reason: string }[],
        suggestedDesignLinks: [] as { target: string; reason: string }[],
        recommendations: [],
        questions: [],
      };
      let providerCalls = 0;
      const provider = createServer((_req, res) => {
        providerCalls++;
        const choice = {
          index: 0,
          delta: {
            role: "assistant",
            content: JSON.stringify({
              ...findings,
              storyAssessment: { acceptanceGaps: [], requirementConflicts: [] },
            }),
          },
          finish_reason: "stop",
        };
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.end(
          `data: ${JSON.stringify({ id: "review", object: "chat.completion.chunk", created: 1, model: "test-model", choices: [choice] })}\n\ndata: [DONE]\n\n`,
        );
      });
      await new Promise<void>((resolve) =>
        provider.listen(0, "127.0.0.1", resolve),
      );
      try {
        const headers = { cookie: ownerCookie };
        const baseUrl = `http://127.0.0.1:${(provider.address() as { port: number }).port}/v1`;
        const bot = await app.inject({
          method: "POST",
          url: `/api/workspaces/${workspaceId}/agents`,
          headers,
          payload: {
            scope: "workspace_bot",
            name: "Story review",
            provider: "openai",
            model: "test-model",
            baseUrl,
            credential: "fixture",
          },
        });
        const url = `/api/workspaces/${workspaceId}/drafts/${draft!.id}/ai-review`;
        const [contributor] = await database.db
          .insert(users)
          .values({
            name: "Product",
            email: productEmail,
            passwordHash: "unused",
          })
          .returning();
        await database.db.insert(workspaceMemberships).values({
          workspaceId,
          userId: contributor!.id,
          roles: ["product_owner"],
        });
        const productHeaders = {
          cookie: `${sessionCookieName}=${(await createSession(database.db, contributor!.id)).token}`,
        };
        const review = () =>
          app.inject({
            method: "POST",
            url,
            headers: productHeaders,
            payload: { agentProfileId: bot.json().id },
          });
        expect((await review()).statusCode).toBe(403);
        await app.inject({
          method: "PATCH",
          url: `/api/workspaces/${workspaceId}/agents/${bot.json().id}`,
          headers,
          payload: { allowedCapabilities: ["core", "product"] },
        });
        expect((await app.inject({ url, headers })).json()).toEqual({
          report: null,
          sourcesChanged: false,
          session: null,
        });
        const queued = await review();
        expect(queued.statusCode, queued.body).toBe(202);
        const sessionId = queued.json().sessionId;
        const runWorker = (id: string, interrupt = false) =>
          promisify(execFile)(
            process.execPath,
            [
              "--import",
              "tsx",
              "--input-type=module",
              "-e",
              `
        import { createDatabase, analysisSessionAttempts, jobOutbox } from "@werkli/database";
        import { desc, eq } from "drizzle-orm";
        import { resolvePiDurableAdapter } from "../worker/src/pi-durable-runtime.ts";
        import { processAnalysisSession } from "../worker/src/service.ts";
        const db = createDatabase(process.env.TEST_DATABASE_URL);
        const [attempt] = await db.db.select().from(analysisSessionAttempts).where(eq(analysisSessionAttempts.analysisSessionId, process.argv[1])).orderBy(desc(analysisSessionAttempts.attemptNumber));
        const [row] = await db.db.select().from(jobOutbox).where(eq(jobOutbox.id, attempt.operationId));
        const adapter = await resolvePiDurableAdapter(db.db, row.payload, process.argv[2]);
        if (process.argv[3] === "interrupt") adapter.persistReport = () => process.exit(73);
        await processAnalysisSession(db.db, row.payload, row.id, adapter);
        await db.pool.end();
      `,
              id,
              encryptionKey,
              interrupt ? "interrupt" : "finish",
            ],
            { cwd: new URL("../", import.meta.url), timeout: 45_000 },
          );
        await expect(runWorker(sessionId, true)).rejects.toMatchObject({
          code: 73,
        });
        expect(providerCalls).toBe(1);
        expect((await app.inject({ url, headers })).json()).toMatchObject({
          report: null,
          session: { status: "running" },
        });
        await runWorker(sessionId);
        const saved = (await app.inject({ url, headers })).json();
        expect(saved).toMatchObject({
          session: { status: "completed" },
          report: { ...findings, sessionId, baseRevision: draft!.baseRevision },
        });
        expect(providerCalls).toBe(1);
        findings.affectedFiles.push({
          path: "src/not-in-evidence.ts",
          reason: "Invented reference",
        });
        const secondId = (await review()).json().sessionId;
        await runWorker(secondId);
        expect((await app.inject({ url, headers })).json()).toMatchObject({
          report: saved.report,
          sourcesChanged: false,
          session: { status: "failed", retryable: true },
        });
        const act = (id: string, action: string) =>
          app.inject({
            method: "POST",
            url: `/api/workspaces/${workspaceId}/analysis-sessions/${id}/${action}`,
            headers: productHeaders,
            payload: {},
          });
        const setPermission = async (aiValidationEnabled: boolean) => {
          const response = await app.inject({
            method: "PATCH",
            url: `/api/workspaces/${workspaceId}/members/${contributor!.id}`,
            headers,
            payload: { aiValidationEnabled },
          });
          expect(response.statusCode, response.body).toBe(200);
        };
        const queuedBeforeRevocation = (await review()).json().sessionId;
        await setPermission(false);
        expect((await act(secondId, "retry")).statusCode).toBe(403);
        await runWorker(queuedBeforeRevocation);
        const [denied] = await database.db
          .select()
          .from(analysisSessions)
          .where(eq(analysisSessions.id, queuedBeforeRevocation));
        expect(denied).toMatchObject({
          status: "failed",
          errorCode: "analysis_access_denied",
        });
        expect(providerCalls).toBe(2);
        await setPermission(true);
        findings.affectedFiles.length = 0;
        const retried = await act(secondId, "retry");
        expect(retried.statusCode, retried.body).toBe(202);
        await runWorker(secondId);
        expect((await app.inject({ url, headers })).json()).toMatchObject({
          report: { sessionId: secondId },
        });
        const [afterRetry] = await database.db
          .select()
          .from(analysisSessions)
          .where(eq(analysisSessions.id, secondId));
        expect(afterRetry?.status).toBe("completed");
        const thirdId = (await review()).json().sessionId;
        expect((await act(thirdId, "cancel")).statusCode).toBe(200);
        await runWorker(thirdId);
        expect(providerCalls).toBe(3);
        expect((await app.inject({ url, headers })).json()).toMatchObject({
          session: { status: "cancelled" },
          report: { sessionId: secondId },
        });
        findings.suggestedDesignLinks.push({
          target: "context/design/screens/unseen.md",
          reason: "Not in the reviewed evidence",
        });
        await runWorker((await review()).json().sessionId);
        expect((await app.inject({ url, headers })).json()).toMatchObject({
          session: { status: "failed", retryable: true },
          report: { sessionId: secondId },
        });
        expect(
          (
            await app.inject({
              url: url.replace(workspaceId, otherWorkspaceId),
              headers,
            })
          ).statusCode,
        ).toBe(404);
      } finally {
        provider.close();
      }
    }, 180_000);

    test("records code reviews, decides findings, and reflects them in session analytics & MCP", async () => {
      const createReview = await app.inject({
        method: "POST",
        url: `/api/workspaces/${workspaceId}/code-reviews`,
        headers: { cookie: engineerCookie },
        payload: {
          mode: "human",
          baseRevision: "a".repeat(40),
          headRevision: "b".repeat(40),
          pullRequestNumber: 12,
          mergeAdvice: "Address 1 high-severity finding before merging.",
          summary: "Found one unchecked edge case in payment retry.",
          model: "anthropic/claude-opus-5.5",
          verifierModel: "anthropic/claude-opus-5.5",
          findings: [
            {
              filePath: "src/receipt.ts",
              startLine: 14,
              endLine: 22,
              severity: "high",
              verifiersConfirmed: 3,
              title: "Missing idempotency guard on retry",
              body: "Retrying after a partial timeout can emit duplicate receipts.",
            },
          ],
        },
      });
      expect(createReview.statusCode).toBe(201);
      const review = createReview.json();
      expect(review.findings).toHaveLength(1);
      const findingId = review.findings[0].id;

      // Mark finding fixed
      const decided = await app.inject({
        method: "POST",
        url: `/api/workspaces/${workspaceId}/code-reviews/findings/${findingId}/decision`,
        headers: { cookie: ownerCookie },
        payload: {
          decision: "fixed",
          expectedDecisionVersion: 0,
          note: "Added idempotency key in commit cccc",
        },
      });
      expect(decided.statusCode).toBe(200);
      expect(decided.json().decision).toBe("fixed");

      // Session analytics & export
      const analytics = await app.inject({
        method: "GET",
        url: `/api/workspaces/${workspaceId}/session-analytics`,
        headers: { cookie: ownerCookie },
      });
      expect(analytics.statusCode).toBe(200);
      expect(analytics.json().totals.codeReviews).toBe(1);
      expect(analytics.json().totals.codeReviewFixedFindings).toBe(1);

      const exported = await app.inject({
        method: "GET",
        url: `/api/workspaces/${workspaceId}/session-analytics/export`,
        headers: { cookie: ownerCookie },
      });
      expect(exported.statusCode).toBe(200);
      expect(exported.json().format).toBe("werkli-session-archive-v1");

      // MCP initialize, tools/list, and tools/call
      const mcpInit = await app.inject({
        method: "POST",
        url: `/api/workspaces/${workspaceId}/mcp`,
        headers: { cookie: engineerCookie },
        payload: { jsonrpc: "2.0", id: 1, method: "initialize", params: {} },
      });
      expect(mcpInit.statusCode).toBe(200);
      expect(mcpInit.json().result.serverInfo.name).toBe("werkli-mcp");
      expect(mcpInit.json().result.serverInfo.title).toBe("Werkli MCP");

      const mcpTools = await app.inject({
        method: "POST",
        url: `/api/workspaces/${workspaceId}/mcp`,
        headers: { cookie: engineerCookie },
        payload: { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} },
      });
      expect(mcpTools.statusCode).toBe(200);
      const toolList = mcpTools.json().result.tools as Array<
        Record<string, unknown>
      >;
      const toolNames = toolList.map((t) => t.name);
      expect(toolNames).toContain("list_code_reviews");
      expect(toolNames).not.toContain("list_handoff_sources");
      const threadOnly = await app.inject({
        method: "POST",
        url: `/api/workspaces/${workspaceId}/mcp`,
        headers: { cookie: engineerCookie },
        payload: {
          jsonrpc: "2.0",
          id: 203,
          method: "tools/call",
          params: { name: "list_handoff_sources", arguments: {} },
        },
      });
      expect(threadOnly.json().error).toMatchObject({
        code: -32602,
        message: "Unknown tool: list_handoff_sources",
      });
      expect(toolNames).not.toContain("decide_code_review_finding");
      expect(toolNames).toContain("list_agent_profiles");
      expect(toolNames).toContain("list_workbench_threads");
      expect(toolNames).toContain("get_workbench_thread");
      expect(toolNames).toContain("start_workbench_thread");
      expect(toolNames).toContain("send_workbench_message");
      expect(toolNames).toContain("wait_for_workbench_thread");
      expect(toolNames).toContain("abort_workbench_thread");
      for (const tool of toolList) {
        expect(tool).not.toHaveProperty("replay");
      }

      const mcpListProfiles = await app.inject({
        method: "POST",
        url: `/api/workspaces/${workspaceId}/mcp`,
        headers: { cookie: engineerCookie },
        payload: {
          jsonrpc: "2.0",
          id: 200,
          method: "tools/call",
          params: { name: "list_agent_profiles", arguments: {} },
        },
      });
      expect(mcpListProfiles.statusCode).toBe(200);
      const listedProfiles = JSON.parse(
        mcpListProfiles.json().result.content[0].text,
      ).profiles as Array<Record<string, unknown>>;
      expect(Array.isArray(listedProfiles)).toBe(true);
      for (const p of listedProfiles) {
        expect(p).not.toHaveProperty("encryptedCredential");
      }

      const mcpListThreads = await app.inject({
        method: "POST",
        url: `/api/workspaces/${workspaceId}/mcp`,
        headers: { cookie: engineerCookie },
        payload: {
          jsonrpc: "2.0",
          id: 201,
          method: "tools/call",
          params: { name: "list_workbench_threads", arguments: {} },
        },
      });
      expect(mcpListThreads.statusCode).toBe(200);
      expect(
        Array.isArray(
          JSON.parse(mcpListThreads.json().result.content[0].text).threads,
        ),
      ).toBe(true);

      const mcpStartThreadMissingPrompt = await app.inject({
        method: "POST",
        url: `/api/workspaces/${workspaceId}/mcp`,
        headers: { cookie: engineerCookie },
        payload: {
          jsonrpc: "2.0",
          id: 202,
          method: "tools/call",
          params: { name: "start_workbench_thread", arguments: { prompt: "" } },
        },
      });
      expect(mcpStartThreadMissingPrompt.statusCode).toBe(200);
      expect(mcpStartThreadMissingPrompt.json().error.code).toBe(-32602);

      const mcpCall = await app.inject({
        method: "POST",
        url: `/api/workspaces/${workspaceId}/mcp`,
        headers: { cookie: engineerCookie },
        payload: {
          jsonrpc: "2.0",
          id: 3,
          method: "tools/call",
          params: { name: "list_code_reviews", arguments: {} },
        },
      });
      expect(mcpCall.statusCode).toBe(200);
      const parsed = JSON.parse(mcpCall.json().result.content[0].text);
      expect(parsed.reviews).toHaveLength(1);
      expect(parsed.reviews[0].findings[0].decision).toBe("fixed");

      const decideFinding = (
        decision: "open" | "fixed",
        expectedDecisionVersion: number,
      ) =>
        app.inject({
          method: "POST",
          url: `/api/workspaces/${workspaceId}/code-reviews/findings/${findingId}/decision`,
          headers: { cookie: engineerCookie },
          payload: { decision, expectedDecisionVersion },
        });
      const reopened = await decideFinding("open", 1);
      expect(reopened.statusCode, reopened.body).toBe(200);
      expect(reopened.json()).toMatchObject({
        decision: "open",
        decidedByUserId: null,
      });
      const [engineer] = await database.db
        .select({ id: users.id })
        .from(users)
        .where(eq(users.email, engineerEmail));
      const decisionEvents = () =>
        database.db
          .select()
          .from(auditEvents)
          .where(
            and(
              eq(auditEvents.targetId, findingId),
              eq(auditEvents.action, "code_review.finding_decided"),
            ),
          );
      expect(await decisionEvents()).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            actorId: engineer!.id,
            metadata: expect.objectContaining({ decision: "open" }),
          }),
        ]),
      );
      await database.db
        .update(codeReviews)
        .set({
          repositoryPin: {
            kind: "application",
            connectionId: randomUUID(),
            sourceGeneration: 1,
            forgeId: randomUUID(),
            externalRepositoryId: 1,
          },
        })
        .where(eq(codeReviews.id, review.id));
      const rejected = await decideFinding("fixed", 2);
      expect(rejected.statusCode, rejected.body).toBe(409);
      expect(rejected.json().error.message).toMatch(
        /repository connection changed/i,
      );
      const [unchanged] = await database.db
        .select({ decision: codeReviewFindings.decision })
        .from(codeReviewFindings)
        .where(eq(codeReviewFindings.id, findingId));
      expect(unchanged?.decision).toBe("open");
      expect(await decisionEvents()).toHaveLength(2);

      // Cross-workspace MCP access denied for non-member engineer
      const mcpCross = await app.inject({
        method: "POST",
        url: `/api/workspaces/${otherWorkspaceId}/mcp`,
        headers: { cookie: engineerCookie },
        payload: { jsonrpc: "2.0", id: 4, method: "tools/list", params: {} },
      });
      expect(mcpCross.statusCode).toBe(404);

      const startedRes = await app.inject({
        method: "POST",
        url: `/api/workspaces/${workspaceId}/analysis-sessions`,
        headers: { cookie: engineerCookie, origin: "http://web.test" },
        payload: {
          origin: { kind: "artifact", artifactId: "mcp-story-1" },
          instruction: "Review via MCP",
          capabilities: ["core"],
        },
      });
      expect(startedRes.statusCode).toBe(202);
      const started = {
        sessionId: startedRes.json<{ session: { id: string } }>().session.id,
      };

      const mcpRecord = await app.inject({
        method: "POST",
        url: `/api/workspaces/${workspaceId}/mcp`,
        headers: { cookie: engineerCookie },
        payload: {
          jsonrpc: "2.0",
          id: 6,
          method: "tools/call",
          params: {
            name: "record_code_review",
            arguments: {
              analysisSessionId: started.sessionId,
              mode: "agent",
              baseRevision: "c".repeat(40),
              headRevision: "d".repeat(40),
              mergeAdvice: "Ready after minor fix",
              summary: "Agent swarm review",
              model: "deepseek/deepseek-v4.1-flash",
              findings: [
                {
                  filePath: "src/app.ts",
                  startLine: 5,
                  endLine: 3,
                  severity: "medium",
                  title: "Unused branch",
                  body: "Remove dead branch",
                },
              ],
            },
          },
        },
      });
      expect(mcpRecord.statusCode).toBe(200);
      const recorded = JSON.parse(mcpRecord.json().result.content[0].text);
      expect(recorded.findingsCount).toBe(1);
      const [stored] = await database.db
        .select({
          session: codeReviews.analysisSessionId,
          start: codeReviewFindings.startLine,
          end: codeReviewFindings.endLine,
        })
        .from(codeReviews)
        .innerJoin(
          codeReviewFindings,
          eq(codeReviewFindings.reviewId, codeReviews.id),
        )
        .where(eq(codeReviews.id, recorded.reviewId));
      expect(stored).toEqual({ session: started.sessionId, start: 5, end: 5 });

      // Session transcript search finds the MCP-started session
      const searchRes = await app.inject({
        method: "GET",
        url: `/api/workspaces/${workspaceId}/session-analytics/search?q=Review+via+MCP`,
        headers: { cookie: engineerCookie },
      });
      expect(searchRes.statusCode).toBe(200);
      expect(searchRes.json().length).toBeGreaterThanOrEqual(1);
      expect(searchRes.json()[0].sessionId).toBe(started.sessionId);

      // MCP personal Bearer token: create, authenticate without cookie, block cross-workspace, revoke
      const createTok = await app.inject({
        method: "POST",
        url: `/api/workspaces/${workspaceId}/mcp/tokens`,
        headers: { cookie: engineerCookie },
        payload: { name: "CLI token" },
      });
      expect(createTok.statusCode).toBe(201);
      const { token: tokMeta, secret: tokSecret } = createTok.json();
      expect(tokSecret.startsWith("werkli_mcp_")).toBe(true);

      const mcpBearer = await app.inject({
        method: "POST",
        url: `/api/workspaces/${workspaceId}/mcp`,
        headers: { authorization: `Bearer ${tokSecret}` },
        payload: { jsonrpc: "2.0", id: 7, method: "tools/list", params: {} },
      });
      expect(mcpBearer.statusCode).toBe(200);
      expect(mcpBearer.json().result.tools).toEqual(
        mcpTools.json().result.tools,
      );

      const mcpBearerOtherWs = await app.inject({
        method: "POST",
        url: `/api/workspaces/${otherWorkspaceId}/mcp`,
        headers: { authorization: `Bearer ${tokSecret}` },
        payload: { jsonrpc: "2.0", id: 8, method: "tools/list", params: {} },
      });
      expect(mcpBearerOtherWs.statusCode).toBe(401);

      const revokeTok = await app.inject({
        method: "DELETE",
        url: `/api/workspaces/${workspaceId}/mcp/tokens/${tokMeta.id}`,
        headers: { cookie: engineerCookie },
      });
      expect(revokeTok.statusCode).toBe(204);

      const mcpBearerAfterRevoke = await app.inject({
        method: "POST",
        url: `/api/workspaces/${workspaceId}/mcp`,
        headers: { authorization: `Bearer ${tokSecret}` },
        payload: { jsonrpc: "2.0", id: 9, method: "tools/list", params: {} },
      });
      expect(mcpBearerAfterRevoke.statusCode).toBe(401);
    });

    test("auto-discovers provider and models from an OpenAI-compatible endpoint", async () => {
      let seenAuth = "";
      const mockServer = createServer((req, res) => {
        seenAuth = String(req.headers.authorization ?? "");
        if (req.url === "/v1/models") {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(
            JSON.stringify({
              data: [{ id: "model-b", name: "Model B" }, { id: "model-a" }],
            }),
          );
          return;
        }
        res.writeHead(404);
        res.end();
      });
      await new Promise<void>((resolve) =>
        mockServer.listen(0, "127.0.0.1", resolve),
      );
      const port = (mockServer.address() as { port: number }).port;
      try {
        const res = await app.inject({
          method: "POST",
          url: `/api/workspaces/${workspaceId}/agents/discover`,
          headers: { cookie: engineerCookie },
          payload: {
            baseUrl: `http://127.0.0.1:${port}`,
            credential: "sk-discover-test",
          },
        });
        expect(res.statusCode).toBe(200);
        expect(seenAuth).toBe("Bearer sk-discover-test");
        expect(res.json()).toEqual({
          provider: "openai-compatible",
          baseUrl: `http://127.0.0.1:${port}/v1`,
          models: [
            { id: "model-a", name: "model-a" },
            { id: "model-b", name: "Model B" },
          ],
        });
      } finally {
        mockServer.close();
      }
    });

    test("reuses saved credential on same-origin discovery and updates agent profile fields", async () => {
      async function startMockModelsServer(models: Array<{ id: string }>) {
        let seenAuth = "";
        const server = createServer((req, res) => {
          seenAuth = String(req.headers.authorization ?? "");
          if (req.url === "/v1/models") {
            res.writeHead(200, { "content-type": "application/json" });
            res.end(JSON.stringify({ data: models }));
            return;
          }
          res.writeHead(404);
          res.end();
        });
        await new Promise<void>((resolve) =>
          server.listen(0, "127.0.0.1", resolve),
        );
        const port = (server.address() as { port: number }).port;
        return {
          baseUrl: `http://127.0.0.1:${port}/v1`,
          getSeenAuth: () => seenAuth,
          close: () => server.close(),
        };
      }

      const primary = await startMockModelsServer([
        { id: "gpt-6.2-sol-us" },
        { id: "claude-sonnet" },
      ]);
      const other = await startMockModelsServer([{ id: "other-model" }]);

      try {
        const created = await app.inject({
          method: "POST",
          url: `/api/workspaces/${workspaceId}/agents`,
          headers: { cookie: engineerCookie },
          payload: {
            scope: "user_agent",
            name: "LiteLLM",
            provider: "openai-compatible",
            model: "gpt-6.2-sol-us",
            baseUrl: primary.baseUrl,
            credential: "sk-saved-secret",
          },
        });
        expect(created.statusCode).toBe(201);
        const agentId = created.json().id as string;

        const sameOrigin = await app.inject({
          method: "POST",
          url: `/api/workspaces/${workspaceId}/agents/discover`,
          headers: { cookie: engineerCookie },
          payload: {
            agentId,
            baseUrl: primary.baseUrl,
          },
        });
        expect(sameOrigin.statusCode).toBe(200);
        expect(primary.getSeenAuth()).toBe("Bearer sk-saved-secret");

        const differentOrigin = await app.inject({
          method: "POST",
          url: `/api/workspaces/${workspaceId}/agents/discover`,
          headers: { cookie: engineerCookie },
          payload: {
            agentId,
            baseUrl: other.baseUrl,
          },
        });
        expect(differentOrigin.statusCode).toBe(200);
        expect(other.getSeenAuth()).toBe("");

        const updated = await app.inject({
          method: "PATCH",
          url: `/api/workspaces/${workspaceId}/agents/${agentId}`,
          headers: { cookie: engineerCookie },
          payload: {
            name: "LiteLLM Updated",
            provider: "openai-compatible",
            model: "claude-sonnet",
            baseUrl: primary.baseUrl,
          },
        });
        expect(updated.statusCode).toBe(200);
        expect(updated.json()).toMatchObject({
          id: agentId,
          name: "LiteLLM Updated",
          model: "claude-sonnet",
          hasCredential: true,
        });

        const cleared = await app.inject({
          method: "PATCH",
          url: `/api/workspaces/${workspaceId}/agents/${agentId}`,
          headers: { cookie: engineerCookie },
          payload: {
            credential: null,
          },
        });
        expect(cleared.statusCode).toBe(200);
        expect(cleared.json().hasCredential).toBe(false);
      } finally {
        primary.close();
        other.close();
      }
    });

    test("directs legacy story implementation clients to Workbench", async () => {
      const response = await app.inject({
        method: "POST",
        url: `/api/workspaces/${workspaceId}/stories/implement`,
        headers: { cookie: engineerCookie },
        payload: { instruction: "Add a hello world helper" },
      });
      expect(response.statusCode).toBe(410);
      expect(response.json().error).toMatchObject({
        code: "story_implementation_retired",
        message: expect.stringContaining("/workbench/threads"),
      });
    });

    test("skill writes wait for the first context synchronization", async () => {
      const [repo] = await database.db
        .insert(repositoryConnections)
        .values({
          workspaceId: otherWorkspaceId,
          kind: "context",
          pendingUrl: "https://skills.example.test/team/context.git",
          pendingRef: "main",
          pendingSourceGeneration: 1,
        })
        .returning();
      try {
        const path = `/api/workspaces/${otherWorkspaceId}/skills`;
        const headers = { cookie: ownerCookie };
        expect(
          (await app.inject({ method: "GET", url: path, headers })).statusCode,
        ).toBe(200);
        const response = await app.inject({
          method: "POST",
          url: path,
          headers,
          payload: {
            name: "Pending",
            instructions: "Wait.",
            useCases: ["review"],
          },
        });
        expect(response.statusCode, response.body).toBe(409);
        expect(response.json().error.code).toBe("context_repository_not_ready");
      } finally {
        await database.db
          .delete(repositoryConnections)
          .where(eq(repositoryConnections.id, repo!.id));
      }
    });

    test("publishes selected stories together against one revision without saving drafts", async () => {
      const [owner] = await database.db
        .select()
        .from(users)
        .where(eq(users.email, ownerEmail));
      const [workspace] = await database.db
        .insert(workspaces)
        .values({
          name: "Story publication",
          slug: randomUUID(),
          capabilities: ["core", "product"],
        })
        .returning();
      const workspaceId = workspace!.id;
      await database.db
        .insert(workspaceMemberships)
        .values({ workspaceId, userId: owner!.id, roles: ["product_owner"] });
      const baseRevision = "a".repeat(40);
      const revision = "b".repeat(40);
      const files = ["one", "two", "three"].map((id) => ({
        path: `context/product/stories/${id}.md`,
        content: `---\nid: ${id}\ntype: story\ntitle: Story ${id}\nstatus: proposed\nowners: [Product]\ncapabilities: [product]\n---\n\n## Description\nOutcome ${id}\n\n## Acceptance criteria\n- Condition\n`,
      }));
      const encrypted = encryptRepositoryCredential(
        { token: "fixture" },
        encryptionKey,
      );
      const [forge] = await database.db
        .insert(gitForgeConnections)
        .values({
          workspaceId,
          provider: "gitlab",
          baseUrl: "https://stories.example.test",
          accountId: 7,
          accountUsername: "owner",
          apiTokenEncrypted: encrypted,
          webhookSecretEncrypted: encrypted,
        })
        .returning();
      const [repo] = await database.db
        .insert(repositoryConnections)
        .values({
          workspaceId,
          kind: "context",
          url: "https://stories.example.test/team/context.git",
          defaultBranch: "main",
          gitForgeConnectionId: forge!.id,
          fullName: "team/context",
          externalRepositoryId: 7,
          ref: "main",
          currentRevision: baseRevision,
        })
        .returning();
      const publish = vi.fn(
        async ({
          branch,
          files,
        }: {
          branch: string;
          files: { path: string; content: string }[];
        }) => ({ branch, revision, filesWritten: files.length }),
      );
      const server = await createApp({
        databaseUrl: url!,
        webOrigin: "http://web.test",
        cookieSecure: false,
        repositoryEncryptionKey: encryptionKey,
        logger: false,
        repositorySnapshotReader: async () => ({
          revision: baseRevision,
          files,
        }),
        skillPublisher: publish,
      });
      const reviewUrl =
        "https://stories.example.test/team/context/merge_requests/3";
      const fetch = vi
        .spyOn(globalThis, "fetch")
        .mockImplementation(async (_url, init) => {
          if (init?.method !== "POST") return Response.json([]);
          const { source_branch, target_branch } = JSON.parse(
            String(init.body),
          );
          return Response.json({
            id: 3,
            iid: 3,
            state: "opened",
            web_url: reviewUrl,
            source_branch,
            target_branch,
          });
        });
      const mode = (contextPublicationMode: "direct" | "forge_review") =>
        database.db
          .update(workspaces)
          .set({ contextPublicationMode })
          .where(eq(workspaces.id, workspaceId));
      try {
        const paths = files.slice(0, 2).map((file) => file.path);
        const submit = (selected = paths, publicationMode = "direct") =>
          server.inject({
            method: "POST",
            url: `/api/workspaces/${workspaceId}/stories/bulk-edit`,
            headers: { cookie: ownerCookie },
            payload: {
              paths: selected,
              baseRevision,
              publicationMode,
              changes: { status: "approved" },
            },
          });
        expect(
          (await submit([...paths, "context/product/stories/missing.md"]))
            .statusCode,
        ).toBe(409);
        expect((await submit(paths, "forge_review")).statusCode).toBe(409);
        expect(publish).not.toHaveBeenCalled();
        await mode("forge_review");
        const review = await submit(paths, "forge_review");
        expect(review.statusCode, review.body).toBe(200);
        expect(review.json()).toEqual({ revision, reviewUrl });
        expect(publish).toHaveBeenCalledTimes(1);
        expect(publish.mock.calls[0]![0]).toMatchObject({
          advanceSource: false,
          files: paths.map((path) => ({ path })),
        });
        expect(
          fetch.mock.calls.filter(([, init]) => init?.method === "POST"),
        ).toHaveLength(1);
        await mode("direct");
        publish.mockClear();
        const result = await submit();
        expect(result.statusCode, result.body).toBe(200);
        expect(result.json()).toEqual({ revision, reviewUrl: null });
        expect(publish).toHaveBeenCalledWith(
          expect.objectContaining({
            advanceSource: true,
            baseRevision,
            files: paths.map((path, index) => ({
              path,
              content: expect.stringContaining(
                files[index]!.content.split("## Description")[1]!,
              ),
            })),
          }),
        );
        for (const file of publish.mock.calls[0]![0].files)
          expect(file.content).toContain("status: approved");
        expect((await submit()).statusCode).toBe(409);
        expect(publish).toHaveBeenCalledTimes(1);
        expect(
          await database.db
            .select()
            .from(contextDrafts)
            .where(eq(contextDrafts.connectionId, repo!.id)),
        ).toHaveLength(0);
      } finally {
        fetch.mockRestore();
        await server.close();
        await database.db
          .delete(workspaces)
          .where(eq(workspaces.id, workspaceId));
      }
    });

    test("publishes skills to the context repository and keeps proposed edits out of the active catalog", async () => {
      const workspace = otherWorkspaceId;
      const base = "a".repeat(40);
      let head = base;
      let publication = 0;
      const mainFiles = new Map<string, string>();
      let reviewBranch = "";
      let mergeProposed: () => void = () => {
        throw new Error("No proposed skill changes");
      };
      const encrypted = encryptRepositoryCredential(
        { token: "fixture" },
        encryptionKey,
      );
      const [forge] = await database.db
        .insert(gitForgeConnections)
        .values({
          workspaceId: workspace,
          provider: "gitlab",
          baseUrl: "https://skills.example.test",
          accountId: 7,
          accountUsername: "owner",
          apiTokenEncrypted: encrypted,
          webhookSecretEncrypted: encrypted,
        })
        .returning();
      const [repo] = await database.db
        .insert(repositoryConnections)
        .values({
          workspaceId: workspace,
          kind: "context",
          fullName: "team/context",
          gitForgeConnectionId: forge!.id,
          url: "https://skills.example.test/team/context.git",
          externalRepositoryId: 7,
          defaultBranch: "main",
          ref: "main",
          currentRevision: base,
        })
        .returning();
      await database.db.insert(contextIndexRuns).values({
        workspaceId: workspace,
        connectionId: repo!.id,
        revision: base,
        current: true,
        status: "completed",
        jobId: randomUUID(),
      });
      const reindexJobs = () =>
        database.db
          .select()
          .from(jobOutbox)
          .where(
            and(
              eq(jobOutbox.queue, "context-reindex"),
              sql`${jobOutbox.payload}->>'connectionId' = ${repo!.id}`,
            ),
          );
      const skillApp = await createApp({
        databaseUrl: url!,
        webOrigin: "http://web.test",
        cookieSecure: false,
        repositoryEncryptionKey: encryptionKey,
        logger: false,
        skillResolver: async () => ({
          revision: head,
          sourceTimestamp: new Date().toISOString(),
        }),
        repositorySnapshotReader: async ({
          revision,
          guidanceRepositoryId,
        }) => {
          expect(guidanceRepositoryId).toBe(repo!.id);
          expect(revision).toBe(head);
          return {
            revision,
            files: [...mainFiles].map(([path, content]) => ({ path, content })),
          };
        },
        skillPublisher: async (input) => {
          expect(input.baseRevision).toBe(head);
          const revision = (++publication).toString(16).padStart(40, "0");
          const apply = () => {
            head = revision;
            for (const file of input.files)
              mainFiles.set(file.path, file.content);
            for (const path of input.removeSkills ?? []) mainFiles.delete(path);
          };
          if (input.advanceSource) apply();
          else {
            reviewBranch = input.branch;
            mergeProposed = apply;
          }
          return {
            revision,
            branch: input.branch,
            filesWritten: input.files.length,
          };
        },
      });
      const fetch = vi
        .spyOn(globalThis, "fetch")
        .mockImplementation(async (_url, init) => {
          if (String(_url).endsWith("/skills/missing/SKILL.md"))
            return new Response(null, { status: 404 });
          if (String(_url).endsWith("/skills/proposed/SKILL.md"))
            return new Response("---\nname: proposed\n---\nNew instructions.");
          if (
            String(_url) ===
            "https://raw.githubusercontent.com/team/skills/HEAD/skills/legacy/SKILL.md"
          )
            return new Response(
              "---\nname: Migrated skill\n---\nUpdated upstream.",
            );
          if (
            String(_url) ===
            `https://raw.githubusercontent.com/team/skills/${base}/skills/check/SKILL.md`
          )
            return new Response("---\nname: check\n---\nCheck the output.");
          if (String(_url).endsWith("/merge_requests/3"))
            return Response.json({
              id: 3,
              iid: 3,
              state: "opened",
              source_branch: reviewBranch,
              target_branch: "main",
              web_url:
                "https://skills.example.test/team/context/merge_requests/3",
            });
          if (init?.method !== "POST") return Response.json([]);
          const { source_branch, target_branch } = JSON.parse(
            String(init.body),
          );
          return Response.json({
            id: 3,
            iid: 3,
            state: "opened",
            web_url:
              "https://skills.example.test/team/context/merge_requests/3",
            source_branch,
            target_branch,
          });
        });
      try {
        const path = `/api/workspaces/${workspace}/skills`;
        const headers = { cookie: ownerCookie };
        for (let i = 0; i < 500; i++) mainFiles.set(`skills/${i}/SKILL.md`, "");
        const oversized = await skillApp.inject({
          method: "POST",
          url: path,
          headers,
          payload: {
            name: "One too many",
            instructions: "Review.",
            useCases: ["review"],
          },
        });
        expect(oversized.statusCode, oversized.body).toBe(413);
        expect(publication).toBe(0);
        mainFiles.clear();
        const saved = await skillApp.inject({
          method: "POST",
          url: path,
          headers,
          payload: {
            name: "Receipts",
            instructions: "Published guidance",
            useCases: ["review"],
          },
        });
        expect(saved.statusCode, saved.body).toBe(201);
        expect(await reindexJobs()).toMatchObject([
          {
            payload: {
              connectionId: repo!.id,
              revision: head,
              generation: repo!.generation + 1,
            },
          },
        ]);
        expect(
          await database.db
            .select()
            .from(repositoryRevisions)
            .where(eq(repositoryRevisions.connectionId, repo!.id)),
        ).toMatchObject([{ revision: head }]);
        expect(
          await database.db
            .select()
            .from(contextIndexRuns)
            .where(eq(contextIndexRuns.connectionId, repo!.id)),
        ).toMatchObject([{ revision: base, current: true }]);
        expect(mainFiles.get(".agents/skills/receipts/SKILL.md")).toContain(
          "Published guidance",
        );
        const externalPath = "skills/external/SKILL.md";
        mainFiles.set(externalPath, "Original instructions.");
        const listSkills = () =>
          skillApp.inject({ method: "GET", url: path, headers });
        const external = (await listSkills())
          .json()
          .find((skill: { name: string }) => skill.name === "external");
        expect(external.contentHash).toMatch(/^[0-9a-f]{64}$/);
        const toggle = (expectedContentHash?: string) =>
          skillApp.inject({
            method: "PATCH",
            url: `${path}/${external.id}`,
            headers,
            payload: { enabled: false, expectedContentHash },
          });
        expect((await toggle()).statusCode).toBe(409);
        mainFiles.set(externalPath, "Revised outside Werkli.");
        expect((await toggle(external.contentHash)).statusCode).toBe(409);
        expect(mainFiles.get(externalPath)).toBe("Revised outside Werkli.");
        const current = (await listSkills())
          .json()
          .find((skill: { id: string }) => skill.id === external.id);
        const toggled = await toggle(current.contentHash);
        expect(toggled.statusCode, toggled.body).toBe(200);
        expect(toggled.json().contentHash).not.toBe(current.contentHash);
        expect((await toggle(current.contentHash)).statusCode).toBe(409);
        const remove = (skillId: string, expectedContentHash?: string) =>
          skillApp.inject({
            method: "DELETE",
            url: `${path}/${skillId}`,
            headers,
            query: expectedContentHash ? { expectedContentHash } : {},
          });
        const beforeDelete = publication;
        expect((await remove(external.id)).statusCode).toBe(409);
        expect(
          (await remove(external.id, current.contentHash)).statusCode,
        ).toBe(409);
        expect(publication).toBe(beforeDelete);
        expect(
          (await remove(external.id, toggled.json().contentHash)).statusCode,
        ).toBe(204);
        expect(mainFiles.has(externalPath)).toBe(false);
        mainFiles.set(
          "skills-lock.json",
          JSON.stringify({
            version: 2,
            skills: {
              check: {
                source: "team/skills",
                sourceType: "github",
                skillPath: "skills/check/SKILL.md",
                commit: base,
              },
            },
          }),
        );
        const sync = await skillApp.inject({
          method: "POST",
          url: `${path}/sync-lock`,
          headers,
          payload: {},
        });
        expect(sync.json()).toMatchObject({ created: 1, failed: [] });
        expect(mainFiles.get(".agents/skills/check/SKILL.md")).toContain(
          "Check the output.",
        );
        expect(
          JSON.parse(mainFiles.get("skills-lock.json")!).skills.check.commit,
        ).toBe(base);
        await database.db
          .update(workspaces)
          .set({ contextPublicationMode: "forge_review" })
          .where(eq(workspaces.id, workspace));
        const jobsBeforeReview = await reindexJobs();
        const proposedPath = "skills/proposed/SKILL.md";
        const missingPath = "skills/missing/SKILL.md";
        const reviewResult = {
          reviewUrl:
            "https://skills.example.test/team/context/merge_requests/3",
          created: 1,
          updated: 0,
          unchanged: 0,
        };
        const bulk = await skillApp.inject({
          method: "POST",
          url: `${path}/import-bulk`,
          headers,
          payload: {
            reference: "team/skills",
            useCases: ["review"],
            skillPaths: [proposedPath, missingPath],
          },
        });
        expect(bulk.statusCode, bulk.body).toBe(202);
        expect(reviewBranch).toMatch(/^werkli\/skills-/);
        const history = await skillApp.inject({
          url: `${path}/reviews`,
          headers,
        });
        expect(history.statusCode, history.body).toBe(200);
        expect(history.json().reviews).toEqual([
          { number: 3, url: reviewResult.reviewUrl, state: "open" },
        ]);
        reviewBranch = reviewBranch.replace(/^werkli\//, "concord/");
        const legacyHistory = await skillApp.inject({
          url: `${path}/reviews`,
          headers,
        });
        expect(legacyHistory.json().reviews).toEqual(history.json().reviews);
        expect(bulk.json()).toEqual({
          ...reviewResult,
          source: "team/skills",
          ref: "HEAD",
          total: 2,
          failed: [{ skillPath: missingPath, reason: "HTTP 404" }],
        });
        const lock = await skillApp.inject({
          method: "POST",
          url: `${path}/sync-lock`,
          headers,
          payload: {
            lockfile: {
              version: 2,
              skills: {
                proposed: { source: "team/skills", skillPath: proposedPath },
                missing: { source: "team/skills", skillPath: missingPath },
              },
            },
          },
        });
        expect(lock.statusCode, lock.body).toBe(202);
        expect(lock.json()).toEqual({
          ...reviewResult,
          failed: [
            {
              name: "missing",
              reason: expect.stringContaining("Could not find SKILL.md"),
            },
          ],
        });
        const pending = await skillApp.inject({
          method: "PATCH",
          url: `${path}/${saved.json().id}`,
          headers,
          payload: {
            instructions: "Proposed guidance",
            expectedContentHash: saved.json().contentHash,
          },
        });
        expect(pending.statusCode, pending.body).toBe(202);
        expect(await reindexJobs()).toEqual(jobsBeforeReview);
        expect(pending.json().reviewUrl).toContain("/merge_requests/3");
        const listed = await skillApp.inject({
          method: "GET",
          url: path,
          headers,
        });
        expect(listed.json()).toContainEqual(
          expect.objectContaining({
            id: saved.json().id,
            instructions: "Published guidance",
          }),
        );
        const [owner] = await database.db
          .select()
          .from(users)
          .where(eq(users.email, ownerEmail));
        const [legacy] = await database.db
          .insert(workspaceAgentSkills)
          .values({
            workspaceId: workspace,
            createdByUserId: owner!.id,
            name: "Original skill",
            instructions: "Legacy instructions.",
            useCases: ["review"],
            sourceType: "github",
            source: "team/skills",
            skillPath: "skills/legacy/SKILL.md",
          })
          .returning();
        const legacyUrl = `${path}/${legacy!.id}`;
        const activeLegacy = async () =>
          (await listSkills())
            .json()
            .filter((s: { id: string }) => s.id === legacy!.id);
        const original = await activeLegacy();
        const preMergeRevision = head;
        const edit = await skillApp.inject({
          method: "PATCH",
          url: legacyUrl,
          headers,
          payload: {
            name: "Patched",
            expectedContentHash: original[0].contentHash,
          },
        });
        expect(edit.statusCode, edit.body).toBe(202);
        expect(await activeLegacy()).toEqual(original);
        expect(
          (await remove(legacy!.id, original[0].contentHash)).statusCode,
        ).toBe(202);
        expect(await activeLegacy()).toEqual(original);
        const refresh = await skillApp.inject({
          method: "POST",
          url: `${legacyUrl}/refresh`,
          headers,
        });
        expect(refresh.statusCode, refresh.body).toBe(202);
        expect(await activeLegacy()).toEqual(original);
        mergeProposed();
        const merged = await activeLegacy();
        expect(merged).toEqual([
          expect.objectContaining({
            name: "Migrated skill",
            instructions: "Updated upstream.",
          }),
        ]);
        expect(
          (await remove(legacy!.id, original[0].contentHash)).statusCode,
        ).toBe(409);
        expect(
          (await remove(legacy!.id, merged[0].contentHash)).statusCode,
        ).toBe(202);
        expect(await activeLegacy()).toEqual(merged);
        mergeProposed();
        expect(await activeLegacy()).toEqual([]);
        expect((await remove(legacy!.id)).statusCode).toBe(404);
        const pinnedLegacy = () =>
          database.db
            .select()
            .from(workspaceAgentSkills)
            .where(
              and(
                eq(workspaceAgentSkills.id, legacy!.id),
                visibleWorkspaceSkills(
                  database.db,
                  workspace,
                  preMergeRevision,
                  repo!.id,
                ),
              ),
            );
        expect(await pinnedLegacy()).toMatchObject([
          { instructions: "Legacy instructions." },
        ]);
        mainFiles.clear();
        head = "e".repeat(40);
        await database.db
          .update(repositoryConnections)
          .set({
            url: "https://skills.example.test/team/replacement.git",
            currentRevision: head,
            sourceGeneration: repo!.sourceGeneration + 1,
          })
          .where(eq(repositoryConnections.id, repo!.id));
        expect(await activeLegacy()).toEqual([]);
        expect(await pinnedLegacy()).toEqual([]);
        const [justDeleted] = await database.db
          .insert(workspaceAgentSkills)
          .values({
            workspaceId: workspace,
            createdByUserId: owner!.id,
            name: "Deleted before disconnect",
            instructions: "Legacy instructions.",
            useCases: ["review"],
          })
          .returning();
        mainFiles.set(
          ".werkli/skill-adoptions.json",
          JSON.stringify({ [justDeleted!.id]: null }),
        );
        const disconnected = await skillApp.inject({
          method: "DELETE",
          url: `/api/workspaces/${workspace}/repositories/context`,
          headers,
        });
        expect(disconnected.statusCode, disconnected.body).toBe(204);
        expect((await listSkills()).json()).not.toContainEqual(
          expect.objectContaining({ id: justDeleted!.id }),
        );
        expect(await activeLegacy()).toEqual([]);
        expect((await remove(legacy!.id)).statusCode).toBe(404);
      } finally {
        fetch.mockRestore();
        await skillApp.close();
        await database.db
          .update(workspaces)
          .set({ contextPublicationMode: "direct" })
          .where(eq(workspaces.id, workspace));
        await database.db
          .delete(repositoryConnections)
          .where(eq(repositoryConnections.id, repo!.id));
        await database.db
          .delete(gitForgeConnections)
          .where(eq(gitForgeConnections.id, forge!.id));
      }
    });

    test("manages multi-use-case agent skills, filters by useCase, and exposes them via MCP", async () => {
      const createSkill = await app.inject({
        method: "POST",
        url: `/api/workspaces/${workspaceId}/skills`,
        headers: { cookie: ownerCookie },
        payload: {
          name: "Security & Acceptance Standards",
          description: "Shared across PO, implementation, and review",
          instructions:
            "Always include negative test cases and Zod validation.",
          useCases: ["po", "implementation", "review"],
        },
      });
      expect(createSkill.statusCode).toBe(201);
      const skill = createSkill.json();
      expect(skill.useCases).toEqual(["po", "implementation", "review"]);
      expect(skill.contentHash).toMatch(/^[a-f0-9]{64}$/);
      const legacyEdit = await app.inject({
        method: "PATCH",
        url: `/api/workspaces/${workspaceId}/skills/${skill.id}`,
        headers: { cookie: ownerCookie },
        payload: { description: "Updated without a context file" },
      });
      expect(legacyEdit.statusCode, legacyEdit.body).toBe(200);
      expect(legacyEdit.json().contentHash).not.toBe(skill.contentHash);

      const poSkills = await app.inject({
        method: "GET",
        url: `/api/workspaces/${workspaceId}/skills?useCase=po`,
        headers: { cookie: engineerCookie },
      });
      expect(poSkills.statusCode).toBe(200);
      expect(poSkills.json().map((s: { id: string }) => s.id)).toContain(
        skill.id,
      );
      const expectedContentHash = poSkills
        .json()
        .find((s: { id: string }) => s.id === skill.id).contentHash;
      expect(expectedContentHash).toBe(legacyEdit.json().contentHash);
      const edits = await Promise.all(
        [ownerCookie, engineerCookie].map((cookie, index) =>
          app.inject({
            method: "PATCH",
            url: `/api/workspaces/${workspaceId}/skills/${skill.id}`,
            headers: { cookie },
            payload: { description: `Editor ${index}`, expectedContentHash },
          }),
        ),
      );
      expect(edits.map((edit) => edit.statusCode).sort()).toEqual([200, 409]);
      const staleDelete = await app.inject({
        method: "DELETE",
        url: `/api/workspaces/${workspaceId}/skills/${skill.id}`,
        headers: { cookie: engineerCookie },
        query: { expectedContentHash },
      });
      expect(staleDelete.statusCode).toBe(409);

      const designSkills = await app.inject({
        method: "GET",
        url: `/api/workspaces/${workspaceId}/skills?useCase=design`,
        headers: { cookie: engineerCookie },
      });
      expect(designSkills.statusCode).toBe(200);
      expect(
        designSkills.json().map((s: { id: string }) => s.id),
      ).not.toContain(skill.id);

      const mcpSkills = await app.inject({
        method: "POST",
        url: `/api/workspaces/${workspaceId}/mcp`,
        headers: { cookie: engineerCookie },
        payload: {
          jsonrpc: "2.0",
          id: 20,
          method: "tools/call",
          params: { name: "list_skills", arguments: { useCase: "review" } },
        },
      });
      expect(mcpSkills.statusCode).toBe(200);
      expect(
        JSON.parse(mcpSkills.json().result.content[0].text).skills.map(
          (s: { id: string }) => s.id,
        ),
      ).toContain(skill.id);

      const legacyDelete = await app.inject({
        method: "DELETE",
        url: `/api/workspaces/${workspaceId}/skills/${skill.id}`,
        headers: { cookie: ownerCookie },
      });
      expect(legacyDelete.statusCode, legacyDelete.body).toBe(204);

      // Import upstream SKILL.md, refresh when upstream changes, and export skills-lock.json
      let skillBody =
        "---\nname: Upstream Skill\ndescription: Version 1\n---\nFollow rule v1.\n";
      const skillUrl = "https://93.184.216.34/skills/demo/SKILL.md";
      const realFetch = globalThis.fetch;
      const fetchSkill = vi
        .spyOn(globalThis, "fetch")
        .mockImplementation(async (url, init) =>
          url === skillUrl
            ? new Response(skillBody, {
                headers: { "content-type": "text/markdown" },
              })
            : realFetch(url, init),
        );
      try {
        const imported = await app.inject({
          method: "POST",
          url: `/api/workspaces/${workspaceId}/skills/import`,
          headers: { cookie: ownerCookie },
          payload: {
            reference: skillUrl,
            useCases: ["implementation", "review"],
          },
        });
        expect(imported.statusCode).toBe(201);
        const imp = imported.json();
        expect(imp.name).toBe("Upstream Skill");
        expect(imp.computedHash).toMatch(/^[0-9a-f]{64}$/);

        // Unchanged refresh
        const refreshSame = await app.inject({
          method: "POST",
          url: `/api/workspaces/${workspaceId}/skills/${imp.id}/refresh`,
          headers: { cookie: ownerCookie },
          payload: {},
        });
        expect(refreshSame.statusCode).toBe(200);
        expect(refreshSame.json().updated).toBe(false);

        // Upstream updates -> refresh detects hash change
        skillBody =
          "---\nname: Upstream Skill\ndescription: Version 2\n---\nFollow rule v2.\n";
        const refreshUpdated = await app.inject({
          method: "POST",
          url: `/api/workspaces/${workspaceId}/skills/${imp.id}/refresh`,
          headers: { cookie: ownerCookie },
          payload: {},
        });
        expect(refreshUpdated.statusCode).toBe(200);
        expect(refreshUpdated.json().updated).toBe(true);
        expect(refreshUpdated.json().skill.instructions).toContain(
          "Follow rule v2.",
        );
        expect(refreshUpdated.json().skill.computedHash).not.toBe(
          imp.computedHash,
        );

        // Export skills-lock.json
        const lockRes = await app.inject({
          method: "GET",
          url: `/api/workspaces/${workspaceId}/skills/lockfile`,
          headers: { cookie: engineerCookie },
        });
        expect(lockRes.statusCode).toBe(200);
        expect(lockRes.json().version).toBe(1);
        expect(lockRes.json().skills["upstream-skill"].computedHash).toBe(
          refreshUpdated.json().skill.computedHash,
        );
      } finally {
        fetchSkill.mockRestore();
      }
    });

    test("verifies GitLab findings in a separate Pi pass and rechecks the original claims without closing them", async () => {
      const base = "1".repeat(40);
      let head = "2".repeat(40);
      let diffBase = base;
      let advanceBaseDuringDiff = false;
      let failBaseRead = false;
      let headAfterInference: string | undefined;
      const reviewCredentials: Array<string | undefined> = [];
      const mrUrl = "https://gitlab.example/team/context/-/merge_requests/7";
      const basePassage = " ".repeat(4200) + "Ask for confirmation";
      const headPassage = " ".repeat(4200) + "Approve refunds";
      const path = "stories/refund.md";
      const candidate = {
        filePath: path,
        side: "base",
        startLine: 1,
        endLine: 1,
        severity: "high",
        title: "Missing confirmation",
        body: "Refunds are unconditional",
        verifiersConfirmed: 9,
      };
      const responses: unknown[] = [
        {
          summary: "Candidates",
          mergeAdvice: "Check",
          findings: [
            candidate,
            { ...candidate, title: "A false alarm" },
            {
              ...candidate,
              title: "Unlocated concern",
              body: "x".repeat(10_000),
              startLine: 100,
              endLine: 101,
            },
          ],
        },
        {
          summary: "Verified",
          mergeAdvice: "Check the refund rule",
          implementationMismatches: [
            {
              kind: "design",
              source: "Refund board",
              expected: "Hover for details",
              actual: "Tap for details",
              evidence: "Touch screens have no hover state",
            },
          ],
          assessments: [
            {
              id: "2",
              verdict: "rejected",
              reason: "The cited rule already exists",
            },
            {
              id: "1",
              verdict: "confirmed",
              reason: "The story omits confirmation",
            },
            {
              id: "3",
              verdict: "insufficient_evidence",
              reason: "No such lines in the supplied text",
            },
          ],
        },
      ];
      const provider = createServer((req, res) => {
        const url = new URL(req.url!, "http://localhost");
        if (url.pathname.endsWith("/chat/completions")) {
          reviewCredentials.push(req.headers.authorization);
          const output = responses.shift();
          if (headAfterInference) head = headAfterInference;
          res.writeHead(200, { "content-type": "text/event-stream" });
          const choices = [
            {
              index: 0,
              delta: { role: "assistant", content: JSON.stringify(output) },
              finish_reason: "stop",
            },
          ];
          res.end(
            `data: ${JSON.stringify({ id: "review", object: "chat.completion.chunk", created: 1, model: "test-model", choices })}\n\ndata: [DONE]\n\n`,
          );
          return;
        }
        res.setHeader("content-type", "application/json");
        if (url.pathname.endsWith("/merge_requests/7"))
          res.end(
            JSON.stringify({
              iid: 7,
              web_url: mrUrl,
              state: "opened",
              title: "Refund rule",
              diff_refs: { head_sha: head, base_sha: diffBase },
            }),
          );
        else if (url.pathname.endsWith("/diffs")) {
          if (advanceBaseDuringDiff) diffBase = "f".repeat(40);
          res.end(
            JSON.stringify([
              {
                new_path: path,
                diff: "@@ -1 +1 @@\n-Ask for confirmation\n+Approve refunds",
              },
            ]),
          );
        } else if (
          failBaseRead &&
          url.pathname.includes("/repository/files/") &&
          url.searchParams.get("ref") === base
        ) {
          res.statusCode = 503;
          res.end("{}");
        } else if (
          url.pathname.includes("/repository/files/") &&
          [head, base].includes(url.searchParams.get("ref") ?? "")
        )
          res.end(
            JSON.stringify({
              blob_id: url.searchParams.get("ref"),
              content: Buffer.from(
                url.searchParams.get("ref") === base
                  ? `${basePassage}\n`
                  : `${headPassage}\n`,
              ).toString("base64"),
              encoding: "base64",
            }),
          );
        else {
          res.statusCode = 404;
          res.end("{}");
        }
      });
      await new Promise<void>((resolve) =>
        provider.listen(0, "127.0.0.1", resolve),
      );
      const baseUrl = `http://127.0.0.1:${(provider.address() as { port: number }).port}`;
      const [ws] = await database.db
        .insert(workspaces)
        .values({
          name: "Review test",
          slug: `review-${randomUUID()}`,
          capabilities: ["core", "product", "delivery"],
        })
        .returning();
      const [owner] = await database.db
        .select()
        .from(users)
        .where(eq(users.email, ownerEmail));
      const root = await mkdtemp(join(tmpdir(), "review-transcript-"));
      try {
        vi.stubEnv("WERKLI_WORKTREE_ROOT", root);
        vi.stubEnv("AGENTSVIEW_WORKSPACE_ID", ws!.id);
        await database.db
          .insert(workspaceMemberships)
          .values({ workspaceId: ws!.id, userId: owner!.id, roles: ["admin"] });
        const encrypted = encryptRepositoryCredential(
          { token: "fixture" },
          encryptionKey,
        );
        const [forge] = await database.db
          .insert(gitForgeConnections)
          .values({
            workspaceId: ws!.id,
            provider: "gitlab",
            baseUrl,
            accountId: 7,
            accountUsername: "test",
            apiTokenEncrypted: encrypted,
            webhookSecretEncrypted: encrypted,
          })
          .returning();
        const [reviewRepository] = await database.db
          .insert(repositoryConnections)
          .values({
            workspaceId: ws!.id,
            kind: "context",
            fullName: "team/context",
            gitForgeConnectionId: forge!.id,
            externalRepositoryId: 7,
            defaultBranch: "main",
          })
          .returning();
        const headers = { cookie: ownerCookie };
        const prefix = `/api/workspaces/${ws!.id}`;
        const bot = await app.inject({
          method: "POST",
          url: `${prefix}/agents`,
          headers,
          payload: {
            scope: "workspace_bot",
            name: "Reviewer",
            provider: "openai",
            model: "test-model",
            baseUrl: `${baseUrl}/v1`,
            credential: "fixture",
          },
        });
        const personal = await app.inject({
          method: "POST",
          url: `${prefix}/agents`,
          headers,
          payload: {
            scope: "user_agent",
            name: "Z personal reviewer",
            provider: "openai",
            model: "test-model",
            baseUrl: `${baseUrl}/v1`,
            credential: "personal-fixture",
          },
        });
        expect(personal.statusCode, personal.body).toBe(201);
        const catalog = await app.inject({
          url: `${prefix}/agents/models`,
          headers,
        });
        expect(catalog.statusCode, catalog.body).toBe(200);
        expect(
          catalog.json().map((entry: { agentId: string }) => entry.agentId),
        ).toEqual([personal.json().id, bot.json().id]);
        const run = (extra: Record<string, string> = {}) =>
          app.inject({
            method: "POST",
            url: `${prefix}/code-reviews/run`,
            headers,
            payload: {
              repositoryKind: "context",
              pullRequestNumber: 7,
              expectedPullRequestUrl: mrUrl,
              ...extra,
            },
          });
        const unavailable = await run();
        expect(unavailable.statusCode, unavailable.body).toBe(409);
        expect(unavailable.json().error.code).toBe(
          "review_context_not_indexed",
        );
        await database.db.insert(repositoryConnections).values({
          workspaceId: ws!.id,
          kind: "primary_application",
          fullName: "team/context",
          gitForgeConnectionId: forge!.id,
          externalRepositoryId: 7,
          defaultBranch: "main",
        });
        const missingApplicationContext = await run({
          repositoryKind: "primary_application",
        });
        expect(missingApplicationContext.statusCode).toBe(409);
        expect(missingApplicationContext.json().error.code).toBe(
          "context_revision_unavailable",
        );
        const requiredContext = "a".repeat(40);
        const newerContext = "b".repeat(40);
        const application = { repositoryKind: "primary_application" };
        await database.db
          .update(repositoryConnections)
          .set({ currentRevision: requiredContext })
          .where(eq(repositoryConnections.id, reviewRepository!.id));
        const unindexed = await run(application);
        expect(unindexed.json().error.code).toBe("review_context_not_indexed");
        const retryRequestId = unindexed.json().error.requestId;
        const retry = { ...application, retryRequestId };
        await database.db
          .update(repositoryConnections)
          .set({ currentRevision: newerContext })
          .where(eq(repositoryConnections.id, reviewRepository!.id));
        const indexContext = (revision: string, current: boolean) =>
          database.db.insert(contextIndexRuns).values({
            workspaceId: ws!.id,
            connectionId: reviewRepository!.id,
            status: "completed",
            revision,
            current,
            jobId: randomUUID(),
            completedAt: new Date(),
          });
        await indexContext(newerContext, true);
        expect((await run(retry)).json().error.message).toContain(
          requiredContext,
        );
        await indexContext(requiredContext, false);
        expect((await run({ retryRequestId })).json().error.code).toBe(
          "review_retry_target_changed",
        );
        diffBase = "f".repeat(40);
        expect((await run(retry)).json().error.code).toBe(
          "review_retry_target_changed",
        );
        diffBase = base;
        const originalHead = head;
        head = "e".repeat(40);
        expect((await run(retry)).json().error.code).toBe(
          "review_retry_target_changed",
        );
        head = originalHead;
        const mismatch = {
          kind: "story",
          source: "Refund story",
          expected: "Ask for confirmation",
          actual: "Approve immediately",
          evidence: "The story may duplicate the earlier confirmation step.",
        };
        responses.unshift(
          {
            summary: "Pinned retry",
            mergeAdvice: "Ready",
            findings: [],
            implementationMismatches: [mismatch],
          },
          {
            summary: "Verified retry",
            mergeAdvice: "Ready",
            assessments: [],
            implementationMismatches: [mismatch],
          },
        );
        const retried = await run(retry);
        expect(retried.statusCode, retried.body).toBe(201);
        expect(retried.json().summary).toContain(
          "Story mismatch: Refund story",
        );
        expect(retried.json().summary).not.toContain("override");
        expect(retried.json().summary).toContain(mismatch.evidence);
        expect(retried.json().summary).toContain("Verified retry");
        expect(retried.json().findings).toEqual([]);
        const retryTranscript = await readFile(
          join(root, "scoped-agentsview", ws!.id, `${retried.json().id}.jsonl`),
          "utf8",
        );
        expect(retryTranscript).toContain(requiredContext);
        expect(retryTranscript).not.toContain(newerContext);
        await database.db.insert(contextIndexRuns).values({
          workspaceId: ws!.id,
          connectionId: reviewRepository!.id,
          status: "completed",
          revision: base,
          current: false,
          jobId: randomUUID(),
          completedAt: new Date(),
        });
        const wrongUrl = await app.inject({
          headers,
          url: `${prefix}/pull-requests/7/diff?repositoryKind=context&expectedPullRequestUrl=https://other.example/pulls/7`,
        });
        expect(wrongUrl.statusCode, wrongUrl.body).toBe(409);
        advanceBaseDuringDiff = true;
        const movedBase = await app.inject({
          method: "GET",
          headers,
          url: `${prefix}/pull-requests/7/diff?repositoryKind=context&expectedHeadRevision=${head}`,
        });
        expect(movedBase.statusCode, movedBase.body).toBe(409);
        advanceBaseDuringDiff = false;
        diffBase = base;
        failBaseRead = true;
        const archive = join(root, "scoped-agentsview", ws!.id);
        const previousRuns = await readdir(archive);
        const expectedHeadRevision = "d".repeat(40);
        const failedRead = await run({ expectedHeadRevision });
        expect(failedRead.statusCode).toBeGreaterThanOrEqual(500);
        const failedRuns = (await readdir(archive)).filter(
          (name) => !previousRuns.includes(name),
        );
        expect(failedRuns).toHaveLength(1);
        const failedTranscript = await readFile(
          join(archive, failedRuns[0]!),
          "utf8",
        );
        const messages = failedTranscript
          .trim()
          .split("\n")
          .slice(1)
          .map((line) => JSON.parse(line).message.content[0].text);
        expect(JSON.parse(messages[0].split("\n")[1]).requestedTarget).toEqual({
          repositoryKind: "context",
          pullRequestNumber: 7,
          expectedHeadRevision,
          expectedPullRequestUrl: mrUrl,
        });
        expect(messages[1]).toContain(reviewRepository!.id);
        expect(
          JSON.parse(messages[2].replace("Observed evidence: ", "")),
        ).toEqual({
          pullRequestNumber: 7,
          pullRequestUrl: mrUrl,
          headRevision: head,
          baseRevision: base,
        });
        expect(messages.at(-1)).toContain("Outcome: failed");
        expect(messages.at(-1)).toMatch(/git_forge_unavailable|HTTP 503/);
        expect(responses).toHaveLength(2);
        failBaseRead = false;
        const first = await run();
        expect(first.statusCode, first.body).toBe(201);
        expect(reviewCredentials).toEqual([
          "Bearer personal-fixture",
          "Bearer personal-fixture",
          "Bearer personal-fixture",
          "Bearer personal-fixture",
        ]);
        const review = first.json();
        expect(review.summary).toContain("Design mismatch: Refund board");
        expect(review.summary).toContain("Touch screens have no hover state");
        expect(review.summary).toContain("Verified");
        expect(review.findings).toHaveLength(2);
        const [confirmed, unknown] = review.findings;
        expect(confirmed).toMatchObject({
          citationVerified: true,
          citation: {
            side: "base",
            revision: base,
            passage: basePassage,
          },
          verifiersConfirmed: 1,
        });
        expect(unknown).toMatchObject({
          citationVerified: false,
          verifiersConfirmed: 0,
          verificationReason: "No such lines in the supplied text",
          body: "x".repeat(10_000),
        });
        const transcript = await readFile(
          join(root, "scoped-agentsview", ws!.id, `${review.id}.jsonl`),
          "utf8",
        );
        expect(transcript).toContain("Verification");
        expect(transcript).toContain("The cited rule already exists");
        expect(
          transcript
            .split("\n")
            .find((line) => line.includes("Independently assess")),
        ).toContain(basePassage);
        expect((await run({ recheckReviewId: review.id })).statusCode).toBe(
          400,
        );
        const selected = {
          recheckReviewId: review.id,
          recheckFindingId: confirmed.id,
          expectedHeadRevision: head,
        };
        expect(
          (
            await run({
              recheckReviewId: review.id,
              recheckFindingId: confirmed.id,
            })
          ).statusCode,
        ).toBe(400);
        expect((await run(selected)).json().error.code).toBe(
          "review_head_unchanged",
        );
        head = "3".repeat(40);
        expect((await run(selected)).json().error.code).toBe(
          "review_head_changed",
        );
        selected.expectedHeadRevision = head;
        expect(
          (await run({ ...selected, recheckFindingId: randomUUID() }))
            .statusCode,
        ).toBe(409);
        expect(
          (await run({ ...selected, repositoryKind: "primary_application" }))
            .statusCode,
        ).toBe(404);
        headAfterInference = "4".repeat(40);
        responses.push({
          assessments: [
            {
              id: confirmed.id,
              verdict: "partly_fixed",
              reason: "The retry path is unchanged",
            },
          ],
        });
        const result = await run({
          ...selected,
          agentProfileId: bot.json().id,
        });
        expect(result.statusCode, result.body).toBe(201);
        expect(reviewCredentials.at(-1)).toBe("Bearer fixture");
        const checkedFinding = result
          .json()
          .findings.find(
            (finding: { id: string }) => finding.id === confirmed.id,
          );
        const recheckTranscript = await readFile(
          join(
            root,
            "scoped-agentsview",
            ws!.id,
            `${checkedFinding.rechecks[0].runId}.jsonl`,
          ),
          "utf8",
        );
        expect(
          recheckTranscript
            .split("\n")
            .find((line) => line.includes("Check the original claim")),
        ).toContain(headPassage);
        expect(result.json().findings).toContainEqual(
          expect.objectContaining({
            id: confirmed.id,
            decision: "open",
            rechecks: [
              expect.objectContaining({
                headRevision: selected.expectedHeadRevision,
                verdict: "partly_fixed",
                reason: "The retry path is unchanged",
              }),
            ],
          }),
        );
        expect(result.json().findings).toContainEqual(
          expect.objectContaining({
            id: unknown.id,
            decision: "open",
            rechecks: [],
          }),
        );
        await database.db
          .update(repositoryConnections)
          .set({ sourceGeneration: reviewRepository!.sourceGeneration + 1 })
          .where(eq(repositoryConnections.id, reviewRepository!.id));
        expect(
          (await run({ ...selected, expectedHeadRevision: head })).statusCode,
        ).toBe(404);
        expect(responses).toEqual([]);
      } finally {
        vi.unstubAllEnvs();
        provider.close();
        await database.db.delete(workspaces).where(eq(workspaces.id, ws!.id));
        await rm(root, { recursive: true, force: true });
      }
    }, 30_000);

    test("leaves earlier findings open when a new review omits them", async () => {
      const first = await app.inject({
        method: "POST",
        url: `/api/workspaces/${workspaceId}/code-reviews`,
        headers: { cookie: engineerCookie },
        payload: {
          mode: "human",
          baseRevision: "1".repeat(40),
          headRevision: "2".repeat(40),
          mergeAdvice: "Fix two issues",
          summary: "Initial review",
          model: "anthropic/claude-opus-5.5",
          findings: [
            {
              filePath: "src/a.ts",
              startLine: 10,
              endLine: 12,
              severity: "high",
              title: "Fixed bug",
              body: "Will be resolved",
            },
            {
              filePath: "src/b.ts",
              startLine: 20,
              endLine: 25,
              severity: "medium",
              title: "Remaining bug",
              body: "Still present",
            },
          ],
        },
      });
      expect(first.statusCode).toBe(201);
      const [fixedBug, remainingBug] = first.json().findings;

      // Follow-up review on newer headRevision reports only "Remaining bug"
      const second = await app.inject({
        method: "POST",
        url: `/api/workspaces/${workspaceId}/code-reviews`,
        headers: { cookie: engineerCookie },
        payload: {
          mode: "human",
          baseRevision: "1".repeat(40),
          headRevision: "3".repeat(40),
          mergeAdvice: "One remaining issue",
          summary: "Follow-up review",
          model: "anthropic/claude-opus-5.5",
          findings: [
            {
              filePath: "src/b.ts",
              startLine: 21,
              endLine: 26,
              severity: "medium",
              title: "Remaining bug",
              body: "Still present",
            },
          ],
        },
      });
      expect(second.statusCode).toBe(201);

      const list = await app.inject({
        method: "GET",
        url: `/api/workspaces/${workspaceId}/code-reviews`,
        headers: { cookie: engineerCookie },
      });
      const firstReloaded = list
        .json()
        .find((r: { id: string }) => r.id === first.json().id);
      expect(
        firstReloaded.findings.find(
          (f: { id: string }) => f.id === fixedBug.id,
        ),
      ).toMatchObject({ decision: "open", decisionNote: null });
      expect(
        firstReloaded.findings.find(
          (f: { id: string }) => f.id === remainingBug.id,
        ),
      ).toMatchObject({ decision: "open" });
    });

    test("loads review history for the exact pull request and repository version before limiting", async () => {
      const [owner] = await database.db
        .select()
        .from(users)
        .where(eq(users.email, ownerEmail));
      const pin = {
        kind: "application" as const,
        connectionId: randomUUID(),
        sourceGeneration: 3,
        forgeId: randomUUID(),
        externalRepositoryId: 1,
      };
      const target = {
        workspaceId,
        createdByUserId: owner!.id,
        baseRevision: "a".repeat(40),
        headRevision: "b".repeat(40),
        model: "reviewer",
        summary: "Review",
        mergeAdvice: "Reviewed",
        pullRequestNumber: 12,
        pullRequestUrl: "https://forge.example/app/pulls/12",
        repositoryPin: pin,
      };
      const [saved] = await database.db
        .insert(codeReviews)
        .values({ ...target, createdAt: new Date(0) })
        .returning();
      await database.db.insert(codeReviews).values([
        ...Array.from({ length: 50 }, (_, i) => ({
          ...target,
          pullRequestNumber: i + 13,
          pullRequestUrl: `https://forge.example/app/pulls/${i + 13}`,
        })),
        { ...target, repositoryPin: { ...pin, connectionId: randomUUID() } },
        { ...target, repositoryPin: { ...pin, sourceGeneration: 2 } },
        { ...target, pullRequestUrl: "https://other.example/app/pulls/12" },
        { ...target, repositoryPin: null },
      ]);
      const query = new URLSearchParams({
        repositoryKind: pin.kind,
        connectionId: pin.connectionId,
        sourceGeneration: "3",
        pullRequestUrl: target.pullRequestUrl,
        pullRequestNumber: "12",
      });
      const list = await app.inject({
        url: `/api/workspaces/${workspaceId}/code-reviews?${query}`,
        headers: { cookie: engineerCookie },
      });
      expect(list.statusCode).toBe(200);
      expect(list.json()).toMatchObject([{ id: saved!.id }]);
      query.delete("repositoryKind");
      const historical = await app.inject({
        url: `/api/workspaces/${workspaceId}/code-reviews?${query}`,
        headers: { cookie: engineerCookie },
      });
      expect(historical.json()).toMatchObject([{ id: saved!.id }]);
      await database.db.insert(codeReviewFindings).values({
        workspaceId,
        reviewId: saved!.id,
        filePath: "src/checkout.ts",
        startLine: 10,
        endLine: 10,
        severity: "medium",
        title: "Check retry handling",
        body: "Retrying can charge twice.",
      });
      await database.db.insert(codeReviews).values(target);
      query.delete("pullRequestUrl");
      query.delete("pullRequestNumber");
      query.append("pullRequestNumbers", "12");
      query.append("pullRequestNumbers", "13");
      const getSummary = () =>
        app.inject({
          url: `/api/workspaces/${workspaceId}/code-reviews/summary?${query}`,
          headers: { cookie: engineerCookie },
        });
      expect((await getSummary()).statusCode).toBe(403);
      const [workspace] = await database.db
        .select()
        .from(workspaces)
        .where(eq(workspaces.id, workspaceId));
      await database.db
        .update(workspaces)
        .set({ capabilities: [...workspace!.capabilities, "delivery"] })
        .where(eq(workspaces.id, workspaceId));
      try {
        const summary = await getSummary();
        expect(summary.statusCode).toBe(200);
        expect(summary.json()).toHaveLength(3);
        expect(summary.json()).toContainEqual({
          pullRequestNumber: 12,
          pullRequestUrl: target.pullRequestUrl,
          openFindings: 1,
        });
      } finally {
        await database.db
          .update(workspaces)
          .set({ capabilities: workspace!.capabilities })
          .where(eq(workspaces.id, workspaceId));
      }
    });

    test("handles workbench retry, model-switch errors, and SSE stream_error events", async () => {
      const [owner] = await database.db
        .select()
        .from(users)
        .where(eq(users.email, ownerEmail));
      const [profile] = await database.db
        .insert(workspaceAgentProfiles)
        .values({
          workspaceId: otherWorkspaceId,
          scope: "workspace_bot",
          name: "Recovery Bot",
          provider: "openai",
          model: "gpt-4o",
          createdByUserId: owner!.id,
        })
        .returning();
      const dir = await mkdtemp(join(tmpdir(), "workbench-recovery-"));
      let busy = false;
      const setModelMock = vi.fn(async () => {});
      const continueMock = vi.fn(async () => ({ submissionId: "sub-1" }));
      const compactAndContinueMock = vi.fn(async () => ({
        taskId: "task-9",
        done: Promise.resolve({ submissionId: "sub-2" }),
      }));
      const fakeHandle = {
        conversation: {} as never,
        respond: vi.fn(async () => "delivered" as const),
        submit: vi.fn(async () => ({ submissionId: "sub-0" })),
        getEntryImage: vi.fn(async () => null),
        findSubmission: vi.fn(async () => null),
        continue: continueMock,
        compactAndContinue: compactAndContinueMock,
        setModel: setModelMock,
        getModel: () => ({ provider: "openai", model: "gpt-4o" }),
        abort: vi.fn(async () => {}),
        compact: vi.fn(async () => ({ taskId: "task-1" })),
        entries: vi.fn(
          async (options?: { before?: string; limit?: number }) => {
            if (options?.before === "50") {
              return {
                items: [
                  {
                    id: "49",
                    kind: "user" as const,
                    text: "Earlier message 49",
                  },
                  {
                    id: "50",
                    kind: "assistant" as const,
                    text: "Earlier message 50",
                  },
                ],
                beforeEntryId: "48",
                hasEarlier: true,
              };
            }
            if (options?.before === "48") {
              return {
                items: [
                  {
                    id: "1",
                    kind: "user" as const,
                    text: "Oldest message 1",
                  },
                ],
                beforeEntryId: null,
                hasEarlier: false,
              };
            }
            return { items: [], beforeEntryId: null, hasEarlier: false };
          },
        ),
        reset: vi.fn(async () => {}),
        snapshot: vi.fn(async () => ({
          busy,
          compacting: false,
          streamingText: "",
          activeTools: [],
          pendingQuestions: [],
          queuedInputs: 0,
          runFailure: null,
          compactionFailure: null,
          beforeEntryId: "50",
          hasEarlier: true,
          items: [
            {
              id: "51",
              kind: "user" as const,
              text: "Recent message 51",
            },
          ],
        })),
        subscribe: vi.fn(async (onUpdate, options) => {
          onUpdate({
            busy: false,
            compacting: false,
            streamingText: "",
            activeTools: [],
            pendingQuestions: [],
            queuedInputs: 0,
            runFailure: null,
            compactionFailure: null,
            beforeEntryId: "50",
            hasEarlier: true,
            items: [],
          });
          options?.onError?.(new Error("watch hiccup"));
          options?.onEnd?.({
            kind: "failed",
            error: new Error("storage lost"),
          });
          return async () => {};
        }),
        closed: new Promise<never>(() => {}),
        close: vi.fn(async () => {}),
        signalCommandResult: vi.fn(async () => "delivered" as const),
      };
      const openSpy = vi
        .spyOn(workbench, "getOrOpenInteractiveSession")
        .mockResolvedValue(fakeHandle);
      try {
        const [thread] = await database.db
          .insert(interactiveThreads)
          .values({
            workspaceId: otherWorkspaceId,
            agentProfileId: profile!.id,
            createdByUserId: owner!.id,
            title: "Recovery thread",
            branch: "concord/impl-recovery",
            worktreePath: join(dir, "wt"),
            storagePath: join(dir, "storage"),
          })
          .returning();
        const baseUrl = `/api/workspaces/${otherWorkspaceId}/workbench/threads/${thread!.id}`;

        const retried = await app.inject({
          method: "POST",
          url: `${baseUrl}/retry`,
          headers: { cookie: ownerCookie },
          payload: { compact: false },
        });
        expect(retried.statusCode, retried.body).toBe(202);
        expect(retried.json()).toMatchObject({
          submissionId: "sub-1",
          compacted: false,
          provider: "openai",
          model: "gpt-4o",
        });
        expect(continueMock).toHaveBeenCalledWith(owner!.id);

        const compacted = await app.inject({
          method: "POST",
          url: `${baseUrl}/retry`,
          headers: { cookie: ownerCookie },
          payload: { compact: true, instructions: "Keep failing tests" },
        });
        expect(compacted.statusCode, compacted.body).toBe(202);
        expect(compacted.json()).toMatchObject({
          compacted: true,
          taskId: "task-9",
        });
        expect(compactAndContinueMock).toHaveBeenCalledWith(
          "Keep failing tests",
          owner!.id,
        );

        busy = true;
        const busyRetry = await app.inject({
          method: "POST",
          url: `${baseUrl}/retry`,
          headers: { cookie: ownerCookie },
          payload: {},
        });
        expect(busyRetry.statusCode).toBe(409);

        const busySwitch = await app.inject({
          method: "POST",
          url: `${baseUrl}/messages`,
          headers: { cookie: ownerCookie },
          payload: { content: "Switch now", model: "gpt-4.1" },
        });
        expect(busySwitch.statusCode).toBe(409);

        busy = false;
        setModelMock.mockRejectedValueOnce(new Error("invalid model id"));
        const failedSwitch = await app.inject({
          method: "POST",
          url: `${baseUrl}/retry`,
          headers: { cookie: ownerCookie },
          payload: { model: "gpt-4.1" },
        });
        expect(failedSwitch.statusCode).toBe(400);
        expect(failedSwitch.json().error.code).toBe("model_switch_failed");

        const streamRes = await app.inject({
          method: "GET",
          url: `${baseUrl}/stream`,
          headers: { cookie: ownerCookie },
        });
        expect(streamRes.statusCode).toBe(200);
        expect(streamRes.body).toContain("event: update");
        expect(streamRes.body).toContain("event: stream_error");
        expect(streamRes.body).toContain("watch hiccup");
        expect(streamRes.body).toContain("storage lost");

        const unauthEntries = await app.inject({
          method: "GET",
          url: `${baseUrl}/entries?before=50&limit=20`,
        });
        expect(unauthEntries.statusCode).toBe(401);

        const badCursor = await app.inject({
          method: "GET",
          url: `${baseUrl}/entries?before=not-a-number`,
          headers: { cookie: ownerCookie },
        });
        expect(badCursor.statusCode).toBe(400);

        const badLimit = await app.inject({
          method: "GET",
          url: `${baseUrl}/entries?before=50&limit=500`,
          headers: { cookie: ownerCookie },
        });
        expect(badLimit.statusCode).toBe(400);

        const page1 = await app.inject({
          method: "GET",
          url: `${baseUrl}/entries?before=50&limit=20`,
          headers: { cookie: ownerCookie },
        });
        expect(page1.statusCode, page1.body).toBe(200);
        expect(page1.json()).toEqual({
          items: [
            { id: "49", kind: "user", text: "Earlier message 49" },
            { id: "50", kind: "assistant", text: "Earlier message 50" },
          ],
          beforeEntryId: "48",
          hasEarlier: true,
        });
        expect(fakeHandle.entries).toHaveBeenCalledWith({
          before: "50",
          limit: 20,
        });

        const page2 = await app.inject({
          method: "GET",
          url: `${baseUrl}/entries?before=48&limit=20`,
          headers: { cookie: ownerCookie },
        });
        expect(page2.statusCode, page2.body).toBe(200);
        expect(page2.json()).toEqual({
          items: [{ id: "1", kind: "user", text: "Oldest message 1" }],
          beforeEntryId: null,
          hasEarlier: false,
        });
      } finally {
        openSpy.mockRestore();
        await rm(dir, { recursive: true, force: true });
      }
    });

    test("resets workbench thread context with optional handoff, enforces engineering.use RBAC, and records an audit event", async () => {
      const [owner] = await database.db
        .select()
        .from(users)
        .where(eq(users.email, ownerEmail));
      const [engineer] = await database.db
        .select()
        .from(users)
        .where(eq(users.email, engineerEmail));
      const [profile] = await database.db
        .insert(workspaceAgentProfiles)
        .values({
          workspaceId: otherWorkspaceId,
          scope: "workspace_bot",
          name: "Reset Bot",
          provider: "openai",
          model: "gpt-4o",
          createdByUserId: owner!.id,
        })
        .returning();
      await database.db
        .insert(workspaceMemberships)
        .values({
          workspaceId: otherWorkspaceId,
          userId: engineer!.id,
          roles: ["viewer"],
        })
        .onConflictDoNothing();
      const dir = await mkdtemp(join(tmpdir(), "workbench-reset-"));
      const resetMock = vi.fn(async () => {});
      const fakeHandle = {
        conversation: {} as never,
        respond: vi.fn(async () => "delivered" as const),
        submit: vi.fn(async () => ({ submissionId: "sub-0" })),
        getEntryImage: vi.fn(async () => null),
        findSubmission: vi.fn(async () => null),
        continue: vi.fn(async () => ({ submissionId: "sub-1" })),
        compactAndContinue: vi.fn(async () => ({
          taskId: "task-9",
          done: Promise.resolve({ submissionId: "sub-2" }),
        })),
        setModel: vi.fn(async () => {}),
        getModel: () => ({ provider: "openai", model: "gpt-4o" }),
        abort: vi.fn(async () => {}),
        compact: vi.fn(async () => ({ taskId: "task-1" })),
        entries: vi.fn(async () => ({
          items: [],
          beforeEntryId: null,
          hasEarlier: false,
        })),
        reset: resetMock,
        snapshot: vi.fn(async () => ({
          busy: false,
          compacting: false,
          streamingText: "",
          activeTools: [],
          pendingQuestions: [],
          queuedInputs: 0,
          runFailure: null,
          compactionFailure: null,
          beforeEntryId: null,
          hasEarlier: false,
          items: [],
        })),
        subscribe: vi.fn(async () => async () => {}),
        closed: new Promise<never>(() => {}),
        close: vi.fn(async () => {}),
        signalCommandResult: vi.fn(async () => "delivered" as const),
      };
      const openSpy = vi
        .spyOn(workbench, "getOrOpenInteractiveSession")
        .mockResolvedValue(fakeHandle);
      try {
        const [thread] = await database.db
          .insert(interactiveThreads)
          .values({
            workspaceId: otherWorkspaceId,
            agentProfileId: profile!.id,
            createdByUserId: owner!.id,
            title: "Resettable thread",
            branch: "concord/impl-reset",
            worktreePath: join(dir, "wt"),
            storagePath: join(dir, "storage"),
          })
          .returning();
        const resetUrl = `/api/workspaces/${otherWorkspaceId}/workbench/threads/${thread!.id}/reset`;

        const forbidden = await app.inject({
          method: "POST",
          url: resetUrl,
          headers: { cookie: engineerCookie },
          payload: { handoff: "Should be denied" },
        });
        expect(forbidden.statusCode).toBe(403);
        expect(resetMock).not.toHaveBeenCalled();

        const withHandoff = await app.inject({
          method: "POST",
          url: resetUrl,
          headers: { cookie: ownerCookie },
          payload: { handoff: "  Focus on invoice rounding tests  " },
        });
        expect(withHandoff.statusCode, withHandoff.body).toBe(200);
        expect(withHandoff.json()).toEqual({ reset: true });
        expect(resetMock).toHaveBeenCalledWith(
          "Focus on invoice rounding tests",
        );

        const withoutHandoff = await app.inject({
          method: "POST",
          url: resetUrl,
          headers: { cookie: ownerCookie },
          payload: {},
        });
        expect(withoutHandoff.statusCode, withoutHandoff.body).toBe(200);
        expect(withoutHandoff.json()).toEqual({ reset: true });
        expect(resetMock).toHaveBeenLastCalledWith(undefined);

        const audits = await database.db
          .select()
          .from(auditEvents)
          .where(
            and(
              eq(auditEvents.workspaceId, otherWorkspaceId),
              eq(auditEvents.targetId, thread!.id),
              eq(auditEvents.action, "workbench.thread_reset"),
            ),
          );
        expect(audits).toHaveLength(2);
        expect(audits.map((a) => a.metadata)).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ hasHandoff: true }),
            expect.objectContaining({ hasHandoff: false }),
          ]),
        );

        await database.db
          .update(interactiveThreads)
          .set({ status: "settled" })
          .where(eq(interactiveThreads.id, thread!.id));

        const settledReset = await app.inject({
          method: "POST",
          url: resetUrl,
          headers: { cookie: ownerCookie },
          payload: {},
        });
        expect(settledReset.statusCode).toBe(409);
      } finally {
        openSpy.mockRestore();
        await rm(dir, { recursive: true, force: true });
      }
    });
  },
);
