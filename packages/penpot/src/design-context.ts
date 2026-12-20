import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve, sep } from "node:path";
import { sql, or, isNull, isNotNull, and, asc, eq } from "drizzle-orm";
import {
  type createDatabase,
  contextIndexRuns,
  indexedContextArtifacts,
  indexedContextRelationships,
  repositoryConnections,
  penpotConnections,
  penpotSnapshots,
  penpotSources,
  storyDesignLinks,
} from "@werkli/database";
import {
  extractPenpotDesignBrief,
  formatDesignBriefsForPrompt,
  type PenpotDesignBrief,
} from "./index.js";
import { reviewedDesignMappings } from "./reviewed-design-mappings.js";
export { reviewedDesignMappings };

type Database = Pick<ReturnType<typeof createDatabase>["db"], "select">;

export async function acceptedDesignLinks(
  db: Database,
  workspaceId: string,
  runId: string,
  connectionId: string,
  stableIds: string[],
) {
  const subjects = sql.param([...new Set(stableIds)]);
  const artifactId = designLinkArtifactId(db, workspaceId);
  const links = await db
    .select({
      stableId: artifactId,
      sourceId: storyDesignLinks.penpotSourceId,
      objectId: storyDesignLinks.penpotObjectId,
    })
    .from(storyDesignLinks)
    .where(
      and(
        eq(storyDesignLinks.workspaceId, workspaceId),
        sql`${artifactId} = any(${subjects}::text[])`,
        or(
          isNull(storyDesignLinks.mockupSourceGeneration),
          isNotNull(storyDesignLinks.pinnedSnapshotId),
        ),
      ),
    );
  const relationships = await db
    .select({
      stableId: indexedContextArtifacts.stableId,
      path: indexedContextArtifacts.path,
      targets: sql<string[]>`json_agg(${indexedContextRelationships.target})`,
    })
    .from(indexedContextRelationships)
    .innerJoin(
      indexedContextArtifacts,
      eq(
        indexedContextArtifacts.id,
        indexedContextRelationships.sourceArtifactId,
      ),
    )
    .where(
      and(
        eq(indexedContextRelationships.runId, runId),
        eq(indexedContextRelationships.type, "represented-by"),
        eq(indexedContextArtifacts.authoritative, true),
        sql`${indexedContextArtifacts.stableId} = any(${subjects}::text[])`,
      ),
    )
    .groupBy(indexedContextArtifacts.stableId, indexedContextArtifacts.path);
  for (const { stableId, path, targets } of relationships) {
    if (!stableId) continue;
    const pins = await reviewedDesignMappings(
      db,
      { workspaceId, connectionId, stableId, path },
      targets,
    );
    for (const { sourceId, objectId } of pins)
      links.push({ stableId, sourceId, objectId });
  }
  const accepted = new Set(
    links.map((link) =>
      JSON.stringify([link.stableId, link.sourceId, link.objectId]),
    ),
  );
  return (stableId: string, sourceId: string, objectId: string) =>
    accepted.has(JSON.stringify([stableId, sourceId, objectId]));
}

function indexedStory(db: Database) {
  return db
    .select({ id: indexedContextArtifacts.stableId })
    .from(indexedContextArtifacts)
    .innerJoin(
      contextIndexRuns,
      eq(indexedContextArtifacts.runId, contextIndexRuns.id),
    )
    .innerJoin(
      repositoryConnections,
      eq(contextIndexRuns.connectionId, repositoryConnections.id),
    );
}
export function designLinkArtifactId(db: Database, workspaceId: string) {
  const originalId = indexedStory(db)
    .where(
      and(
        eq(contextIndexRuns.workspaceId, workspaceId),
        eq(contextIndexRuns.revision, storyDesignLinks.artifactRevision),
        eq(indexedContextArtifacts.authoritative, true),
        eq(indexedContextArtifacts.path, storyDesignLinks.storyArtifactId),
      ),
    )
    .limit(1);
  return sql<string>`coalesce((${originalId}), ${storyDesignLinks.storyArtifactId})`;
}
export function storyDesignLinkForArtifact(
  db: Database,
  workspaceId: string,
  artifactId: string,
) {
  const currentId = indexedStory(db)
    .where(
      and(
        eq(contextIndexRuns.workspaceId, workspaceId),
        eq(contextIndexRuns.current, true),
        eq(repositoryConnections.status, "current"),
        eq(repositoryConnections.currentRevision, contextIndexRuns.revision),
        eq(indexedContextArtifacts.authoritative, true),
        eq(indexedContextArtifacts.path, artifactId),
      ),
    )
    .limit(1);
  return and(
    eq(storyDesignLinks.workspaceId, workspaceId),
    sql`${designLinkArtifactId(db, workspaceId)} = coalesce((${currentId}), ${artifactId})`,
  );
}

