# 15: Withdraw personal replies

**What to build:** Preserve attribution on opt-out and let authors remove replies from either conversation view.

**Blocked by:** 13: Answer from a local Story; 14: Discuss a Story from home

**Qualification blocked by:** 19: Qualify moderation and recovery

**Classification:** local-acceptance

**Status:** ready-for-agent

Follow the [local acceptance requirements](../spec.md#local-acceptance). Test observable behavior through the API and worker with disposable PostgreSQL and a controlled peer. Cover changed views in Playwright on desktop and narrow screens.

- [ ] Exercise both author views. Leaving or revoking consent cancels pending personal sends without changing prior attribution. Keep replies eligible for separate withdrawal by the author after opt-out.
- [ ] Verify only the author can request personal withdrawal. Remove the local contribution, send signed removal requests to known recipients and surface failures for retry without restoring posting consent.
- [ ] Verify visible children lose parent previews. Apply Ghost attribution on account deletion without reviving hidden or withdrawn content. Warn that other servers may retain identifying copies.
