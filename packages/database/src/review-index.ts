import { sql, type SQL, type SQLWrapper } from "drizzle-orm";
import { deliveryProposalSchema } from "@werkli/contracts";
import type { createDatabase } from "./index.js";
import type { auditEvents } from "./schema.js";

type Transaction = Parameters<
  Parameters<ReturnType<typeof createDatabase>["db"]["transaction"]>[0]
>[0];
type WriteAudit = (
  tx: Transaction,
  event: typeof auditEvents.$inferInsert,
) => PromiseLike<unknown>;

export function deliveryReviewOrder(metadata: SQLWrapper, id: SQLWrapper) {
  return sql`(${metadata}->>'mergeRevision' is not null) desc,
    case when ${metadata}->>'mergeRevision' is not null or ${metadata}->>'merged'='true' then ${id} end asc nulls last,
    date_trunc('milliseconds',nullif(${metadata}->>'sourceTimestamp','')::timestamptz) desc nulls last,
    (${metadata}->>'decision'='closed') asc, ${id} desc`;
}

export function effectiveDeliveryReview(
  prior: Record<string, unknown> | undefined,
  next: Record<string, unknown>,
) {
  if (!prior) return next;
  if (prior.mergeRevision) return prior;
  if (next.mergeRevision) return next;
  if (prior.merged) return prior;
  if (next.merged) return next;
  const at = Date.parse(String(next.sourceTimestamp));
  const previous = Date.parse(String(prior.sourceTimestamp));
  if (
    !Number.isFinite(at) ||
    at < previous ||
    (at === previous &&
      (next.decision === "closed" ||
        (next.decision === "open" && prior.decision !== "closed")))
  )
    return prior;
  return next;
}

export async function reconcileDeliveryReview(
  tx: Transaction,
  recordAudit: WriteAudit,
  input: {
    workspaceId: string;
    connectionId: string;
    sourceGeneration: number;
    actorId: string | null;
    requestId: string;
    operationId: string;
    decision: string;
    sourceTimestamp: string;
    requestedAt: string;
    merged: boolean;
    mergeRevision: string | null;
    fastForwardCandidate?: string | undefined;
    modified: boolean;
    delivery: unknown;
  },
) {
  const {
    workspaceId,
    connectionId,
    sourceGeneration,
    requestId,
    operationId,
    sourceTimestamp,
    merged,
    fastForwardCandidate,
    modified,
  } = input;
  const proposal = deliveryProposalSchema.parse(input.delivery);
  const [last] = (
    await tx.execute<{ metadata: Record<string, unknown> }>(sql`
    select metadata from audit_events where workspace_id=${workspaceId} and target_id=${connectionId}
      and action='story.delivery_reviewed' and metadata->>'operationId'=${operationId}
      and metadata->>'sourceGeneration'=${String(sourceGeneration)}
    order by ${deliveryReviewOrder(sql`metadata`, sql`id`)} limit 1`)
  ).rows;
  const prior = last?.metadata;
  let decision = input.decision;
  if (decision === "open") {
    if (prior?.decision === "closed") decision = "reopened";
    else
      decision =
        typeof prior?.decision === "string" ? prior.decision : "opened";
  }
  let mergeRevision = merged ? input.mergeRevision : null;
  if (merged && !mergeRevision && fastForwardCandidate) {
    const included = await tx.execute(
      sql`select 1 where ${indexedReviewRevision(connectionId, sql`jsonb_build_object('mergeRevision',${fastForwardCandidate}::text,'sourceGeneration',${sourceGeneration}::integer)`)} is not null`,
    );
    if (included.rowCount) mergeRevision = fastForwardCandidate;
  }
  const alreadyMerged = !!prior?.mergeRevision || prior?.merged === true;
  const effective = effectiveDeliveryReview(prior, {
    decision,
    sourceTimestamp,
    merged,
    mergeRevision,
  });
  if (
    effective !== prior &&
    (merged ||
      prior?.decision !== decision ||
      prior.sourceTimestamp !== sourceTimestamp)
  )
    await recordAudit(tx, {
      workspaceId,
      actorId: input.actorId,
      action: "story.delivery_reviewed",
      targetType: "repository_connection",
      targetId: connectionId,
      requestId,
      outcome: "succeeded",
      metadata: {
        operationId,
        decision,
        sourceTimestamp,
        requestedAt: input.requestedAt,
        sourceGeneration,
        mergeRevision,
        ...(merged && { merged: true }),
        ...(fastForwardCandidate && !mergeRevision && { fastForwardCandidate }),
        ...(modified || (alreadyMerged && prior?.superseded)
          ? { superseded: true, delivery: { storyId: proposal.storyId } }
          : { delivery: input.delivery }),
      },
    });
  if (!mergeRevision || modified) return effective;
  if (proposal.placement)
    await tx.execute(sql`select reconcile_story_placements(connection_id, workspace_id, revision)
    from context_index_runs where connection_id=${connectionId} and current for update`);
  if (proposal.scopeRevision)
    await recordReviewedScopeChanges(
      tx,
      recordAudit,
      connectionId,
      sourceGeneration,
      workspaceId,
      requestId,
      [proposal.storyId],
    );
  return effective;
}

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

