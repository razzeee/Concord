import {
  applicationIndexRuns,
  type createDatabase,
  repositoryConnections,
} from "@concord/database";
import { and, desc, eq, getTableColumns, isNotNull, isNull } from "drizzle-orm";

export function latestSourceIndex(
  db: ReturnType<typeof createDatabase>["db"],
  workspaceId: string,
) {
  return db
    .select({
      status: applicationIndexRuns.status,
      errorCode: applicationIndexRuns.errorCode,
    })
    .from(applicationIndexRuns)
    .where(
      and(
        eq(applicationIndexRuns.workspaceId, workspaceId),
        eq(applicationIndexRuns.connectionId, repositoryConnections.id),
        eq(
          applicationIndexRuns.sourceGeneration,
          repositoryConnections.sourceGeneration,
        ),
        eq(
          applicationIndexRuns.revision,
          repositoryConnections.currentRevision,
        ),
      ),
    )
    .orderBy(
      desc(applicationIndexRuns.attempts),
      desc(applicationIndexRuns.createdAt),
    )
    .limit(1)
    .as("latest");
}

export function browsablePrimaryIndex(
  db: ReturnType<typeof createDatabase>["db"],
  workspaceId: string,
) {
  return db
    .select(getTableColumns(applicationIndexRuns))
    .from(applicationIndexRuns)
    .innerJoin(
      repositoryConnections,
      and(
        eq(repositoryConnections.id, applicationIndexRuns.connectionId),
        eq(repositoryConnections.workspaceId, workspaceId),
        eq(repositoryConnections.kind, "primary_application"),
        eq(repositoryConnections.url, applicationIndexRuns.sourceUrl),
        isNull(repositoryConnections.deletedAt),
      ),
    )
    .where(
      and(
        eq(applicationIndexRuns.workspaceId, workspaceId),
        eq(applicationIndexRuns.current, true),
        eq(applicationIndexRuns.status, "completed"),
        isNotNull(applicationIndexRuns.coverage),
      ),
    );
}
