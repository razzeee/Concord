import { sql, type SQL } from "drizzle-orm";

export function sameReviewedHandles(left: SQL, right: SQL) {
  const handles = (value: SQL) => sql`case when jsonb_typeof(${value})='array'
    then array(select distinct lower(handle) from jsonb_array_elements_text(${value}) as handles(handle) order by 1) end`;
  return sql`${handles(left)}=${handles(right)}`;
}

export function indexedReviewRevision(
  connectionId: string | SQL,
  metadata: SQL,
) {
  return sql<
    string | null
  >`indexed_review_revision(${connectionId}, ${metadata})`;
}

export function reviewedStoryRevision(
  connectionId: string | SQL,
  metadata: SQL,
) {
  return sql<
    string | null
  >`reviewed_story_revision(${connectionId}, ${metadata})`;
}

export function acceptedStoryMerge() {
  return sql<boolean>`case when audit_events.action='pull_request.merged_in_tandem'
    and audit_events.metadata->>'storyOutcome'='requires_review' then exists (
      select from audit_events proposal
      join audit_events reviewed on reviewed.workspace_id=proposal.workspace_id
        and reviewed.target_id=proposal.target_id and reviewed.action='story.delivery_reviewed'
        and reviewed.metadata->>'operationId'=proposal.metadata->>'operationId'
        and reviewed.metadata->>'mergeRevision' is not null
      join audit_events indexed on indexed.workspace_id=proposal.workspace_id
        and indexed.action='story.delivery' and indexed.target_id=proposal.metadata#>>'{delivery,storyId}'
        and indexed.metadata->>'connectionId'=proposal.target_id and indexed.metadata->>'cause'='git'
        and not (indexed.metadata ? 'scopeChanged')
        and indexed.metadata->>'from'=proposal.metadata#>>'{delivery,event,from}'
        and indexed.metadata->>'to'='done'
        and ${sameReviewedHandles(sql`indexed.metadata->'added'`, sql`proposal.metadata#>'{delivery,event,added}'`)}
        and ${sameReviewedHandles(sql`indexed.metadata->'removed'`, sql`proposal.metadata#>'{delivery,event,removed}'`)}
        and indexed.metadata->>'revision'=${reviewedStoryRevision(sql`proposal.target_id::uuid`, sql`reviewed.metadata`)}
      where proposal.workspace_id=audit_events.workspace_id and proposal.request_id=audit_events.request_id
        and proposal.action='story.review_requested' and proposal.metadata#>>'{delivery,event,to}'='done'
        and proposal.metadata#>>'{delivery,review,action}'='merged'
        and proposal.metadata#>>'{delivery,storyId}'=audit_events.metadata->>'linkedStoryId'
        and proposal.metadata#>>'{delivery,review,pin,connectionId}'=audit_events.target_id
        and proposal.metadata#>>'{delivery,review,pin,sourceGeneration}'=audit_events.metadata->>'sourceGeneration'
        and proposal.metadata#>>'{delivery,review,pullRequestUrl}'=audit_events.metadata->>'pullRequestUrl'
    ) else false end`;
}
