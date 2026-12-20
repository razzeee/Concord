# 01: Preserve Structured questions across Workbench restarts

**What to build:** Extend the Workbench recovery oracle so participants can trust that reopening a thread preserves the accepted answer and its author. A late reply to an earlier question must leave the next question open.

**Blocked by:** None

**Classification:** local-acceptance

**Status:** ready-for-agent

- [x] Use the interactive session interface with a local SQLite journal, a simulated provider, two participants and two successive Structured questions. Compare snapshots and response outcomes with an independent record of pending and closed questions.
- [x] Keep a fixed history where Alice answers Blue, the second question opens, the thread reopens and Bob submits Red for the first task ID. Alice's answer appears once with her authorship. The second question retains its task ID and stays open.
- [x] Generate sequential histories that vary answer order, repeated responses, unknown IDs, dismissal, abort and reopening. A known closed task returns `closed`. An unknown ID returns `not_found`. Neither changes the pending question.
- [x] Verify that dismissal closes a question without recording an answer. Abort clears pending questions without erasing earlier accepted answers. Reopen after each outcome to verify it persists.
- [x] Retain the HTTP test for simultaneous authenticated answers. Either participant can win. Check that both see the same winner. Add a controlled overlap test for any uncovered race.
- [ ] Follow the spec's evidence requirements. Temporarily weaken a relevant guard, replay the shortest failure, restore the guard and report the seed, transitions and before-and-after suite timings. Verify the workspace test job runs the oracle. Report real bugs separately.

## Evidence

`pnpm test:workspace packages/agents/src/interactive-recovery.oracle.test.ts --reporter=verbose` passed before and after the change. The baseline took 3.52 s for 7 tests and the expanded suite took 3.09 s for 11 tests. Neither skipped a case. Import and transform times varied. The individual tests totaled about 1.22 s before and 2.33 s after.

Each seed ran three histories. The baseline used 42 and 1853719765. The expanded run used 42 and -1629525685. Together they exercised Blue, Red, dismissal, abort, `delivered`, `closed` and `not_found`. The fixed histories covered reopening before and after responses, including a late reply, a repeated answer, dismissal and abort. The local workspace job also generated histories with reopening.

Returning `not_found` for closed tasks failed at seed 42. Six shrinks gave path `0:0:3:2:2:0:0`: Alice submits one prompt, answers Blue and repeats Blue for the first task. The second response should be `closed`. This replay failed with the fault and passed after restoration:

```sh
ORACLE_SEED=42 ORACLE_PATH=0:0:3:2:2:0:0 ORACLE_PROPERTY=workbench-journal-recovery ORACLE_UNIT='random seed: generated' pnpm test:workspace interactive-recovery.oracle -t 'random seed: generated'
```

The existing HTTP race in `bearer-workbench-write.test.ts` checks one 200, one 409 and the winning author for both readers. Inspection found no missing overlap case. The database test was outside this local run. No product bug surfaced.

The local CI commands passed: `pnpm test:runner-host` ran 11 tests and `pnpm test:workspace --project '!@concord/api' --project '!@concord/worker'` passed 695 tests with 43 skips. The workspace log includes both recovery campaigns. Remote CI confirmation remains pending on the unpublished branch.