const MAX_SNAPSHOT_BYTES = 32 * 1024 * 1024;

export function artifactRoot(env: NodeJS.ProcessEnv = process.env) {
  return resolve(
    env.WERKLI_ARTIFACT_DIR?.trim() || "/var/lib/concord-artifacts",
  );
}

export async function readPenpotSnapshotDocument(
  snapshot: Pick<
    typeof penpotSnapshots.$inferSelect,
    "documentKey" | "documentBytes" | "documentChecksum"
  >,
  env: NodeJS.ProcessEnv = process.env,
): Promise<Record<string, unknown> | null> {
  if (snapshot.documentBytes < 0 || snapshot.documentBytes > MAX_SNAPSHOT_BYTES)
    return null;
  const rootDir = artifactRoot(env);
  const relativeKey = snapshot.documentKey.replace(/^\/+/, "");
  if (!relativeKey) return null;
  const targetPath = resolve(rootDir, relativeKey);
  if (!targetPath.startsWith(`${rootDir}${sep}`)) return null;
  try {
    const bytes = await readFile(targetPath);
    if (bytes.length !== snapshot.documentBytes) return null;
    if (
      createHash("sha256").update(bytes).digest("hex") !==
      snapshot.documentChecksum
    )
      return null;
    const parsed: unknown = JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(bytes),
    );
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

export interface LoadedWorkspaceDesignContext {
  confirmedObjects: (import("@werkli/contracts").PenpotReviewObject & {
    artifactRevision: string | null;
  })[];
  objects: import("@werkli/contracts").PenpotReviewObject[];
  gaps: string[];
  briefs: PenpotDesignBrief[];
  promptBlock: string;
  linkedCount: number;
  hasNewerRevision: boolean;
}

export async function loadWorkspaceDesignContext(
  db: Database,
  workspaceId: string,
  options?: {
    storyArtifactId?: string | undefined;
    publishedObjects?: import("@werkli/contracts").PenpotReviewObject[];
    fullBriefs?: boolean;
  },
): Promise<LoadedWorkspaceDesignContext> {
  const sources = await db
    .select({
      sourceId: penpotSources.id,
      sourceName: penpotSources.name,
      fileId: penpotSources.fileId,
      currentSnapshotId: penpotSources.currentSnapshotId,
      sourceStatus: penpotSources.status,
      connectionStatus: penpotConnections.status,
    })
    .from(penpotSources)
    .innerJoin(
      penpotConnections,
      eq(penpotSources.connectionId, penpotConnections.id),
    )
    .where(eq(penpotConnections.workspaceId, workspaceId))
    .orderBy(asc(penpotSources.id));

  const humanLinks = options?.storyArtifactId
    ? await db
        .select()
        .from(storyDesignLinks)
        .where(
          and(
            or(
              isNull(storyDesignLinks.mockupSourceGeneration),
              isNotNull(storyDesignLinks.pinnedSnapshotId),
            ),
            storyDesignLinkForArtifact(
              db,
              workspaceId,
              options.storyArtifactId,
            ),
          ),
        )
        .orderBy(
          asc(storyDesignLinks.penpotSourceId),
          asc(storyDesignLinks.pinnedSnapshotId),
          asc(storyDesignLinks.penpotObjectId),
        )
    : [];
  const links = [
    ...humanLinks,
    ...(options?.publishedObjects ?? []).map((object) => ({
      penpotSourceId: object.sourceId,
      pinnedSnapshotId: object.snapshotId,
      penpotObjectId: object.objectId,
    })),
  ];
  const gaps: string[] = [];
  let hasNewerRevision = false;
  for (const link of links) {
    if (!sources.some((source) => source.sourceId === link.penpotSourceId))
      gaps.push(
        `Mapped Penpot source unavailable for snapshot ${link.pinnedSnapshotId}.`,
      );
  }
  const briefs: (PenpotDesignBrief & { sourceId: string })[] = [];
  const objects: LoadedWorkspaceDesignContext["objects"] = [];
  const confirmedObjects: LoadedWorkspaceDesignContext["confirmedObjects"] = [];
  for (const src of sources) {
    const mapped = links.filter((link) => link.penpotSourceId === src.sourceId);
    const pins = options?.storyArtifactId
      ? mapped.map((link) => link.pinnedSnapshotId)
      : [src.currentSnapshotId];
    if (
      pins.length &&
      (src.connectionStatus !== "current" || src.sourceStatus !== "current")
    ) {
      gaps.push(
        `Penpot source ${src.sourceName} is not current. Only retained snapshots are available.`,
      );
    }
    for (const snapshotId of new Set(pins)) {
      const [snap] = snapshotId
        ? await db
            .select()
            .from(penpotSnapshots)
            .where(
              and(
                eq(penpotSnapshots.id, snapshotId),
                eq(penpotSnapshots.sourceId, src.sourceId),
              ),
            )
            .limit(1)
        : [];
      if (!snap) {
        gaps.push(`Penpot snapshot unavailable for ${src.sourceName}.`);
        continue;
      }
      const document = await readPenpotSnapshotDocument(snap);
      for (const link of humanLinks.filter(
        (link) =>
          link.penpotSourceId === src.sourceId &&
          link.pinnedSnapshotId === snap.id,
      )) {
        const object = snap.objects.find(
          (item) => item.id === link.penpotObjectId,
        );
        if (object)
          confirmedObjects.push({
            sourceId: src.sourceId,
            revision: snap.sourceRevision,
            snapshotId: snap.id,
            objectId: object.id,
            name: object.name,
            kind: object.kind,
            artifactRevision: link.artifactRevision,
          });
      }
      if (
        src.connectionStatus === "current" &&
        src.sourceStatus === "current"
      ) {
        for (const object of snap.objects.slice(0, 100 - objects.length)) {
          objects.push({
            sourceId: src.sourceId,
            revision: snap.sourceRevision,
            snapshotId: snap.id,
            objectId: object.id,
            name: object.name,
            kind: object.kind,
          });
        }
      }
      if (!document)
        gaps.push(
          `Only indexed object metadata is available for Penpot snapshot ${snap.id}.`,
        );
      if (mapped.length && snapshotId !== src.currentSnapshotId) {
        hasNewerRevision ||= src.currentSnapshotId !== null;
        gaps.push(
          src.currentSnapshotId
            ? `A newer revision exists for ${src.sourceName}. Only the accepted revision ${snap.sourceRevision} (snapshot ${snap.id}) was supplied.`
            : `The current revision of ${src.sourceName} is unavailable. Only the accepted snapshot ${snap.id} was supplied.`,
        );
      }
      briefs.push({
        sourceId: src.sourceId,
        ...extractPenpotDesignBrief({
          sourceName: src.sourceName,
          fileId: src.fileId,
          snapshotId: snap.id,
          revision: snap.sourceRevision,
          objects: snap.objects,
          document,
          includeNestedBoards: options?.fullBriefs,
          preferredObjectIds: mapped
            .filter((link) => link.pinnedSnapshotId === snap.id)
            .map((link) => link.penpotObjectId),
        }),
      });
    }
  }
  if (options?.storyArtifactId && !links.length)
    gaps.push("No pinned Penpot design is mapped to this artifact.");

  return {
    objects,
    confirmedObjects,
    briefs,
    gaps,
    promptBlock: [
      formatDesignBriefsForPrompt(briefs, { full: options?.fullBriefs }),
      ...gaps,
    ]
      .filter(Boolean)
      .join("\n"),
    linkedCount: links.length,
    hasNewerRevision,
  };
}
