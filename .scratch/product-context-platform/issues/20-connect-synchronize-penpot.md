# 20: Connect and synchronize Penpot

**What to build:** Let a workspace owner connect Penpot and import revisioned design snapshots through authenticated, deduplicated, retryable synchronization without making Penpot authoritative for product context.

**Blocked by:** 07: Connect a Forgejo repository.

**Status:** completed

- [x] An owner can test and save encrypted workspace-scoped Penpot credentials and see connection health without seeing the credential.
- [x] Concord imports supported files, boards, flows, components, and snapshots with external IDs, source links, checksums, source revisions, and provenance.
- [x] Native webhook access is authenticated with a high-entropy secret callback URL. Deliveries are persisted before processing and deduplicated by payload checksum; polling reconciles missed notifications. Callback credentials are redacted from logs.
- [x] Imports are idempotent, retryable, revisioned, and never silently overwrite conflicting imported context.
- [x] The UI distinguishes current, stale, unavailable, and failed Penpot sources while retaining prior snapshots for evidence.
- [x] Tests use fixtures first and a disposable Penpot deployment for supported connection, snapshot, webhook, retry, and failure paths.

## Comments

### 2026-09-06: Approved seams and webhook protocol blocker

The user prioritized Penpot work and approved following the Forgejo integration pattern with these testing seams:

- Deterministic HTTP fixtures at the Penpot provider boundary.
- Owner-only connection APIs with encrypted credentials.
- PostgreSQL-backed webhook intake and worker synchronization, covering authentication, deduplication, retries, retained revisions, and transactional rollback.
- Browser tests for connection health and current, stale, unavailable, and failed sources.
- Disposable Penpot deployment checks before completing this issue.

Source inspection against Penpot 2.17.2 found a mismatch with the webhook acceptance criterion. Its native sender supplies neither a signature nor a delivery-ID header. Webhook configuration accepts a URL and media type, but no signing secret or custom authentication headers. Do not copy Forgejo's signature/delivery-ID protocol and claim native Penpot compatibility.

Sources:

- [Webhook sender](https://github.com/penpot/penpot/blob/2.17.2/backend/src/app/loggers/webhooks.clj) sends JSON or Transit events with Content-Type and User-Agent headers. Only HTTP 200 and 204 count as successful delivery; Concord must not reuse Forgejo's 202 response.
- [Webhook configuration](https://github.com/penpot/penpot/blob/2.17.2/backend/src/app/rpc/commands/webhooks.clj) validates the callback with HEAD before saving it.
- [Audit event construction](https://github.com/penpot/penpot/blob/2.17.2/backend/src/app/loggers/audit.clj) does not establish a stable delivery ID for ordinary RPC webhook events.

Decision needed before implementing the webhook contract:

1. Use a high-entropy secret callback URL, redact it from logs, and deduplicate by a checksum of the received payload. Treat webhooks as invalidation hints and reconcile through polling. This avoids a new service, but changes the acceptance criterion from delivery-ID deduplication to authenticated receiver access and idempotent processing. The URL is a bearer credential, not a signed payload.
2. Require a trusted relay that authenticates incoming callbacks, assigns stable delivery IDs, persists deliveries, and signs requests to Concord. This preserves the literal delivery-ID contract but adds deployment and operations work. Penpot-to-relay authentication still needs a secret callback URL or a private authenticated transport.

Recommend option 1 for the native connector, subject to user approval. No acceptance criteria have been weakened or marked complete. No application code changed, and runtime compatibility has not been tested. Issue 21 remains blocked by issues 17, 19, and 20.

Other source-verified implementation details for resumption:

- [RPC routing](https://github.com/penpot/penpot/blob/2.17.2/backend/src/app/rpc.clj) supports `/api/main/methods/<method>`. Use `Authorization: Token <PAT>`, `Accept: application/json`, and `X-Client: concord`; otherwise responses may be Transit rather than JSON.
- [get-profile](https://github.com/penpot/penpot/blob/2.17.2/backend/src/app/rpc/commands/profile.clj) permits anonymous access. Reject an all-zero profile UUID even on HTTP 200, then verify selected-file access separately.
- [get-file](https://github.com/penpot/penpot/blob/2.17.2/backend/src/app/rpc/commands/files.clj) accepts `{ "id": "<file UUID>" }`. Omit feature negotiation so the backend resolves pointer/object maps. Boards are non-root frame shapes in `data.pagesIndex`; flows belong to pages; component definitions can point to main instances rather than contain their own objects.
- [Historical snapshots](https://github.com/penpot/penpot/blob/2.17.2/backend/src/app/rpc/commands/files_snapshot.clj) use `get-file-snapshots` and `get-file-snapshot`. Fetch history by snapshot UUID, not a fabricated revision selector. Historical fetching generates a new `vern`, so it cannot identify stable historical content.

### 2026-09-06: Native webhook approach approved

The user approved option 1. The webhook acceptance criterion now explicitly requires secret-URL authentication, payload-checksum deduplication, callback-credential log redaction, and polling reconciliation. Implement the native connector without a signing relay. The testing seams approved above remain in effect.

### 2026-09-06: Implemented and verified

Implemented `@concord/penpot`, owner-only connection/source controls, native callback intake, durable worker imports and polling, and the Design UI. The single `0020_wild_sentinels` migration adds connection, source, delivery, and retained-snapshot records. Raw design documents are immutable checksummed S3/MinIO objects; PostgreSQL stores their metadata and provenance. No imported design automatically publishes canonical context.

Qualified support is Penpot 2.17.2 structured files, non-root boards, page flows, local components, and retained saved versions. Rendered previews, automatic linked-library definition resolution, artifact mappings, and report integration are not claimed by this issue.

Review fixes preserve source identity across credential rotation, renew recoverable leases during long imports, prevent polling from invalidating active work, and refresh connection health and retained history independently in the UI. Historical checksums exclude the current file name that Penpot overlays on saved versions. Storage initialization happens inside bounded import attempts instead of blocking unrelated worker startup. API and Nginx callback logs are covered by credential-redaction checks.

Final verification:

- `pnpm check` and `pnpm build` passed. The web build retains the existing Zod annotation and bundle-size warnings.
- `pnpm test` passed: 250 tests passed and 182 environment-gated tests skipped. Those gated suites were exercised separately in the acceptance runs below.
- Production-stack `pnpm test:acceptance` passed with isolated host ports: 46 desktop/narrow browser tests, 68 API tests, 110 worker tests, and five live Forgejo tests. All passed without retries in the final run. The Penpot browser tests are included in the default E2E suite.
- `pnpm test:penpot` passed against fresh Penpot 2.17.2, PostgreSQL, and MinIO. The live provider test ran without skipping. Real native HEAD validation and delayed POST delivery, checksum deduplication, immutable documents, missed-webhook polling, three storage failures, retained evidence, and owner retry all passed. See [live acceptance evidence](../../../docs/penpot.md).
- Standards and Spec reviews against pre-implementation commit `8876c87` found no remaining findings after fixes. `git diff --check` passed.

Issue 21 remains blocked by issues 17 and 19. No further Penpot-specific issue is currently unblocked.
