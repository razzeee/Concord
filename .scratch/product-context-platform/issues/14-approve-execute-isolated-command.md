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

2026-09-06: Implemented the command-contract and pure-policy foundation in `packages/contracts/src/commands.ts` and `packages/policy/src/commands.ts`. Strict requests validate argv byte bounds, traversal-safe working directories, source pins, fixed limits, and absence of network/secret authority. Canonical serialization and SHA-256 bind command identity. Policy returns stable allow, deny, or approval-required decisions; automatic Git execution is limited to the six specified read-only forms, and supported local forms require review.

Used red-green tests at the approved contracts and pure-policy seams. Parallel standards/spec review found an overly restrictive local Git path rule; corrected it and confirmed the finding was resolved. Standards review reported no hard violations and one optional low-priority duplication observation in decision envelopes, retained to keep the outcome branches explicit.

Verification: targeted contract/policy suites passed with 49 tests, repeated `pnpm check` passed, `pnpm build` passed with Zod annotation and bundle-size warnings, and `pnpm test` passed. The full test command skipped 149 environment-gated API, worker, and live Forgejo tests. No browser or real isolation acceptance was run.

The issue is still incomplete; no acceptance checkbox is satisfied end to end. Persistence, transactional approvals and expiry, signed runner protocol, runtime and object-store integration, durable worker continuation, API receipts, web controls, and integration/isolation tests remain to implement. These software tasks can continue without host provisioning; completion and real execution acceptance cannot. Fresh read-only checks found no mounted XFS filesystem, no rootless launch tools on PATH, and membership of the current account in the rootful Docker group. No host services or storage were changed. Administrator provisioning remains required as described above.
