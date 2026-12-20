# 12: Review remote edits and deletions

**What to build:** Recheck edits, honor verified deletions and remove hidden parent previews.

**Blocked by:** 11: Moderate public remote replies

**Qualification blocked by:** 19: Qualify moderation and recovery

**Classification:** local-acceptance

**Status:** ready-for-agent

Follow the [local acceptance requirements](../spec.md#local-acceptance). Test observable behavior through the API and worker with disposable PostgreSQL and a controlled peer. Cover changed views in Playwright on desktop and narrow screens.

- [ ] Verify author and object ownership. In both review modes hide an edited reply until renewed approval even for trusted authors. Reapply safety, lock and block checks in immediate mode.
- [ ] Honor a verified author deletion even with posting disabled. Retain independently visible children without parent links or quoted previews on public and signed-in views.
- [ ] Reject forged changes and ensure late edits, duplicate deletes and stale moderation decisions cannot restore removed text after restart.
