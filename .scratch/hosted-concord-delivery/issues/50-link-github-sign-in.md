# 50: Link GitHub sign-in

**What to build:** Require authenticated linking, refuse automatic email merges and never grant Git rights through sign-in.

**Blocked by:** 07: Keep registration closed by default

**Status:** ready-for-agent

Public registration | [Local acceptance](../spec.md#testing-decisions)

- [ ] Sign in with a linked GitHub identity. Require authenticated confirmation to link or unlink and preserve a usable sign-in method.
- [ ] Reject automatic merges on email match, stale callbacks and attempts to bypass closed registration. Keep configured OIDC provisioning independent.
- [ ] Confirm sign-in creates no Git repository authorization. Test locally with simulated provider responses.
- [ ] Verify the affected workflow on premises without hosted credentials. Record regression coverage, upgrade impact and any migration or recovery steps. Stop on lost data, changed access or feature lockout.
