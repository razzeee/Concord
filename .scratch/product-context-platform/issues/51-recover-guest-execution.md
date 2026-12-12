# 51: Prove guest isolation and recover interrupted execution

**What to build:** Keep approved execution within its resource limits and preserve one outcome across runner failure.

**Blocked by:** [Issue #50](50-execute-reviewed-capture.md).

**Status:** ready-for-agent

- [ ] Reserve host storage before launch. Bound guest overhead, logs and retained captures. Verify the command limits independently of Pi and enforce the deadline outside the guest.
- [ ] Test isolation from host files, sockets, credentials, other workspaces and external networks on the deployed image.
- [ ] Interrupt dispatch, cancellation and cleanup. After restart reconcile the journal without recapture or a second launch. Preserve uncertain outcomes and quarantine resources until cleanup succeeds.
