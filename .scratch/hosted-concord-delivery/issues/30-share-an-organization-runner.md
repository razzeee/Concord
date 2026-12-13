# 30: Share an Organization runner

**What to build:** Grant selected workspaces access independently of the registrant. Revoke and show impacted Schedules without exposing credentials.

**Blocked by:** 06: Enforce inherited and direct access; 24: Choose an authorized Personal runner

**Status:** ready-for-agent

Runner pilot | [Local acceptance](../spec.md#testing-decisions)

- [ ] Register an organization-owned device and restrict its use to selected workspaces. Deny access from another workspace in the same organization.
- [ ] Remove the registrant and verify the organization retains control. Show grants and affected Schedules without revealing secrets.
- [ ] Revoke a grant with work pending. Stop new dispatch and recheck delivery without disrupting unrelated workspaces.
- [ ] Verify the affected workflow on premises without hosted credentials. Record regression coverage, upgrade impact and any migration or recovery steps. Stop on lost data, changed access or feature lockout.
