import { randomUUID } from "node:crypto";
import type { applicationIndexRuns } from "@concord/database";

export function completedApplicationIndex(
  source: Pick<
    typeof applicationIndexRuns.$inferInsert,
    "workspaceId" | "connectionId" | "sourceUrl" | "revision"
  >,
  fileCount: number,
) {
  return {
    ...source,
    sourceRef: "main",
    status: "completed",
    current: true,
    jobId: randomUUID(),
    fileCount,
    coverage: {
      totalFileCount: fileCount,
      indexedFileCount: fileCount,
      excludedFileCount: 0,
      exclusionCounts: {
        binary: 0,
        oversized: 0,
        generated: 0,
        ignored: 0,
        policyDenied: 0,
        symlink: 0,
      },
    },
  } satisfies typeof applicationIndexRuns.$inferInsert;
}
