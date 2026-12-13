# 12: Command progress

**What to build:** Let participants reconnect to an approved command, inspect its outcome or cancel a wait independently of the command.

**Blocked by:** 07: Revocation check

**Status:** completed

- [x] Show the operation identity, evidence, current state and cancellation actor. Distinguish cancelling the wait from cancelling its target.
- [x] Reconcile both runner journals and restore waits only with the execution journal. Report unavailable pinned QEMU/KVM prerequisites, missing journals and uncertain launches.
- [x] Test disconnect, cancellation and restart with controlled runner outcomes. Prove an uncertain launch cannot trigger a second request.

## Comments

At `ca732fdc`, 68 targeted Vitest tests and 6 desktop and narrow Playwright tests passed. After a lost response, the controlled runner received one execution request and two recovery queries for the same operation. The first query left the outcome unknown. The second returned the original receipt. A missing execution journal blocked the wait. After restoration, stopping the wait left the command queued.
