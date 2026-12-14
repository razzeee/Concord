# 33: Qualify remote execution

**What to build:** Verify real guest identity, tenant isolation, interruption and reconnect behavior, credential protection, local inference, signed upgrades and accurate usage.

**Blocked by:** 28: Account for inference once; 29: Run a Schedule within grants; 30: Share an Organization runner; 31: Limit Runner capacity; 32: Upgrade the CLI manually

**Classification:** live-qualification

**Status:** ready-for-agent

**External prerequisites:** Runner operator: check non-root x86-64 KVM, pinned image hashes, disk, two workspaces, proxy access, signed artifacts and permitted model endpoints.

Runner pilot | [Live qualification](../spec.md#live-checks)

- [ ] Verify guest identity, cleanup, secret redaction, isolation across workspaces and denial without KVM. Record actual pinned image and client revisions.
- [ ] Follow the [guest qualification](../../../docs/runner-host.md#qualify-command-guests) with independently pinned images. Verify a fresh KVM guest per command, restricted networking and scoped one-use secrets. Show the actor and outcome without exposing secret values.
- [ ] Interrupt delivery after launch. Reconcile both journals and the original receipt before continuing. Never relaunch an unknown operation or fall back to the host.
- [ ] Exercise pairing through a proxy, disconnect after launch, revoke access and reconcile one effect. Compare direct model usage with synchronized history, including offline local inference.
- [ ] Test a signed manual upgrade, rejection of an incompatible release and version pinning. Report missing evidence as a blocker to activation.
- [ ] Record candidate revision, image digests, environment and redacted results. Leave missing prerequisites or unverified behavior open. Simulations do not count as live evidence.
