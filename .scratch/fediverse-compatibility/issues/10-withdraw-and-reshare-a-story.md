# 10: Withdraw and reshare a Story

**What to build:** Request removal, retry failures and retire the post. Require fresh approval for a new conversation.

**Blocked by:** 06: Share one Public revision

**Qualification blocked by:** 19: Qualify moderation and recovery

**Classification:** local-acceptance

**Status:** ready-for-agent

Follow the [local acceptance requirements](../spec.md#local-acceptance). Test observable behavior through the API and worker with disposable PostgreSQL and a controlled peer. Cover changed views in Playwright on desktop and narrow screens.

- [ ] Let maintainers request remote removal independently of local visibility. Existing public Withdrawal must also close the shared post, immediately stop reads and cancel pending sends.
- [ ] Keep the known recipient list across restart. Simulate an outage and show local removal separately from each remote request outcome. Retry signed deletion without claiming remote erasure.
- [ ] Reject late deliveries to retired IDs. After republication require a fresh preview and approval, preserve the Story permalink and issue a new post ID without resending prior replies.
