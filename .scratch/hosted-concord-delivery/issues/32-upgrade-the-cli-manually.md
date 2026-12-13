# 32: Upgrade the CLI manually

**What to build:** Validate signed releases, compatibility and pinning. Reject tampered or incompatible updates while retaining the working version.

**Blocked by:** 23: Pair and revoke a Linux CLI Runner

**Status:** ready-for-agent

Runner pilot | [Local acceptance](../spec.md#testing-decisions)

- [ ] Use local signing fixtures to verify a compatible release and reject an altered or incompatible artifact before replacement.
- [ ] Preserve a pinned version, device identity, outstanding journals and the working executable after a failed upgrade.
- [ ] Demonstrate an operator-initiated upgrade without a hosted account, background updater or re-pairing.
- [ ] Verify the affected workflow on premises without hosted credentials. Record regression coverage, upgrade impact and any migration or recovery steps. Stop on lost data, changed access or feature lockout.
