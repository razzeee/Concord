# 07: Verification and testing strategy

Type: grilling
Status: resolved
Blocked by: 06

## Question

How should we test and verify Code import, Story import (Jira Cloud, Jira Data Center, GitHub, GitLab), one-time credential redaction/wiping, and the shared Import UI reliably across Concord's existing test seams?

Decisions to settle:

1. **Unit & adapter fixture tests**: Coverage for Jira Cloud ADF / Jira DC Wiki Markup → Markdown conversion, deterministic Feature/Story/`part-of`/status/owner mapping, pagination & rate-limit handling, SSRF/URL validation, and `parseContextSnapshot` batch validation using recorded/mocked HTTP fixtures.
2. **DB-backed integration & runner/Forgejo tests**: Testing `apps/api`, `apps/worker`, and `apps/runner` end-to-end against disposable PostgreSQL and local Git/Forgejo repositories (seed-only guard, `replaceExisting: true` pruning, default branch alignment, atomic batch commit vs. `forgejo_review` PR, credential wipe/redaction invariants).
3. **Playwright E2E tests**: Desktop + narrow-screen flows covering `/workspaces/:workspaceId/import`, RBAC gating (`repositories.manage` vs. `product.use`), live progress polling, warnings/error visibility, cancellation, and retry.

## Answer

### 1. Unit & Provider Adapter Fixture Tests (`pnpm test`)

- Fast, offline Vitest suites using recorded/synthetic HTTP fixtures (no live third-party SaaS credentials required in CI):
  - **Mapper & context validation:** Jira Cloud ADF JSON → Markdown, Jira DC Wiki Markup → Markdown, heading demotion & unclosed fence closing, `## Acceptance criteria` extraction + fallback placeholder, Feature/Story/`part-of`/subtask/Milestone mapping, conservative status mapping, owner fallback chain, key-prefixed slug collision suffixing, >500 KB body truncation, and `parseContextSnapshot` batch validation.
  - **Provider adapters & SSRF:** Jira Cloud `POST /rest/api/3/search/jql` cursor pagination (`nextPageToken`/`isLast`), Jira DC `POST /rest/api/2/search` offset pagination + dynamic `gh-epic-link` field discovery, GitHub `state=all` + PR exclusion + `Link` pagination, GitLab keyset + offset fallback, `429`/`Retry-After`/`X-RateLimit-Reset` backoff, 5,000-issue cap, and HTTPS-only / no-redirect / SSRF blocking (including opt-in private-IP allowlist).

### 2. Runner, API & Worker Integration Tests (`apps/runner` Vitest + `pnpm test:integration`)

- **`apps/runner` Git import tests** (real temporary Git repositories over a local test HTTP endpoint):
  - Explicit-refspec fetch/push (excluding `refs/pull/*`), default branch discovery (`master` vs. `main`) + post-update orphaned seed `main` pruning, `--force-with-lease` TOCTOU guard, `replaceExisting: true` full ref alignment & stale ref pruning, 0-commit source rejection (`empty_source_repository`), `x-access-token` Basic auth header scoping, and zeroed `stderr`.
- **DB-backed `apps/api` + `apps/worker` integration tests** (`TEST_DATABASE_URL`):
  - Server-side RBAC/capability enforcement (`repositories.manage`, `product.use`), per-`(workspaceId, kind)` concurrency (`409 import_already_running`), live preflight (`seed_only` vs. `has_existing_commits`), atomic batch commit (`direct`) vs. single review branch + Forgejo PR (`forgejo_review`), idempotent re-import skipping existing `(external_source, external_id)`, decoupled `application-reindex` failure (`snapshot_too_large`), cooperative cancellation, and **strict credential security invariants** (no token in `job_outbox.payload`, `audit_events`, `session_events`, errors, or logs; `credentialEncrypted` nulled on every terminal state and TTL sweep).

### 3. Playwright E2E Tests (`pnpm test:e2e`)

- Add `tests/e2e/workspace-import.spec.ts` running on both desktop and narrow viewports against local mock Git and issue-tracker fixtures:
  - Entry points from Sources, Stories, empty-workspace Overview, and `⌘K` into `/workspaces/:workspaceId/import`.
  - RBAC section gating (`repositories.manage` vs. `product.use`).
  - Happy-path Code import (including `replaceExisting: true` confirmation flow) and Story import (live progress polling, expandable warnings, PR/commit link, resulting Features/Stories in canonical context).
  - Failure handling, cooperative cancellation, and pre-filled retry verifying token fields are cleared and never persisted.
- Live third-party SaaS smoke tests (real Jira/GitHub/GitLab accounts) remain manual/optional outside CI.
