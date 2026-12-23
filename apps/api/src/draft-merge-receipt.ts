import {
  draftMergeReceiptSchema,
  followUpStoryPath,
  workbenchStorySelectionSchema,
} from "@werkli/contracts";
import {
  auditEvents,
  activeImplementationLink,
  contextIndexRuns,
  indexedContextArtifacts,
  interactiveThreads,
  repositoryConnections,
  repositoryRevisions,
  type createDatabase,
} from "@werkli/database";
import {
  and,
  desc,
  eq,
  gte,
  isNull,
  lt,
  lte,
  or,
  sql,
  type SQL,
} from "drizzle-orm";

type Reader = Pick<ReturnType<typeof createDatabase>["db"], "select">;

export function threadRepositorySource(
  repositoryId: string,
  generation: number,
  legacyPrimary: SQL | undefined,
) {
  return and(
    or(
      eq(interactiveThreads.applicationConnectionId, repositoryId),
      legacyPrimary &&
        and(isNull(interactiveThreads.applicationConnectionId), legacyPrimary),
    ),
    eq(
      sql`coalesce(${interactiveThreads.applicationSourceGeneration}, 1)`,
      generation,
    ),
  );
}

export function auditRepositoryGeneration(
  repositoryId: string,
  generation: number,
) {
  return sql<string | null>`coalesce(
    ${auditEvents.metadata}->>'sourceGeneration',
    (select ${repositoryRevisions.sourceGeneration}::text from ${repositoryRevisions}
     where ${repositoryRevisions.connectionId} = ${repositoryId}
       and ${repositoryRevisions.synchronizedAt} <= ${auditEvents.createdAt}
     order by ${repositoryRevisions.synchronizedAt} desc, ${repositoryRevisions.sourceGeneration} desc limit 1),
    ${generation === 1 ? "1" : null}::text)`;
}

export async function verifiedDraftReceipt(
  reader: Reader,
  workspaceId: string,
  event: Pick<
    typeof auditEvents.$inferSelect,
    "id" | "metadata" | "createdAt" | "targetId"
  >,
) {
  const receipt = draftMergeReceiptSchema.safeParse({
    ...event.metadata,
    receiptId: event.id,
  }).data;
  if (!receipt?.merged || receipt.connectionId !== event.targetId)
    return undefined;
  if (receipt.linkedStoryId || !followUpStoryPath(receipt)) return receipt;
  const [thread] = await reader
    .select({
      storyArtifactId: interactiveThreads.storyArtifactId,
      storyRevision: interactiveThreads.storyRevision,
      storyPath: interactiveThreads.storyPath,
    })
    .from(interactiveThreads)
    .innerJoin(
      repositoryConnections,
      eq(repositoryConnections.id, receipt.connectionId),
    )
    .where(
      and(
        eq(interactiveThreads.workspaceId, workspaceId),
        eq(interactiveThreads.reviewHandoff, false),
        lte(interactiveThreads.createdAt, event.createdAt),
        threadRepositorySource(
          receipt.connectionId,
          receipt.sourceGeneration,
          and(
            eq(repositoryConnections.kind, "primary_application"),
            gte(interactiveThreads.createdAt, repositoryConnections.createdAt),
          ),
        ),
        eq(interactiveThreads.pullRequestNumber, receipt.pullRequestNumber),
        eq(interactiveThreads.pullRequestUrl, receipt.pullRequestUrl),
      ),
    )
    .orderBy(desc(interactiveThreads.updatedAt))
    .limit(1);
  let pin = thread;
  if (!pin) {
    const [opened] = await reader
      .select({ metadata: auditEvents.metadata })
      .from(auditEvents)
      .where(
        and(
          eq(auditEvents.workspaceId, workspaceId),
          eq(auditEvents.targetId, receipt.connectionId),
          eq(auditEvents.action, "story.implementation_pr_opened"),
          activeImplementationLink(event.id),
          lt(auditEvents.id, event.id),
          eq(
            auditRepositoryGeneration(
              receipt.connectionId,
              receipt.sourceGeneration,
            ),
            String(receipt.sourceGeneration),
          ),
          eq(
            sql`${auditEvents.metadata}->>'pullRequestUrl'`,
            receipt.pullRequestUrl,
          ),
        ),
      )
      .orderBy(desc(auditEvents.id))
      .limit(1);
    const story = workbenchStorySelectionSchema.safeParse(
      opened?.metadata,
    ).data;
    if (story?.storyPath && story.storyRevision)
      pin = {
        storyPath: story.storyPath,
        storyRevision: story.storyRevision,
        storyArtifactId: story.storyArtifactId ?? null,
      };
  }
  if (!pin || pin.storyPath !== receipt.linkedStoryPath) return receipt;
  const linkedStoryId = await pinnedStoryId(reader, workspaceId, pin);
  return linkedStoryId ? { ...receipt, linkedStoryId } : receipt;
}

export async function pinnedStoryId(
  reader: Reader,
  workspaceId: string,
  pin: {
    storyArtifactId?: string | null;
    storyPath: string | null;
    storyRevision: string | null;
  },
) {
  if (pin.storyArtifactId) return pin.storyArtifactId;
  if (!pin.storyRevision || !pin.storyPath) return undefined;
  const [story] = await reader
    .select({ id: indexedContextArtifacts.stableId })
    .from(indexedContextArtifacts)
    .innerJoin(
      contextIndexRuns,
      eq(contextIndexRuns.id, indexedContextArtifacts.runId),
    )
    .where(
      and(
        eq(contextIndexRuns.workspaceId, workspaceId),
        eq(contextIndexRuns.status, "completed"),
        eq(contextIndexRuns.revision, pin.storyRevision),
        eq(indexedContextArtifacts.path, pin.storyPath),
        eq(indexedContextArtifacts.type, "story"),
        eq(indexedContextArtifacts.authoritative, true),
      ),
    )
    .limit(1);
  return story?.id;
}
