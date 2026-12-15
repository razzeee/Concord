import { and, eq, inArray, isNull } from "drizzle-orm";
import type { GapScanSelection } from "@concord/contracts";
import type { createDatabase } from "./index.js";
import {
  repositoryConnections as repo,
  penpotConnections as connection,
  penpotSources as design,
  penpotSnapshots as snapshot,
} from "./schema.js";

type Reader = Pick<ReturnType<typeof createDatabase>["db"], "select">;

export async function gapSources(
  db: Reader,
  workspaceId: string,
  includeDesigns: boolean,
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
  const repositories = rows.flatMap(
    ({ id, name, url, revision, generation }) =>
      url && revision
        ? [
            {
              id,
              name: name ?? `Repository ${id.slice(0, 8)}`,
              revision,
              generation,
            },
          ]
        : [],
  );
  const designs = includeDesigns
    ? await db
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
        .orderBy(design.id)
    : [];
  return { repositories, designs };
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
