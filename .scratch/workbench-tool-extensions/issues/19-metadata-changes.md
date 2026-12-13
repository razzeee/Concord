# 19: Metadata changes

**What to build:** Let an authorized actor preview and confirm a single change to labels, reviewers, draft status or open state.

**Blocked by:** None

**Status:** completed

- [x] Advertise support per forge. Show the exact change and bind confirmation to actor, repository, pull request, head and relevant metadata version.
- [x] Reject stale or reused confirmations. Reconcile a lost response before another attempt. Count external writes in controlled provider tests.
- [x] Offer a manual link and reason when the provider cannot check the preconditions. Keep merge decisions in Delivery.

## Comments

The Workbench preview returns the exact message the participant must send in the same thread. Five controlled API tests verified one write on success or lost-response reconciliation and none after a head change, metadata change or conflict. Forgejo and GitLab tests verified the manual link and reason. Neither adapter advertises conditional metadata writes.
