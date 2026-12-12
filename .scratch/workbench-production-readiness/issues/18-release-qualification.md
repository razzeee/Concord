# 18: Qualify the release revision

**What to build:** A release owner can decide whether to approve production deployment from evidence tied to the exact candidate revision.

**Blocked by:** 01: Propose a Context draft from findings; 02: Refresh linked forge issues live; 03: Review or decline a private request; 04: Deliver one private response; 05: Test interrupted private delivery; 06: Open an isolated exploratory preview; 07: Explore responsive interactions; 08: Share exploratory evidence; 09: Verify shared waits and cancellation; 10: Recover waits after interruptions; 11: Qualify live pull request checks; 12: Reconcile uncertain forge writes; 13: Verify Schedules across clock changes; 14: Verify handoff and undo under contention; 15: Verify report access after restart; 16: Verify access changes across Workbench; 17: Rehearse upgrade, restore and rollback

**Status:** ready-for-agent

**External prerequisites:** Check access to staging, both forge providers and the dedicated runner. A release owner must review the independent security assessment and restore evidence before approving production.

- [ ] Record the candidate revision, environment, commands, results and skipped checks. Run repository checks, database integration and affected browser flows on desktop and narrow screens in both themes.
- [ ] Verify live forge results, pinned KVM guest isolation, preallocated disk limits and signed-command acceptance on the release revision.
- [ ] Attach the independent security review and successful staging restore evidence. Confirm that both apply to the release candidate.
- [ ] Identify missing infrastructure, skipped required checks and unresolved findings as release blockers. Record the release decision separately from the evidence.
