# 13: Import implementation responsibility

**What to build:** Preserve external responsibility and source information without treating issue assignees as Story owners. Follow the [Story delivery spec](../spec.md).

**Blocked by:** 08: Manage the team on a Story

**Classification:** local-acceptance

**Status:** ready-for-agent

- [ ] Map only verified current members to Assignees on future Story imports. Keep unmatched external identities available for explicit resolution. Preserve owner validation separately.
- [ ] Keep stable provider, identifier and URL references in Git. Retain external workflow status and milestones in PostgreSQL. Avoid inferring Done from closed issue text.
- [ ] Preserve historical imports, duplicate detection and behavior for other artifact types. Do not silently rewrite existing ownership.
- [ ] Check supported import providers with matched, ambiguous and unknown identities. Verify preview, publication, repeated import, indexed data and visible assignment in Story details.
