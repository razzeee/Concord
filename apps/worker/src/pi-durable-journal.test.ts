import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import {
  analysisSessions,
  createDatabase,
  migrateDatabase,
  users,
  workspaces,
} from "@concord/database";
import {
  createModels,
  createPiDurableDriver,
} from "@concord/agents/pi-durable";
import { createPiDurableJournal } from "./pi-durable-journal.js";

const url = process.env.TEST_DATABASE_URL;
describe.skipIf(!url)("Pi Durable PostgreSQL checkpoints", () => {
  const database = createDatabase(url ?? "postgres://unused@localhost/unused");
  const workspaceId = randomUUID(),
    sessionId = randomUUID(),
    userId = randomUUID();
  beforeAll(async () => {
    await migrateDatabase(url!);
    await database.db.insert(users).values({
      id: userId,
      name: "Journal test",
      email: `${userId}@example.test`,
      passwordHash: "not-a-login-hash",
    });
    await database.db.insert(workspaces).values({
      id: workspaceId,
      name: "Journal test",
      slug: `journal-${workspaceId}`,
      capabilities: ["core"],
    });
    await database.db.insert(analysisSessions).values({
      id: sessionId,
      workspaceId,
      requestedByUserId: userId,
      operationId: randomUUID(),
      instruction: "Journal test",
      origin: { kind: "task", taskId: "checkpoint" },
      capabilities: ["core"],
      executionProvenance: {
        agent: "test",
        adapter: "test",
        provider: "test",
        model: "test",
      },
    });
  });
  afterAll(async () => {
    await database.db.delete(workspaces).where(eq(workspaces.id, workspaceId));
    await database.db.delete(users).where(eq(users.id, userId));
    await database.pool.end();
  });
  test("survives a new journal instance and admits only one competing claim", async () => {
    const scope = { workspaceId, sessionId, operationId: randomUUID() };
    const journal = createPiDurableJournal(database.db, scope);
    const driver = createPiDurableDriver({
      models: createModels(),
      journal,
      authorize: async () => {},
    });
    const initial = await driver.prepare({
      ...scope,
      runtimeId: randomUUID(),
      directory: "/workspace",
      agent: "review",
      providerID: "managed",
      modelID: "model",
      instruction: "Saved input",
      inputHash: "a".repeat(64),
      permissions: [{ permission: "*", pattern: "*", action: "deny" }],
    });
    const reloaded = createPiDurableJournal(database.db, scope);
    expect(await reloaded.read()).toEqual(initial);
    const claimed = { ...initial, version: 1, phase: "running" as const };
    const claims = await Promise.all([
      journal.replace(0, claimed),
      reloaded.replace(0, claimed),
    ]);
    expect(claims.sort()).toEqual([false, true]);
    expect(await reloaded.read()).toEqual(claimed);
    await expect(
      driver.prepare({
        ...initial.request,
        instruction: "Different saved input",
      }),
    ).rejects.toThrow("pi_durable_operation_conflict");
  });
  test("does not expose or overwrite another workspace's checkpoint", async () => {
    const scope = { workspaceId, sessionId, operationId: randomUUID() };
    const journal = createPiDurableJournal(database.db, scope);
    const driver = createPiDurableDriver({
      models: createModels(),
      journal,
      authorize: async () => {},
    });
    const initial = await driver.prepare({
      ...scope,
      runtimeId: randomUUID(),
      directory: "/workspace",
      agent: "review",
      providerID: "managed",
      modelID: "model",
      instruction: "Saved input",
      inputHash: "b".repeat(64),
      permissions: [],
    });
    const other = createPiDurableJournal(database.db, {
      ...scope,
      workspaceId: randomUUID(),
    });
    expect(await other.read()).toBeUndefined();
    await expect(other.initialize(initial)).rejects.toThrow(
      "pi_durable_operation_scope_mismatch",
    );
    await expect(other.replace(0, { ...initial, version: 1 })).rejects.toThrow(
      "pi_durable_operation_scope_mismatch",
    );
    expect(await journal.read()).toEqual(initial);
  });
});
