# 03: Preserve one Run per accepted Schedule delivery

**What to build:** Check that a webhook sender can recover the original receipt after a retry. A Schedule owner must see one Run per accepted delivery and one count per terminal outcome, even across pauses, cancellations and repeated finalization.

**Blocked by:** None

**Classification:** local-acceptance

**Status:** completed

**External prerequisites:** The implementer verifies that TEST_DATABASE_URL points to a disposable PostgreSQL database, confirms connectivity and applies the project migrations before running the API tests.

- [x] Reuse the signed webhook API fixture and simulated Workbench session. Track the expected receipt per delivery ID, any Run and thread links, and the expected Schedule counters. Replay the same payload for each ID.
- [x] Keep a fixed history that delivers an event while paused, resumes the Schedule and replays the event. The skipped receipt stays unchanged. Send a new eligible event twice and verify that both responses identify one Run.
- [x] Cancel that Run and repeat finalization. Verify that the terminal outcome counts once and retries preserve any existing Workbench thread link.
- [x] Generate sequential histories of delivery, redelivery, pause, resume, cancellation and repeated finalization. Use at least two delivery IDs. Check responses, Run identity and counters after each action.
- [x] Retain the concurrent delivery and recurring tick recovery tests. Add a controlled overlap test for any uncovered race. Keep recurring Schedule worker changes outside this ticket.
- [x] Follow the spec's evidence requirements. Temporarily weaken a relevant guard, replay the shortest failure, restore the guard and report the seed, transitions and before-and-after suite timings. Verify the database integration job runs the oracle. Report real bugs separately.

## Evidence

The `schedule-delivery` oracle ran five histories each with seeds `42` and `-1612460961` against disposable PostgreSQL. They covered accepted and skipped deliveries, retries of both, pause, resume, cancellation and finalization. The fixed histories verified that two further finalizations returned false after cancellation and that a new delivery got a distinct Run and Workbench thread. A retry during abort returned the original receipt. All nine worker Schedule tests passed.

Returning a null Run ID for a duplicate failed at seed `42`, path `0:1:1:0`. The shortest history with both IDs was `first, second, first`. The replay failed with the fault and passed after restoring the original Run ID.

After the fixture and model changes, `pnpm test:workspace --project @concord/api apps/api/src/schedules.test.ts -t 'signed webhook retries|webhook retry during cancellation|schedule-delivery' --reporter=verbose --hideSkippedTests` passed 11 tests in 51.87 seconds and excluded 23. Five histories each for seeds `42` and `1804812605` covered accepted and skipped deliveries, retries of both, pause, resume and cancellation. The fixed histories covered repeated finalization.

The local Command grants and schedules job ran `pnpm test:workspace --project @concord/api --project @concord/worker --no-file-parallelism --shard=14/14` with `TEST_DATABASE_URL` set. Before the change, 82 tests passed in 62.54 seconds. After it, 92 passed in 44.06 seconds. Neither run skipped tests. The focused run took 12.48 seconds for the ten new tests. The shard timings varied too much to infer a speedup.

On 2026-12-20, the [Command grants and schedules job](https://github.com/razzeee/Concord/actions/runs/50571960339/job/156045741736) ran `schedule-delivery` at `8203b634` with seeds `42` and `639039718`. All 9 delivery tests passed. Across the job, 92 tests passed and none skipped.
