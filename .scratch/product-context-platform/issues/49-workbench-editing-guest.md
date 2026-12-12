# 49: Open a Workbench thread in a pinned editing guest

**What to build:** Give collaborators the same isolated working copy for the lifetime of a Workbench thread.

**Blocked by:** [Issue #48](48-probe-pi-guest.md).

**Status:** ready-for-agent

- [ ] Boot a verified guest image with the pinned base. Keep journals and credentials outside the guest.
- [ ] Route skill discovery, direct tools, codemode and child conversations through the thread's scoped Pi environment. Require Concord policy for commands from every entry point.
- [ ] Verify concurrent edits, diff, fork, reload and publication against the same files. Refuse local fallback and cross-thread access after guest loss.
