# One-Time Workspace Import (Code & Stories) in Concord

Date: 2026-12-04

Status: `ready-for-agent`

Glossary: [packages/context/GLOSSARY.md](../../packages/context/GLOSSARY.md), [GLOSSARY-MAP.md](../../GLOSSARY-MAP.md)

Wayfinder map: [.scratch/workspace-import/map.md](./map.md)

Research:

- [Forgejo & Git import mechanics](../../docs/research/2026-12-04-forgejo-git-import-mechanics.md)
- [Jira, GitHub, and GitLab issue APIs](../../docs/research/2026-12-04-issue-tracker-apis-jira-github-gitlab.md)

## Goal and agreed scope

Teams adopting Concord on existing projects need a one-time way to populate any workspace with their existing **Code** (from an external HTTPS Git repository into the workspace's managed Forgejo primary application repository) and **Stories** (bulk-imported from Jira, GitHub, or GitLab into canonical context), without setting up ongoing external sync or OAuth apps.

### In scope (V1)

- **One-time import only:** Imported code and stories land in Concord's workspace-owned stores (managed Forgejo `primary_application` repository for Code; canonical context repository obeying workspace `contextPublicationMode` for Stories). No ongoing external sync.
- **Available anytime:** Reachable on newly provisioned workspaces as well as any existing workspace; Code and Story imports run independently and can run concurrently with each other.
- **One-time credentials:** User-supplied PAT / API tokens (plus configurable base URLs for cloud and self-hosted instances), encrypted at rest only for the life of the active import job, wiped on terminal outcome or TTL expiry, and redacted from all logs, payloads, and audit events.
- **Code import:** Full Git history (all branches and tags) over HTTPS (public or token-authenticated) into the workspace's managed Forgejo primary application repository, with fail-closed seed-only overwrite protection and opt-in destructive replacement.
- **Story import:** Bulk "import all and map as good as you can" from a Jira project (Cloud v3 & Data Center/Server v2), GitHub repository (.com & GHES), or GitLab project (.com & Self-Managed) into canonical **Features** and **Stories** via deterministic mapping and atomic batch publication.
- **Server-side RBAC & capabilities:** Enforced via `packages/policy` (`repositories.manage` for Code import; `product.use` for Story import, which gates both role and the `product` capability).

### Out of scope (V1)

- **Design import (Penpot & Figma):** Deferred.
- **Ongoing two-way sync:** External Git hosts and issue trackers do not remain live sources of truth after import.
- **OAuth app integrations:** Authentication uses user-supplied one-time PATs / API tokens.
- **LLM-assisted rewriting during bulk Story import:** Mapping is deterministic; users can run Concord's Story validation / Workbench on imported stories afterward.
- **Issue comments, attachments, and edit history:** Skipped in V1; every imported artifact links back to its canonical `external_url`.

---

## Code Import

### Mechanism (`apps/worker` → `packages/git` → `apps/runner`)

- Execute via a **worker-orchestrated, `apps/runner`-executed explicit-refspec fetch and push** (`+refs/heads/*:refs/heads/*` and `+refs/tags/*:refs/tags/*`) into the already-provisioned managed Forgejo repository (`POST /repositories/import` on `apps/runner`, exposed through `packages/git/src/index.ts`).
- Preserves the managed repository's `externalRepositoryId`, Forgejo webhook, and `concord-workspace:<workspaceId>:primary_application` ownership marker.
- Do **not** use Forgejo's `POST /api/v1/repos/migrate` (cannot target an existing repo, runs synchronously up to 600s, breaks `externalRepositoryId`/webhooks on delete-and-recreate, lacks plain-Git `auth_token`) and do **not** use blind `git push --mirror` (pushes provider-internal `refs/pull/*` and fails trying to delete Forgejo's active default branch).

### Preconditions & Overwrite Safety

- **Preconditions (fail-closed):** Require `workspace_provisioning.status === "ready"` (`provisioning_not_ready`) and a non-deleted `primary_application` row in `repository_connections` with `managed === true` (`managed_repository_required`).
- **Live pre-flight check:** Expose a lightweight live pre-flight endpoint so the UI knows upfront whether the managed Forgejo repository is `seed_only` vs. `has_existing_commits` before the user submits credentials.
- **Worker lock & seed-only verification:** Under the `repository:${connection.id}` PostgreSQL advisory lock, re-verify live Forgejo/Git refs against the recorded `seedRevision` from `repository_revisions` (0 tags, at most 1 branch at `seedRevision`).
- **Default refusal + explicit destructive replacement:**
  - Refuse fail-closed (`repository_not_empty`) if non-seed commits, extra branches, or tags exist unless `replaceExisting: true` is explicitly confirmed.
  - On seed-only imports, guard overwriting the seed branch with `--force-with-lease=refs/heads/<seedBranch>:<seedRevision>`.
  - On `replaceExisting: true`, fully align branches and tags to the source: push all source branches/tags, update Forgejo `default_branch` and Concord `repository_connections`, and **then** prune pre-existing managed branches/tags not present in the source.
  - If an import fails **mid-push** (leaving the managed repo no longer seed-only), subsequent attempts stay fail-closed and require explicit `replaceExisting: true`.

