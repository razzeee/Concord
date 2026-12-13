# 01: Protect current installs

**What to build:** Capture sign-in, permissions, draft publication, pending questions, Schedules and bundled execution before and after a disposable upgrade. Deny hosted network access.

**Blocked by:** None

**Status:** ready-for-agent

Private pilot | [Local acceptance](../spec.md#testing-decisions)

- [ ] Start the previous release with disposable volumes, an administrator, a member, a linked repository, a draft, a pending Structured question and scheduled work. Record the baseline.
- [ ] Upgrade with unchanged settings, keys and volumes while blocking Concord-operated endpoints. Compare access, publish the draft and answer the question once. Verify one Run and the original Runner grant.
- [ ] Exercise a fresh private installation too. Fail the check on unexpected signup, lost state or duplicate work. Leave real deployment to the installation owner.
- [ ] Verify the affected workflow on premises without hosted credentials. Record regression coverage, upgrade impact and any migration or recovery steps. Stop on lost data, changed access or feature lockout.
