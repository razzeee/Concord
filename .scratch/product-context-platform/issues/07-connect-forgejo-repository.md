# 07: Connect a Forgejo repository

**What to build:** Let a workspace owner connect Forgejo with scoped credentials, select repositories, and keep recorded source revisions current through authenticated, durable webhook processing.

**Blocked by:** 03: Register and pin Git repositories.

**Status:** ready-for-agent

- [ ] An owner can test and save an encrypted Forgejo connection without exposing its credential afterward.
- [ ] Concord lists only repositories the credential may access and records the selected context and application repositories.
- [ ] Authenticated webhook deliveries are persisted before processing and deduplicated by delivery ID.
- [ ] Branch and push events update recorded revisions and stale-source state through retryable jobs.
- [ ] Invalid signatures, revoked credentials, rate limits, and unavailable Forgejo instances produce visible source status and audit events.
- [ ] Integration tests use a disposable Forgejo instance for connection, permissions, revisions, webhooks, and retries.
