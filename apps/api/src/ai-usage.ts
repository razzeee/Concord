import { and, desc, eq, isNull, sql } from "drizzle-orm";
import type { AiUsageKind, AiUsageResponse } from "@concord/contracts";
import { aiUsageCalls as calls, type createDatabase } from "@concord/database";

export async function readAiUsage(
  db: ReturnType<typeof createDatabase>["db"],
  workspaceId: string,
  ownerUserId: string | null,
  runId?: string,
  kind?: AiUsageKind,
): Promise<AiUsageResponse> {
  const filter = and(
    eq(calls.workspaceId, workspaceId),
    ownerUserId === null
      ? isNull(calls.ownerUserId)
      : eq(calls.ownerUserId, ownerUserId),
    runId ? eq(calls.runId, runId) : undefined,
    kind ? eq(calls.kind, kind) : undefined,
  );
  const totals = {
    calls: sql`count(*)`.mapWith(Number),
    inputTokens: sql`sum(${calls.inputTokens})`.mapWith(Number),
    outputTokens: sql`sum(${calls.outputTokens})`.mapWith(Number),
    costUsd: sql`sum(${calls.costUsd})`.mapWith(Number),
    missingInput: sql`count(*) - count(${calls.inputTokens})`.mapWith(Number),
    missingOutput: sql`count(*) - count(${calls.outputTokens})`.mapWith(Number),
    missingCost: sql`count(*) - count(${calls.costUsd})`.mapWith(Number),
  };
  return db.transaction(
    async (tx) => {
      const [summary] = await tx.select(totals).from(calls).where(filter);
      const latest = sql`max(${calls.createdAt})`;
      const runs = await tx
        .select({
          ...totals,
          runId: calls.runId,
          kind: calls.kind,
          lastCallAt: latest.mapWith((value) => new Date(value).toISOString()),
          models: sql<
            string[]
          >`array_agg(distinct ${calls.provider} || '/' || ${calls.model})`,
        })
        .from(calls)
        .where(filter)
        .groupBy(calls.runId, calls.kind)
        .orderBy(desc(latest), calls.runId)
        .limit(50);
      return { totals: summary!, runs };
    },
    { isolationLevel: "repeatable read", accessMode: "read only" },
  );
}
