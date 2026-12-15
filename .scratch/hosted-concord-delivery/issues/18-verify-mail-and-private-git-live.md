# 18: Verify mail and private Git live

**What to build:** Prove in-app invitation delivery and revocation, provider denial, protected publication and recovery from a lost reply.

**Blocked by:** 09: Stop invitations and abuse; 13: Use a GitHub App for the pilot

**Classification:** live-qualification

**Status:** ready-for-agent

**External prerequisites:** Integration maintainer: confirm a test inbox receives mail and two accounts have different rights on a disposable GitHub repository. Check current Forgejo access.

Private pilot | [Live qualification](../spec.md#live-checks)

- [ ] Confirm the invitation appears only in the recipient's account and sends no mail. Verify expiry and refusal after revocation. Test with authorized and unauthorized identities on the same private repository.
- [ ] Create one approved review request against a protected test branch. Verify the provider still shows one effect after an interrupted response.
- [ ] Record provider revisions, access results and mail outcomes without secrets. Confirm existing Forgejo operations still work.
- [ ] Record candidate revision, image digests, environment and redacted results. Leave missing prerequisites or unverified behavior open. Simulations do not count as live evidence.
