# 01: Preserve Structured questions across Workbench restarts

**What to build:** Extend the Workbench recovery oracle so participants can trust that reopening a thread preserves the accepted answer and its author. A late reply to an earlier question must leave the next question open.

**Blocked by:** None

**Classification:** local-acceptance

**Status:** ready-for-agent

- [ ] Use the interactive session interface with a local SQLite journal, a simulated provider, two participants and two successive Structured questions. Compare snapshots and response outcomes with an independent record of pending and closed questions.
- [ ] Keep a fixed history where Alice answers Blue, the second question opens, the thread reopens and Bob submits Red for the first task ID. Alice's answer appears once with her authorship. The second question retains its task ID and stays open.
- [ ] Generate sequential histories that vary answer order, repeated responses, unknown IDs, dismissal, abort and reopening. A known closed task returns `closed`. An unknown ID returns `not_found`. Neither changes the pending question.
- [ ] Verify that dismissal closes a question without recording an answer. Abort clears pending questions without erasing earlier accepted answers. Reopen after each outcome to verify it persists.
- [ ] Retain the HTTP test for simultaneous authenticated answers. Either participant can win. Check that both see the same winner. Add a controlled overlap test for any uncovered race.
- [ ] Follow the spec's evidence requirements. Temporarily weaken a relevant guard, replay the shortest failure, restore the guard and report the seed, transitions and before-and-after suite timings. Verify the workspace test job runs the oracle. Report real bugs separately.
