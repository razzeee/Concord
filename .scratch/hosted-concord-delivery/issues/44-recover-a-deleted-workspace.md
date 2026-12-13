# 44: Recover a deleted workspace

**What to build:** Stop work, revoke access, show the 30-day deadline and allow owner recovery. Prevent reappearance after permanent deletion and restoration.

**Blocked by:** 04: Preserve personal ownership

**Status:** ready-for-agent

Public collaboration | [Local acceptance](../spec.md#testing-decisions)

- [ ] On explicit deletion stop execution, revoke ordinary access and show the 30-day deadline. Deny restoration by unrelated users.
- [ ] Use a controlled clock to verify owner recovery before expiry and permanent deletion after it. Inactivity alone must never trigger deletion.
- [ ] Apply deletion records before reopening a restored fixture. Do not expose expired workspace data from an older backup.
- [ ] Verify the affected workflow on premises without hosted credentials. Record regression coverage, upgrade impact and any migration or recovery steps. Stop on lost data, changed access or feature lockout.
