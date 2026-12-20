# 09: Pause and resume federation

**What to build:** Stop interactions without removing existing posts or replaying skipped activity.

**Blocked by:** 06: Share one Public revision

**Qualification blocked by:** 19: Qualify moderation and recovery

**Classification:** local-acceptance

**Status:** ready-for-agent

Follow the [local acceptance requirements](../spec.md#local-acceptance). Test observable behavior through the API and worker with disposable PostgreSQL and a controlled peer. Cover changed views in Playwright on desktop and narrow screens.

- [ ] Expose effective pause and resume controls to the operator and maintainer at their respective scopes. Deny a workspace override of an installation pause.
- [ ] Pause during pending delivery and verify existing public posts remain accessible while new follows, interactions and queued ordinary sends stop. Preserve the ability to process removal requests.
- [ ] Resume after restart and verify fresh activity works without replaying skipped posts. Record who changed the setting and show the result to other maintainers.
