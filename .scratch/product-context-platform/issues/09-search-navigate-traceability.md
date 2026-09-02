# 09: Search artifacts and navigate traceability

**What to build:** Let users search a pinned context revision, inspect backlinks, filter artifact collections, and navigate a typed relationship neighborhood without losing revision provenance.

**Blocked by:** 04: Browse canonical context artifacts.

**Status:** ready-for-agent

- [ ] Indexing derives searchable text, properties, backlinks, and typed relationships from one pinned context revision.
- [ ] Users can search by text and filter by artifact type, status, owner, and enabled capability.
- [ ] Artifact pages show incoming and outgoing relationships with their type and source revision.
- [ ] Graph-neighborhood queries support `implements`, `verified-by`, `represented-by`, `depends-on`, and `supersedes` without unbounded traversal.
- [ ] Results identify unavailable or stale source data and never combine entries from different revisions silently.
- [ ] Tests cover indexing retries, deleted artifacts, broken links, relationship cycles, filters, permissions, and deterministic reindexing.
