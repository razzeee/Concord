# 13: Control session network and secret access

**What to build:** Let reviewers grant narrowly scoped network or secret access to one approved command while Concord denies undeclared access and removes granted material after execution.

**Blocked by:** 12: Approve and execute an isolated command.

**Status:** ready-for-agent

- [ ] Workspace policy defines network allowlists and which scoped secrets a command may request.
- [ ] Approval clearly identifies the command, destination or secret, session, actor, expiry, and one-time scope.
- [ ] The runner denies network and secret access when no matching valid approval exists.
- [ ] Approved secrets are mounted only for the command, redacted from logs and audit metadata, and removed afterward.
- [ ] Approved network access is limited to declared destinations and closes when execution ends.
- [ ] Security tests cover approval reuse, changed commands, denied destinations, secret leakage, cleanup after failure, and cross-workspace access.
