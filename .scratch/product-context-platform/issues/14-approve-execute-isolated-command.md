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

## Comments

2026-09-06: Next issue after completing issue 10. Issue 13 is complete, and the [isolated-command design](../../../docs/superpowers/specs/2026-09-05-isolated-command-approval-design.md) records conversation approval and test boundaries. No new design approval is needed.

Runtime acceptance remains blocked on administrator provisioning described in the design's provisioning gate and [runner host operations](../../../docs/runner-host.md). Read-only inspection found no mounted XFS filesystem or obvious spare block device. Rootless launch tools were not on the current PATH, and the current user belongs to the rootful Docker group rather than being a dedicated runner identity. These observations do not constitute an exhaustive inspection of other service accounts.

An operator must choose the target host or VM and storage allocation, then provision compatible rootless tools, a dedicated service identity and persistent daemon, and dedicated XFS storage with enforced project quotas. Do not format storage, change host services, or substitute rootful Docker without explicit authorization. Existing setup tooling checks prerequisites; it does not implement the quota pool or prove isolation.

The ticket remains `ready-for-agent` because contracts, policy, persistence, and injected-runtime tests can proceed under the approved design. Real runtime acceptance and ticket completion cannot proceed until provisioning is available. No issue-14 implementation or isolation acceptance is claimed in this update.
