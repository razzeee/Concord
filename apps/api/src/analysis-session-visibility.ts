import {
  analysisSessions,
  contextDrafts,
  proposalReviewInputs,
  storyBrowserChecks,
} from "@concord/database";
import { and, eq, sql } from "drizzle-orm";

export function visibleWorkspaceAnalysisSessions(
  workspaceId: string,
  userId: string,
) {
  return and(
    eq(analysisSessions.workspaceId, workspaceId),
    sql`not exists (select 1 from ${storyBrowserChecks} where ${storyBrowserChecks.id} = ${analysisSessions.id})`,
    sql`not exists (select 1 from ${proposalReviewInputs}
      join ${contextDrafts} on ${contextDrafts.id} = ${proposalReviewInputs.draftId}
      where ${proposalReviewInputs.sessionId} = ${analysisSessions.id}
        and ${contextDrafts.reviewInputOnly}
        and ${contextDrafts.createdByUserId} is distinct from ${userId})`,
  );
}
