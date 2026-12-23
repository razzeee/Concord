import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import * as schema from "./schema.js";
import { and, isNull, sql, type SQLWrapper } from "drizzle-orm";
export * from "./review-index.js";

export function activeImplementationLink(before?: number) {
  return sql`(not (audit_events.metadata ? 'linkId') or not exists (
    select from audit_events removal where removal.workspace_id=audit_events.workspace_id
      and removal.action='story.implementation_pr_unlinked'
      and removal.metadata->>'linkId'=audit_events.metadata->>'linkId'
      ${before === undefined ? sql`` : sql`and removal.id<${before}`}))`;
}

export function storyObservationKey() {
  return sql`case when audit_events.action in ('story.review_observed','story.merge_observed') then jsonb_build_array(
    metadata->'repositoryId',metadata->'sourceGeneration',metadata->'pullRequestUrl',metadata->'linkId') end`;
}

export function legacyDeliveryEvent() {
  return sql<boolean>`(audit_events.action='story.delivery' and
    (metadata ? 'scopeChanged' or metadata->>'from'<>metadata->>'to')
    or audit_events.action='story.review_observed' and metadata ? 'legacyStatus'
    or audit_events.action='story.merge_observed' and metadata->>'reviewFailure' is distinct from 'true'
      and metadata->>'mergeOutcome' in ('requires-review','write-failed'))`;
}

export function retainedLegacyStatus(metadata?: Record<string, unknown>) {
  const status =
    metadata?.scopeChanged === true
      ? metadata.to
      : (metadata?.legacyStatus ??
        (metadata?.mergeOutcome ? metadata.from : undefined));
  if (
    status === "done" ||
    status === "in-review" ||
    status === "in-progress" ||
    status === "not-started"
  )
    return status;
  return undefined;
}

export function removedCompletedDelivery() {
  return sql<boolean>`case when audit_events.action='story.delivery' and metadata->>'cause'='git'
    and metadata->>'from'='done' and metadata->>'to'='not-started' then exists (
      select from context_index_runs r join indexed_context_artifacts a on a.run_id=r.id
      where r.workspace_id=audit_events.workspace_id and r.connection_id::text=audit_events.metadata->>'connectionId'
        and r.revision=audit_events.metadata->>'revision' and r.status='completed'
        and a.authoritative and a.type='story' and a.stable_id=audit_events.target_id
        and not (a.properties ? 'delivery')
    ) else false end`;
}

export function activeStoryObservation() {
  return sql`(audit_events.action not in ('story.review_observed','story.merge_observed') or (
    ${activeImplementationLink()} and exists (
      select from repository_connections r where r.workspace_id=audit_events.workspace_id
        and r.id::text=audit_events.metadata->>'repositoryId' and r.deleted_at is null
        and r.source_generation::text=audit_events.metadata->>'sourceGeneration')
    and (metadata ? 'linkId' or not exists (
      select from audit_events removal where removal.workspace_id=audit_events.workspace_id
        and removal.action='story.implementation_pr_unlinked' and removal.id>audit_events.id
        and removal.target_id=audit_events.metadata->>'repositoryId'
        and removal.metadata->>'sourceGeneration'=audit_events.metadata->>'sourceGeneration'
        and removal.metadata->>'pullRequestUrl'=audit_events.metadata->>'pullRequestUrl'
        and removal.metadata->>'storyArtifactId'=audit_events.target_id))))`;
}

export function storyScopeProperties(properties: SQLWrapper) {
  return sql`((jsonb_build_object('werkli_version', 1, 'relationships', '[]'::jsonb) || ${properties}) - array['delivery','status','owners'])`;
}

export function storyFingerprint(properties: SQLWrapper, markdown: SQLWrapper) {
  return sql<string>`encode(sha256(convert_to(jsonb_build_array(${properties}, ${markdown})::text, 'UTF8')), 'hex')`;
}

export function workspaceAvailable(id: SQLWrapper) {
  return sql`not exists (select from blocked_workspaces b where b.workspace_id=${id})`;
}

export function publicStoryVisible() {
  const { publicStoryRevisions: revisions, workspaces } = schema;
  return and(
    isNull(revisions.withdrawnAt),
    sql`exists (select 1 from ${workspaces} where ${workspaces.id} = ${revisions.workspaceId} and ${workspaces.archivedAt} is null and 'product' = any(${workspaces.capabilities}))`,
  );
}

export function createDatabase(connectionString = process.env.DATABASE_URL) {
  if (!connectionString) throw new Error("DATABASE_URL is required");
  const pool = new Pool({ connectionString });
  return { db: drizzle(pool, { schema }), pool };
}

export function draftSourceMatches(
  draft: Pick<
    typeof schema.contextDrafts.$inferSelect,
    "connectionId" | "baseGeneration" | "baseSourceGeneration"
  >,
  connection: Pick<
    typeof schema.repositoryConnections.$inferSelect,
    "id" | "generation" | "sourceGeneration"
  >,
) {
  return (
    draft.connectionId === connection.id &&
    (draft.baseSourceGeneration === null
      ? draft.baseGeneration === connection.generation
      : draft.baseSourceGeneration === connection.sourceGeneration)
  );
}

export * from "./schema.js";
export * from "./gap-sources.js";
export * from "./delivery-sources.js";
export * from "./agent-profiles.js";
export * from "./ai-usage.js";
export * from "./repository-reindex.js";
export * from "./skill-adoptions.js";
export * from "./schedule-outcome.js";
export * from "./migrate-database.js";
