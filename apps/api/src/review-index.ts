import { sql, type SQL } from "drizzle-orm";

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
