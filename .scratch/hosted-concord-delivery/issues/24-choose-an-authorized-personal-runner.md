# 24: Choose an authorized Personal runner

**What to build:** Grant access explicitly, show capability and cost, remember preferences and deny less trusted fallback. Preserve local changes in isolated worktrees.

**Blocked by:** 23: Pair and revoke a Linux CLI Runner; 12: Enforce private repository access

**Status:** ready-for-agent

Runner pilot | [Local acceptance](../spec.md#testing-decisions)

- [ ] Explicitly grant a user or workspace access. Show ownership, capability, availability and possible cost. Membership without a grant gives no machine access.
- [ ] Honor saved preferences only while eligible. On lost trust or authorization, explain why selection failed and do not silently substitute a less trusted device.
- [ ] Use a local repository with uncommitted changes. Verify thread isolation, preservation of the active checkout and immediate denial after revocation.
- [ ] Verify the affected workflow on premises without hosted credentials. Record regression coverage, upgrade impact and any migration or recovery steps. Stop on lost data, changed access or feature lockout.
