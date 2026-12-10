import { omitUndefined } from "@concord/contracts";
import type {
  Job,
  PgBoss,
  WorkHandler,
  WorkWithMetadataHandler,
} from "pg-boss";
import { reportException } from "@concord/reporting/node";

export function work<T>(
  boss: PgBoss,
  queue: string,
  handler: WorkHandler<T, void>,
) {
  return boss.work<T>(queue, withJobReporting(queue, handler));
}

export function workWithMetadata<T>(
  boss: PgBoss,
  queue: string,
  handler: WorkWithMetadataHandler<T, void>,
) {
  return boss.work(
    queue,
    { includeMetadata: true },
    withJobReporting(queue, handler),
  );
}

function withJobReporting<J extends Job<unknown>>(
  queue: string,
  handler: (jobs: J[]) => Promise<void>,
) {
  return async (jobs: J[]) => {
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
}
