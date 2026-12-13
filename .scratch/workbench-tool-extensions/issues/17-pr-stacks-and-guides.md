# 17: PR stacks and guides

**What to build:** Let participants link, reorder and unlink pull requests in a Workbench thread and request a review guide for each change.

**Blocked by:** None

**Status:** completed

- [x] Keep links separate from forge writes. Test concurrent updates and permission checks with two participants.
- [x] Key each guide by repository, base and head. Mark it stale after a revision change and identify PR code-review findings that need a Recheck.
- [x] Verify that refreshing a guide neither resolves findings nor performs a Recheck. Show a reason and manual forge link for unavailable capabilities.

## Comments

Controlled Forgejo tests rejected a concurrent edit and a viewer's edit and recorded no forge writes. Refreshing a stale guide flagged an open finding for Recheck without changing its decision or Recheck history. In desktop and narrow browser tests, two participants shared the PR order and saw stale guides. When pull requests were disabled, the view showed the reason and a forge link.
