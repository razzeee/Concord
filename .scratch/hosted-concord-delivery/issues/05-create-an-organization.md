# 05: Create an organization

**What to build:** Create organization-owned workspaces and assign Owner, Admin and Member roles. Protect the last human Owner and preserve existing instance authority.

**Blocked by:** 04: Preserve personal ownership

**Status:** ready-for-agent

Private pilot | [Local acceptance](../spec.md#testing-decisions)

- [ ] Create an organization and an organization-owned workspace. Verify Member read, Admin management and Owner-only organization actions through both UI and API.
- [ ] Reject concurrent changes that would remove the last human Owner. Record role changes and show the result to other administrators.
- [ ] Leave existing personal workspaces and instance administrators unchanged. Respect local creation policy without adding seat limits.
- [ ] Verify the affected workflow on premises without hosted credentials. Record regression coverage, upgrade impact and any migration or recovery steps. Stop on lost data, changed access or feature lockout.
