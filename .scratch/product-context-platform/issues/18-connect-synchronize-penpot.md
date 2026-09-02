# 18: Connect and synchronize Penpot

**What to build:** Let a workspace owner connect Penpot and import revisioned design snapshots through authenticated, deduplicated, retryable synchronization without making Penpot authoritative for product context.

**Blocked by:** 07: Connect a Forgejo repository.

**Status:** ready-for-agent

- [ ] An owner can test and save encrypted workspace-scoped Penpot credentials and see connection health without seeing the credential.
- [ ] Concord imports supported files, boards, flows, components, and snapshots with external IDs, source links, checksums, source revisions, and provenance.
- [ ] Authenticated webhook deliveries are persisted before processing and deduplicated by delivery ID.
- [ ] Imports are idempotent, retryable, revisioned, and never silently overwrite conflicting imported context.
- [ ] The UI distinguishes current, stale, unavailable, and failed Penpot sources while retaining prior snapshots for evidence.
- [ ] Tests use fixtures first and a disposable Penpot deployment for supported connection, snapshot, webhook, retry, and failure paths.
