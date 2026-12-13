# 45: Delete an account safely

**What to build:** Resolve personal ownership and last-Owner duties. Explain deletion and substitute Ghost only after deletion. Test retained attribution in existing shared work.

**Blocked by:** 14: Suspend an abusive account; 44: Recover a deleted workspace

**Status:** ready-for-agent

Public collaboration | [Local acceptance](../spec.md#testing-decisions)

- [ ] Reject deletion that would orphan an organization or personal workspace. Explain how to appoint another Owner or dispose of the workspace without requiring a transfer feature.
- [ ] Show which contributions remain before confirmation. Revoke active access and preserve shared history under Ghost with no former profile link.
- [ ] Check that suspension retains the usual name and that deletion does not change content visibility or grant access.
- [ ] Verify the affected workflow on premises without hosted credentials. Record regression coverage, upgrade impact and any migration or recovery steps. Stop on lost data, changed access or feature lockout.
