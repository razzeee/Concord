# 07: Keep registration closed by default

**What to build:** Let operators choose closed or invitation-only with deployment precedence. Reject bypasses and preserve bootstrap, administrator accounts and explicit OIDC provisioning.

**Blocked by:** 01: Protect current installs; 02: Enforce architectural boundaries

**Status:** ready-for-agent

Private pilot | [Local acceptance](../spec.md#testing-decisions)

- [ ] Check fresh and upgraded installs with missing, malformed and unreadable policy. Hide signup and reject direct attempts without creating users, sessions or jobs.
- [ ] Allow instance administrators to select invitation-only or closed. An enforced deployment setting wins over the UI and stale requests.
- [ ] Keep existing sign-in, administrator creation, bootstrap and configured OIDC domain restrictions working in both modes. Keep public signup unavailable.
- [ ] Verify the affected workflow on premises without hosted credentials. Record regression coverage, upgrade impact and any migration or recovery steps. Stop on lost data, changed access or feature lockout.
