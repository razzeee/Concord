# 31: Limit Runner capacity

**What to build:** Apply CPU, memory, disk, concurrency and availability limits. Pause new work, show active work and recent failures, then resume.

**Blocked by:** 23: Pair and revoke a Linux CLI Runner

**Status:** ready-for-agent

Runner pilot | [Local acceptance](../spec.md#testing-decisions)

- [ ] Set CPU, memory, disk, concurrency and availability limits. Reject invalid settings and explain why an otherwise eligible job must wait.
- [ ] Pause while a job runs. Let that job finish, deny new work and verify the next eligible job can start after resumption.
- [ ] Show limits and recent failures to authorized users without host diagnostics. Preserve existing settings across reconnects.
- [ ] Verify the affected workflow on premises without hosted credentials. Record regression coverage, upgrade impact and any migration or recovery steps. Stop on lost data, changed access or feature lockout.
