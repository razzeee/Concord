import { recordAudit } from "@werkli/audit";
import { deliveryEventSchema, storyDeliverySchema } from "@werkli/contracts";
import {
  auditEvents,
  contextIndexRuns,
  type createDatabase,
  indexedContextArtifacts,
  repositoryConnections,
} from "@werkli/database";
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import { activeAssignees, personalHandle } from "./document-owners.js";

type Database = ReturnType<typeof createDatabase>["db"];
type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];

export async function recordStoryDepartures(
  tx: Transaction,
  workspaceId: string,
  memberId: string,
  actor: { id: string; name: string },
  requestId: string,
) {
  const handle = await personalHandle(tx, memberId);
  if (!handle || (await activeAssignees(tx, workspaceId, [handle])).length)
    return [];
  const [repo] = await tx
    .select({
      id: repositoryConnections.id,
      revision: repositoryConnections.currentRevision,
      sourceGeneration: repositoryConnections.sourceGeneration,
    })
    .from(repositoryConnections)
    .where(
      and(
        eq(repositoryConnections.workspaceId, workspaceId),
        eq(repositoryConnections.kind, "context"),
        isNull(repositoryConnections.deletedAt),
      ),
    )
    .for("update");
  if (!repo) return [];
  const [run] = await tx
    .select({ id: contextIndexRuns.id, revision: contextIndexRuns.revision })
    .from(contextIndexRuns)
    .where(
      and(
        eq(contextIndexRuns.connectionId, repo.id),
        eq(contextIndexRuns.current, true),
      ),
    );
  const at = new Date().toISOString();
  if (repo.revision && repo.revision !== run?.revision)
    await recordAudit(tx, {
      workspaceId,
      actorId: actor.id,
      requestId,
      action: "story.departure_pending_index",
      targetType: "repository",
      targetId: repo.id,
      outcome: "succeeded",
      metadata: {
        revision: repo.revision,
        sourceGeneration: repo.sourceGeneration,
        handle,
        actor: actor.name,
        at,
      },
    });
  if (!run) return [];
  const stories = await tx
    .select({
      id: indexedContextArtifacts.stableId,
      path: indexedContextArtifacts.path,
      properties: indexedContextArtifacts.properties,
    })
    .from(indexedContextArtifacts)
    .where(
      and(
        eq(indexedContextArtifacts.runId, run.id),
        eq(indexedContextArtifacts.type, "story"),
        eq(indexedContextArtifacts.authoritative, true),
      ),
    );
  if (!stories.length) return [];
  const events = await tx
    .select({ storyId: auditEvents.targetId, metadata: auditEvents.metadata })
    .from(auditEvents)
    .where(
      and(
        eq(auditEvents.workspaceId, workspaceId),
        inArray(auditEvents.action, [
          "story.delivery",
          "story.assignment_ended",
        ]),
        sql`${auditEvents.metadata}->>'connectionId' = ${repo.id}`,
        sql`(lower((${auditEvents.metadata}->'added')::text)::jsonb @> ${JSON.stringify([handle])}::jsonb or lower((${auditEvents.metadata}->'removed')::text)::jsonb @> ${JSON.stringify([handle])}::jsonb)`,
      ),
    )
    .orderBy(asc(auditEvents.id));
  const latest = new Map(
    events.map((event) => [
      event.storyId,
      deliveryEventSchema.safeParse(event.metadata).data,
    ]),
  );
  const cleanup = [];
  for (const story of stories) {
    if (!story.id) continue;
    const change = latest.get(story.id);
    const delivery = storyDeliverySchema.safeParse(
      story.properties.delivery,
    ).data;
    if (
      !(change
        ? change.added.some((ref) => ref.toLowerCase() === handle)
        : delivery?.assignees.some((ref) => ref.toLowerCase() === handle))
    )
      continue;
    const status = delivery?.status ?? change!.to;
    await recordAudit(tx, {
      workspaceId,
      actorId: actor.id,
      requestId,
      action: "story.assignment_ended",
      targetType: "story",
      targetId: story.id,
      outcome: "succeeded",
      metadata: {
        connectionId: repo.id,
        cause: "departure",
        actor: actor.name,
        at,
        from: status,
        to: status,
        added: [],
        removed: [handle],
      },
    });
    cleanup.push({
      workspaceId,
      path: story.path,
      baseRevision: run.revision,
      handle,
    });
  }
  return cleanup;
}
export type StoryDepartures = Awaited<ReturnType<typeof recordStoryDepartures>>;

export async function endedAssignments(
  db: Database | Transaction,
  workspaceId: string,
  connectionId: string,
  storyId: string,
) {
  const rows = await db
    .select({ action: auditEvents.action, metadata: auditEvents.metadata })
    .from(auditEvents)
    .where(
      and(
        eq(auditEvents.workspaceId, workspaceId),
        eq(auditEvents.targetId, storyId),
        inArray(auditEvents.action, [
          "story.assignment_ended",
          "story.delivery",
        ]),
        sql`${auditEvents.metadata}->>'connectionId' = ${connectionId}`,
      ),
    )
    .orderBy(asc(auditEvents.id));
  const ended = new Set<string>();
  for (const row of rows)
    updateEndedAssignments(
      ended,
      row.action,
      deliveryEventSchema.parse(row.metadata),
    );
  return ended;
}

export function updateEndedAssignments(
  ended: Set<string>,
  action: string,
  event: { added: string[]; removed: string[] },
) {
  if (action === "story.assignment_ended")
    for (const handle of event.removed) ended.add(handle.toLowerCase());
  for (const handle of event.added) ended.delete(handle.toLowerCase());
}
