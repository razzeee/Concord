import { omitUndefined } from "@werkli/contracts";
import { executionDisabled } from "@werkli/commands/host-policy";
import type {
  Job,
  PgBoss,
  WorkHandler,
  WorkWithMetadataHandler,
} from "pg-boss";
import { reportException } from "@werkli/reporting/node";

export const cleanupQueues = ["command-cancel", "command-source-reconcile"];
export const executionQueues = [
  "analysis-session",
  "analysis-command-resume",
  "command-execute",
  "schedule-sweep",
  "workbench-watch-sweep",
];

export function work<T>(
  boss: PgBoss,
  queue: string,
  handler: WorkHandler<T, void>,
) {
  if (executionDisabled() && executionQueues.includes(queue)) return;
  return boss.work<T>(queue, withJobReporting(boss, queue, handler));
}

export function workWithMetadata<T>(
  boss: PgBoss,
  queue: string,
  handler: WorkWithMetadataHandler<T, void>,
) {
  if (executionDisabled() && executionQueues.includes(queue)) return;
  return boss.work(
    queue,
    { includeMetadata: true },
    withJobReporting(boss, queue, handler),
  );
}

function withJobReporting<J extends Job<unknown>>(
  boss: PgBoss,
  queue: string,
  handler: (jobs: J[]) => Promise<void>,
) {
  return async (jobs: J[]) => {
    try {
      if (!cleanupQueues.includes(queue)) {
        for (const { data } of jobs) {
          if (
            data &&
            typeof data === "object" &&
            "workspaceId" in data &&
            typeof data.workspaceId === "string"
          ) {
            const blocked = await boss
              .getDb()
              .executeSql(
                "select 1 from blocked_workspaces where workspace_id=$1",
                [data.workspaceId],
              );
            if (blocked.rows.length) throw new Error("workspace_unavailable");
          }
        }
      }
      await handler(jobs);
    } catch (error) {
      // pg-boss delivers one job by default. Don't attribute a batch failure
      // to the wrong job if a queue is ever configured for larger batches.
      const job = jobs.length === 1 ? jobs[0] : undefined;
      const data = job?.data;
      const operationId =
        data &&
        typeof data === "object" &&
        "operationId" in data &&
        typeof data.operationId === "string"
          ? data.operationId
          : undefined;
      reportException(
        error,
        omitUndefined({ queue, jobId: job?.id, operationId }),
      );
      throw error;
    }
  };
}
