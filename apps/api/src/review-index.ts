import { sql, type SQL } from "drizzle-orm";

export function sameReviewedHandles(left: SQL, right: SQL) {
  const handles = (value: SQL) => sql`case when jsonb_typeof(${value})='array'
    then array(select distinct lower(handle) from jsonb_array_elements_text(${value}) as handles(handle) order by 1) end`;
  return sql`${handles(left)}=${handles(right)}`;
}

export function reviewMergedAt(metadata: SQL, recordedAt: SQL) {
  return sql`case when ${metadata} ? 'requestedAt' then
    least(${recordedAt}, greatest((${metadata}->>'requestedAt')::timestamptz,(${metadata}->>'sourceTimestamp')::timestamptz))
    else ${recordedAt} end`;
}

export function indexedReviewRevision(
  connectionId: string,
  metadata: SQL,
  recordedAt: SQL,
) {
  return sql<string | null>`(
    select revision from context_index_runs
    where connection_id=${connectionId} and status='completed'
      and (revision=${metadata}->>'mergeRevision' or
        (created_at>=${reviewMergedAt(metadata, recordedAt)} and ${metadata}#>'{delivery,placement}' is null))
    order by (revision=${metadata}->>'mergeRevision') desc, created_at
    limit 1
  )`;
}
