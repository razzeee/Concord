# 08: Invite a verified user

**What to build:** Send an administrator invitation through configured SMTP. Bind acceptance to the email, expire after seven days and prevent reuse or implicit membership.

**Blocked by:** 07: Keep registration closed by default

**Status:** ready-for-agent

Private pilot | [Local acceptance](../spec.md#testing-decisions)

- [ ] Only instance administrators can invite an unregistered address. Deliver a protected link through a local SMTP fixture without logging its secret.
- [ ] Accept once with matching verified identity. Reject mismatches, concurrent reuse and redemption at or after seven days.
- [ ] Check the resulting account has no automatic administrator role, repository rights, workspaces or memberships. Report delivery failures without issuing duplicate accounts.
- [ ] Verify the affected workflow on premises without hosted credentials. Record regression coverage, upgrade impact and any migration or recovery steps. Stop on lost data, changed access or feature lockout.
