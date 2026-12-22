# 18: Share Priority order

**What to build:** Let teams order Stories within a column and see that order through Priority sorting in List. Follow the [Story delivery spec](../spec.md).

**Blocked by:** 16: Browse the Story board

**Classification:** local-acceptance

**Status:** ready-for-agent

- [ ] Enable authorized pointer, keyboard and mobile reordering. Store shared order in PostgreSQL. Reordering alone creates no Git commit, assignment notification or status change.
- [ ] Place newly published Stories at the bottom and automatic transitions at the top of the destination. Keep existing List sorts available.
- [ ] Position filtered moves relative to visible neighbors and preserve hidden cards' relative order. Share accepted moves live. Allow safe Undo without overwriting newer edits.
- [ ] Test simultaneous independent and conflicting reorders in disposable PostgreSQL and two sessions. Verify persisted positions in Board and List, including after clearing filters and reloading.
