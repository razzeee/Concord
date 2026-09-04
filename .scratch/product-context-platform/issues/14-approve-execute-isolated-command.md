# 14: Approve and execute an isolated command

**What to build:** Let an agent session request a command, pause for human approval when required, execute it in a disposable rootless Docker workspace, and expose the complete result and audit trail.

**Blocked by:** 13: Run an evidence-backed fake agent session.

**Status:** ready-for-agent

- [ ] Policy classifies a requested command as allowed, denied, or approval-required before the runner receives it.
- [ ] A reviewer can approve or deny an approval-required command, and stale or reused approval records are rejected.
- [ ] The runner accepts only authenticated internal requests that match shared contracts and recorded policy decisions.
- [ ] Execution uses pinned read-only base checkouts, writable isolated worktrees, no network, and CPU, memory, process, disk, and time limits.
- [ ] Output, exit status, changed files, cancellation, timeout, cleanup, and failure remain visible and audited.
- [ ] Isolation tests prove no host Docker socket, host workspace mutation, production credentials, or cross-workspace files are accessible.
