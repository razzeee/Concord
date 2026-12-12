# 09: Verify shared waits and cancellation

**What to build:** Participants can follow several delegated tasks in one Workbench thread and cancel a wait without stopping the child thread.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] Two participants see each wait's owner, reason, deadline, status and authorized result link.
- [ ] Finish children out of order and pause one for a Structured question. Verify that each result and question points to the correct child.
- [ ] Cancel a wait from one participant's session. Both sessions show the cancellation, the child continues and a late result cannot resume the cancelled wait.
- [ ] Reopen the parent thread and verify the outcomes and cancellation actor on desktop and narrow screens.
