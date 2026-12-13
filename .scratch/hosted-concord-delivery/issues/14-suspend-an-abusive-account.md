# 14: Suspend an abusive account

**What to build:** Invalidate sessions and prevent further activity. Restore access subject to current grants. Preserve the usual display name and audit the reason.

**Blocked by:** 06: Enforce inherited and direct access

**Status:** ready-for-agent

Private pilot | [Local acceptance](../spec.md#testing-decisions)

- [ ] Suspend a test account while it has active sessions and queued work. Block sign-in, requests and subsequent delivery while other users continue.
- [ ] Restore the account and require fresh authentication. Honor changes to grants during suspension. Keep existing attribution under the usual name.
- [ ] Require administrator authority and a reason. Record actor, target, time and result for both actions without exposing private content.
- [ ] Verify the affected workflow on premises without hosted credentials. Record regression coverage, upgrade impact and any migration or recovery steps. Stop on lost data, changed access or feature lockout.
