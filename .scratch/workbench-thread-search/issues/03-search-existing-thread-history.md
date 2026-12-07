# 03: Search existing history and show when coverage is incomplete

**What to build:** A member can find a passage written before search was available, even in an archived or Schedule-created Workbench thread outside the newest rail page. While older messages are being indexed, readers can tell whether an empty result is definitive.

**Blocked by:** 01: Find and open a newly submitted message.

**Status:** ready-for-agent

- [ ] Backfill the search projection from existing execution journals, including threads outside the newest rail page. Use the same exchange interpretation and identities as live indexing.
- [ ] Backfill and live updates can overlap. Interrupting and retrying a backfill, or rebuilding the projection, yields one result per eligible exchange without losing newly submitted messages.
- [ ] Return available matches during backfill and show “Older messages are still being indexed” when the reader's searchable history is incomplete. Once complete, distinguish a true empty result. Unreadable history must not alter results, counts, pages, or the coverage indicator.
- [ ] Archived and Schedule-created threads are included by default. Label their status or origin in results.
- [ ] Exercise the HTTP API with historical journals, overlapping live writes, and retry. Compare coverage for readers with different permissions, including a reader for whom only inaccessible history remains to be indexed.
- [ ] In the browser, distinguish partial from complete empty results, then find a labeled historical passage outside the first rail page.
