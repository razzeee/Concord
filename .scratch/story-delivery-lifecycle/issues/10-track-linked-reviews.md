# 10: Track linked reviews

**What to build:** Reflect review readiness for linked implementation requests, including work opened outside Werkli. Follow the [Story delivery spec](../spec.md).

**Blocked by:** 06: Track work outside Workbench

**Qualification blocked by:** 22: Verify review and merge events

**Classification:** local-acceptance

**Status:** ready-for-agent

- [ ] Distinguish ready, draft and unknown readiness through existing forge providers and contracts. Use current Story links and revision checks. Ignore unrelated and stale work.
- [ ] Show In review if any current request is ready. Draft or unknown readiness alone signals In progress. Closing the last request without merging returns work to In progress.
- [ ] A new or genuinely reopened request reopens completed work according to readiness. Refreshes, duplicates and delayed events cannot undo later manual decisions. Surface uncertain ordering for verification.
- [ ] Verify event sequences for each supported provider with controlled responses. Check accepted or pending changes, delivery history and visible status, including manual review without a request.
