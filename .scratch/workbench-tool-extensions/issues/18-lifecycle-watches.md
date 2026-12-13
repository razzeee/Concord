# 18: Lifecycle watches

**What to build:** Let a participant choose whether to stop after checks or follow a pull request until closure. Preserve the existing default.

**Blocked by:** None

**Status:** ready-for-agent

- [ ] Notify once for new comments, conflicts, review decisions and head changes. Keep lifecycle watches active after green checks and later notifications.
- [ ] Reconcile missed changes after restart. Test duplicate events, late reviews and terminal reasons for merge, closure, cancellation, expiry and access loss.
- [ ] Verify that cancelling a watch leaves the pull request untouched and passing checks never authorizes a merge.
