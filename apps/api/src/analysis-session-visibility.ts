import { analysisSessions, storyBrowserChecks } from "@concord/database";
import { and, eq, sql } from "drizzle-orm";

export function visibleWorkspaceAnalysisSessions(workspaceId: string) {
  return and(
    eq(analysisSessions.workspaceId, workspaceId),
    sql`not exists (select 1 from ${storyBrowserChecks} where ${storyBrowserChecks.id} = ${analysisSessions.id})`,
  );
}