export function reviewedStoryStatusRevision(
  connectionId: string | SQL,
  metadata: SQL,
) {
  return sql<
    string | null
  >`reviewed_story_status_revision(${connectionId}, ${metadata})`;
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
        and indexed.metadata->>'revision'=${reviewedStoryStatusRevision(sql`proposal.target_id::uuid`, sql`reviewed.metadata`)}
      where proposal.workspace_id=audit_events.workspace_id and proposal.request_id=audit_events.request_id
        and proposal.action='story.review_requested' and proposal.metadata#>>'{delivery,event,to}'='done'
        and proposal.metadata#>>'{delivery,review,action}'='merged'
        and proposal.metadata#>>'{delivery,storyId}'=audit_events.metadata->>'linkedStoryId'
        and proposal.metadata#>>'{delivery,review,pin,connectionId}'=audit_events.target_id
        and proposal.metadata#>>'{delivery,review,pin,sourceGeneration}'=audit_events.metadata->>'sourceGeneration'
        and proposal.metadata#>>'{delivery,review,pullRequestUrl}'=audit_events.metadata->>'pullRequestUrl'
    ) else false end`;
}

export function storyScopeProperties(properties: SQLWrapper) {
  return sql`((jsonb_build_object('werkli_version', 1, 'relationships', '[]'::jsonb) || ${properties}) - array['delivery','status','owners'])`;
}

export async function recordReviewedScopeChanges(
  tx: Transaction,
  recordAudit: WriteAudit,
  connectionId: string,
  sourceGeneration: number,
  workspaceId: string,
  requestId: string,
  storyIds: string[],
) {
  if (!storyIds.length) return;
  const { rows } = await tx.execute<{
    id: string;
    revision: string;
    status: string;
  }>(sql`
    select distinct on (s.stable_id) s.stable_id as id,r.revision,d.metadata->>'to' as status
    from context_index_runs r join indexed_context_artifacts s on s.run_id=r.id
    join lateral (
      select metadata from audit_events where workspace_id=${workspaceId} and target_id=s.stable_id
        and action='story.delivery' and metadata->>'connectionId'=${connectionId}
        and (metadata ? 'scopeChanged' or metadata->>'from'<>metadata->>'to')
      order by id desc limit 1
    ) d on d.metadata->>'cause'='git' and not (d.metadata ? 'scopeChanged')
      and d.metadata->>'sourceGeneration'=${String(sourceGeneration)}
      and d.metadata->>'to'=s.properties#>>'{delivery,status}'
    join context_index_runs decision on decision.connection_id=r.connection_id and decision.status='completed'
      and decision.revision=d.metadata->>'revision'
    join indexed_context_artifacts accepted on accepted.run_id=decision.id and accepted.authoritative
      and accepted.type='story' and accepted.stable_id=s.stable_id
      and accepted.properties#>>'{delivery,status}'=d.metadata->>'to'
      and accepted.markdown=s.markdown
      and ${storyScopeProperties(sql`accepted.properties`)}=${storyScopeProperties(sql`s.properties`)}
    join audit_events a on a.workspace_id=${workspaceId} and a.target_id=${connectionId}
      and a.action='story.delivery_reviewed' and a.metadata->>'mergeRevision' is not null
      and a.metadata->>'sourceGeneration'=${String(sourceGeneration)}
      and a.metadata#>>'{delivery,storyId}'=s.stable_id
      and a.metadata#>>'{delivery,event,from}'=d.metadata->>'from'
      and a.metadata#>>'{delivery,event,to}'=d.metadata->>'to'
    join context_index_runs original on original.connection_id=r.connection_id and original.status='completed'
      and original.revision=a.metadata#>>'{delivery,scopeRevision}'
    join indexed_context_artifacts b on b.run_id=original.id and b.authoritative and b.type='story' and b.stable_id=s.stable_id
    where r.connection_id=${connectionId} and r.current and s.authoritative and s.type='story'
      and s.stable_id=any(array[${sql.join(
        storyIds.map((id) => sql`${id}`),
        sql`, `,
      )}]::text[])
      and d.metadata->>'to' in ('done','in-progress','in-review')
      and (b.markdown<>s.markdown or ${storyScopeProperties(sql`b.properties`)}<>${storyScopeProperties(sql`s.properties`)})
      and decision.revision=${indexedReviewRevision(connectionId, sql`a.metadata`)}
      and (decision.revision=a.metadata->>'mergeRevision' or
        coalesce(accepted.story_review_status_revision,accepted.story_status_revision,
          accepted.story_decision_revision,accepted.story_revision)=a.metadata->>'mergeRevision')
    order by s.stable_id,a.id desc`);
  for (const { id, revision, status } of rows)
    await recordAudit(tx, {
      workspaceId,
      actorId: null,
      action: "story.delivery",
      targetType: "story",
      targetId: id,
      requestId,
      outcome: "succeeded",
      metadata: {
        connectionId,
        sourceGeneration,
        revision,
        cause: "git",
        scopeChanged: true,
        actor: null,
        at: new Date().toISOString(),
        from: status,
        to: status,
        added: [],
        removed: [],
      },
    });
}
