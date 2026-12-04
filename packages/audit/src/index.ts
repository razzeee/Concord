import { auditEvents, type createDatabase } from "@concord/database";

type Transaction = Parameters<
  Parameters<ReturnType<typeof createDatabase>["db"]["transaction"]>[0]
>[0];

export function recordAudit(
  tx: Transaction,
  event: typeof auditEvents.$inferInsert,
) {
  return tx.insert(auditEvents).values(event);
}
