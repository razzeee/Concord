# 16: Run Pi Durable against pinned repositories

**What to build:** Let a user run real Pi Durable against isolated context and application worktrees, review its conversation and changes, and open a human-reviewed Forgejo pull request with reproducible evidence.

**Blocked by:** 08: Publish context changes for Forgejo review; 15: Control session network and secret access.

**Status:** ready-for-agent

- [ ] The Pi Durable adapter receives an explicit snapshot of pinned context, code, connector evidence, capabilities, policy, and the originating task.
- [ ] The UI streams conversation, commands, approvals, changed files, diffs, tests, findings, evidence, and uncertainty from durable events.
- [ ] Pi Durable edits only its isolated branch and worktree and cannot merge or deploy changes.
- [ ] A completed session records model and provider, input revisions, timestamps, outputs, tests, commits, and audit events.
- [ ] A user can open one Forgejo pull request from the session, and a human must approve it before merge.
- [ ] Tests run the deterministic adapter first, then the installed executable, including stale inputs, interruption, restart, retry, and failed tests.
