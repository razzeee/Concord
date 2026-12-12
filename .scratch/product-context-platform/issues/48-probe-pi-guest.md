# 48: Exercise Pi in a disposable guest

**What to build:** Give a developer with KVM access a repeatable way to test [Issue #14](14-approve-execute-isolated-command.md) without provisioning XFS.

**Blocked by:** None.

**Status:** completed

- [x] Boot a disposable guest without host shares or a network adapter. Connect Pi over a private serial port as a non-root user.
- [x] Verify file edits, literal command arguments, a diff and a read-only base.
- [x] Observe CPU throttling, memory and task denials, disk exhaustion beyond 512 MiB and a command timeout.
- [x] Verify guest exit, reject reconnection and remove the disposable files.

## Verification

`pnpm test:guest` passed on Linux 7.3.8 with QEMU 11.1.3 and Btrfs. See the [probe results and limitations](../../../docs/research/2026-12-12-workbench-sandboxes.md#local-probe-2026-12-12). The next step is [Issue #49](49-workbench-editing-guest.md).
