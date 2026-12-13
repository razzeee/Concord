# 06: Enforce inherited and direct access

**What to build:** Show effective rights, limit Outside collaborators, audit grants and revoke stale sessions, tokens and jobs on membership changes.

**Blocked by:** 05: Create an organization; 03: Exercise two isolated workspaces

**Status:** ready-for-agent

Private pilot | [Local acceptance](../spec.md#testing-decisions)

- [ ] Show the source of each grant. Members can read organization workspaces subject to capability checks. Outside collaborators see only assigned workspaces.
- [ ] Remove a member during a session and job. Stop affected access through tokens, live updates and delivery. Keep a direct role only after explicit retention as an Outside collaborator.
- [ ] Audit self-grants. Verify organization authority grants no private conversation, repository or machine access by itself.
- [ ] Verify the affected workflow on premises without hosted credentials. Record regression coverage, upgrade impact and any migration or recovery steps. Stop on lost data, changed access or feature lockout.
