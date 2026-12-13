# 46: Preserve public attribution

**What to build:** Verify public links and threads survive account deletion under Ghost. Check suspension keeps the name and withdrawal stays effective.

**Blocked by:** 41: Moderate public discussion; 43: Review and publish a proposal; 45: Delete an account safely

**Status:** ready-for-agent

Public collaboration | [Local acceptance](../spec.md#testing-decisions)

- [ ] Compare the same public comment, reply and proposal before suspension, during suspension, after reinstatement and after account deletion.
- [ ] Keep stable links and thread positions. Only deletion replaces the former name, handle, avatar and profile link with Ghost.
- [ ] Verify hidden, withdrawn and private material stays unavailable in pages and direct responses.
- [ ] Verify the affected workflow on premises without hosted credentials. Record regression coverage, upgrade impact and any migration or recovery steps. Stop on lost data, changed access or feature lockout.
