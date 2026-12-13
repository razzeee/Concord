# 12: How does an interrupted workspace transfer recover?

Type: grilling
Status: resolved
Blocked by: 01, 07, 18

## Question

How can an on-premises operator recover a handover interrupted by an upgrade or rollback with the original runners and no hosted coordination service?

What proves that an in-flight operation reached a safe stopping point if a runner went offline during handover? Decide who can cancel, resume or reconcile the transfer after a restart, a lost response or a policy change. Preserve both journals and prevent duplicate execution or access under stale grants.

## Answer

The [transfer decision](https://github.com/razzeee/Concord-context/blob/main/context/product/decisions/workspace-ownership.md#transfer) keeps the original owner until an atomic ownership change. Either party can cancel an accepted transfer before that point. Resume verified steps from PostgreSQL and reconcile uncertain actions against the original runner's journals and receipts. Never infer completion from a timeout.

An idle offline runner does not block transfer. For a lost executor, establish that it cannot continue, revoke credentials and reconcile external effects before accepting any loss of unsynchronized work. Local administrators can assist without bypassing consent or gaining content access. Preserve history, invalidate approvals and require fresh resource grants.
