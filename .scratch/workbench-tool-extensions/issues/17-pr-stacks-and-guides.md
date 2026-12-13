# 17: PR stacks and guides

**What to build:** Let participants link, reorder and unlink pull requests in a Workbench thread and request a review guide for each change.

**Blocked by:** None

**Status:** ready-for-agent

- [ ] Keep links separate from forge writes. Test concurrent updates and permission checks with two participants.
- [ ] Key each guide by repository, base and head. Mark it stale after a revision change and identify PR code-review findings that need a Recheck.
- [ ] Verify that refreshing a guide neither resolves findings nor performs a Recheck. Show a reason and manual forge link for unavailable capabilities.
