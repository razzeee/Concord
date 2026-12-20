# 08: Update a shared Story

**What to build:** Approve a replacement summary and revision link while keeping one post and thread.

**Blocked by:** 06: Share one Public revision

**Qualification blocked by:** 17: Qualify Mastodon conversations; 18: Qualify two Concord installations

**Classification:** local-acceptance

**Status:** ready-for-agent

Follow the [local acceptance requirements](../spec.md#local-acceptance). Test observable behavior through the API and worker with disposable PostgreSQL and a controlled peer. Cover changed views in Playwright on desktop and narrow screens.

- [ ] Publish a newer Public revision locally and confirm the old approved summary and link remain unchanged while public. Reject stale preview approval.
- [ ] After explicit preview and approval, deliver a signed Update with the complete approved representation and unchanged object ID. Verify a single post and the same conversation at a controlled peer.
- [ ] Exercise concurrent approvals, reordered updates and lost access before retry. Never restore an older summary or silently redirect to a newer revision.
