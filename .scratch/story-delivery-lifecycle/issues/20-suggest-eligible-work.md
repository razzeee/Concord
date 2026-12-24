# 20: Suggest eligible work

**What to build:** Help a member pick the highest-priority eligible Story without duplicating implementation. Follow the [Story delivery spec](../spec.md).

**Blocked by:** 18: Share Priority order

**Classification:** local-acceptance

**Status:** completed

- [x] Retain existing goal and prerequisite checks. Prefer highest shared Priority among eligible Not started Stories assigned to the viewer or unassigned.
- [x] Exclude ongoing, reviewing, completed, archived, deprecated and superseded work. Retain conservative handling of incomplete evidence. Do not turn temporary prerequisite confirmations into published changes.
- [x] Refresh suggestions when status, assignments or Priority change. Keep the existing explanation and empty-state paths useful when no Story qualifies.
- [x] Extend Next Story tests with two members, shared assignments, competing priorities, stale evidence and completed prerequisites. Verify results after reordering and reopening.
