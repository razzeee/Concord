import { AsyncLocalStorage } from "node:async_hooks";
import { auditEvents, type createDatabase } from "@concord/database";

type Transaction = Parameters<
  Parameters<ReturnType<typeof createDatabase>["db"]["transaction"]>[0]
>[0];

type AuditContextStore = {
  impersonatorId: string | null;
};

const auditContext = new AsyncLocalStorage<AuditContextStore>();

export function runWithAuditContext<T>(
  fn: () => T,
  initial: Partial<AuditContextStore> = {},
): T {
  return auditContext.run(
    { impersonatorId: initial.impersonatorId ?? null },
    fn,
  );
}

export function setAuditImpersonatorId(impersonatorId: string | null) {
  const store = auditContext.getStore();
  if (store) store.impersonatorId = impersonatorId;
}

export function getAuditImpersonatorId(): string | null {
  return auditContext.getStore()?.impersonatorId ?? null;
}

export function recordAudit(
  tx: Transaction,
  event: typeof auditEvents.$inferInsert,
) {
  const impersonatorId =
    event.impersonatorId !== undefined
      ? event.impersonatorId
      : getAuditImpersonatorId();
  return tx.insert(auditEvents).values({
    ...event,
    ...(impersonatorId !== null ? { impersonatorId } : {}),
  });
}
