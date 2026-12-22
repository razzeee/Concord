# 08: Manage the team on a Story

**What to build:** Let product editors and engineers plan responsibility independently of delivery progress in Story details. Follow the [Story delivery spec](../spec.md).

**Blocked by:** 06: Track work outside Workbench

**Classification:** local-acceptance

**Status:** ready-for-agent

- [ ] Add and remove multiple current members of any role through an accessible picker. Show full Handles and names. Assignment grants no permissions and changes neither Story owner nor Delivery status.
- [ ] Preserve assignments on completion, reopening and archival. When a member leaves, end active assignment, preserve history and reconcile Git under workspace policy.
- [ ] Record accepted changes with actor, time and cause. Use existing notifications where available for assignment by someone else. Avoid duplicates, self-assignment notices and notifications for reordering or routine automation.
- [ ] Verify authorized and denied requests, departure and concurrent edits through the API. Check the picker, history and persisted Git result before and after removal.
