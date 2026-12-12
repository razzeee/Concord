# 53: Retire the Podman and XFS command pool

**What to build:** Enable approved commands on a fresh KVM host without Podman or a dedicated quota filesystem.

**Blocked by:** [Issue #52](52-qualify-guest-integrations.md).

**Status:** ready-for-agent

- [ ] Prove fresh installation and upgrade. Refuse cutover with unresolved operations. Preserve historical receipts and replay protection across restore.
- [ ] Remove the superseded executor and host checks. Update installation, recovery, release notes and agent instructions.
- [ ] Run the [Issue #14](14-approve-execute-isolated-command.md) acceptance cases on the new default and verify that missing prerequisites disable execution.
