# 15: Control session network and secret access

**What to build:** Let reviewers grant narrowly scoped network or secret access to one approved command while Concord denies undeclared access and removes granted material after execution.

**Blocked by:** 14: Approve and execute an isolated command.

**Status:** ready-for-agent

- [x] Workspace policy defines network allowlists and which scoped secrets a command may request.
- [x] Approval clearly identifies the command, destination or secret, session, actor, expiry, and one-time scope.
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

Destination approval: with the runner stopped, a requester submitted
`https://packages.example.org` on a pending session command. A separate
reviewer saw the exact argv, destination, session and requester IDs, expiry,
and one-command scope before approving. Desktop and narrow Playwright
verified that self-approval, approval omitting the destination, and replay
were rejected. Reload retained the destination and reviewer; each receipt
had one approval audit event with the destination and command digest.
The deterministic analysis worker supplied the command. This run covers
the destination review, not secret approval or runner enforcement.

Secret approval: with no runner, the requester selected Secret and entered
the allowlisted name `PACKAGE_READ_TOKEN`. A second reviewer saw the exact
argv, name, session, requester, expiry and one-use scope. Self-approval,
approval without the name, and replay were rejected. Each secret case had
one review row, one approval audit event and no execution start. The
synthetic value supplied to the test services was absent from the review
page, approval response, session receipt, database dump and service logs.
Desktop and narrow destination and secret cases passed in 15.7 seconds.
This verifies name-only approval, not secret mounting or execution cleanup.
