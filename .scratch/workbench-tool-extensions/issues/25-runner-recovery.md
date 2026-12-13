# 25: Runner recovery

**What to build:** Verify that a participant can follow an approved command through a restart without launching another guest.

**Blocked by:** 12: Command progress

**Status:** ready-for-agent

**External prerequisites:** Verify readiness on a dedicated non-root KVM runner with a pinned guest image, disposable worktree and access to both runner journals. Obtain command approval and start a harmless command.

- [ ] Reconnect during execution, cancel the wait and reconcile both journals after restart.
- [ ] Record the operation identity, terminal status and evidence of one fresh guest launch.
- [ ] Record the candidate revision, environment, enabled capabilities, sanitized evidence and outcome. Leave missing access or approvals open with the reason. Use live observations for each claim.

## Comments

Live qualification is blocked. We lack a dedicated non-root KVM runner, a pinned guest image and approval to run a harmless command. The controlled tests cannot verify a single guest launch across a restart.
