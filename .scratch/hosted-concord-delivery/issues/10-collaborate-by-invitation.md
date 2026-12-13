# 10: Collaborate by invitation

**What to build:** Invite a registered user into a specific workspace. Show grants before acceptance and resolve competing edits without losing drafts or attribution.

**Blocked by:** 06: Enforce inherited and direct access; 08: Invite a verified user

**Status:** ready-for-agent

Private pilot | [Local acceptance](../spec.md#testing-decisions)

- [ ] Invite a registered user, preview the exact workspace role and require acceptance. Reject a stale invitation after inviter authority is lost.
- [ ] In independent browser sessions, edit the same Story. Show the other actor's update without losing unsent text or focus. Reconcile conflicting versions explicitly.
- [ ] Remove the assignment and verify the user cannot reopen the draft through a direct link unless an independent grant still applies.
- [ ] Verify the affected workflow on premises without hosted credentials. Record regression coverage, upgrade impact and any migration or recovery steps. Stop on lost data, changed access or feature lockout.
