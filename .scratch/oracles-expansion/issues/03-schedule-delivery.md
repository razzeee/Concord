# 03: Preserve one Run per accepted Schedule delivery

**What to build:** Check that a webhook sender can recover the original receipt after a retry. A Schedule owner must see one Run per accepted delivery and one count per terminal outcome, even across pauses, cancellations and repeated finalization.

**Blocked by:** None

**Classification:** local-acceptance

**Status:** ready-for-agent

**External prerequisites:** The implementer verifies that TEST_DATABASE_URL points to a disposable PostgreSQL database, confirms connectivity and applies the project migrations before running the API tests.

- [ ] Reuse the signed webhook API fixture and simulated Workbench session. Track the expected receipt per delivery ID, any Run and thread links, and the expected Schedule counters. Replay the same payload for each ID.
- [ ] Keep a fixed history that delivers an event while paused, resumes the Schedule and replays the event. The skipped receipt stays unchanged. Send a new eligible event twice and verify that both responses identify one Run.
- [ ] Cancel that Run and repeat finalization. Verify that the terminal outcome counts once and retries preserve any existing Workbench thread link.
- [ ] Generate sequential histories of delivery, redelivery, pause, resume, cancellation and repeated finalization. Use at least two delivery IDs. Check responses, Run identity and counters after each action.
- [ ] Retain the concurrent delivery and recurring tick recovery tests. Add a controlled overlap test for any uncovered race. Keep recurring Schedule worker changes outside this ticket.
- [ ] Follow the spec's evidence requirements. Temporarily weaken a relevant guard, replay the shortest failure, restore the guard and report the seed, transitions and before-and-after suite timings. Verify the database integration job runs the oracle. Report real bugs separately.
