# 27: Execute approved commands remotely

**What to build:** Bind grants to reviewed captures. Enforce fresh guests, restricted network and one-use secrets. Reconcile both journals before resuming uncertain work.

**Blocked by:** 26: Synchronize history across disconnects

**Qualification blocked by:** 33: Qualify remote execution; 34: Qualify bundled execution

**Status:** completed

Runner pilot | [Local acceptance](../spec.md#testing-decisions)

- [x] Exercise read-only, per-command, matching thread and policy grants. Reject changed captures, denial overrides and missing isolation prerequisites.
- [x] Check relay scope and one-use secret handling with disposable fixtures. Reject a changed workspace and hard links.
- [x] Simulate a lost receipt. Reconcile both journals before continuing. Never relaunch an unknown operation or fall back to the host.
- [x] Exercise local dispatch and legacy journal upgrade without hosted credentials. Preserve attribution and deny recovery with missing journals.

## Comments

The maintainer approved separate implementation and live checks. [Issue #33](33-qualify-remote-execution.md) and [Issue #34](34-qualify-bundled-execution.md) own the outstanding guest and deployment checks. The local results below unblock Schedule implementation only. Both qualifications still block pilot activation.

Local checks on 2026-12-14 used Node 24, disposable PostgreSQL 19, two SQLite journals and a loopback TLS failure. The signed Instance runner tests used a simulated guest. The Personal and Organization runners stayed read-only.

Before the fix, Concord approved a matching command even after the capture changed. Revoking the grant or removing the reviewer after queueing still allowed a launch claim. The worker now checks the reviewed capture, and the API checks the original grant and access again at claim time. Approving a changed capture with Always allow replaces the previous grant for that pattern.

The HTTPS relay accepted a changed workspace. It now rejects the request before connecting. The approved request made one connection and could not retry after TLS failed. A hard link exposed another workspace's fixture file. The runner now rejects it. A single-link file reached the delivery callback once. The runner cleared the bytes and refused a second delivery after reopening SQLite.

Workbench recovery returned a signed result even when the runtime journal lacked the receipt. An upgraded Instance runner also returned a cached result after the runtime exit code changed. Both cases now block delivery. After an interrupted cleanup the worker can recover the original receipt. An interrupted launch without a receipt stayed unconfirmed across restart. The runner made one claim.

No PostgreSQL migration is needed. Drain work before upgrading the runner. Keep the existing identity, both SQLite databases and their sidecars together. New Workbench launches use the existing `guest_runs` table. Older Workbench receipts keep their original format. Follow the [restore check](../../../docs/runner-host.md#upgrade-or-restore) with the matching PostgreSQL backup and runner root. If the journals disagree, stop and recover the original operation. Do not submit a replacement.

The command package passed 53 tests and skipped nine. All 24 selected runner tests, six API and ACP tests and four worker tests passed. Both package type checks, UI lint, focused lint and formatting passed.

Keep this ticket open. The guest image directory and independent image digests were unavailable. The [guest qualification](../../../docs/runner-host.md#qualify-command-guests) still needs to verify fresh KVM launches, network isolation, sealed secret delivery, output redaction and recovery after a real interruption. These checks used no hosted credentials or live providers.

### Local dispatch and recovery, 2026-12-14

Six [dispatch tests](../../../apps/api/test/command-dispatch.test.ts) passed on `f5e94a15` with the new tests, Linux, Node 24.22.0 and disposable PostgreSQL 19.0. Fastify accepted the review and the worker processed its `command-execute` outbox payload over signed loopback HTTP. The Instance runner used both SQLite journals. The fixture supplied prepared source paths and simulated the guest and readiness checks. It ran no approved command on the host.

The legacy journal upgrade preserved the identity and the queued review, including the requester, reviewer and operation ID. An unrelated account could neither approve nor read the command. The runner dropped the HTTP connection before sending the receipt. After restart at the same endpoint, a missing operations store, missing runtime database, changed exit code and missing runtime receipt each blocked recovery. Restoring the original records returned the exact result. A duplicate job left one claim, one simulated execution and one finish event. A separate interruption before the checkpoint left the operation unconfirmed after restart. Removing the reviewer's engineering role before the claim prevented execution.

Separate analysis command reviews covered the sensitive grants. The secret callback received the approved workspace's bytes once. The runner cleared the bytes and withheld both output streams, the diff and filenames. The synthetic value appeared in neither SQLite database, the dropped response nor either participant's session detail. Revoking the secret policy before launch prevented delivery even after the policy returned. The HTTPS relay rejected a different origin and plain HTTP. The approved origin saw one loopback connection. TLS failed and the runner refused another read after restart.

The 20 runner command tests and seven architecture tests passed. CI runs the dispatch tests in `check` through `pnpm test:integration`. No migration or hosted credentials were needed. The upgrade used a legacy journal fixture, not a previous Compose release. `CONCORD_WORKBENCH_GUEST_DIR` and `CONCORD_WORKBENCH_GUEST_SHA256` were unset. Keep the remaining criteria open pending pinned guest and deployment evidence under [Ticket 33](33-qualify-remote-execution.md) and [Ticket 34](34-qualify-bundled-execution.md).
