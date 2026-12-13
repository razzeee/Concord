# 23: Event recovery

**What to build:** Verify signed delivery and subscriber recovery across a staging worker restart.

**Blocked by:** 15: Webhook delivery; 16: Milestone feed

**Status:** ready-for-agent

**External prerequisites:** Confirm staging worker health, disposable database and journal storage, signing key setup and subscriber access to a test Run. Obtain Schedule owner approval for the mapping and tool restrictions before activating the signed sender.

- [ ] Deliver the same event twice and restart during processing. Record one Run, one terminal outcome and rejected deliveries.
- [ ] Resume the feed, check for duplicates and verify delivery stops after revocation.
- [ ] Record the candidate revision, environment, enabled capabilities, sanitized evidence and outcome. Leave missing access or approvals open with the reason. Use live observations for each claim.

## Comments

Staging recovery remains unverified. We lack a confirmed healthy staging worker, disposable database and journal storage, a signed sender with a configured key, and a scoped subscriber with access to a test Run. Schedule owner approval for the mapping and tool restrictions is still pending. The local worker restart test at `559cf68f` stopped before dispatch.
