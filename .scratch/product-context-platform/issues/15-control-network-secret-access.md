# 15: Control session network and secret access

**What to build:** Let reviewers grant narrowly scoped network or secret access to one approved command while Concord denies undeclared access and removes granted material after execution.

**Blocked by:** [Issue #51](51-recover-guest-execution.md) for guest qualification.

Track guest verification in [Issue #52](52-qualify-guest-integrations.md). Checked items describe the current runner. Prove the same behavior across the VM boundary before switching.

**Status:** ready-for-agent

**Remaining work:** The [runner](../../../apps/runner/src/command-runtime.ts) already handles destination and secret grants. Qualify denial, single use and cleanup through the deployed command path once [Issue #14](14-approve-execute-isolated-command.md) provides it. The fixture-backed runs under Verification are historical: `command-destination-execution.spec.mts` is no longer in the tree. Re-establish runnable end-to-end coverage before relying on those results for acceptance.

- [x] Workspace policy defines network allowlists and which scoped secrets a command may request.
- [x] Approval clearly identifies the command, destination or secret, session, actor, expiry, and one-time scope.
- [ ] The runner denies network and secret access when no matching valid approval exists.
- [x] Approved secrets are mounted only for the command, redacted from logs and audit metadata, and removed afterward.
- [ ] Approved network access is limited to declared destinations and closes when execution ends.
- [ ] Security tests cover approval reuse, changed commands, denied destinations, secret leakage, cleanup after failure, and cross-workspace access.

## Verification

Cross-workspace secret isolation: two indexed workspaces allowed the same
secret name and a reviewer approved identical argv in both. Only A had
the secret file. B failed sandbox setup before command launch, retained no
output or secret value, and completed cleanup. A then read the synthetic
value and exited 0. The runner journal recorded exactly one secret use,
bound to A. Sending B's signed execution with A's grant returned HTTP 400
(`invalid_request`). The desktop and narrow integration tests both passed
in 50 seconds using the same runner and secret directory for A and B.

The browser-to-runner integration now also covers `PACKAGE_READ_TOKEN`.
For both successful and deliberately failing commands, a separate reviewer
approved the exact argv and name. A network-disabled Node container read
a fresh synthetic value from a sealed file, checked its SHA-256, and tried
to print it on both streams. Expected exits 0 and 17 proved the reads.
The supervisor test peer observed empty streams and a closed descriptor
after each exit. No output objects were stored and the session receipt,
including command audit events, contained no value. A reopened journal
denied a second delivery; replaying the signed command returned the
original receipt without relaunch. Desktop and narrow passed all six
secret and HTTPS cases. This covers the production worker, runner and
secret file implementation with fixture host activation and transport.

The `command-destination-execution.spec.mts` integration test follows one
review through the queued worker job, signed runner request, runtime journal,
Podman command, and terminal session receipt. On desktop the receipt retained
execution `e7e06e3c-a403-4375-9ab1-30af0f37f1a3` and reviewed digest
`8028c10a6035dd7f84dd92e62c9d263630f561516fed07a484c63c1f56fa81c1`.
The process printed its approved operation ID and the bytes returned by
the HTTPS server. The approved origin saw one GET; the other saw none.
After exit the spent grant returned 403, and redelivering the same signed
operation returned the cached receipt without starting a second process.
Desktop and narrow passed in 1.1 minutes. The test uses a fixture command
proposer, prepared-source and attestation fixtures, and a supervisor test
peer. It exercises the production worker, runner admission and destination
collector together, not provisioning or activation on the reference host.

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
