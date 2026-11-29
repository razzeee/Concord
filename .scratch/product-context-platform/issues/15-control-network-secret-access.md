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

One-use HTTPS reads: desktop and narrow reviewers approved an exact origin
and command digest. After reload, the verification API accepted the signed
body for that operation and rejected a substituted origin. Both passed in
16.7 seconds. Separately, a Node command ran in rootless Podman with
`--network=none` against two live HTTPS listeners. Direct access to the second
origin failed, its broker request returned 403, and the approved GET
returned 200 with the expected bytes. The listeners saw one approved
request and zero other requests. After exit the closed socket refused a new
client, and replay against the reopened SQLite journal returned 403.
The runner control regression exercised the configure/status/response path.
The native test drove the supervisor exchange through a test peer; neither
test qualified activation or execution on the dedicated reference host.
This protocol supports a bounded HTTPS GET, not general network access.

Previous protocol (before one-use reads): after a separate reviewer approved
`https://packages.example.org` for the displayed argv, the worker dispatched
the queued job when the test runner reported ready. Execution admission
recorded `command.authority_rejected`; the receipt kept the approval but
showed failed execution with no result, start timestamp or signed body digest.
A separate request to the runner using the same command and review IDs,
an otherwise valid signed envelope, and the unsupported destination field
returned HTTP 400 `invalid_request`. Neither request called the runtime.
Desktop and narrow passed in 17.1 seconds. This used the production runner
HTTP routes with fixture readiness and an instrumented runtime, not a
deployed sandbox or an allowed network connection.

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
