# Expand TanStack Oracles coverage for recovery, publication and Schedules

Status: ready-for-agent

## Problem Statement

Participants can answer a Structured question after another participant has responded. An editor can submit a preview while a colleague changes the Context draft. A webhook sender can retry a delivery after a Schedule resumes. In each case, the order of actions determines which answer, publication or Run the user should see.

Concord already tests individual races and retries. Its generated histories cover reopening a Workbench thread and saving shared drafts, but stop short of a second question or a publication attempt. The Schedule tests cover specific delivery sequences. A change can pass those examples and still mishandle another ordering.

## Solution

Add three independent sets of generated histories using TanStack Oracles and fast-check. Compare each observable outcome with a rule that tracks what the user has already done. Keep a fixed example for each rule. Use a separate, controlled overlap test when correctness depends on two operations being in flight together.

## User Stories

1. As a Workbench participant, I want a pending Structured question to survive reopening a thread so that I can answer it later.
2. As a participant, I want my accepted answer and authorship to survive a restart so that collaborators know who answered.
3. As a participant, I want a repeated answer to leave the first accepted answer intact so that a retry cannot rewrite the conversation.
4. As a participant, I want a late response to the first question to leave the second question open so that I can answer it independently.
5. As a participant, I want dismissal to close a question without recording an answer so that the thread reflects my choice.
6. As a participant, I want aborting a run to clear its pending questions so that reopening the thread cannot revive them.
7. As an editor, I want Concord to reject a preview that another editor's save has invalidated so that I publish only content I reviewed.
8. As an editor, I want to reload and preview the revised draft so that I can submit the new version.
9. As an editor, I want to retry after losing a submission response so that I can recover the same publication operation.
10. As a workspace member, I want the authoritative revision to stay unchanged while publication is queued so that I can distinguish pending work from published content.
11. As a webhook sender, I want a retry of the same event to return its original receipt so that I can recover from a lost response.
12. As a Schedule owner, I want a delivery skipped during a pause to stay skipped after I resume the Schedule so that old work cannot start unexpectedly.
13. As a Schedule owner, I want a new eligible delivery to reserve its own Run so that duplicate detection cannot suppress new work.
14. As a Schedule owner, I want retries to preserve the Run and its Workbench thread link so that I can follow the work in one place.
15. As a Schedule owner, I want cancellation and repeated finalization to count a terminal outcome once so that Schedule counters remain accurate.
16. As a maintainer, I want a failing history to shrink to a replayable sequence so that I can reproduce the failure without guessing the order of events.
17. As a reviewer, I want evidence that each oracle catches a relevant fault and a measurement of its runtime cost so that I can judge the value of the added coverage.

## Implementation Decisions

### Workbench recovery

- Extend the existing journal recovery oracle through the interactive session interface. Use one local SQLite journal, a simulated provider, two participants with distinct answers and two successive Structured questions.
- Vary answer order, repeat an answer, dismiss a question, abort a run and reopen the same journal before and after responses. Track the pending task ID and the accepted exchange for each question.
- Reopening preserves the pending task ID. A response to a known closed question returns `closed`. An unknown ID returns `not_found`. Neither changes the current question.
- Preserve the accepted answer and supplied author exactly once. Dismissal closes the question without an answered exchange. Abort clears pending questions and leaves earlier accepted answers intact.
- Keep authenticated attribution and simultaneous submissions in the existing HTTP race test. Either participant can win. Only one answer succeeds, and both participants see the same author.

### Context draft publication

- Reuse the shared draft API fixture with two editors, one valid draft, direct publication and disposable PostgreSQL. Track each editor's preview separately from the latest saved version.
- Generate preview, edit, reload, submit, lost response and retry. Simulate a lost response by allowing the request to finish and withholding its result from the editor.
- A stale preview cannot queue a publication. Once the editor reviews the latest version, an accepted submission and its retries identify one publication operation. Check the API response and persisted operation identity. Queueing alone leaves the authoritative revision unchanged.
- Stop at the queue boundary. The worker and Git host own later execution and publication.

### Schedule delivery

- Reuse the signed webhook API fixture, disposable PostgreSQL and simulated Workbench session. Vary delivery, redelivery, pause, resume, cancellation and repeated finalization. Use at least two delivery IDs. Replay the same event payload for a given ID.
- Track the original receipt per delivery, the Run ID for accepted deliveries, any Workbench thread link and terminal counters. A skipped delivery stays skipped. Replaying a delivery cannot reserve a second Run, replace its thread or count a terminal outcome twice.
- Include a new eligible event after a skipped one to detect overly broad duplicate suppression. Preserve the existing worker coverage for concurrent sweeps and recovery of a recurring tick.

## Testing Decisions

### Fixed histories

1. Alice answers Blue. The second question opens. Reopen the thread and submit Bob's Red answer for the first task ID. Verify that Alice's answer survives and the second question remains pending.
2. Alice previews a draft. Bob saves a change. Alice submits the stale preview and gets a conflict. She reloads, previews again, submits, loses the response and retries. Verify one queued operation and an unchanged authoritative revision.
3. Deliver an event while the Schedule is paused. Resume it and replay that event. Deliver a new eligible event twice. Verify that the first stays skipped and the second reserves one Run. Exercise cancellation and repeated finalization against that Run.

### Evidence for each oracle

- Use the existing journal recovery, shared draft edits and command retry oracles as examples. Derive expected results from the history and the agreed rules. Observe returned outcomes, recovered exchanges, operation identities and counters. Avoid assertions about private call order.
- Start with seed 42 and a random seed, with three to five short generated histories per seed. Record which transitions ran. Keep fixed examples for important cases that random generation can miss.
- Keep generated histories sequential for replay. Check existing race coverage first. For each missing race, pause one operation at the relevant boundary, let the other reach the competing step and release the pause. Assert the allowed outcomes without relying on elapsed time or a preferred winner.
- During development, temporarily weaken a relevant guard for each oracle. Capture the failure, replay seed, shrink path when available and shortest failing history. Restore the guard and rerun the same case. Exclude the deliberate fault from the change.
- Measure the same suite before and after each addition under comparable conditions. Report the command, elapsed times, generated run count and any skipped cases.
- Run Workbench recovery in the existing workspace test job. Run the draft and Schedule cases in the database integration job with `TEST_DATABASE_URL` pointing to disposable PostgreSQL. Confirm the new cases executed on the candidate revision. Report unavailable database access or missing CI evidence explicitly.
- If an oracle exposes a product bug, keep the shortest reproduction locally and report it separately. Agree on the expected behavior before changing production code. Keep the coverage change independently passing and identify any unresolved gap.

## Out of Scope

- Changes to production behavior, schemas, API contracts, permissions or a new testing framework.
- Review-based publication, Git writes, live model providers, external webhook delivery guarantees and recurring Schedule worker changes.
- A claim of exhaustive concurrent safety, atomicity across the Workbench journal and PostgreSQL, or live infrastructure qualification.
- The separate Runner receipt recovery change and automated mutation testing in CI.

## Further Notes

All three changes are approved for planning and can land independently. Start with Workbench recovery. Its results do not gate the other two changes. Keep Vitest tables for small decision sets and use disposable PostgreSQL for transaction guarantees.
