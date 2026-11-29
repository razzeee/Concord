# 22: Operate failed jobs and interrupted sessions

**What to build:** Give administrators a safe way to inspect and operate failed jobs and interrupted sessions while preserving partial evidence and refusing unsafe continuation from mixed state.

**Blocked by:** 16: Run Pi Durable against pinned repositories; 20: Connect and synchronize Penpot.

**Status:** ready-for-agent

- [x] Administrators can inspect job attempts, checkpoints, errors, related audit events, source revisions, and retained partial output.
- [ ] Recoverable work resumes from its pinned inputs and last durable checkpoint without duplicate external effects.
- [ ] Unsafe work restarts as a new session from recorded inputs and leaves the failed session unchanged.
- [ ] Administrators can cancel queued or running work and can redrive eligible failed jobs with an auditable reason.
- [ ] Retention and cleanup policies remove expired containers, worktrees, logs, events, and objects without deleting referenced evidence.
- [ ] Tests cover process interruption, worker restart, exhausted retries, duplicate dispatch, cancellation races, stale inputs, cleanup failure, and storage checksum mismatch.

## Verification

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
