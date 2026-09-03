# 08: Publish context changes for Forgejo review

**What to build:** Let workspace policy route a validated context draft through a Forgejo pull request so users can inspect review state in Concord before any change becomes authoritative.

**Blocked by:** 06: Resolve stale drafts and conflicts; 07: Connect a Forgejo repository.

**Status:** ready-for-human

- [x] Workspace policy can require a Forgejo pull request instead of a direct context-repository commit.
- [x] Publishing records the remote branch and pull-request identifiers before retryable processing continues.
- [x] Retries do not create duplicate branches, commits, or pull requests.
- [x] Concord shows open, approved, merged, closed, stale, and unavailable review states from authenticated webhook updates.
- [x] Merge records the resulting context revision and triggers reindexing; closure leaves the draft history intact.
- [x] Integration tests cover review creation, webhook duplication, stale targets, approval, merge, closure, and remote failure recovery.

## Comments

- Implemented workspace publication policy, durable Forgejo reviews, idempotent branch and pull-request creation, authenticated webhook state transitions, stale-target protection, retry recovery, merge read-back, and durable reindex enqueueing.
- Review hardening correlates merged pull requests with the authenticated target push transition, handles either webhook order transactionally, prevents delayed event regression, and rechecks authorization immediately before remote writes.
- Verified with `pnpm check`, `pnpm test`, `pnpm build`, and fresh-volume `pnpm test:acceptance` (4 Playwright, 26 API, 34 worker, and 4 live Forgejo tests passing).
