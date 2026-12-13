# 19: Metadata changes

**What to build:** Let an authorized actor preview and confirm a single change to labels, reviewers, draft status or open state.

**Blocked by:** None

**Status:** ready-for-agent

- [ ] Advertise support per forge. Show the exact change and bind confirmation to actor, repository, pull request, head and relevant metadata version.
- [ ] Reject stale or reused confirmations. Reconcile a lost response before another attempt. Count external writes in controlled provider tests.
- [ ] Offer a manual link and reason when the provider cannot check the preconditions. Keep merge decisions in Delivery.
