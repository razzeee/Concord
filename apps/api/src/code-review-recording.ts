import type { loadWorkspaceAccess } from "@concord/auth";
import type { CreateCodeReview } from "@concord/contracts";
import {
  codeReviews,
  codeReviewFindings,
  type createDatabase,
} from "@concord/database";
import { decideWorkspaceAction } from "@concord/policy";

type Database = ReturnType<typeof createDatabase>["db"];

export function canRecordCodeReview(
  access: NonNullable<Awaited<ReturnType<typeof loadWorkspaceAccess>>>,
) {
  return (
    decideWorkspaceAction(
      access.roles,
      access.capabilities,
      "engineering.use",
      access.archived,
    ).outcome === "allow" ||
    decideWorkspaceAction(
      access.roles,
      access.capabilities,
      "reviews.manage",
      access.archived,
    ).outcome === "allow"
  );
}

export async function insertCodeReview(
  tx: Pick<Database, "insert">,
  workspaceId: string,
  userId: string,
  input: CreateCodeReview,
) {
  const [review] = await tx
    .insert(codeReviews)
    .values({
      workspaceId,
      analysisSessionId: input.analysisSessionId ?? null,
      mode: input.mode,
      baseRevision: input.baseRevision,
      headRevision: input.headRevision,
      pullRequestNumber: input.pullRequestNumber ?? null,
      mergeAdvice: input.mergeAdvice,
      summary: input.summary,
      model: input.model,
      verifierModel: input.verifierModel ?? null,
      status: "completed",
      createdByUserId: userId,
    })
    .returning();
  const findings = input.findings.length
    ? await tx
        .insert(codeReviewFindings)
        .values(
          input.findings.map((item) => ({
            workspaceId,
            reviewId: review!.id,
            filePath: item.filePath,
            startLine: item.startLine,
            endLine: Math.max(item.endLine, item.startLine),
            severity: item.severity,
            verifiersConfirmed: item.verifiersConfirmed,
            title: item.title,
            body: item.body,
          })),
        )
        .returning()
    : [];
  return { review: review!, findings };
}
