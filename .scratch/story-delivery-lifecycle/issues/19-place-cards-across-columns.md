# 19: Place cards across columns

**What to build:** Preserve the chosen position when a move changes both Git-backed status and shared Priority. Follow the [Story delivery spec](../spec.md).

**Blocked by:** 17: Move cards between columns; 18: Share Priority order

**Classification:** local-acceptance

**Status:** completed

- [x] Carry the intended destination position through drag and accessible move controls. Preserve hidden neighbors and ordering in both source and destination columns.
- [x] Keep authoritative ordering until publication succeeds. Reconcile acceptance exactly once even after an uncertain response. Rejected, cancelled and failed writes must not strand or duplicate cards.
- [x] Prevent stale positions from overwriting newer moves. Show the current outcome in both sessions and make Undo restore status and position when still safe.
- [x] Exercise direct and reviewed moves, competing changes during review and retries. Compare board positions, List Priority and Git state after reload.
