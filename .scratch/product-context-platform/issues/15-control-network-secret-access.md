# 15: Control session network and secret access

**What to build:** Let reviewers grant narrowly scoped network or secret access to one approved command while Concord denies undeclared access and removes granted material after execution.

**Blocked by:** 14: Approve and execute an isolated command.

**Status:** ready-for-agent

- [x] Workspace policy defines network allowlists and which scoped secrets a command may request.
- [ ] Approval clearly identifies the command, destination or secret, session, actor, expiry, and one-time scope.
- [ ] The runner denies network and secret access when no matching valid approval exists.
- [ ] Approved secrets are mounted only for the command, redacted from logs and audit metadata, and removed afterward.
- [ ] Approved network access is limited to declared destinations and closes when execution ends.
- [ ] Security tests cover approval reuse, changed commands, denied destinations, secret leakage, cleanup after failure, and cross-workspace access.

## Verification

On the Sources page, an owner saved an exact HTTPS origin and a secret
name, reloaded, cleared both lists and reloaded again. The API rejected
a wildcard origin and denied a viewer both read and write access; neither
request changed the saved policy. Desktop and narrow Playwright passed
in 7.8 seconds (`command-access-policy.spec.ts`). PostgreSQL recorded the
four owner saves with destination lists and secret counts. This verifies
policy configuration only. Execution still denies network and secrets.
