# 51: Prove guest isolation and recover interrupted execution

**What to build:** Keep approved execution within its resource limits and preserve one outcome across runner failure.

**Blocked by:** [Issue #50](50-execute-reviewed-capture.md).

**Status:** completed

- [x] Reserve host storage before launch. Bound guest overhead, logs and retained captures. Verify the command limits independently of Pi and enforce the deadline outside the guest.
- [x] Test isolation from host files, sockets, credentials, other workspaces and external networks on the deployed image.
- [x] Interrupt dispatch, cancellation and cleanup. After restart reconcile the journal without recapture or a second launch. Preserve uncertain outcomes and quarantine resources until cleanup succeeds.

## Verification

The [signed runner tests](../../../apps/runner/src/commands.test.ts) interrupt the claim, cancellation and cleanup at the runtime boundary and reopen the same SQLite journal. The [isolation probe](../../../tests/guest/isolation.mjs) and [collaborator review](../../../tests/guest/review.sh) passed on the [disposable KVM deployment](52-qualify-guest-integrations.md#disposable-deployment). The runner exited after saving the result and before closing QEMU. A new process reclaimed the slot and returned the signed result with a second launch disabled.
