# 11: Search artifacts and navigate traceability

**What to build:** Let users search a pinned context revision, inspect backlinks, filter artifact collections, and navigate a typed relationship neighborhood without losing revision provenance.

**Blocked by:** 04: Browse canonical context artifacts.

**Status:** ready-for-human

- [x] Indexing derives searchable text, properties, backlinks, and typed relationships from one pinned context revision.
- [x] Users can search by text and filter by artifact type, status, owner, and enabled capability.
- [x] Artifact pages show incoming and outgoing relationships with their type and source revision.
- [x] Graph-neighborhood queries support `implements`, `verified-by`, `represented-by`, `depends-on`, and `supersedes` without unbounded traversal.
- [x] Results identify unavailable or stale source data and never combine entries from different revisions silently.
- [x] Tests cover indexing retries, deleted artifacts, broken links, relationship cycles, filters, permissions, and deterministic reindexing.

## Comments

Implemented immutable revision-scoped index runs, full-text artifact filtering, backlinks, typed relationship neighborhoods, and responsive traceability views. Index retries retain failed and interrupted attempts, use queue heartbeats and delayed retries, and fence stale workers before persistence.

Verified on 2026-09-04 with `pnpm check`, `pnpm test`, `pnpm build`, focused fresh-database integration tests, and the fresh-volume `pnpm test:acceptance` gate. Acceptance passed 6 Playwright, 32 API, 45 worker, and 5 live Forgejo tests. The final standards and specification reviews reported no findings.
