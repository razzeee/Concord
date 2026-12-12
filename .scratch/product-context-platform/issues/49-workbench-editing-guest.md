# 49: Open a Workbench thread in a pinned editing guest

**What to build:** Give collaborators the same isolated working copy for the lifetime of a Workbench thread.

**Blocked by:** [Issue #48](48-probe-pi-guest.md).

**Status:** completed

- [x] Boot a verified guest image with the pinned base. Keep journals and credentials outside the guest.
- [x] Route skill discovery, direct tools, codemode and child conversations through the thread's scoped Pi environment. Require Concord policy for commands from every entry point.
- [x] Verify concurrent edits, diff, fork, reload and publication against the same files. Refuse local fallback and cross-thread access after guest loss.

## Verification

`pnpm test:guest` passed with KVM and a disposable PostgreSQL database. The fork check starts an independent guest from a snapshot of the edited files. A [Bash test on the host](../../../tests/guest/check-worktree.sh) checks the original worktree and Git diff while both guests run. The API test publishes the edit to a local Git remote after another collaborator reloads the thread. See [editing guest setup](../../../docs/runner-host.md#workbench-editing-guests). [Issue #50](50-execute-reviewed-capture.md) covers command execution in a fresh guest.