### Default Branch Alignment & Post-Import Sequence

1. Reject 0-commit / branchless external repositories fail-closed (`empty_source_repository`) without touching the managed repo.
2. Discover the source default branch via `git ls-remote --symref <sourceUrl> HEAD`, falling back to `main` → `master` → first branch if detached/unspecified.
3. Push all source branches and tags to Forgejo (`+refs/heads/*:refs/heads/*`, `+refs/tags/*:refs/tags/*`).
4. If the imported default branch differs from Forgejo's current `default_branch`, call `PATCH /api/v1/repos/{owner}/{repo}` to set `default_branch`.
5. Atomically update `repository_connections` (`defaultBranch`, `ref`, `currentRevision`, `sourceTimestamp`, `synchronizedAt`, `status: "current"`, `errorCode: null`, `sourceGeneration + 1`, `generation + 1`), insert a `repository_revisions` row, and enqueue `application-reindex`.
6. Only **after** step 5 updates `repository_connections.ref`, delete any orphaned provisioned seed `main` branch (or stale branches under `replaceExisting: true`) so Forgejo's `delete` webhook is safely ignored as `unsupported_branch` instead of marking the connection `stale`/`unavailable`.

### Budgets, Transport & Indexing Boundary

- **Limits:** Runner import timeout **600s**, `pg-boss` `expireInSeconds` **720s**, mirror size cap **4 GiB**, and **2 GiB** minimum free disk on `apps/runner` (reusing `apps/runner/src/command-sources.ts` bounded `spawn`, disk polling, and process-group termination).
- **Auth:** Support public repos (no credentials), token-only (defaulting to HTTP Basic `x-access-token:<token>` for GitHub/GitLab Smart HTTP compatibility), and optional `username + token` (HTTP Basic), always scoped via `http.<sourceUrl>.extraHeader`.
- **Hardened Git & SSRF:** Require `https://` for external sources (reject `http://`, `ssh://`, `file://`, `git://`, embedded `user:pass@`, query strings, fragments), disable redirects (`http.followRedirects=false`), and enforce `GIT_CONFIG_NOSYSTEM=1`, `core.hooksPath=/dev/null`, `protocol.allow=never`, `protocol.https.allow=always`, `GIT_ALLOW_PROTOCOL=https`. Always block loopback (`127.0.0.0/8`, `::1`), link-local / cloud metadata (`169.254.0.0/16`, `fe80::/10`), and Concord's internal Compose service hostnames; block private/RFC 1918 networks by default with an operator opt-in allowlist env var for self-hosted LAN Git hosts.
- **Indexing decoupling:** Code import succeeds once Forgejo and `repository_connections` are updated and `application-reindex` is enqueued. If the repo exceeds `applicationIndexRuns` limits (10,000 tracked files or 32 MiB UTF-8 text), `applicationIndexRuns` fails visibly with `snapshot_too_large` without failing or rolling back the Code import.
- **Audit trail:** Emit redacted `audit_events` on terminal outcomes recording the sanitized HTTPS source URL, `replaceExisting`, previous/new `defaultBranch` and `revision`, `sourceGeneration`, `branchCount`, `tagCount`, and any fixed error code.

---

## Story Import

### Supported Providers & API Contracts

