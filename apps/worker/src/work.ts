import { omitUndefined } from "@concord/contracts";
import type { PgBoss, WorkHandler } from "pg-boss";
import { reportException } from "@concord/reporting/node";

export function work<T>(
  boss: PgBoss,
  queue: string,
  handler: WorkHandler<T, void>,
  options?: { includeMetadata: true },
) {
  const run: WorkHandler<T, void> = async (jobs) => {
    try {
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
  return options ? boss.work<T>(queue, options, run) : boss.work<T>(queue, run);
}
