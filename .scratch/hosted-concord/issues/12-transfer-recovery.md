# How does an interrupted workspace transfer recover?

Type: grilling
Blocked by: 01, 07, 18

## Question

How can an on-premises operator recover a handover interrupted by an upgrade or rollback with the original runners and no hosted coordination service?

What proves that an in-flight operation reached a safe stopping point if a runner went offline during handover? Decide who can cancel, resume or reconcile the transfer after a restart, a lost response or a policy change. Preserve both journals and prevent duplicate execution or access under stale grants.
