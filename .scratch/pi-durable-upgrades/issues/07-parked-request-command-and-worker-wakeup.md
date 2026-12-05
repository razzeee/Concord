# 07: Park `request_command` durably on a signal with cancel cleanup and worker wake-up

**What to build:** Make `request_command` in Supervised Workbench threads park durably on a `pi-durable` signal until the command is denied or finishes executing in the sandboxed runner, feeding the command's real output straight back into the paused agent turn across restarts, and cancelling the underlying command request if the user aborts the thread.

**Blocked by:** 02: Switch Workbench thread storage to SQLite (`openNodeSqliteStorage`)

**Status:** completed

- [x] `request_command` memoizes an idempotency key (`api.memo`) before creating the Concord command request, so a crash before parking does not create duplicate command requests.
- [x] After creating the command request (linking Workbench thread ID and `pi-durable` `taskId`), `request_command` publishes tool `details` and parks indefinitely (`{ kind: "sleep", signals: [commandResultSignal.key("result")], checkpoint: { commandId } }`, no `until` deadline).
- [x] Aborting a Workbench thread while `request_command` is parked invokes `cancel()`, which cancels the underlying command request in Concord (removing it from the approval queue or stopping in-flight execution).
- [x] Denying or cancelling a Workbench command in `apps/api` immediately delivers the terminal signal to the parked task so the agent turn resumes with the denial/cancellation outcome.
- [x] When `apps/worker` finishes executing an approved Workbench command (completed, failed, or timed out), it notifies `apps/api` via an authenticated internal endpoint (preserving `apps/api` as the single writer of Workbench SQLite storage), and `apps/api` delivers the signal to wake the parked task.
- [x] If `apps/api` was down when the command reached a terminal state, waking or reopening the Workbench thread reconciles against the stored command request row and returns the terminal result instead of remaining parked forever.
- [x] Session, API/worker integration, and E2E tests verify approval→execution→automatic turn resume, denial→resume, thread abort→command cancellation, and reopen reconciliation after an outage.
