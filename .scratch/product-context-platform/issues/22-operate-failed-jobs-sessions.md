# 22: Operate failed jobs and interrupted sessions

**What to build:** Give administrators a safe way to inspect and operate failed jobs and interrupted sessions while preserving partial evidence and refusing unsafe continuation from mixed state.

**Blocked by:** 16: Run Pi Durable against pinned repositories; 20: Connect and synchronize Penpot.

**Status:** completed

- [x] Administrators can inspect job attempts, checkpoints, errors, related audit events, source revisions, and retained partial output.
- [x] Recoverable work resumes from its pinned inputs and last durable checkpoint without duplicate external effects.
- [x] Unsafe work restarts as a new session from recorded inputs and leaves the failed session unchanged.
- [x] Administrators can cancel queued or running work and can redrive eligible failed jobs with an auditable reason.
- [x] Retention and cleanup policies remove expired containers, worktrees, logs, events, and objects without deleting referenced evidence.
- [x] Tests cover process interruption, worker restart, exhausted retries, duplicate dispatch, cancellation races, stale inputs, cleanup failure, and storage checksum mismatch.

## Verification

| Failure scenario                        | Regression and observed result at qualification                                                                                                                                                                                                                                                                                                                         |
| --------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Process interruption and worker restart | [`session-checkpoint-recovery.spec.ts`](https://github.com/razzeee/Concord/blob/1e5446da7f8134722f8a40a642f914ff0d3229a4/tests/e2e/session-checkpoint-recovery.spec.ts): killing the worker after checkpointing produced one submission and one completion on the same attempt. Killing it before confirmation required a new session.                                  |
| Duplicate dispatch                      | [`workspace-event-cleanup.spec.ts`](../../../tests/e2e/workspace-event-cleanup.spec.ts): redelivery after event expiry produced neither a second ready event nor a second audit entry.                                                                                                                                                                                  |
| Cleanup failure and exhausted retries   | [`dispatch-cleanup.spec.ts`](https://github.com/razzeee/Concord/blob/1e5446da7f8134722f8a40a642f914ff0d3229a4/tests/e2e/dispatch-cleanup.spec.ts): a transient delete failure recovered; persistent failure stopped after three attempts, with session evidence intact.                                                                                                 |
| Cancellation race                       | [`story-review.spec.ts`](../../../tests/e2e/story-review.spec.ts): delivery of a real model response during the cancellation write left one cancelled outcome and no findings.                                                                                                                                                                                          |
| Stale inputs                            | [`service.test.ts`](../../../apps/worker/src/service.test.ts): repository synchronization advanced the context revision after an approved fixture execution, before its queued continuation. Both delivery and redelivery refused analysis and report publication. Pins, receipt, and original events survived; exactly one failure and one denial audit were appended. |
| Stale Git publication                   | [`implementation-plan.spec.ts`](../../../tests/e2e/implementation-plan.spec.ts): a separate desktop/narrow regression advanced real Git, synchronized, and submitted the old preview. Publication returned 409 `stale_base`; main remained at the new source commit with no plan file, and the original citation was readable.                                          |
| Storage checksum mismatch               | [`penpot-document-checksum.spec.ts`](../../../tests/e2e/penpot-document-checksum.spec.ts): replacing an object with different bytes of the same length excluded it from the next provider request and preserved the prior checkpoint.                                                                                                                                   |

The stale-continuation regression used PostgreSQL, a fixture command result
and a fixture repository resolver. It exercised the synchronization and
continuation handlers without manually setting the session's stale flag.
The worker suite passed 168 tests with two skipped; worker type checking passed.

Cancellation race: the desktop browser submitted Cancel review against a
running saved-story analysis. A database lock held the API transaction at
its cancellation-event insert, after it wrote the cancellation timestamp.
While the transaction was still open, the gateway delivered the complete
`local/gemma-4-e4b-it` response to the connected worker. After commit,
worker job completion and reload, session `3bdebf5e-9669-4eb7-b1b2-0bb5fadbb410`
had exactly one terminal event (`cancelled`), zero findings and no review
report. The attempt and durable checkpoint both recorded cancellation.
The desktop Playwright case passed in 3.5 minutes.

Exhausted cleanup retries: a PostgreSQL trigger refused every delete of the
expired orphan. Its nontransactional counter recorded three attempts for
one pg-boss job: the initial dispatch and both configured retries. The job
remained `failed` with `retry_count = retry_limit = 2` for another retry
delay plus five seconds, with the worker running and the fault still active.
There was no fourth delete or replacement dispatch. Both dispatch records,
the retained session detail and its diagnostics were unchanged; the
administrator reopened Activity and Pinned inputs to read the checkpoint
hash and both Git revisions. Desktop and narrow passed in 2.4 minutes.

Workbench worktrees: thread creation, analysis continuation and forks record
the Git path and Pi storage path in `interactive_threads`; reopening a thread
uses both. Command captures retain the thread ID. The workspace-scoped
administrator cleanup checks those references, live handles, Pi storage and
Git's linked-worktree registration. The desktop and narrow regressions aged
two real linked worktrees to 31 days. Cleanup removed the clean orphan and
its Git registration; repeating cleanup removed nothing. The retained thread
reopened through the Workbench detail API with the same staged file (22
bytes), working copy (46 bytes) and untracked binary (4 bytes). A workspace
owner without system access received 403. Both cases passed in 4.4 seconds.
Additional Git coverage preserved clean owned trees and assume-unchanged
files with local edits. This was operator-triggered API cleanup.

Container retention: the SQLite slot lease identifies the owning operation;
the execution journal binds its container ID, command digest, phase and
collection snapshot. A maintenance helper has only the slot verification
lock. After that lock is released, the next verifier checks the exact helper
name, pool and slot labels, and slot mount before removal by full ID.
An opt-in native test created two stopped containers on local rootless Podman
6.2.0, advanced the test clock 31 days, and reopened the SQLite pool.
Verification removed the abandoned helper; the command container still
existed under its original ID and its recovery lease remained intact.
Lookalike names and operation-labelled helpers prevented deletion. The
runner suite passed 107 tests with four skipped. This is local container
and lease evidence, not qualification of the reference execution host.

Runner diagnostic logs: command containers use the `none` log driver.
The supervisor captures stderr; the runner journals collection progress
in SQLite and persists the complete stderr object for the session receipt.
Neither the execution journal nor the runner service's process logs are
session download objects. Desktop and narrow Playwright listed two MinIO
stderr objects as older than 30 days. Before the terminal receipt existed,
cleanup kept the running execution's log and deleted only the orphan.
After recording a partial terminal result, a second sweep retained the
same log. The session's stderr endpoint returned its original 48 bytes and
the receipt's SHA-256. Both cases passed in 11.6 seconds. This exercised
the cleanup worker and artifact endpoint using a fixture command result.

Event retention: session detail and SSE replay read `analysis_session_events`
by session and sequence. The separate workspace feed reads `session_events`
by workspace and cursor; workers also use its unique `operation_key` to
suppress duplicate effects. Hourly cleanup removes up to 500 known feed
notifications older than 30 days with no operation key. Desktop and narrow
Playwright aged a `workspace.created` notification, its `workspace.ready`
receipt and five analysis replay events to 31 days. Cleanup removed only the
old notification; a fresh one survived. Redelivering the original workspace
job produced no extra ready event or audit entry. All five session events
were unchanged and Activity showed the original progress message after
reload. Both cases passed in 49.1 seconds.

Command stdout: desktop and narrow Playwright each exercised the worker's
cleanup queue against two MinIO stdout objects listed as older than 30 days.
Both keys belonged to the same session and command; only one execution ID
had a retained receipt. Cleanup issued a DELETE only for the orphan, and its
next GET returned 404. The session page's **Download complete stdout** URL
returned HTTP 200 and all 35 bytes, with SHA-256
`ef305c71b237b1a3f30323fb5483ae0ed761323085b8bbf79412922acdbe2c30`
matching the command receipt. Both cases passed in 9.3 seconds. The fixture
supplied a partial command result; this exercises retention and download,
not reference-runner execution.

Checksum mismatch: desktop Playwright started two analyses against the
same Penpot snapshot and board. The first real provider request included
the verified board name. Between runs, the test overwrote the same MinIO
key with different valid JSON of exactly 157 bytes and confirmed the new
SHA-256 by reading it back. The second session completed with only indexed
object metadata and an explicit evidence gap. Neither document's board name
appeared in its provider messages or its checkpoint; the first checkpoint
remained unchanged. The browser regression passed in 48.2 seconds.

Stored Penpot documents: desktop and narrow Playwright each used two MinIO
objects whose listing timestamps the fixture aged past the 30-day cutoff.
A completed Pi Durable session retained a snapshot and board from the first
document; the second had no snapshot reference. The fixture refused the
first orphan DELETE. Both objects were readable during the retry delay.
The same cleanup job retried once, removed the orphan (GET returned 404),
and never requested deletion of the referenced key. Reading the retained
bytes verified the length and SHA-256 on the pinned snapshot; the session
checkpoint remained unchanged after cleanup. Desktop passed in 1.3 minutes
and narrow in 1.2 minutes. This covers Penpot snapshot documents on existing
sources, not command output, containers, worktrees, logs or events.

Dispatch retention: the worker schedules hourly cleanup of up to 500
analysis dispatch records sent more than 30 days ago. A retained session
or attempt protects its dispatch. Desktop and narrow Playwright aged two
real dispatch records to 31 days in disposable PostgreSQL and removed one
of the fixture sessions. The first delete raised a database error; both
records remained unchanged. The same cleanup job retried once and removed
only the orphan. The retained session detail and diagnostics still matched
their pre-cleanup responses, and its checkpoint hash and both pinned Git
revisions remained readable from the session page. Both cases passed in
1.5 minutes. This covers dispatch records only; retention of containers,
worktrees, logs, events and stored objects remains open.

Unsafe dispatch: the fixture withheld the real provider's response and
killed the worker while its checkpoint was `running`. After queue redelivery,
the session failed with `pi_durable_dispatch_unconfirmed` without another
submission. An administrator started a new session from recorded inputs.
It completed with a distinct operation ID, the same provider instruction,
input hash and pinned sources. Repeating the restart returned the same
replacement. The failed session detail and terminal checkpoint remained
unchanged; the listener counted one submission per session. Desktop passed
in 1.7 minutes and narrow in 1.4 minutes.

Operator cancellation: an administrator cancelled another workspace member's
queued and running sessions from their analysis pages. After reload, Activity
showed a cancelled attempt and the administrator's reason in the audit trail.
The queued job was delivered after the worker started, but made no provider
submission and created no checkpoint. The running job had already submitted
once; its Pi Durable checkpoint ended cancelled. The fixture listener held
that request pending without generating output. Desktop and narrow Playwright
both passed (22.3 seconds).

Operator redrive: a different member's story review failed against the
offline provider. From the session page, the administrator entered a reason
and queued attempt 2. The provider remained offline so the retry also failed.
Replaying the request for attempt 1 then returned 409. After reload, Activity
showed one retry audit event with the administrator ID, attempt 2 and the
entered reason. The session had exactly two attempts and one queued event for
attempt 2. Desktop and narrow Playwright both passed (1.4 minutes).

Desktop and narrow Playwright started analysis with the configured model
service offline. An administrator reopened each failed session from the
ledger. Activity retained the progress message emitted before the provider
failure. Inspect job attempts showed the job and operation IDs, the failed
version-2 checkpoint and request hash, `pi_durable_model_failed`, and the
session creation and failure audit events. Pinned inputs showed context
`269925dee05441eee25c29c54bf9a771695fb46c` and code
`7446e191428112b783870ad62c74a265bcb5961a`. A workspace owner without
system administrator access received 403 from diagnostics. Both cases
passed in 38.4 seconds. Neither failure produced a model finding or ran a
command; no retry, cancellation, or recovery action was tested.

Worker crash after provider completion: desktop Playwright held event
persistence until the real provider response was checkpointed. The
session was still running with no findings when the test killed its worker.
After restart, pg-boss redelivered the same job once. Session
`187bcc76-345d-4c11-9a72-d7f5a6d3c149` completed on its original attempt
with one finding and one completion event. The whole checkpoint matched,
including input hash `e323f91f14aeae396bcf488e3a5a06d4f442e87ff1d995333638dca620bb6fb3`;
the forwarding listener saw one provider submission across both processes.
The regression passed in 1.5 minutes. This verifies recovery of a recorded
provider result, not recovery of an unconfirmed in-flight submission.