| Provider                           | Base URL                                               | Auth Header                                                          | List Endpoint & Pagination                                                                                                                  | Hierarchy & Body                                                                                                          |
| ---------------------------------- | ------------------------------------------------------ | -------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| **Jira Cloud (v3)**                | `https://<site>.atlassian.net/rest/api/3`              | `Authorization: Basic base64(email:api_token)`                       | `POST /search/jql` (explicit `fields` required; cursor `nextPageToken` + `isLast`)                                                          | `fields.parent` (unified); ADF JSON (`fields.description`)                                                                |
| **Jira Data Center / Server (v2)** | `https://<host>[/<ctx>]/rest/api/2`                    | `Authorization: Bearer <PAT>`                                        | `POST /search` (offset `startAt` / `maxResults` / `total`)                                                                                  | `fields.parent` (subtasks) + dynamic `com.pyxis.greenhopper.jira:gh-epic-link` custom field via `GET /field`; Wiki Markup |
| **GitHub (.com / GHES)**           | `https://api.github.com` or `https://<host>/api/v3`    | `Authorization: Bearer <token>` + `X-GitHub-Api-Version: 2022-11-28` | `GET /repos/{owner}/{repo}/issues?state=all&per_page=100` (exclude `pull_request !== undefined`; follow `Link` `rel="next"`)                | `type`, `parent_issue_url`, `sub_issues_summary`; GFM Markdown (`body`)                                                   |
| **GitLab (.com / Self-Managed)**   | `https://gitlab.com/api/v4` or `https://<host>/api/v4` | `PRIVATE-TOKEN: <token>`                                             | `GET /projects/:id/issues?per_page=100` (prefer keyset `pagination=keyset&order_by=id&sort=asc`, fallback to offset `Link` / `x-next-page`) | `epic` (Premium/Ultimate); GLFM Markdown (`description`)                                                                  |

### Deterministic Mapping into Canonical Context

