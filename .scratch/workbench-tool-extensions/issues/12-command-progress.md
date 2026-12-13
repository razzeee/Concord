# 12: Command progress

**What to build:** Let participants reconnect to an approved command, inspect its outcome or cancel a wait independently of the command.

**Blocked by:** 07: Revocation check

**Status:** ready-for-agent

- [ ] Show the operation identity, evidence, current state and cancellation actor. Distinguish cancelling the wait from cancelling its target.
- [ ] Reconcile both runner journals and restore waits only with the execution journal. Report unavailable pinned QEMU/KVM prerequisites, missing journals and uncertain launches.
- [ ] Test disconnect, cancellation and restart with controlled runner outcomes. Prove an uncertain launch cannot trigger a second request.
