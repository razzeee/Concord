# 27: Execute approved commands remotely

**What to build:** Bind grants to reviewed captures. Enforce fresh guests, restricted network and one-use secrets. Reconcile both journals before resuming uncertain work.

**Blocked by:** 26: Synchronize history across disconnects

**Qualification blocked by:** 33: Qualify remote execution; 34: Qualify bundled execution

**Status:** ready-for-agent

**External prerequisites:** Runner operator: verify KVM access, the guest directory and independently pinned image hashes before testing isolation and interruption.

Runner pilot | [Local acceptance](../spec.md#testing-decisions)

- [x] Exercise read-only, per-command, matching thread and policy grants. Reject changed captures, denial overrides and missing isolation prerequisites.
- [ ] Verify restricted network and scoped one-use secrets with disposable fixtures. Show the actor and outcome without exposing secret values.
- [ ] Interrupt delivery after launch. Reconcile both journals and the original receipt before continuing. Never relaunch an unknown operation or fall back to the host.
- [ ] Verify the affected workflow on premises without hosted credentials. Record regression coverage, upgrade impact and any migration or recovery steps. Stop on lost data, changed access or feature lockout.

## Comments

Local checks on 2026-12-14 used Node 24, disposable PostgreSQL 19, two SQLite journals and a loopback TLS failure. The signed Instance runner tests used a simulated guest. The Personal and Organization runners stayed read-only.

Before the fix, Concord approved a matching command even after the capture changed. Revoking the grant or removing the reviewer after queueing still allowed a launch claim. The worker now checks the reviewed capture, and the API checks the original grant and access again at claim time. Approving a changed capture with Always allow replaces the previous grant for that pattern.

The HTTPS relay accepted a changed workspace. It now rejects the request before connecting. The approved request made one connection and could not retry after TLS failed. A hard link exposed another workspace's fixture file. The runner now rejects it. A single-link file reached the delivery callback once. The runner cleared the bytes and refused a second delivery after reopening SQLite.

Workbench recovery returned a signed result even when the runtime journal lacked the receipt. An upgraded Instance runner also returned a cached result after the runtime exit code changed. Both cases now block delivery. After an interrupted cleanup the worker can recover the original receipt. An interrupted launch without a receipt stayed unconfirmed across restart. The runner made one claim.

No PostgreSQL migration is needed. Drain work before upgrading the runner. Keep the existing identity, both SQLite databases and their sidecars together. New Workbench launches use the existing `guest_runs` table. Older Workbench receipts keep their original format. Follow the [restore check](../../../docs/runner-host.md#upgrade-or-restore) with the matching PostgreSQL backup and runner root. If the journals disagree, stop and recover the original operation. Do not submit a replacement.

The command package passed 53 tests and skipped nine. All 24 selected runner tests, six API and ACP tests and four worker tests passed. Both package type checks, UI lint, focused lint and formatting passed.

Keep this ticket open. The guest image directory and independent image digests were unavailable. The [guest qualification](../../../docs/runner-host.md#qualify-command-guests) still needs to verify fresh KVM launches, network isolation, sealed secret delivery, output redaction and recovery after a real interruption. These checks used no hosted credentials or live providers.
