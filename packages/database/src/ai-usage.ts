import type { AiUsageKind, ProviderUsageReport } from "@concord/contracts";
import type { createDatabase } from "./index.js";
import { aiUsageCalls, type workspaceAgentProfiles } from "./schema.js";

export function recordProfileUsage(
  db: ReturnType<typeof createDatabase>["db"],
  profile: Pick<
    typeof workspaceAgentProfiles.$inferSelect,
    "id" | "workspaceId" | "ownerUserId"
  >,
  kind: AiUsageKind,
  runId: string,
) {
  return async (report: ProviderUsageReport) => {
    const { inputTokens, outputTokens, costUsd } = report;
    await db
      .insert(aiUsageCalls)
      .values({
        ...report,
        workspaceId: profile.workspaceId,
        profileId: profile.id,
        ownerUserId: profile.ownerUserId,
        kind,
        runId,
      })
      .onConflictDoUpdate({
        target: aiUsageCalls.callId,
        set: { inputTokens, outputTokens, costUsd },
      });
  };
}
