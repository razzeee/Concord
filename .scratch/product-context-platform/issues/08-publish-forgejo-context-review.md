# 08: Publish context changes for Forgejo review

**What to build:** Let workspace policy route a validated context draft through a Forgejo pull request so users can inspect review state in Concord before any change becomes authoritative.

**Blocked by:** 06: Resolve stale drafts and conflicts; 07: Connect a Forgejo repository.

**Status:** ready-for-agent

- [ ] Workspace policy can require a Forgejo pull request instead of a direct context-repository commit.
- [ ] Publishing records the remote branch and pull-request identifiers before retryable processing continues.
- [ ] Retries do not create duplicate branches, commits, or pull requests.
- [ ] Concord shows open, approved, merged, closed, stale, and unavailable review states from authenticated webhook updates.
- [ ] Merge records the resulting context revision and triggers reindexing; closure leaves the draft history intact.
- [ ] Integration tests cover review creation, webhook duplication, stale targets, approval, merge, closure, and remote failure recovery.
