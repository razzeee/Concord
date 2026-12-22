# 11: Complete verified work

**What to build:** Complete implementation automatically only when current evidence covers the Story and outstanding work no longer blocks completion. Follow the [Story delivery spec](../spec.md).

**Blocked by:** 10: Track linked reviews

**Qualification blocked by:** 22: Verify review and merge events

**Classification:** local-acceptance

**Status:** ready-for-agent

- [ ] Require a verified current merge and no other open implementation request or independent active implementation thread. Distinguish the merged request's own thread from unrelated outstanding work. Keep partial and unverifiable cases visible.
- [ ] Stop appending merge records and changing Artifact status on merge. Preserve prior Markdown, links and receipts. Show the source and publication outcome in history without claiming deployment or acceptance.
- [ ] Keep confirmed manual completion despite existing links. After reopening, reject earlier evidence even if it arrives late. Require fresh evidence or a manual action to finish again.
- [ ] Exercise multiple requests, closed work, stale receipts and retries through merge and Story views. A successful application merge survives a failed or pending context update without a second merge attempt.
