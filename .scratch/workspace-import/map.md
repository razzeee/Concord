# Workspace Import Map

Label: `wayfinder:map`

## Destination

Produce a buildable specification at `.scratch/workspace-import/spec.md` covering one-time import into any Concord workspace for **Code** (from a known HTTPS Git endpoint into the workspace's managed Forgejo primary application repository) and **Stories** (from Jira, GitHub, or GitLab into canonical context, importing all issues and mapping best-effort), ready to hand off to `/to-tickets` and `/implement`.

## Notes

- **Domain & glossary**: Follow `GLOSSARY-MAP.md` and `packages/context/GLOSSARY.md` verbatim (`Feature`, `Story`, `Requirement`, `Acceptance criteria`, `Part-of relationship`, `Artifact status`, `Context draft`, `Authoritative revision`).
- **Skills for every HITL session**: Consult `grilling` and `domain-modeling`.
- **Standing preferences settled during charting**:
  - **One-time import only**: Imported code and stories land in Concord's own workspace-owned stores (managed Forgejo repo for code; canonical context via **Context drafts** / workspace publication policy for stories). No ongoing external sync.
  - **Available anytime**: Reachable from **Sources** on any workspace as well as newly created workspaces; Code and Story imports run independently in any order.
  - **Authentication**: User-supplied one-time credentials (PAT / API token + configurable base URL for cloud and self-hosted instances), discarded after the import job finishes and redacted from logs/audit.
  - **Code import**: Full Git history (branches and tags) over HTTPS (public or token-authenticated), with an explicit safety guard if the managed Forgejo repo already has non-template commits.
  - **Story import**: Bulk "import all and map as good as you can" from the target Jira project, GitHub repo, or GitLab project—no manual per-issue filter/preview step required.
  - **Permissions & capabilities**: Follow existing server-side RBAC and capability boundaries in `packages/policy` (`repositories.manage` for Code import; `product` capability + story authoring rights for Story import).

## Decisions so far

<!-- the index: one line per closed ticket, enough to judge relevance, then zoom the link for the detail the ticket holds -->

- [01: Forgejo & Git import mechanics](./issues/01-forgejo-git-import-mechanics.md): Import external HTTPS Git repos into the existing Forgejo `17.0.2` repo via worker-orchestrated, `apps/runner`-executed explicit-refspec fetch/push (`+refs/heads/*`, `+refs/tags/*`) guarded by live seed-only `--force-with-lease`, then `PATCH default_branch`, bump `sourceGeneration`/`generation` + enqueue `application-reindex`, and prune any orphaned seed `main` branch (avoiding `/api/v1/repos/migrate` and blind `--mirror`). See `docs/research/2026-12-04-forgejo-git-import-mechanics.md`.
- [02: Jira, GitHub, and GitLab issue APIs](./issues/02-issue-tracker-apis-jira-github-gitlab.md): Documented cloud + self-hosted auth, pagination, rate limits, hierarchy fields, and Concord's canonical context target shape (`part-of`, non-empty `owners`, Story `## Description` + `## Acceptance criteria`) in `docs/research/2026-12-04-issue-tracker-apis-jira-github-gitlab.md`.
- [03: Code import behavior and overwrite safety](./issues/03-code-import-behavior-and-safety.md): Runner-side explicit-refspec fetch/push (`600s` timeout / `720s` job expiry / `4 GiB` cap) into ready managed Forgejo repos; fail-closed on non-seed repos unless `replaceExisting: true` is confirmed (live preflight + worker lock, full ref alignment + post-update pruning); reject 0-commit sources; HTTPS-only with no redirects, loopback/metadata blocked, private IPs opt-in allowlisted, token-only Basic `x-access-token`; decouple Code import success from `applicationIndexRuns` size limits; emit redacted `audit_events`.
- [04: Story import mapping and canonical context publication](./issues/04-story-import-mapping-and-publication.md): Deterministic mapping (no LLM) from Jira/GitHub/GitLab Epics & parent issues → Features and issues → Stories (Milestones as `external_milestone` metadata, subtasks folded into parent Story); conservative status (`proposed`/`archived`/`deprecated`), assignee→reporter→importer owner fallback, key-prefixed slugs, frontmatter provenance; atomic batch publication obeying `contextPublicationMode` (1 commit in `direct`, 1 branch+PR in `forgejo_review`); skip existing by `(external_source, external_id)` on re-import, best-effort per-issue resilience, 5,000-issue cap, shared HTTPS/SSRF policy.
- [05: Shared Import UX and async job lifecycle](./issues/05-shared-import-ux-and-async-jobs.md): Dedicated `/workspaces/:workspaceId/import` view (RBAC-filtered per section) linked from Sources, Stories, empty-workspace Overview, and `⌘K`; shared `workspace_imports` table + `pg-boss` worker with 1 active run per `(workspaceId, kind)`, 2s milestone polling, expandable warnings, decoupled `application-reindex` status, cooperative cancellation, pre-filled credential-re-prompt retry, and explicit reverse states (PR close, atomic commit link, pre/mid-push Code recovery).
- [06: One-time credential transport and redaction](./issues/06-one-time-credential-transport-and-redaction.md): Store one-time credentials in nullable `workspace_imports.credentialEncrypted` via `encryptRepositoryCredential` (keeping `job_outbox`/`pg-boss` credential-free); wipe atomically on terminal state + 30-min `credentialExpiresAt` TTL & crash sweep; retain only across bounded in-flight retries and re-prompt on manual retry; zero-cache on web and strict redaction across logs, errors, `audit_events`, and runner `stderr`.
- [07: Verification and testing strategy](./issues/07-verification-and-testing-strategy.md): Offline Vitest fixture suites for Jira/GitHub/GitLab adapters, markup converters, deterministic mappers, and SSRF validation; real local Git tests on `apps/runner` and DB-backed `apps/api` + `apps/worker` integration tests verifying RBAC, concurrency, atomic batch publication, and credential wipe/redaction invariants; desktop + narrow-viewport Playwright E2E in `tests/e2e/workspace-import.spec.ts` against local fixtures.

## Not yet specified

_(All in-scope areas are now ticketed.)_

## Out of scope

- **Design import (Penpot & Figma)**: Deferred / skipped for now—not worth the complexity in this effort.
- **Ongoing two-way sync**: External Git hosts and issue trackers do not remain live sources of truth after import.
- **OAuth app integrations**: Authentication uses one-time user-supplied API tokens / PATs rather than registered OAuth apps.
