# Product Context Platform Implementation Plan

**Date:** 2026-09-02
**Design:** `2026-09-02-product-context-platform-design.md`

## Delivery Rules

- Build milestones in order. Do not add later integrations through temporary paths that bypass contracts, policy, revisions, jobs, or audit.
- Keep the web application dependent only on the Fastify API.
- Keep executable Git and Pi Durable operations in the runner.
- Treat Git as authoritative for published context and PostgreSQL as authoritative for operational state.
- Add a migration, automated tests, and a fresh-volume Compose check for every persisted feature.
- Use deterministic provider fakes before disposable external services and real executables.

## Milestone 1: Walking Skeleton

### Repository and contracts

- Create the pnpm workspace, shared TypeScript configuration, linting, formatting, and Vitest setup.
- Add `web`, `api`, `worker`, and `runner` applications plus `contracts`, `database`, `auth`, `audit`, and `testing` packages.
- Define Zod contracts for errors, health, sessions, workspaces, jobs, and ordered events.

### Persistence and jobs

- Add Drizzle schemas and migrations for users, sessions, workspaces, memberships, audit events, and session events.
- Add a migration command and an idempotent bootstrap-administrator command.
- Add a transactional job outbox and dispatch it to `pg-boss` with stable singleton keys. Prove domain state, audit event, and outbox rollback and commit together, plus duplicate dispatch safety.
- Store monotonic event IDs and support replay after a supplied event ID.

### API and authentication

- Add readiness and liveness endpoints.
- Implement local login, logout, current-session, and session rotation.
- Implement workspace listing and creation with owner membership and audit recording.
- Add origin validation, secure cookie settings, request IDs, structured errors, and database-backed login throttling.
- Add an authenticated SSE endpoint that replays persisted events before listening for new event notifications.

### Web application

- Add Vite, React, TanStack Router, and TanStack Query.
- Build sign-in, workspace list, workspace creation, and workspace activity screens.
- Keep server state in TanStack Query and filters in typed route search parameters.
- Verify keyboard navigation, narrow-screen layout, loading, empty, stale-session, and API-failure states.

### Runtime and operations

- Add the worker process with an audited smoke job.
- Add the runner process with authenticated health and capability endpoints but no command execution yet.
- Add PostgreSQL and MinIO to Compose. Add platform services after their production images exist.
- Document environment variables, initial setup, health checks, and state ownership.

### Acceptance gate

- `pnpm install`, static checks, unit tests, and integration tests pass.
- A fresh PostgreSQL volume migrates without manual SQL.
- The bootstrap administrator signs in and creates a workspace.
- Workspace creation records owner membership and an audit event atomically.
- The worker consumes a PostgreSQL-backed smoke job once from the user's perspective, including after retry.
- A reconnecting browser receives persisted events after its last event ID.

## Milestone 2: Canonical Context

- Add `context`, `git`, and `policy` packages.
- Define artifact front matter, capability metadata, statuses, ownership, stable IDs, and relationship types.
- Parse Markdown links, Obsidian wikilinks, properties, and embeds without rewriting unsupported Markdown.
- Validate artifact paths and capability combinations using repository fixtures.
- Add repository registration, revision recording, local test Git providers, and draft persistence.
- Publish drafts through policy, stale-base validation, a branch, and a commit.
- Add conflict reporting and explicit rebase or resolution paths.
- Complete when code-only, product, design, and delivery fixtures validate and draft publication is revision-safe.

## Milestone 3: Forgejo and Indexing

- Implement the Forgejo provider for repositories, revisions, branches, commits, pull requests, permissions, and authenticated webhooks.
- Persist and deduplicate webhook deliveries before processing.
- Build PostgreSQL full-text, backlink, typed relationship, and code-symbol indexes from pinned revisions.
- Add search, artifact detail, backlink, graph-neighborhood, revision, and source-status APIs and screens.
- Complete against a disposable Forgejo instance, including stale revisions and webhook retries.

## Milestone 4: Isolated Agent Sessions

- Add agent, policy approval, session, evidence, finding, command, test-result, and diff schemas.
- Implement the deterministic fake agent and complete the API, worker, event, approval, and UI loop.
- Implement signed internal runner requests and rootless Docker execution with resource and network controls.
- Add read-only base checkouts, writable worktrees, cleanup, cancellation, durable checkpoints, and stale-session detection.
- Add the Pi Durable adapter only after fake-runner end-to-end tests pass.
- Add per-workspace AI agent configuration supporting both workspace-owned bot agents (for shared/automated workflows) and member-owned user-specific agents (with encrypted per-user credentials and strict role/capability bounds).
- Build a live multi-session agent workbench UI to watch agents in flight via durable SSE replay, inspect streaming tool calls, diffs, and evidence, and handle inline command approvals, cancellation, and retries.
- Complete when a human-approved session creates a Forgejo pull request with pinned revisions and replayable evidence.

## Milestone 5: Product Workflows

- Add product-friendly editors and views for initiatives, features, requirements, decisions, plans, impact reviews, and acceptance evidence.
- Implement feature proposal validation, implementation planning, and change-impact review as configurations of the shared session model.
- Show source availability, evidence coverage, uncertainty, revisions, and human-confirmed versus agent-discovered links.
- Expose Concord's authenticated, workspace-scoped MCP server for searching/reading pinned context, code indexes, and design snapshots, and for creating drafts or starting analysis sessions through the same policy and audit gates.
- Integrate RevEngine (`laude-institute/rev-engine`) for read-only multi-pass PR/branch review, persisting structured findings and maintainer decisions and rendering inline review comments and merge advice in the Live Agent Workbench diff view and PR/delivery views.
- Integrate AgentsView (`agentsview.io`) for workspace-scoped session transcript search, cost/activity analytics, and tool-effectiveness reports so teams can analyze and improve agent behavior over time.
- Complete all workflows in code-only, product-enabled, and design-enabled workspaces.

## Milestone 6: Penpot

- Add encrypted workspace-scoped Penpot credentials and connection tests.
- Import files, boards, flows, components, and snapshots with external IDs, source links, checksums, and provenance.
- Authenticate and deduplicate webhooks and make imports retryable and idempotent.
- Add design mappings, source availability, revision comparison, and linked design views.
- Complete fixture tests first, then supported paths against a disposable Penpot deployment.

## Milestone 7: Operational Release

- Add retention, cleanup, cancellation recovery, dead-job operations, and storage integrity checks.
- Document HTTPS, rootless Docker setup, upgrades, rollback, health checks, and capacity controls.
- Implement and restore-test backups for PostgreSQL, MinIO, Forgejo, Penpot, context repositories, and encrypted connector secrets.
- Run cross-workspace isolation, unauthorized repository access, command approval, network denial, secret exclusion, and audit-completeness tests.
- Run the full desktop and mobile Playwright suite from empty volumes.
- Tag V1 only after restore tests and all capability combinations pass.
