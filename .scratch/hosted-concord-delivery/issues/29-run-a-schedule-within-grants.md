# 29: Run a Schedule within grants

**What to build:** Enforce unattended execution policy, show missed Runs and prevent duplicate or unauthorized replay after interruption.

**Blocked by:** 27: Execute approved commands remotely

**Status:** ready-for-agent

Runner pilot | [Local acceptance](../spec.md#testing-decisions)

- [ ] Run an authorized Schedule on an eligible Runner. Deny a Run if approval, access or capacity no longer permits it.
- [ ] Show missed Runs and unavailable dependencies. On restart or reconnect, distinguish missed work from an uncertain launch and prevent automatic duplicate execution.
- [ ] Pause and resume without replaying missed Runs. Verify the original bundled scheduling path still works.
- [ ] Verify the affected workflow on premises without hosted credentials. Record regression coverage, upgrade impact and any migration or recovery steps. Stop on lost data, changed access or feature lockout.
