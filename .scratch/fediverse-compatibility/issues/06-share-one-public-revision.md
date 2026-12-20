# 06: Share one Public revision

**What to build:** Preview and approve a Story summary, deliver it once to current followers and stop sends on loss of access.

**Blocked by:** 04: Accept workspace follows

**Qualification blocked by:** 17: Qualify Mastodon conversations; 18: Qualify two Concord installations; 19: Qualify moderation and recovery

**Classification:** local-acceptance

**Status:** ready-for-agent

Follow the [local acceptance requirements](../spec.md#local-acceptance). Test observable behavior through the API and worker with disposable PostgreSQL and a controlled peer. Cover changed views in Playwright on desktop and narrow screens.

- [ ] Preview the exact approved title, summary, revision permalink, Workspace identity and public audience. Warn that copies may persist. Reject stale or unauthorized approval and exclude all unselected fields, attachments, comments and hidden links.
- [ ] Record approval, audience and a stable object ID separately from Git. Verify a signed public Note reaches current eligible followers through the worker. Confirm the link opens the approved revision anonymously without JavaScript.
- [ ] Use a stable activity ID on retries and one retry owner. Simulate interruption, duplicate approval and restart. Verify a single visible post and recoverable delivery status.
- [ ] Recheck permission, consent, visibility, follow and block state on fetch and delivery. Stop reads and queued sends on access loss. Never send a backlog or change existing local notification behavior.
