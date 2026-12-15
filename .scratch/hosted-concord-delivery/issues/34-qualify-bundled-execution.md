# 34: Qualify bundled execution

**What to build:** Demonstrate old Compose execution and recovery including no-KVM denial while imports continue. Repeat on each affected candidate.

**Blocked by:** 22: Recognize configured Instance runners

**Classification:** live-qualification

**Status:** ready-for-agent

**External prerequisites:** Runner operator: verify previous endpoint settings, disposable journals, pinned guest and Compose fixture before replay tests.

Runner pilot | [Live qualification](../spec.md#live-checks)

- [ ] Upgrade a populated disposable Compose installation with original settings. Run pinned isolation and full Compose acceptance against the same candidate.
- [ ] Run approved commands without hosted credentials. Verify restricted networking and sealed one-use delivery after upgrade. Record migration and recovery steps. Stop on lost data, changed access or feature lockout.
- [ ] Verify the original device, pending work and both journals survive. Interrupt a reply and confirm one execution and receipt.
- [ ] Remove KVM access in the fixture. Verify command denial without host execution and successful repository import. Record the actual versions and results.
- [ ] Record candidate revision, image digests, environment and redacted results. Leave missing prerequisites or unverified behavior open. Simulations do not count as live evidence.
