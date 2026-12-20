# 07: Read remote Stories

**What to build:** Show verified posts, updates and removals in the personal list without importing canonical context.

**Blocked by:** 05: Follow a remote workspace

**Qualification blocked by:** 18: Qualify two Concord installations

**Classification:** local-acceptance

**Status:** ready-for-agent

Follow the [local acceptance requirements](../spec.md#local-acceptance). Test observable behavior through the API and worker with disposable PostgreSQL and a controlled peer. Cover changed views in Playwright on desktop and narrow screens.

- [ ] Display a verified new public Story from a followed workspace with its identity, title, sanitized summary and revision link. Limit the list to its owner. Never create local canonical context, membership or editing rights.
- [ ] Apply authenticated updates under the same originating URI and honor verified removal. Reject wrong authors, restricted messages and stale or duplicate activities, including after restart.
- [ ] Demonstrate that unfollow and blocks stop new follower deliveries. Verify an unrelated account cannot change the subscription or inject content.
