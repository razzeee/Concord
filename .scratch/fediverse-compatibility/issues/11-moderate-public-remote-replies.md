# 11: Moderate public remote replies

**What to build:** Enable remote comments separately. Review, report, lock and hide replies under the correct Story.

**Blocked by:** 06: Share one Public revision

**Qualification blocked by:** 17: Qualify Mastodon conversations; 18: Qualify two Concord installations; 19: Qualify moderation and recovery

**Classification:** local-acceptance

**Status:** ready-for-agent

Follow the [local acceptance requirements](../spec.md#local-acceptance). Test observable behavior through the API and worker with disposable PostgreSQL and a controlled peer. Cover changed views in Playwright on desktop and narrow screens.

- [ ] Start remote intake disabled. Offer first-post review by default on enablement, review-all, immediate posting and disablement. Verify prior approval applies to the same verified actor within that workspace only.
- [ ] Accept explicitly public signed replies to active shared posts or visible Federated replies. Resolve the immediate parent by full URI. Ignore replay, unrelated messages, local-only parents and direct, unlisted or followers-only content.
- [ ] Show approved replies with attribution in the existing Story discussion and anonymous page. Preserve threading across revision views. Check pending and hidden content stays unavailable to unauthorized readers.
- [ ] Exercise private reports, hide, locks and actor or domain blocks. Verify audited decisions, stale write rejection and updates across moderator and reader sessions. Explain that moderation cannot remove copies elsewhere.
