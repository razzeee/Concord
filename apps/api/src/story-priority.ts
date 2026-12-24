import { type createDatabase, storyScopeProperties } from "@werkli/database";
import type { storyDeliverySchema } from "@werkli/contracts";
import type { z } from "zod";
import { sql, type SQL } from "drizzle-orm";
import { ExtensionHttpError } from "./extension-http-error.js";

type Database = ReturnType<typeof createDatabase>["db"];

export function hasStoryPriority({ status }: { status: string | null }) {
  return !!status && !["archived", "deprecated", "superseded"].includes(status);
}

export function unchangedPlacementScope(
  run: { id: string; connectionId: string; revision: string },
  story: SQL,
  revision: SQL,
) {
  return sql<boolean>`(${revision} = ${run.revision} or exists (
    select from context_index_runs r
    join indexed_context_artifacts original on original.run_id=r.id
    join indexed_context_artifacts latest on latest.run_id=${run.id} and latest.stable_id=original.stable_id
    where r.connection_id=${run.connectionId} and r.revision=${revision} and r.status='completed'
      and original.stable_id=${story} and original.authoritative and latest.authoritative
      and original.path=latest.path and original.markdown=latest.markdown
      and ${storyScopeProperties(sql`original.properties`)}=${storyScopeProperties(sql`latest.properties`)}
  ))`;
}

export const maxContextArtifacts = 500;
export function storyPlacements(
  db: Pick<Database, "execute">,
  run: Parameters<typeof unchangedPlacementScope>[0],
  ids: string[],
) {
  return db.execute<{
    story_id: string;
    position: number;
    version: string;
    accepted_revision: string | null;
    indexed_revision: string | null;
    failed: string | null;
  }>(sql`
    select story_id, position, version, accepted_revision,
      case when indexed_revision is not null and ${unchangedPlacementScope(run, sql`p.story_id`, sql`r0.indexed_revision`)} then indexed_revision end as indexed_revision,
      case when not applied then requested_version end as failed
    from story_priorities p left join story_placement_results r0 using(connection_id,story_id)
    where connection_id = ${run.connectionId} and story_id = any(array[${sql.join(
      ids.map((id) => sql`${id}`),
      sql`, `,
    )}]::text[])`);
}

export function originalDeliveryScope(
  run: Parameters<typeof unchangedPlacementScope>[0],
  story: SQL,
  metadata: SQL,
) {
  const revision = sql`coalesce(${metadata}#>>'{delivery,scopeRevision}',${metadata}->>'scopeRevision')`;
  return sql<boolean>`(coalesce(${metadata}->>'sourceGeneration','1')=
    (select source_generation::text from repository_connections where id=${run.connectionId})
    and (${revision} is null or ${unchangedPlacementScope(run, story, revision)}))`;
}
export type PriorityColumns = Map<
  string,
  z.infer<typeof storyDeliverySchema>["status"]
>;

export async function priorityRows(
  tx: Pick<Database, "execute">,
  connectionId: string,
  columns: PriorityColumns,
) {
  const { rows } = await tx.execute<{
    id: string;
    version: string;
    position: number;
    actor: string | null;
  }>(sql`select p.story_id as id,p.version,p.position,u.name as actor
    from story_priorities p left join users u on u.id=p.actor_id
    where p.connection_id=${connectionId} order by p.position`);
  return rows.flatMap((row) => {
    const status = columns.get(row.id);
    return status ? [{ ...row, status }] : [];
  });
}

export function checkPriority(
  rows: Awaited<ReturnType<typeof priorityRows>>,
  id: string,
  version: string,
  conflict: Error,
) {
  const index = rows.findIndex((row) => row.id === id);
  const card = rows[index];
  if (!card) throw conflict;
  if (card.version !== version) {
    const number = rows
      .slice(0, index + 1)
      .filter((row) => row.status === card.status).length;
    throw new ExtensionHttpError(
      409,
      "priority_conflict",
      `${card.actor ?? "Another member"} moved this Story. It is now number ${number} in this column.`,
    );
  }
  return { card, index };
}
