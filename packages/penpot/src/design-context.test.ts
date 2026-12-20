import { createHash, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { eq } from "drizzle-orm";
import { describe, expect, test } from "vitest";
import {
  createDatabase,
  migrateDatabase,
  penpotConnections,
  penpotSnapshots,
  penpotSources,
  storyDesignLinks,
  users,
  workspaces,
} from "@werkli/database";
import {
  artifactRoot,
  loadWorkspaceDesignContext,
  readPenpotSnapshotDocument,
} from "./design-context.js";

test.each([undefined, "", "   "])(
  "uses the artifact volume for an unset or blank root: %s",
  (value) => {
    expect(artifactRoot({ WERKLI_ARTIFACT_DIR: value })).toBe(
      "/var/lib/concord-artifacts",
    );
  },
);

describe("readPenpotSnapshotDocument", () => {
  test("reads and verifies a local Penpot snapshot document under WERKLI_ARTIFACT_DIR", async () => {
    const rootDir = await mkdtemp(join(tmpdir(), "concord-penpot-snap-"));
    try {
      const payload = JSON.stringify({
        data: {
          pages: ["page-1"],
          pagesIndex: {
            "page-1": {
              id: "page-1",
              name: "Page 1",
              objects: {
                "board-1": {
                  id: "board-1",
                  type: "frame",
                  name: "Color Settings",
                  width: 640,
                  height: 480,
                },
              },
            },
          },
        },
      });
      const bytes = Buffer.from(payload, "utf8");
      const documentChecksum = createHash("sha256").update(bytes).digest("hex");
      const documentKey = `penpot/ws-1/src-1/${documentChecksum}.json`;
      const fullPath = join(rootDir, documentKey);
      await mkdir(dirname(fullPath), { recursive: true });
      await writeFile(fullPath, bytes);

      const loaded = await readPenpotSnapshotDocument(
        { documentKey, documentBytes: bytes.length, documentChecksum },
        { WERKLI_ARTIFACT_DIR: rootDir },
      );
      expect(loaded).toEqual(JSON.parse(payload));

      // Rejects checksum mismatch
      expect(
        await readPenpotSnapshotDocument(
          {
            documentKey,
            documentBytes: bytes.length,
            documentChecksum: "0".repeat(64),
          },
          { WERKLI_ARTIFACT_DIR: rootDir },
        ),
      ).toBeNull();

      // Rejects byte-length mismatch
      expect(
        await readPenpotSnapshotDocument(
          { documentKey, documentBytes: bytes.length + 1, documentChecksum },
          { WERKLI_ARTIFACT_DIR: rootDir },
        ),
      ).toBeNull();

      expect(
        await readPenpotSnapshotDocument(
          {
            documentKey: "../outside.json",
            documentBytes: bytes.length,
            documentChecksum,
          },
          { WERKLI_ARTIFACT_DIR: rootDir },
        ),
      ).toBeNull();

      // Returns null for missing file
      expect(
        await readPenpotSnapshotDocument(
          {
            documentKey: "penpot/ws-1/src-1/missing.json",
            documentBytes: 2,
            documentChecksum: "a".repeat(64),
          },
          { WERKLI_ARTIFACT_DIR: rootDir },
        ),
      ).toBeNull();

      // Rejects oversized snapshot (> 32 MiB)
      expect(
        await readPenpotSnapshotDocument(
          { documentKey, documentBytes: 33 * 1024 * 1024, documentChecksum },
          { WERKLI_ARTIFACT_DIR: rootDir },
        ),
      ).toBeNull();
    } finally {
      await rm(rootDir, { recursive: true, force: true });
    }
  });
});

test.skipIf(!process.env.TEST_DATABASE_URL)(
  "story evidence keeps separate pins from one source and never replaces a missing pin with the current snapshot",
  async () => {
    const url = process.env.TEST_DATABASE_URL!;
    await migrateDatabase(url);
    const { db, pool } = createDatabase(url);
    const workspaceId = randomUUID();
    const userId = randomUUID();
    try {
      await db.insert(workspaces).values({
        id: workspaceId,
        name: "Mapped designs",
        slug: `mapped-${workspaceId}`,
      });
      await db.insert(users).values({
        id: userId,
        name: "Reviewer",
        email: `${userId}@example.test`,
        passwordHash: "unused",
      });
      const [connection] = await db
        .insert(penpotConnections)
        .values({
          workspaceId,
          baseUrl: "https://design.example",
          apiTokenEncrypted: "unused",
          accountId: randomUUID(),
          accountName: "Design",
        })
        .returning();
      const [source] = await db
        .insert(penpotSources)
        .values({
          connectionId: connection!.id,
          fileId: randomUUID(),
          name: "Checkout",
        })
        .returning();
      const pins = await db
        .insert(penpotSnapshots)
        .values(
          ["first", "second", "current"].map((sourceRevision) => ({
            sourceId: source!.id,
            sourceGeneration: 1,
            sourceRevision,
            checksum: "a".repeat(64),
            sourceUrl: "https://design.example",
            sourceModifiedAt: new Date(),
            objects: [],
            documentKey: randomUUID(),
            documentChecksum: "b".repeat(64),
            documentBytes: 2,
          })),
        )
        .returning();
      await db
        .update(penpotSources)
        .set({ currentSnapshotId: pins[2]!.id })
        .where(eq(penpotSources.id, source!.id));
      for (const pin of [pins[0], pins[1], null]) {
        await db.insert(storyDesignLinks).values({
          workspaceId,
          storyArtifactId: "checkout",
          penpotSourceId: source!.id,
          penpotObjectId: randomUUID(),
          objectKind: "board",
          objectName: "Checkout",
          sourceUrl: source!.sourceUrl ?? "https://design.example",
          pinnedSnapshotId: pin?.id,
          createdByUserId: userId,
        });
      }
      const mapped = await loadWorkspaceDesignContext(db, workspaceId, {
        storyArtifactId: "checkout",
      });
      expect(mapped.briefs.map((brief) => brief.revision).sort()).toEqual([
        "first",
        "second",
      ]);
      expect(mapped.promptBlock).toContain("snapshot unavailable");
      const unmapped = await loadWorkspaceDesignContext(db, workspaceId, {
        storyArtifactId: "unmapped",
      });
      expect(unmapped.briefs).toEqual([]);
      expect(unmapped.promptBlock).toContain("No pinned Penpot design");
    } finally {
      await db.delete(workspaces).where(eq(workspaces.id, workspaceId));
      await db.delete(users).where(eq(users.id, userId));
      await pool.end();
    }
  },
);
