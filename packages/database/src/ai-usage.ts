import type { AiUsageKind, ProviderUsageReport } from "@concord/contracts";
import { and, eq, isNull, lt } from "drizzle-orm";
import type { createDatabase } from "./index.js";
import {
  aiUsageCalls as calls,
  type workspaceAgentProfiles,
} from "./schema.js";

export function recordProfileUsage(
  db: ReturnType<typeof createDatabase>["db"],
  profile: Pick<
    typeof workspaceAgentProfiles.$inferSelect,
    "id" | "workspaceId" | "ownerUserId"
  >,
  kind: AiUsageKind,
  runId: string,
  actorId?: string,
) {
  return async (report: ProviderUsageReport, participantId = actorId) => {
    const {
      inputTokens,
      outputTokens,
      costUsd,
      cacheReadTokens,
      cacheWriteTokens,
      revision,
    } = report;
    const binding = and(
      eq(calls.workspaceId, profile.workspaceId),
      eq(calls.profileId, profile.id),
      profile.ownerUserId
        ? eq(calls.ownerUserId, profile.ownerUserId)
        : isNull(calls.ownerUserId),
      eq(calls.runId, runId),
      eq(calls.kind, kind),
      eq(calls.provider, report.provider),
      eq(calls.model, report.model),
      isNull(calls.runnerId),
    );
    const reportedAt = revision ? new Date() : null;
    const [saved] = await db
      .insert(calls)
      .values({
        ...report,
        reportedAt,
        actorId: participantId,
        workspaceId: profile.workspaceId,
        profileId: profile.id,
        ownerUserId: profile.ownerUserId,
        kind,
        runId,
      })
      .onConflictDoUpdate({
        target: calls.callId,
        set: {
          inputTokens,
          outputTokens,
          costUsd,
          cacheReadTokens,
          cacheWriteTokens,
          revision,
          reportedAt,
        },
        setWhere: and(binding, lt(calls.revision, revision))!,
      })
      .returning({ id: calls.callId });
    if (!saved) {
      const [existing] = await db
        .select({ id: calls.callId })
        .from(calls)
        .where(and(eq(calls.callId, report.callId), binding));
      if (!existing) throw new Error("Unmatched inference attempt");
    }
  };
}
