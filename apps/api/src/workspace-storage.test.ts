import { randomUUID } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  rm,
  symlink,
  truncate,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq, inArray } from "drizzle-orm";
import { createSession, sessionCookieName } from "@concord/auth";
import {
  createDatabase,
  jobOutbox,
  migrateDatabase,
  users,
  workspaceMemberships,
  workspaces,
} from "@concord/database";
import { expect, test, vi } from "vitest";
import { createApp } from "./app.js";

const databaseUrl = process.env.TEST_DATABASE_URL;

test.skipIf(!databaseUrl)(
  "workspace storage reflects retained files after retries and cleanup",
  async ({ onTestFinished }) => {
    const root = await mkdtemp(join(tmpdir(), "storage-"));
    const database = createDatabase(databaseUrl!);
    onTestFinished(async () => {
      vi.unstubAllEnvs();
      await database.pool.end();
      await rm(root, { recursive: true, force: true });
    });
    vi.stubEnv("CONCORD_ARTIFACT_DIR", root);
    vi.stubEnv("CONCORD_STORAGE_WARNINGS", undefined);
    await migrateDatabase(databaseUrl!);
    const workspaceId = randomUUID();
    const other = randomUUID();
    const userId = randomUUID();
    onTestFinished(async () => {
      await database.db
        .delete(workspaces)
        .where(inArray(workspaces.id, [workspaceId, other]));
      await database.db.delete(users).where(eq(users.id, userId));
    });
    await database.db.insert(users).values({
      id: userId,
      name: "Ada",
      email: `${userId}@example.test`,
      passwordHash: "unused",
    });
    await database.db
      .insert(workspaces)
      .values({ id: workspaceId, name: "Library", slug: workspaceId });
    await database.db
      .insert(workspaceMemberships)
      .values({ workspaceId, userId, roles: ["admin"] });
    const cookie = `${sessionCookieName}=${(await createSession(database.db, userId)).token}`;
    const signals: string[] = [];
    const app = await createApp({
      databaseUrl: databaseUrl!,
      webOrigin: "http://web.test",
      cookieSecure: false,
      repositoryEncryptionKey: Buffer.alloc(32, 7).toString("base64"),
      logger: {
        stream: {
          write(line: string) {
            if (line.includes('"signal":')) signals.push(line);
          },
        },
      },
    });
    onTestFinished(() => app.close());
    const read = (id = workspaceId) =>
      app.inject({
        method: "GET",
        url: `/api/workspaces/${id}/storage`,
        headers: { cookie },
      });
    await database.db
      .insert(workspaces)
      .values({ id: other, name: "Private", slug: other });
    const captures = join(root, "workspaces", workspaceId, "threads");
    const snapshots = join(root, "penpot", workspaceId);
    const privateDir = join(root, "workspaces", other);
    for (const dir of [captures, snapshots, privateDir])
      await mkdir(dir, { recursive: true });
    await writeFile(join(privateDir, "secret"), "private");
    await symlink(privateDir, join(captures, "external"));
    await writeFile(join(root, "repository.git"), "git");
    await writeFile(join(captures, "output.tmp"), "partial");
    const file = join(captures, "output");
    await writeFile(file, "");
    await truncate(file, 900_000_000);
    expect((await read()).json()).toEqual({
      bytes: 900_000_000,
      warning: null,
    });
    expect((await read(other)).statusCode).toBe(404);
    vi.stubEnv("CONCORD_STORAGE_WARNINGS", "true");
    expect((await read()).json()).toEqual({
      bytes: 900_000_000,
      warning: "near",
    });
    await truncate(file, 1_000_000_000);
    expect((await read()).json()).toEqual({
      bytes: 1_000_000_000,
      warning: "reached",
    });
    const snapshot = join(snapshots, "document.json");
    await writeFile(snapshot, "{}");
    await writeFile(snapshot, "{}");
    expect((await read()).json()).toEqual({
      bytes: 1_000_000_002,
      warning: "reached",
    });
    await rm(file);
    expect((await read()).json()).toEqual({ bytes: 2, warning: null });
    vi.stubEnv("CONCORD_ARTIFACT_DIR", snapshot);
    const unavailable = await read();
    expect(unavailable.statusCode).toBe(503);
    expect(unavailable.body).not.toContain(root);
    await database.db
      .update(workspaceMemberships)
      .set({ roles: ["viewer"] })
      .where(eq(workspaceMemberships.userId, userId));
    expect((await read()).statusCode).toBe(403);
    const jobId = randomUUID();
    await database.db.insert(jobOutbox).values({
      id: jobId,
      queue: "private-name",
      payload: { prompt: "private-prompt" },
    });
    onTestFinished(async () => {
      await database.db.delete(jobOutbox).where(eq(jobOutbox.id, jobId));
    });
    const ready = await app.inject({ method: "GET", url: "/health/ready" });
    expect(ready.json()).toEqual({ service: "api", status: "ok" });
    expect(signals.map((line) => JSON.parse(line))).toContainEqual(
      expect.objectContaining({
        signal: "readiness",
        status: "ok",
        pendingDispatch: expect.any(Number),
        durationMs: expect.any(Number),
      }),
    );
    expect(signals.map((line) => JSON.parse(line))).toContainEqual(
      expect.objectContaining({
        signal: "workspace_storage",
        bytes: 1_000_000_002,
      }),
    );
    expect(JSON.parse(signals.at(-1)!).pendingDispatch).toBeGreaterThan(0);
    for (const value of [workspaceId, other, cookie, root, "private-", "/api/"])
      expect(signals.join("")).not.toContain(value);
  },
);
