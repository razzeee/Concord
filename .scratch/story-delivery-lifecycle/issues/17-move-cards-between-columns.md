# 17: Move cards between columns

**What to build:** Change Delivery status on the board through a drop or an accessible menu. Follow the [Story delivery spec](../spec.md).

**Blocked by:** 07: Respect protected branches; 15: Keep teammates in sync; 16: Browse the Story board

**Classification:** local-acceptance

**Status:** ready-for-agent

- [ ] Allow pointer, keyboard and mobile moves, including a drop onto collapsed Done. Enforce server permissions, manual completion warnings and Reopen behavior.
- [ ] Moving an unassigned Story into In progress assigns the mover. Preserve existing Assignees without adding the coordinator on an already assigned Story.
- [ ] Distinguish pending review from accepted moves. Restore the authoritative card on failure or cancellation. Show accepted changes live and provide safe Undo.
- [ ] Exercise all entry points with two sessions. Reject conflicting moves with current position and actor while independent moves succeed. Verify restored state after Undo and reload.
