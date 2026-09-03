# 07: Connect a Forgejo repository

**What to build:** Let a workspace owner connect Forgejo with scoped credentials, select repositories, and keep recorded source revisions current through authenticated, durable webhook processing.

**Blocked by:** 03: Register and pin Git repositories.

**Status:** ready-for-agent

- [x] An owner can test and save an encrypted Forgejo connection without exposing its credential afterward.
- [x] Concord lists only repositories the credential may access and records the selected context and application repositories.
- [x] Authenticated webhook deliveries are persisted before processing and deduplicated by delivery ID.
- [x] Branch and push events update recorded revisions and stale-source state through retryable jobs.
- [x] Invalid signatures, revoked credentials, rate limits, and unavailable Forgejo instances produce visible source status and audit events.
- [x] Integration tests use a disposable Forgejo instance for connection, permissions, revisions, webhooks, and retries.

## Comments

Implemented encrypted workspace-scoped Forgejo credentials, accessible repository selection, automatic authenticated webhook registration, durable delivery deduplication, exact revision updates, branch deletion handling, bounded retries, provider replacement guards, visible status, audit records, and owner/viewer UI boundaries. The disposable Forgejo acceptance stack exercises connection, repository permissions, initial synchronization, real push delivery, revision advancement, and idempotent webhook setup on desktop and narrow layouts. Verified with focused API and worker PostgreSQL integration tests, 45 Forgejo unit tests, 3 live Forgejo provider tests, `pnpm check`, `pnpm test`, `pnpm build`, and the fresh-volume `pnpm test:acceptance` gate on 2026-09-03. Two-axis review findings covering malformed signed payloads, branch events, retry exhaustion, connection replacement races, credential refresh, callback exposure, and source-health semantics were addressed before completion.
