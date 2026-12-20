# 04: Accept workspace follows

**What to build:** Accept eligible signed follows, handle unfollows and prevent duplicate or stale subscriptions.

**Blocked by:** 03: Block actors and domains

**Qualification blocked by:** 17: Qualify Mastodon conversations; 18: Qualify two Concord installations

**Classification:** local-acceptance

**Status:** ready-for-agent

Follow the [local acceptance requirements](../spec.md#local-acceptance). Test observable behavior through the API and worker with disposable PostgreSQL and a controlled peer. Cover changed views in Playwright on desktop and narrow screens.

- [ ] Accept an eligible signed Follow for a discoverable workspace without manual approval. Verify the acceptance at a controlled peer and persist the follower once across replay and restart.
- [ ] Honor an authenticated Undo from the original follower. Reject forged changes, blocked actors and stale retries after unfollow. Verify refollow creates only one active subscription.
- [ ] Show current follow state to authorized maintainers without exposing a public membership list. Send no historical content on follow or refollow.
