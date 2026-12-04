import { and, eq, inArray } from "drizzle-orm";
import {
  parsePenpotReviewTarget,
  penpotReviewTarget,
} from "@concord/contracts";
import {
  contextDrafts,
  draftAiReviews,
  type createDatabase,
} from "@concord/database";

export async function reviewedDesignMappings(
  db: Pick<ReturnType<typeof createDatabase>["db"], "select">,
  artifact: {
    workspaceId: string;
    connectionId: string;
    path: string;
    stableId: string;
  },
  targets: string[],
  editingDraftId?: string,
) {
  const sessions = targets.flatMap((target) => {
    const pin = parsePenpotReviewTarget(target);
    return pin ? [pin.sessionId] : [];
  });
  if (!sessions.length) return [];
  const rows = await db
    .select({ report: draftAiReviews.report, draft: contextDrafts })
    .from(draftAiReviews)
    .innerJoin(contextDrafts, eq(draftAiReviews.draftId, contextDrafts.id))
    .where(
      and(
        inArray(draftAiReviews.id, sessions),
        eq(contextDrafts.workspaceId, artifact.workspaceId),
        eq(contextDrafts.path, artifact.path),
        eq(contextDrafts.connectionId, artifact.connectionId),
      ),
    );
  return rows.flatMap(({ report, draft }) => {
    if (
      draft.artifact.id !== artifact.stableId ||
      (draft.id !== editingDraftId && draft.status !== "published")
    )
      return [];
    return (report.suggestedPenpotObjects ?? []).flatMap((object) => {
      const target = penpotReviewTarget(report.sessionId, object);
      if (!targets.includes(target)) return [];
      if (
        draft.id !== editingDraftId &&
        !draft.artifact.relationships.some(
          (link) => link.type === "represented-by" && link.target === target,
        )
      )
        return [];
      const { sourceId, snapshotId, objectId, name, kind, revision } = object;
      return [
        {
          sourceId,
          snapshotId,
          objectId,
          name,
          kind,
          revision,
          target,
          sessionId: report.sessionId,
          artifactRevision: draft.publishedRevision,
        },
      ];
    });
  });
}
