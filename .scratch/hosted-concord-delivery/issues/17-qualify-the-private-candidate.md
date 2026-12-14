# 17: Qualify the private candidate

**What to build:** Verify hosted staging, fresh and upgraded Compose with the same images. Exercise isolation, outage handling and private collaboration. Repeat for later releases.

**Blocked by:** 09: Stop invitations and abuse; 10: Collaborate by invitation; 13: Use a GitHub App for the pilot; 14: Suspend an abusive account; 15: Share background capacity fairly; 16: Warn about workspace storage

**Classification:** live-qualification

**Status:** ready-for-agent

**External prerequisites:** Release operator: confirm image digests, disposable Linux stacks, previous volumes, configured Runner and isolated test identities. Record baseline and candidate results.

Private pilot | [Live qualification](../spec.md#live-checks)

- [ ] Record the baseline and run the same candidate images on hosted staging, fresh Compose and a populated upgrade with hosted endpoints blocked on premises.
- [ ] Exercise a two-user Story edit and publication, revoked access, missing provider, existing Runner and pending question. Capture observed effects and compare job counts.
- [ ] Stop promotion for lost writes, unexpected permissions, exposed data, duplicate execution or skipped required checks. Record redacted evidence for each path.
- [ ] Record candidate revision, image digests, environment and redacted results. Leave missing prerequisites or unverified behavior open. Simulations do not count as live evidence.
