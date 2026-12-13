# 03: Exercise two isolated workspaces

**What to build:** Use independent users to prove direct API, background jobs, attachments, search and live events stay scoped. Fix exposed paths before admitting tenants.

**Blocked by:** None

**Status:** ready-for-agent

Private pilot | [Local acceptance](../spec.md#testing-decisions)

- [ ] Use disposable PostgreSQL with two private workspaces and distinct users. Verify authorized requests succeed before testing cross-workspace denial for the same resources.
- [ ] Check identifiers, counts, attachments, job results, search, live events and direct API responses. No hidden metadata or unauthorized writes reach the other user.
- [ ] Revoke access during a job and an open session. Verify delivery stops while independent authorized work continues. Keep reproducible regression cases for each leak.
- [ ] Verify the affected workflow on premises without hosted credentials. Record regression coverage, upgrade impact and any migration or recovery steps. Stop on lost data, changed access or feature lockout.
