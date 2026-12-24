# 18: Share Priority order

**What to build:** Let teams order Stories within a column and see that order through Priority sorting in List. Follow the [Story delivery spec](../spec.md).

**Blocked by:** 16: Browse the Story board

**Classification:** local-acceptance

**Status:** completed

- [x] Enable authorized pointer, keyboard and mobile reordering. Store shared order in PostgreSQL. Reordering alone creates no Git commit, assignment notification or status change.
- [x] Place newly published Stories at the bottom and automatic transitions at the top of the destination. Keep existing List sorts available.
- [x] Position filtered moves relative to visible neighbors and preserve hidden cards' relative order. Share accepted moves live. Allow safe Undo without overwriting newer edits.
- [x] Test simultaneous independent and conflicting reorders in disposable PostgreSQL and two sessions. Verify persisted positions in Board and List, including after clearing filters and reloading.
