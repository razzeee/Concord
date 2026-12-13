# 49: Allow explicit public signup

**What to build:** Add verified email signup and independent emergency shutdown. Reject stale forms, links and callbacks. Keep the same opt-in flow on premises.

**Blocked by:** 09: Stop invitations and abuse

**Status:** ready-for-agent

Public registration | [Local acceptance](../spec.md#testing-decisions)

- [ ] Enable public signup explicitly and require email verification. Verify a fresh and upgraded on-premises deployment can opt in without a hosted service.
- [ ] Disable registration after opening the form and during verification or provider callbacks. Confirm no new account, grant or session on completion.
- [ ] Keep invitation controls independent. Confirm existing login and allowed OIDC provisioning still work. Enabling this capability does not open the hosted service.
- [ ] Verify the affected workflow on premises without hosted credentials. Record regression coverage, upgrade impact and any migration or recovery steps. Stop on lost data, changed access or feature lockout.
