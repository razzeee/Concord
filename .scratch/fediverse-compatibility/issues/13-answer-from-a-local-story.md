# 13: Answer from a local Story

**What to build:** Explicitly send a public reply under a Personal identity to the right thread and participants.

**Blocked by:** 02: Choose a Personal identity; 11: Moderate public remote replies

**Qualification blocked by:** 17: Qualify Mastodon conversations; 18: Qualify two Concord installations

**Classification:** local-acceptance

**Status:** ready-for-agent

Follow the [local acceptance requirements](../spec.md#local-acceptance). Test observable behavior through the API and worker with disposable PostgreSQL and a controlled peer. Cover changed views in Playwright on desktop and narrow screens.

- [ ] Keep ordinary comments local. Offer a separate explicit public send showing the enabled Personal identity and audience only for shared Stories and visible federated parents. Never export past comments or local-only parents.
- [ ] Send the approved reply with the immediate parent URI, mention and participant addressing. Verify the controlled peer receives a nested reply and unrelated workspace followers receive nothing.
- [ ] Apply normal posting and moderation rules. Recheck consent, locks, permissions and blocks before delivery and retry. Show pending, failed and successful states without duplicating comments.
