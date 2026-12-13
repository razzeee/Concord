# 15: Share background capacity fairly

**What to build:** Protect interactive work across owners, bound background concurrency and show delayed or failed work. Keep operator-supplied compute independent.

**Blocked by:** 04: Preserve personal ownership

**Status:** ready-for-agent

Private pilot | [Local acceptance](../spec.md#testing-decisions)

- [ ] Queue expensive work from multiple workspaces under one owner and another owner's workspace. Verify both owners progress under bounded concurrency.
- [ ] Keep sign-in, drafting and authorized publication available under pressure. Explain delayed and failed jobs and allow safe retry.
- [ ] Exhaust an optional compute allowance and confirm it cannot disable operator resources or ordinary synchronization. Preserve existing on-premises defaults.
- [ ] Verify the affected workflow on premises without hosted credentials. Record regression coverage, upgrade impact and any migration or recovery steps. Stop on lost data, changed access or feature lockout.
