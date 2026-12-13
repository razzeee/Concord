# 18: Lifecycle watches

**What to build:** Let a participant choose whether to stop after checks or follow a pull request until closure. Preserve the existing default.

**Blocked by:** None

**Status:** completed

- [x] Notify once for new comments, conflicts, review decisions and head changes. Keep lifecycle watches active after green checks and later notifications.
- [x] Reconcile missed changes after restart. Test duplicate events, late reviews and terminal reasons for merge, closure, cancellation, expiry and access loss.
- [x] Verify that cancelling a watch leaves the pull request untouched and passing checks never authorizes a merge.

## Comments

Controlled Forgejo tests verified that default watches stopped after green checks. A lifecycle watch stayed active and reported a late review, a duplicate comment, conflicts and a new head once after restart. Tests covered all five terminal reasons and recorded only GET requests. A GitLab test verified that the merge notification included missed approvals and comments.
