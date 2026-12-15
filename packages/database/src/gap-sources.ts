import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import type { GapScanSelection } from "@concord/contracts";
import type { createDatabase } from "./index.js";
import {
  applicationIndexRuns as app,
  repositoryConnections as repo,
  penpotConnections as connection,
  penpotSources as design,
  penpotSnapshots as snapshot,
} from "./schema.js";

type Reader = Pick<ReturnType<typeof createDatabase>["db"], "select">;

export function currentGapIndex(workspaceId: string) {
  return and(
    eq(repo.workspaceId, workspaceId),
    eq(app.workspaceId, workspaceId),
    eq(repo.id, app.connectionId),
    inArray(repo.kind, ["application", "primary_application"]),
    eq(repo.status, "current"),
    isNull(repo.deletedAt),
    isNull(repo.pendingUrl),
    eq(repo.sourceGeneration, app.sourceGeneration),
    eq(repo.url, app.sourceUrl),
    eq(repo.ref, app.sourceRef),
    eq(repo.currentRevision, app.revision),
    eq(app.current, true),
    eq(app.status, "completed"),
    sql`${app.fileCount} = (${app.coverage}->>'indexedFileCount')::int`,
    sql`${app.id} = (
      select latest.id from ${app} latest
      where latest.connection_id = ${repo.id} and latest.workspace_id = ${repo.workspaceId}
        and latest.source_generation = ${repo.sourceGeneration}
        and latest.revision = ${repo.currentRevision}
      order by latest.attempts desc, latest.created_at desc limit 1
    )`,
  );
}

export async function gapSources(
  db: Reader,
  workspaceId: string,
  includeDesigns: boolean,
  canRead: (url: string) => Promise<boolean>,
) {
  const rows = await db
    .select({
      id: repo.id,
      name: repo.fullName,
      url: repo.url,
      revision: repo.currentRevision,
      generation: repo.sourceGeneration,
    })
    .from(repo)
    .where(
      and(
        eq(repo.workspaceId, workspaceId),
        inArray(repo.kind, ["application", "primary_application"]),
        eq(repo.status, "current"),
        isNull(repo.deletedAt),
        isNull(repo.pendingUrl),
      ),
    )
    .orderBy(repo.id);
  const repositories: GapScanSelection["repositories"] = [];
  for (const { id, name, url, revision, generation } of rows) {
    if (url && revision && (await canRead(url)))
      repositories.push({
        id,
        name: name ?? `Repository ${id.slice(0, 8)}`,
        revision,
        generation,
      });
  }
  const designs = includeDesigns ? await gapDesigns(db, workspaceId) : [];
  return { repositories, designs };
}

export function gapDesigns(db: Reader, workspaceId: string) {
  return db
    .select({
      id: design.id,
      name: design.name,
      snapshotId: snapshot.id,
    })
    .from(design)
    .innerJoin(connection, eq(connection.id, design.connectionId))
    .innerJoin(snapshot, eq(snapshot.id, design.currentSnapshotId))
    .where(
      and(
        eq(connection.workspaceId, workspaceId),
        eq(connection.status, "current"),
        eq(design.status, "current"),
        eq(snapshot.sourceGeneration, connection.sourceGeneration),
      ),
    )
    .orderBy(design.id);
}

export function hasGapSources(
  current: Awaited<ReturnType<typeof gapSources>>,
  selection: GapScanSelection,
) {
  return (
    selection.repositories.every((pin) =>
      current.repositories.some(
        (repo) =>
          repo.id === pin.id &&
          repo.generation === pin.generation &&
          repo.revision === pin.revision,
      ),
    ) &&
    selection.designs.every((pin) =>
      current.designs.some(
        (design) =>
          design.id === pin.id && design.snapshotId === pin.snapshotId,
      ),
    )
  );
}
