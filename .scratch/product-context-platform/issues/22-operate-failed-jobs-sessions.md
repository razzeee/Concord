# 22: Operate failed jobs and interrupted sessions

**What to build:** Give administrators a safe way to inspect and operate failed jobs and interrupted sessions while preserving partial evidence and refusing unsafe continuation from mixed state.

**Blocked by:** 16: Run Pi Durable against pinned repositories; 20: Connect and synchronize Penpot.

**Status:** ready-for-agent

- [ ] Administrators can inspect job attempts, checkpoints, errors, related audit events, source revisions, and retained partial output.
- [ ] Recoverable work resumes from its pinned inputs and last durable checkpoint without duplicate external effects.
- [ ] Unsafe work restarts as a new session from recorded inputs and leaves the failed session unchanged.
- [ ] Administrators can cancel queued or running work and can redrive eligible failed jobs with an auditable reason.
- [ ] Retention and cleanup policies remove expired containers, worktrees, logs, events, and objects without deleting referenced evidence.
- [ ] Tests cover process interruption, worker restart, exhausted retries, duplicate dispatch, cancellation races, stale inputs, cleanup failure, and storage checksum mismatch.
