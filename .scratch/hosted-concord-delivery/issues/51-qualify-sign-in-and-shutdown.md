# 51: Qualify sign-in and shutdown

**What to build:** Test password, GitHub and configured OIDC, revoked links, disabled provisioning, domain restrictions and callback races on hosted and on-premises candidates.

**Blocked by:** 49: Allow explicit public signup; 50: Link GitHub sign-in

**Classification:** live-qualification

**Status:** ready-for-agent

**External prerequisites:** Integration maintainer: check test mail, callback URLs, provider test identities and OIDC domain fixtures. Record denied side effects.

Public registration | [Live qualification](../spec.md#live-checks)

- [ ] Complete verified signup and existing sign-in on hosted and on-premises fixtures. Exercise OIDC allowed and denied domains and disabled automatic provisioning.
- [ ] Disable public registration mid-flow for each provider, replay an expired link and verify account, mail, job and session outcomes.
- [ ] Record candidate revision and redacted results for independent invitation shutdown and preserved existing access.
- [ ] Record candidate revision, image digests, environment and redacted results. Leave missing prerequisites or unverified behavior open. Simulations do not count as live evidence.
