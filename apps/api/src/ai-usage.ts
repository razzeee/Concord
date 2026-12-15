import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import type { AiUsageResponse } from "@concord/contracts";
import {
  aiUsageCalls as calls,
  analysisSessions,
  interactiveThreads,
  type createDatabase,
} from "@concord/database";

export async function readAiUsage(
  db: ReturnType<typeof createDatabase>["db"],
  workspaceId: string,
  ownerUserId: string | null,
  runId?: string,
): Promise<AiUsageResponse> {
  const filter = and(
    eq(calls.workspaceId, workspaceId),
    ownerUserId === null
      ? isNull(calls.ownerUserId)
      : eq(calls.ownerUserId, ownerUserId),
    runId ? eq(calls.runId, runId) : undefined,
  );
  const totals = {
    calls: sql`count(*)`.mapWith(Number),
    cacheReadTokens: sql`sum(${calls.cacheReadTokens})`.mapWith(Number),
    cacheWriteTokens: sql`sum(${calls.cacheWriteTokens})`.mapWith(Number),
    missingCacheRead: sql`count(*) - count(${calls.cacheReadTokens})`.mapWith(
      Number,
    ),
    missingCacheWrite: sql`count(*) - count(${calls.cacheWriteTokens})`.mapWith(
      Number,
    ),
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
      const analysisIds = runs
        .filter((r) => r.kind === "analysis")
        .map((r) => r.runId);
      const workbenchIds = runs
        .filter((r) => r.kind === "workbench")
        .map((r) => r.runId);
      const [sessionNumbers, threadNumbers] = await Promise.all([
        analysisIds.length > 0
          ? tx
              .select({
                id: analysisSessions.id,
                number: analysisSessions.number,
              })
              .from(analysisSessions)
              .where(
                and(
                  eq(analysisSessions.workspaceId, workspaceId),
                  inArray(analysisSessions.id, analysisIds),
                ),
              )
          : Promise.resolve([]),
        workbenchIds.length > 0
          ? tx
              .select({
                id: interactiveThreads.id,
                number: interactiveThreads.number,
              })
              .from(interactiveThreads)
              .where(
                and(
                  eq(interactiveThreads.workspaceId, workspaceId),
                  inArray(interactiveThreads.id, workbenchIds),
                ),
              )
          : Promise.resolve([]),
      ]);
      const numberByKey = new Map<string, number>();
      for (const row of sessionNumbers) {
        numberByKey.set(`analysis:${row.id}`, row.number);
      }
      for (const row of threadNumbers) {
        numberByKey.set(`workbench:${row.id}`, row.number);
      }
      return {
        totals: summary!,
        runs: runs.map((run) => ({
          ...run,
          runNumber: numberByKey.get(`${run.kind}:${run.runId}`) ?? null,
        })),
      };
    },
    { isolationLevel: "repeatable read", accessMode: "read only" },
  );
}
