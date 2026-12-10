import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { and, eq } from "drizzle-orm";
import { expect, test } from "vitest";
import { createSession, sessionCookieName } from "@concord/auth";
import { createCommandArtifactStore } from "@concord/commands/artifact-store";
import {
  createDatabase,
  migrateDatabase,
  repositoryConnections,
  contextIndexRuns,
  indexedContextArtifacts,
  storyBrowserChecks,
  users,
  workspaces,
  workspaceMemberships,
} from "@concord/database";
import { createApp } from "./app.js";

test.skipIf(!process.env.TEST_DATABASE_URL)(
  "confirmations preserve both pins and passage; a copied screenshot requires current access",
  async () => {
    const url = process.env.TEST_DATABASE_URL!;
    await migrateDatabase(url);
    const { db, pool } = createDatabase(url);
    const dir = await mkdtemp(join(tmpdir(), "story-checks-"));
    const store = createCommandArtifactStore({ CONCORD_ARTIFACT_DIR: dir })!;
    const app = await createApp({
      databaseUrl: url,
      webOrigin: "http://web.test",
      cookieSecure: false,
      logger: false,
      repositoryEncryptionKey: Buffer.alloc(32, 1).toString("base64"),
      commandArtifacts: store,
    });
    const workspaceId = randomUUID(),
      otherId = randomUUID(),
      engineer = randomUUID(),
      viewer = randomUUID();
    const path = `/api/workspaces/${workspaceId}/stories/submit/browser-checks`;
    try {
      for (const id of [workspaceId, otherId])
        await db.insert(workspaces).values({
          id,
          slug: id,
          name: "Drafts",
          capabilities: ["core", "product"],
        });
      for (const id of [engineer, viewer])
        await db.insert(users).values({
          id,
          email: `${id}@example.test`,
          name: id,
          passwordHash: "unused",
        });
      await db.insert(workspaceMemberships).values([
        { workspaceId, userId: engineer, role: "engineer" },
        { workspaceId, userId: viewer, role: "viewer" },
        { workspaceId: otherId, userId: viewer, role: "viewer" },
      ]);
      const cookie = async (id: string) =>
        `${sessionCookieName}=${(await createSession(db, id)).token}`;
      const contributor = await cookie(engineer),
        reviewer = await cookie(viewer);
      const get = (path: string, cookie: string) =>
        app.inject({ url: path, headers: { cookie } });
      const post = (payload: object, cookie = contributor) =>
        app.inject({
          url: path,
          method: "POST",
          headers: { cookie, origin: "http://web.test" },
          payload,
        });
      const revision = "a".repeat(40);
      const [context] = await db
        .insert(repositoryConnections)
        .values({
          workspaceId,
          kind: "context",
          status: "current",
          currentRevision: revision,
        })
        .returning();
      const [code] = await db
        .insert(repositoryConnections)
        .values({
          workspaceId,
          kind: "primary_application",
          status: "current",
          currentRevision: "b".repeat(40),
        })
        .returning();
      const [run] = await db
        .insert(contextIndexRuns)
        .values({
          workspaceId,
          connectionId: context!.id,
          revision,
          jobId: randomUUID(),
          status: "completed",
          current: true,
        })
        .returning();
      const markdown =
        "## Acceptance criteria\n- Submit a draft.\n- Keep it after reload.";
      const [story] = await db
        .insert(indexedContextArtifacts)
        .values({
          runId: run!.id,
          path: "context/product/stories/submit.md",
          stableId: "submit",
          type: "story",
          status: "approved",
          markdown,
          authoritative: true,
          searchDocument: "",
          capabilities: ["product"],
        })
        .returning();
      const before = (await get(path, reviewer)).json();
      expect(before.attempts).toEqual([]);
      const proposal = {
        application: before.application,
        storyRevision: revision,
        criterion: before.criteria[1],
        action: "Submit and reload",
        expected: "Draft persists",
        width: 390,
        height: 844,
      };
      expect((await post(proposal, reviewer)).statusCode).toBe(403);
      expect(
        (
          await post({
            ...proposal,
            application: { ...proposal.application, revision: "e".repeat(40) },
          })
        ).statusCode,
      ).toBe(409);
      expect(
        (
          await post({
            ...proposal,
            criterion: { ...proposal.criterion, text: "different" },
          })
        ).statusCode,
      ).toBe(409);
      const first = await post(proposal);
      expect(first.statusCode, first.body).toBe(201);
      expect(first.json()).toMatchObject({
        ...proposal,
        confirmedBy: engineer,
        outcome: "Blocked",
        hasScreenshot: false,
      });
      const second = await post({ ...proposal, width: 420 });
      expect(second.statusCode).toBe(201);
      expect(second.json().id).not.toBe(first.json().id);
      const png = Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jZHsAAAAASUVORK5CYII=",
        "base64",
      );
      const checksum = createHash("sha256").update(png).digest("hex");
      const [captured] = await db
        .insert(storyBrowserChecks)
        .values({
          workspaceId,
          storyId: "submit",
          capabilities: ["product"],
          proposal,
          confirmedBy: engineer,
          outcome: "Passed",
          observation: "Draft persisted after reload.",
          screenshot: { checksum, bytes: png.length },
        })
        .returning();
      await store.put(
        `workspaces/${workspaceId}/browser-checks/${captured!.id}/screenshot.png`,
        png,
        checksum,
      );
      const imagePath = `${path}/${captured!.id}/screenshot`;
      const resultPath = `${path}/${captured!.id}`;
      expect((await get(resultPath, reviewer)).json()).toMatchObject({
        outcome: "Passed",
        hasScreenshot: true,
      });
      const image = await get(imagePath, reviewer);
      expect(image.rawPayload).toEqual(png);
      expect(image.headers["cache-control"]).toContain("no-store");
      const [otherSource] = await db
        .insert(repositoryConnections)
        .values({
          ...context!,
          id: randomUUID(),
          workspaceId: otherId,
        })
        .returning();
      const [otherRun] = await db
        .insert(contextIndexRuns)
        .values({
          ...run!,
          id: randomUUID(),
          workspaceId: otherId,
          connectionId: otherSource!.id,
          jobId: randomUUID(),
        })
        .returning();
      await db.insert(indexedContextArtifacts).values({
        ...story!,
        id: randomUUID(),
        runId: otherRun!.id,
      });
      expect(
        (await get(path.replace(workspaceId, otherId), reviewer)).json()
          .attempts,
      ).toEqual([]);
      expect(
        (await get(imagePath.replace(workspaceId, otherId), reviewer))
          .statusCode,
      ).toBe(404);
      expect(
        (
          await db
            .select()
            .from(indexedContextArtifacts)
            .where(eq(indexedContextArtifacts.id, story!.id))
        )[0],
      ).toEqual(story);
      const next = "c".repeat(40);
      await db
        .update(contextIndexRuns)
        .set({ current: false })
        .where(eq(contextIndexRuns.id, run!.id));
      const [archived] = await db
        .insert(contextIndexRuns)
        .values({
          workspaceId,
          connectionId: context!.id,
          jobId: randomUUID(),
          revision: next,
          status: "completed",
          current: true,
        })
        .returning();
      await db.insert(indexedContextArtifacts).values({
        ...story!,
        id: randomUUID(),
        runId: archived!.id,
        status: "archived",
        markdown: "## Acceptance criteria\n- New wording",
      });
      await db
        .update(repositoryConnections)
        .set({ currentRevision: next })
        .where(eq(repositoryConnections.id, context!.id));
      await db
        .update(repositoryConnections)
        .set({ currentRevision: "d".repeat(40) })
        .where(eq(repositoryConnections.id, code!.id));
      const history = (await get(path, reviewer)).json();
      expect(history.storyRevision).toBe(next);
      expect(history.attempts).toHaveLength(3);
      for (const attempt of history.attempts)
        expect(attempt).toMatchObject({
          storyRevision: revision,
          application: proposal.application,
          criterion: proposal.criterion,
        });
      expect((await post(proposal)).statusCode).toBe(409);
      await db
        .update(workspaces)
        .set({ capabilities: ["core"] })
        .where(eq(workspaces.id, workspaceId));
      expect((await get(path, reviewer)).statusCode).toBe(403);
      expect((await get(imagePath, reviewer)).statusCode).toBe(403);
      await db
        .update(workspaces)
        .set({ capabilities: ["core", "product"] })
        .where(eq(workspaces.id, workspaceId));
      expect((await get(imagePath, reviewer)).rawPayload).toEqual(png);
      await db
        .delete(workspaceMemberships)
        .where(
          and(
            eq(workspaceMemberships.workspaceId, workspaceId),
            eq(workspaceMemberships.userId, viewer),
          ),
        );
      expect((await get(path, reviewer)).statusCode).toBe(404);
      expect((await get(resultPath, reviewer)).statusCode).toBe(404);
      expect((await get(imagePath, reviewer)).statusCode).toBe(404);
    } finally {
      await app.close();
      for (const id of [workspaceId, otherId])
        await db.delete(workspaces).where(eq(workspaces.id, id));
      for (const id of [engineer, viewer])
        await db.delete(users).where(eq(users.id, id));
      await pool.end();
      await rm(dir, { recursive: true });
    }
  },
);