- **Hierarchy → Features & Stories:**
  - **Jira (Cloud & DC):** Epics (`hierarchyLevel === 1` or `issuetype.name === "Epic"`) → **Feature** (`context/product/features/<id>.md`). Standard issues → **Story** (`context/product/stories/<id>.md`) with `part-of` to their Epic Feature when present. Subtasks (`subtask === true` / `hierarchyLevel === -1`) → folded as a checklist/sub-section into their parent Story (or imported as Stories linked to the parent's Epic if orphaned).
  - **GitHub:** Non-PR issues with `type` matching `Epic`/`Feature` or with sub-issues (`sub_issues_summary.total > 0`) → **Feature**; other non-PR issues → **Story** with `part-of` to their parent issue Feature when present, or left unlinked.
  - **GitLab:** Referenced Epics (`issue.epic`) → **Feature**; issues → **Story** with `part-of` to their Epic Feature when present, or left unlinked.
  - **Milestones (GitHub / GitLab):** Stored as `external_milestone` frontmatter metadata rather than converted into **Features**.
- **Story body formatting:**
  - Convert Jira Cloud ADF JSON and Jira DC Wiki Markup to Markdown (GitHub/GitLab are already Markdown), demoting `#`/`##` headings to `###`+, closing unclosed fenced code blocks, and keeping external links absolute `https://` URLs.
  - Deterministically extract an explicit `Acceptance criteria` section if present; otherwise place the body in `## Description` and emit a non-empty fallback in `## Acceptance criteria` (e.g. `- To be defined — imported from <provider> (<external_id>).`) so every Story passes `missing_story_section`.
- **Artifact status (conservative, never auto-`approved`):**
  - Open / in-progress issues → `proposed`
  - Closed / completed issues → `archived`
  - Closed as `not_planned` / `duplicate` → `deprecated`
- **Owners (`owners` must be non-empty):** Assignees (display name / username / email) → fallback to reporter/author → fallback to the Concord user who triggered the import.
- **Canonical IDs:** Key-prefixed title slugs matching `/^[a-z0-9]+(?:-[a-z0-9]+)*$/` (e.g. `proj-123-user-can-reset-password`, `gh-42-...`, `gl-42-...`), capped at ~80 characters with deterministic `-2`, `-3` collision suffixes.
- **Provenance metadata:** Stored in extra YAML frontmatter properties (preserved by `packages/context` in `artifact.properties`): `external_source`, `external_id`, `external_url`, `external_status`, `external_labels`, and `external_milestone`.

### Atomic Batch Publication, Idempotency & Resilience

- **Preconditions (fail-closed):** Require workspace `product` capability (`capability_disabled`), a synchronized `context` repository (`context_repository_not_ready`), and—when `contextPublicationMode === "forgejo_review"`—an active Forgejo connection for the context repo (`forgejo_review_unavailable`).
- **Idempotent re-import:** Scan the current authoritative context snapshot for existing `(external_source, external_id)` provenance and **skip** already-imported items (`skippedExistingCount`), never overwriting manual edits made in Concord.
- **Best-effort per-issue resilience:**
  - Truncate bodies exceeding ~500 KB with a clear notice linking to `external_url`.
  - If a Story's parent Feature is missing or fails validation, import the Story **unlinked** (omitting `part-of`) with a structured warning.
  - Validate the entire batch together against the current authoritative snapshot via `parseContextSnapshot`. If an individual issue still fails `parseArtifact`, skip it (recording `external_id` + reason in `warnings`) and publish the remaining valid batch; fail the run only on fatal upstream errors (auth/network/rate-limit) or if 0 new valid artifacts remain.
- **Atomic batch publication obeying `contextPublicationMode`:**
  - `direct` mode: create **one atomic multi-file commit** on the context repo's tracked branch via `apps/runner`, then enqueue `context-reindex` so it becomes the new **Authoritative revision**.
  - `forgejo_review` mode: create **one review branch and one Forgejo Pull Request** containing all imported Features and Stories; nothing becomes the **Authoritative revision** until that PR is approved and merged.
- **Limits & SSRF:** Cap a single import run at **5,000 issues** (`issue_limit_exceeded`); honor `Retry-After` / `X-RateLimit-Reset` up to bounded pauses (60s max per pause, 10-minute overall job budget), failing visibly with `rate_limited` if exhausted. Share the same HTTPS-only, no-redirect SSRF policy and opt-in private-IP allowlist as Code import.

---

## Shared Import UX & Async Job Lifecycle

### Entry Points & Layout

- **Dedicated `/workspaces/:workspaceId/import` view:** Accessible to any member with `repositories.manage` OR `product.use`, showing only the **Import Code** (`repositories.manage`) and/or **Import Stories** (`product.use`) sections permitted for the user, stacking cleanly on narrow viewports alongside recent import history.
- **Linked entry points (all RBAC/capability-gated):**
  - **Sources** (`/repositories`): prominent Import card/button.
  - **Stories** (`/modules/product`): "Import stories" button (so `product.use` authors without `workspace.setup` can reach Story import directly).
  - **Workspace overview**: lightweight, dismissible "Import existing code or stories" prompt when newly provisioned (seed-only managed app repo and/or 0 published stories).
  - **`⌘K` command palette**: `Import code` (`repositories.manage`) and `Import stories` (`product.use`).

### Async Job Model, Polling, Cancellation & Reverse States

- **Shared `workspace_imports` table:** Tracks both Code and Story runs (`id`, `workspaceId`, `kind: "code" | "stories"`, `provider: "git" | "jira" | "github" | "gitlab"`, `status: "queued" | "running" | "succeeded" | "failed" | "cancelled"`, `stage`, progress counters, `summary`, `warnings`, `errorCode`, `errorMessage`, `createdByUserId`, `startedAt`, `finishedAt`, `cancelRequestedAt`, `credentialEncrypted`, `credentialExpiresAt`), executed by `pg-boss` in `apps/worker`.
- **Concurrency:** At most **one active (`queued`/`running`) import per `(workspaceId, kind)`** at a time (`409 import_already_running`). Code and Story imports can run in parallel.
- **Progress polling & visibility:** Poll active runs (~2s via Orval/React Query `refetchInterval`) showing milestone stages (`validating` → `fetching` → `pushing` → `updating_repository` for Code; `validating` → `fetching_issues` with `fetchedCount` → `mapping` → `publishing` with `importedCount`/`skippedExistingCount`/`warningCount` for Stories), expandable structured warnings, Forgejo PR/commit links, and a decoupled status indicator for the follow-up `application-reindex` run on Code imports.
- **Cooperative cancellation:** `POST /api/workspaces/:workspaceId/imports/:importId/cancel` cancels queued `pg-boss` jobs immediately or sets `cancelRequestedAt` checked between issue-fetch pages and before push/publish (best-effort once the final atomic write starts).
- **Pre-filled retry:** Clicking **Retry** on a failed or cancelled run pre-fills non-secret fields (provider, base URL, source URL / project key) and prompts only for the one-time token/PAT, launching a fresh run.
- **Reverse states (undo & recovery):**
  - **Stories (`forgejo_review`):** Direct link to the open Forgejo PR; closing/rejecting it abandons the batch cleanly.
  - **Stories (`direct`):** Show the single atomic commit SHA (and Forgejo commit link when managed) for clean Git revert, alongside normal archive/delete for individual artifacts.
  - **Code:** Distinguish pre-push failures (managed repo untouched) from mid-push failures (retry requires explicit `replaceExisting: true` confirmation), and allow re-importing with `replaceExisting: true` anytime.

---

## One-Time Credential Transport & Redaction

- **Encrypted one-shot storage:** Store user-supplied credentials in nullable `workspace_imports.credentialEncrypted` encrypted via Concord's existing `encryptRepositoryCredential` (`AES-256-GCM` with `REPOSITORY_ENCRYPTION_KEY`) using `{ username?: string, token: string }` (or `null` for public Git repos).
- **Credential-free queue payloads:** `job_outbox.payload` and `pg-boss` job JSON carry **only** `{ workspaceId, importId }`—never raw or encrypted credentials.
- **Wipe & TTL crash-safety:**
  - Null `credentialEncrypted` atomically inside the same DB update that transitions `workspace_imports.status` to `succeeded`, `failed`, or `cancelled` (plus a worker `finally` guard on unhandled terminal errors).
  - Set `credentialExpiresAt` (`createdAt + 30 minutes`, strictly beyond the 12-minute `pg-boss` expiry). Worker refuses expired credentials (`credential_expired`, nulling `credentialEncrypted`), and a startup/periodic worker sweep nulls any non-null `credentialEncrypted` where `credentialExpiresAt < now()` or `status` is terminal.
  - Retain `credentialEncrypted` only across bounded in-flight `pg-boss` transient retries (e.g., `retryLimit: 1`) before terminal state.
- **Redaction & client-cache invariants:**
  - **Web client:** Keep tokens out of React Query cache, URLs, and `localStorage`; clear token form state immediately on submit/unmount.
  - **API / Worker / Runner:** Reject embedded `user:pass@` URLs in Zod schemas; never log or store credentials or `Authorization`/`PRIVATE-TOKEN` headers in Fastify logs, `audit_events`, `session_events`, `workspace_imports.errorMessage`, `warnings`, or `summary`; zero runner `git` `stderr` buffers in `finally` and map failures to fixed error codes only.

---

## Verification & Testing Strategy

1. **Unit & provider adapter fixture tests (`pnpm test`):** Offline Vitest suites covering Jira Cloud ADF & Jira DC Wiki Markup → Markdown conversion, heading demotion & fence closing, `## Acceptance criteria` extraction/fallback, Feature/Story/`part-of`/subtask/Milestone mapping, status/owner fallback, key-prefixed slug collision suffixing, >500 KB truncation, `parseContextSnapshot` batch validation, provider pagination/rate-limit backoff, 5,000-issue cap, and SSRF/HTTPS/no-redirect validation.
2. **Runner, API & worker integration tests (`apps/runner` Vitest + `pnpm test:integration`):**
   - `apps/runner` tests with real temporary Git repos over a local test HTTP server: explicit refspecs (excluding `refs/pull/*`), default branch alignment + post-update orphaned seed `main` pruning, `--force-with-lease`, `replaceExisting: true`, 0-commit rejection, `x-access-token` Basic auth scoping, and zeroed `stderr`.
   - DB-backed `apps/api` + `apps/worker` tests (`TEST_DATABASE_URL`): RBAC/capability gating, `409 import_already_running`, live preflight, atomic batch commit (`direct`) vs. single Forgejo PR (`forgejo_review`), idempotent re-import, decoupled `application-reindex` failure, cooperative cancellation, and strict credential wipe/redaction invariants across `job_outbox`, `workspace_imports`, `audit_events`, `session_events`, errors, and logs.
3. **Playwright E2E tests (`pnpm test:e2e`):** Add `tests/e2e/workspace-import.spec.ts` (desktop + narrow viewport) against local mock Git and issue-tracker fixtures covering `/workspaces/:workspaceId/import`, entry points (Sources, Stories, Overview, `⌘K`), RBAC section gating, Code & Story import flows, warnings drawer, cancellation, and pre-filled retry with cleared token fields. Live third-party SaaS checks remain manual/optional.

---

## Architectural Notes for Implementation

- **Contracts & OpenAPI:** Add shared Zod schemas for import requests, preflight responses, run status/warnings, and runner import/batch-publish contracts in `packages/contracts`, expose Fastify routes in `apps/api`, and regenerate OpenAPI + Orval hooks via `pnpm api:generate`.
- **Database:** Add `workspace_imports` table (with partial unique index enforcing at most one active run per `(workspaceId, kind)` where `status in ('queued', 'running')`) and Drizzle migration in `packages/database`.
- **Git & Runner:** Add `POST /repositories/import` (Code import) and multi-file atomic batch publication (`POST /repositories/publish-batch` or extended batch publish endpoint) in `apps/runner` and client facades in `packages/git/src/index.ts`.
- **Issue-tracker adapters & mapper:** Add focused provider clients (Jira Cloud v3, Jira DC v2, GitHub, GitLab), ADF/Wiki-to-Markdown converters, and deterministic canonical-context batch mapper in a clean domain module consumed by `apps/worker`.
- **Web UI:** Add `/workspaces/:workspaceId/import` using Orval hooks/request functions and shadcn `base-nova` primitives in `apps/web/src/components/ui`, wired into Sources, Stories, Overview, and `⌘K`.
