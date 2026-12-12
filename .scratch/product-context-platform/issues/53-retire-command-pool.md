# 53: Retire the Podman and XFS command pool

**What to build:** Enable approved commands on a fresh KVM host without Podman or a dedicated quota filesystem.

**Blocked by:** [Issue #52](52-qualify-guest-integrations.md).

**Status:** completed

- [x] Prove fresh installation and upgrade. Refuse cutover with unresolved operations. Preserve historical receipts and replay protection across restore.
- [x] Remove the superseded executor and host checks. Update installation, recovery, release notes and agent instructions.
- [x] Run the [Issue #14](14-approve-execute-isolated-command.md) acceptance cases on the new default and verify that missing prerequisites disable execution.

## Verification

The [offline journal command](../../../scripts/command-journal.mjs) initialized a fresh store, converted a legacy fixture and verified both against disposable PostgreSQL. It refused a database with queued work. The [restore tests](../../../apps/runner/src/command-store.test.ts) rejected unresolved launches and mismatched snapshots. A [signed retry](../../../apps/runner/src/commands.test.ts) returned the original Podman receipt without a runtime and rejected the spent nonce.

On the [disposable KVM deployment](52-qualify-guest-integrations.md#disposable-deployment), Chromium approved a frozen Workbench capture on desktop and denied another on a narrow screen. The runner recovered the saved result after interruption. Missing image, artifact storage or journal binding disabled execution. The Compose configuration parsed, but the Docker socket denied access, so the separate Forgejo stack did not run.
