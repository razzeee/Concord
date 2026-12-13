# 13: Use a GitHub App for the pilot

**What to build:** Connect a selected repository, verify individual access and submit a protected change for review. Keep sign-in separate and handle retries without duplicate writes.

**Blocked by:** 12: Enforce private repository access

**Status:** ready-for-agent

Private pilot | [Local acceptance](../spec.md#testing-decisions)

- [ ] With a simulated GitHub installation, show the selected repository and granted scopes. Signing in alone grants no repository access.
- [ ] Confirm the destination and base, respect protected branches and attribute the responsible person. Reconcile a lost response without creating another branch or request.
- [ ] Revoke individual access and verify denial before the next write. Preserve existing Forgejo behavior. Reserve external writes for live qualification.
- [ ] Verify the affected workflow on premises without hosted credentials. Record regression coverage, upgrade impact and any migration or recovery steps. Stop on lost data, changed access or feature lockout.
