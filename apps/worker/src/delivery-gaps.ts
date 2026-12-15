import { projectStoryMarkdown } from "@concord/context";
import {
  commitShaSchema,
  draftMergeReceiptSchema,
  type GapAssessment,
  type GapScanSelection,
} from "@concord/contracts";
import {
  auditEvents,
  deliverySources,
  type createDatabase,
  type indexedContextArtifacts,
} from "@concord/database";
import { and, eq, inArray } from "drizzle-orm";
import { currentDocument, type Finding } from "./document-gaps.js";

type Artifact = typeof indexedContextArtifacts.$inferSelect;

export async function deliveryGaps(
  tx: Pick<ReturnType<typeof createDatabase>["db"], "select">,
  workspaceId: string,
  selection: GapScanSelection,
  readable: Artifact[],
  artifacts: Artifact[],
  connections: Map<string, Set<string>>,
) {
  const repositories = new Map(
    selection.repositories.map((repo) => [repo.id, repo]),
  );
  const sources = await deliverySources(tx, workspaceId, [
    ...repositories.keys(),
  ]);
  if (
    sources.length !== repositories.size ||
    sources.some(
      (source) => repositories.get(source.id)?.generation !== source.generation,
    )
  )
    return null;
  const events = await tx
    .select({
      id: auditEvents.id,
      target: auditEvents.targetId,
      metadata: auditEvents.metadata,
    })
    .from(auditEvents)
    .where(
      and(
        eq(auditEvents.workspaceId, workspaceId),
        eq(auditEvents.action, "pull_request.merged_in_tandem"),
        eq(auditEvents.outcome, "succeeded"),
        eq(auditEvents.targetType, "repository_connection"),
        inArray(auditEvents.targetId, [...repositories.keys()]),
      ),
    )
    .orderBy(auditEvents.id);
  const selected = new Set(selection.documentIds);
  const stories = new Map(
    readable
      .filter(currentDocument)
      .filter((a) => a.type === "story" && selected.has(a.id))
      .map((a) => [a.stableId, a]),
  );
  const deliveries = new Map<
    string,
    NonNullable<GapAssessment["deliveryEvidence"]>
  >();
  for (const event of events) {
    const receipt = draftMergeReceiptSchema.safeParse({
      ...event.metadata,
      receiptId: event.id,
    }).data;
    if (
      !receipt?.merged ||
      receipt.connectionId !== event.target ||
      !receipt.linkedStoryId
    )
      continue;
    const repo = repositories.get(receipt.connectionId);
    const story = stories.get(receipt.linkedStoryId);
    if (
      !repo ||
      repo.generation !== receipt.sourceGeneration ||
      repo.name !== receipt.repositoryFullName ||
      !story ||
      story.path !== receipt.linkedStoryPath ||
      receipt.storyOutcome === "not_linked" ||
      receipt.storyOutcome === "story_changed"
    )
      continue;
    const merged = commitShaSchema.safeParse(receipt.mergeCommitSha).data;
    const records = deliveries.get(story.stableId) ?? [];
    records.push({
      receiptId: event.id,
      repositoryId: repo.id,
      generation: repo.generation,
      repository: repo.name,
      pullRequestNumber: receipt.pullRequestNumber,
      revision: merged ?? receipt.reviewedHead,
      mergedRevision: !!merged,
    });
    deliveries.set(story.stableId, records);
  }
  const proofs = readable.filter((a) => a.type === "acceptance-evidence");
  if (
    proofs.length !==
    artifacts.filter(
      (a) =>
        a.type === "acceptance-evidence" ||
        a.path.startsWith("context/delivery/acceptance-evidence/"),
    ).length
  )
    return null;
  const checked = proofs
    .filter(currentDocument)
    .filter((a) => a.markdown.trim());
  const findings: Finding[] = [];
  for (const [subject, deliveryEvidence] of deliveries) {
    const story = stories.get(subject)!;
    if (checked.some((a) => connections.get(story.id)?.has(a.id))) continue;
    const { acceptanceCriteria, description, errors } = projectStoryMarkdown(
      story.markdown,
    );
    const quote = (acceptanceCriteria || description).trim().slice(0, 1000);
    if (errors.length || !quote) continue;
    findings.push({
      subject,
      artifactId: story.id,
      discrepancy: "missing-acceptance-evidence",
      quote,
      reason: `No link or relationship connects ${subject} to an active or approved acceptance record. ${checked.length ? `Concord checked: ${checked.map((a) => a.stableId).join(", ")}.` : "Concord found no such records in context/delivery/acceptance-evidence."}`,
      assessment: {
        kind: "missing",
        deliveryEvidence,
        impact: "Medium",
        impactReason:
          "Reviewers cannot tell whether the delivered outcome met the story's criteria.",
        uncertainty:
          "A merge records a code change. The team may have recorded acceptance elsewhere.",
        actions: [
          "Review the merge receipts",
          "Link or record acceptance evidence",
        ],
      },
    });
  }
  return findings;
}
