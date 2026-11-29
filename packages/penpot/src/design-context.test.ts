import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { expect, test } from "vitest";
import { createDatabase, migrateDatabase, penpotConnections, penpotSnapshots, penpotSources, storyDesignLinks, users, workspaces } from "@concord/database";
import { loadWorkspaceDesignContext } from "./design-context.js";

test.skipIf(!process.env.TEST_DATABASE_URL)("story evidence keeps separate pins from one source and never replaces a missing pin with the current snapshot", async () => {
  const url = process.env.TEST_DATABASE_URL!;
  await migrateDatabase(url);
  const { db, pool } = createDatabase(url);
  const workspaceId = randomUUID();
  const userId = randomUUID();
  try {
    await db.insert(workspaces).values({ id: workspaceId, name: "Mapped designs", slug: `mapped-${workspaceId}` });
    await db.insert(users).values({ id: userId, name: "Reviewer", email: `${userId}@example.test`, passwordHash: "unused" });
    const [connection] = await db.insert(penpotConnections).values({ workspaceId, baseUrl: "https://design.example", apiTokenEncrypted: "unused", accountId: randomUUID(), accountName: "Design" }).returning();
    const [source] = await db.insert(penpotSources).values({ connectionId: connection!.id, fileId: randomUUID(), name: "Checkout" }).returning();
    const pins = await db.insert(penpotSnapshots).values(["first", "second", "current"].map(sourceRevision => ({
      sourceId: source!.id, sourceGeneration: 1, sourceRevision, checksum: "a".repeat(64), sourceUrl: "https://design.example",
      sourceModifiedAt: new Date(), objects: [], documentKey: randomUUID(), documentChecksum: "b".repeat(64), documentBytes: 2,
    }))).returning();
    await db.update(penpotSources).set({ currentSnapshotId: pins[2]!.id }).where(eq(penpotSources.id, source!.id));
    for (const pin of [pins[0], pins[1], null]) {
      await db.insert(storyDesignLinks).values({ workspaceId, storyArtifactId: "checkout", penpotSourceId: source!.id, penpotObjectId: randomUUID(), objectKind: "board",
        objectName: "Checkout", sourceUrl: source!.sourceUrl ?? "https://design.example", pinnedSnapshotId: pin?.id, createdByUserId: userId });
    }
    const mapped = await loadWorkspaceDesignContext(db, workspaceId, { storyArtifactId: "checkout" });
    expect(mapped.briefs.map(brief => brief.revision).sort()).toEqual(["first", "second"]);
    expect(mapped.promptBlock).toContain("snapshot unavailable");
    const unmapped = await loadWorkspaceDesignContext(db, workspaceId, { storyArtifactId: "unmapped" });
    expect(unmapped.briefs).toEqual([]);
    expect(unmapped.promptBlock).toContain("No pinned Penpot design");
  } finally {
    await db.delete(workspaces).where(eq(workspaces.id, workspaceId));
    await db.delete(users).where(eq(users.id, userId));
    await pool.end();
  }
});
