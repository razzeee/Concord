# Product Context Platform Design Spec

**Date:** 2026-09-02
**Status:** Approved technical design, pending final document review

## Summary

Build a self-hosted platform that connects product work, design work, code, and AI execution through a dedicated, Git-backed context repository. The platform provides a product-friendly web UI for non-technical users, an Obsidian-compatible Markdown workspace, Penpot and Forgejo integrations, an authenticated MCP server for external coding and product agents, and code-aware Pi Durable sessions running in isolated branches/worktrees.

The context repository is authoritative for product and design context. The application repository remains authoritative for implementation. Agents receive an explicit combined snapshot of both repositories and must report the revisions and evidence used.

## Goals

- Make requirements, decisions, designs, implementation plans, tests, and delivery evidence available as one coherent context.
- Enable product and design users to work without direct code access while allowing agents to inspect the relevant codebase.
- Support code-only workspaces by making product and design capabilities optional per workspace.
- Provide self-hosted Forgejo and Penpot as the reference deployment.
- Let Pi Durable work on isolated branches/worktrees through the web UI.
- Expose workspace context, traceability, code indexes, design snapshots, and policy-checked draft/session actions through an authenticated Model Context Protocol (MCP) server so external coding agents can consume pinned context without bypassing Concord's permissions or review gates.
- Make AI findings and changes reviewable, reproducible, and evidence-backed.
- Keep canonical content portable, readable, and usable through Git or Obsidian.

## Non-Goals

- Replacing every Jira, Confluence, or Penpot feature.
- Real-time collaborative editing in v1.
- Multiple primary code repositories per workspace in v1.
- Autonomous pull-request merging or production deployment.
- A hosted SaaS offering in v1.
- A plugin ecosystem comparable to Obsidian.

## Product Model

### Workspace

A workspace contains:

- One context repository.
- One primary application repository.
- A Forgejo/Gitea connection.
- Core indexing, traceability, policy, audit, and agent execution.
- Optional product, design, and delivery capabilities.

The data model should allow additional repositories later, but v1 treats one repository as the primary implementation surface.

### Capabilities

Capabilities are enabled independently per workspace:

- **Core**: repositories, revisions, search, audit, policies, worktrees, Pi Durable, and the web UI.
- **Product**: initiatives, outcomes, features, requirements, personas, journeys, decisions, prioritization, and Jira/Confluence connectors.
- **Design**: Penpot connections, flows, screens, components, assets, and design review.
- **Delivery**: implementation plans, acceptance evidence, impact analysis, CI results, and pull-request workflows.

Agents declare required capabilities. Missing sources reduce the reported evidence coverage; they do not block code-only workflows or produce false claims of completeness.

## Canonical Context Repository

The context repository is a normal Git repository and an Obsidian-compatible vault. Canonical artifacts use structured Markdown with YAML front matter. Exploratory notes may be less structured and must be explicitly promoted before becoming authoritative.

Suggested layout:

```text
context/
  product/
    initiatives/
    features/
    requirements/
    decisions/
  design/
    flows/
    screens/
    components/
    research/
  delivery/
    plans/
    impact-reviews/
    acceptance-evidence/
  system/
    workspace.yaml
    capabilities.yaml
    links.yaml
```

Canonical artifacts have stable IDs, type, title, status, ownership, links, and applicable capability metadata. Relationships are typed, including `implements`, `verified-by`, `represented-by`, `depends-on`, and `supersedes`.

The platform supports standard Markdown links, Obsidian wikilinks, YAML properties, templates, backlinks, embeds, command-palette actions, graph views, filtered tables/boards/timelines, and optional canvas artifacts. These are constrained to formats agents can interpret consistently. Derived indexes power fast search and graph navigation but never replace Git as the source of truth.

The optional web UI edits artifacts through product-friendly drafts. Each draft is based on a revision and becomes a branch, commit, or Forgejo pull request after review. Obsidian users may edit normal Git branches. Stale bases require an explicit rebase or conflict resolution before publishing.

## External Systems

Forgejo and Penpot are first-class components of the reference self-hosted deployment. The platform communicates with them through APIs and webhooks, while allowing existing instances to be connected later.

- **Forgejo** provides repositories, branches, pull requests, webhooks, permissions, and review.
- **Penpot** provides design files, boards, flows, components, and collaboration.
- **Jira and Confluence** are optional later connectors. Imported content becomes revisioned context-repository material, and selected links or status updates may be published back.

The context repository remains authoritative. Connector imports preserve external IDs, source links, source revisions/snapshots, and import provenance. Conflicts are explicit and are never silently overwritten.

An optional generated or pinned context projection may be exposed as a Git submodule in the application repository. This is a consumption convenience, not the synchronization authority.

## Runtime Architecture

```text
                         Web browser
                              |
                       Web UI / API
                              |
       +----------------------+----------------------+
       |                      |                      |
 Workspace service      Revision/index service   Policy service
       |                      |                      |
       |                 Search + graph           Audit log
       +------------ Job and session broker
                              |
              +---------------+----------------+
              |                                |
      Connector workers                 Agent workers
      Penpot, Jira,                    Analysis, planning,
      Confluence                       review, impact
              |                                |
              +---------------+----------------+
                              |
                    Isolated workspace runner
                              |
       +----------------------+----------------------+
       |                                             |
 Context repository checkout                 Code repository checkout
       +----------------------+----------------------+
                              |
                    Pi Durable execution session
                              |
                 Forgejo branch / pull request
```

Services have distinct responsibilities:

- **Web/API service**: authentication, workspace settings, drafts, approvals, artifact views, controls, and event streaming.
- **Repository service**: fetches repositories, creates branches, records revisions, and communicates with Forgejo.
- **Workspace runner**: provisions disposable worktrees or containers and is the only service that launches Pi Durable or repository commands.
- **Job broker**: queues connector syncs, indexing, agent runs, and Pi Durable sessions. Jobs are resumable and idempotent.
- **Index service**: builds full-text, code/symbol, and typed traceability indexes from pinned revisions and connector snapshots.
- **Policy service**: enforces roles, capabilities, repository permissions, command approvals, network policy, resource limits, and secret access.
- **Event/audit service**: records connector activity, approvals, agent actions, command execution, outputs, commits, and pull requests.

Operational state belongs in a relational database. Logs and large artifacts belong in object storage. Authored product/design content belongs in Git.

### V1 Technology Stack

V1 is a pnpm TypeScript monorepo. It uses four deployable applications:

- `apps/web`: React, Vite, TanStack Router, and TanStack Query.
- `apps/api`: Fastify HTTP API for authentication, workspace operations, drafts, approvals, integrations, and server-sent events.
- `apps/worker`: durable repository, indexing, connector, agent, and cleanup jobs.
- `apps/runner`: the only process permitted to execute Git, Pi Durable, or repository commands. It provisions disposable rootless Docker containers.

Fastify is the only application server. The web application communicates with Fastify through typed JSON APIs and server-sent events. It does not communicate directly with PostgreSQL, Forgejo, Penpot, object storage, workers, or the runner.

PostgreSQL stores application state, audit and session events, provenance, and derived indexes. Drizzle owns application schemas, migrations, and queries. `pg-boss` owns its PostgreSQL job tables and provides durable queues, retries, schedules, priorities, and worker coordination. PostgreSQL `LISTEN/NOTIFY` may wake consumers, but persisted rows remain authoritative. V1 does not require Redis.

S3-compatible object storage holds large logs, connector snapshots, exports, and generated artifacts. The reference deployment uses MinIO. Git remains authoritative for published context artifacts.

The reference deployment uses Docker Compose to run the platform, PostgreSQL, MinIO, Forgejo, and Penpot. The application processes retain explicit interfaces so larger installations can deploy them separately without changing domain contracts.

V1 uses local accounts. Passwords are hashed with Argon2id, and rotating hashed session tokens are sent in `HttpOnly`, `Secure`, `SameSite=Lax` cookies. The authentication boundary permits a later OIDC provider without changing workspace authorization rules.

### Package Boundaries

Shared packages have narrow responsibilities:

- `contracts`: Zod request, response, event, and job schemas. It contains no business behavior.
- `database`: Drizzle schemas, migrations, and persistence repositories. It does not decide domain policy.
- `auth`: local accounts, sessions, roles, and authorization.
- `context`: Markdown parsing, front matter validation, artifact schemas, and relationship resolution.
- `git`: repository revisions, branches, commits, stale checks, and the Forgejo provider.
- `index`: full-text search, backlinks, typed graph traversal, and code-symbol indexing.
- `policy`: capability, command, network, secret, and resource decisions. Decisions are `allow`, `deny`, or `approval_required`.
- `agents`: prompt assembly, evidence records, and deterministic fake and Pi Durable adapters.
- `penpot`: Penpot API access, snapshots, mappings, and webhook processing.
- `audit`: append-only event contracts and recording.
- `testing`: fixtures, factories, fake providers, and test-container utilities.

The API coordinates synchronous user operations but never runs Git or long-running commands. Workers coordinate durable background work and delegate repository and command execution to the runner. The runner executes signed, policy-checked requests but cannot grant permissions. External integrations and agent backends are behind provider interfaces so tests can replace them with deterministic fakes.

### State And Job Flow

Every repository-dependent operation uses recorded revisions:

1. Fastify authenticates the session and requests a policy decision.
2. A PostgreSQL transaction records immediate domain changes and their audit event.
3. Asynchronous actions record domain state, provenance, audit data, and a transactional outbox row in the same PostgreSQL transaction. Workers dispatch outbox rows to `pg-boss` with stable singleton keys. Queue integration tests must prove rollback, commit, and duplicate-dispatch behavior before asynchronous endpoints ship.
4. Workers process jobs using stable idempotency keys and ask the runner to perform Git or command execution.
5. Runner requests include the workspace, pinned context and code revisions, recorded policy decision, limits, and expected output contract.
6. Workers persist results, evidence, tests, and ordered session events. Large outputs go to object storage with checksummed database references.
7. Fastify streams persisted events over server-sent events. Clients reconnect using the last event ID.

Jobs provide at-least-once delivery. Handlers must not create duplicate branches, commits, pull requests, connector imports, or audit records. Exhausted jobs retain their attempts and last error in a failed state.

Published Markdown follows a revision-aware draft flow. The database stores a draft and its base revision. Publication validates the artifact and relationships, checks policy and staleness, then creates a context-repository branch and commit. Workspace policy chooses a Forgejo pull request or direct commit. A stale draft cannot publish until the user rebases or resolves its conflicts.

Webhooks are authenticated, persisted before processing, and deduplicated by provider delivery ID. Repository or connector failures leave the last indexed snapshot available but mark it stale or unavailable. No operation silently combines revisions.

## Pi Durable Execution

Pi Durable is a first-class execution backend. A web action creates a durable session containing:

- User and originating product artifact or task.
- Context and code repository revisions.
- Dedicated branch and isolated worktree/container.
- Pi Durable configuration and model/provider policy.
- Event log, approvals, commits, test results, and diff.
- Lifecycle state: `queued`, `running`, `waiting_for_approval`, `failed`, `completed`, or `cancelled`.

The runner checks out both repositories at pinned revisions and starts Pi Durable inside the isolated workspace. The UI streams the conversation, changed files, command requests, test output, approvals, and findings. Pi Durable may edit, test, and commit its branch and may open a Forgejo pull request, but a human must approve the pull request before merge.

Human approval is required for elevated commands, network access outside an allowlist, and secret access. Network is disabled by default. Production credentials are never mounted into the workspace.

Each execution receives a disposable rootless Docker container, read-only base checkouts, writable isolated worktrees, and CPU, memory, process, disk, and time limits. Execution containers cannot access the host Docker socket. Scoped secrets are mounted only for the approved command and removed afterward.

The browser cannot submit executable runner parameters directly. The runner accepts authenticated internal requests that conform to shared contracts and refer to a recorded policy decision. The API checks workspace access when accepting a request, and the worker checks it again when the job starts.

If either repository changes while a session is active, the session becomes stale. The user must explicitly rebase or restart; revisions are never mixed silently.

Cancellation and failure preserve partial output. A session resumes only from its pinned inputs and last durable checkpoint. If safe continuation cannot be established, the platform creates a new session.

### Workspace Bot And User-Specific Agents

Each workspace supports two distinct classes of AI agent configuration so teams can combine shared automation with personal developer/product-owner setups:

- **Workspace bot agent**: Configured and owned at the workspace level by workspace owners. It stores a workspace-scoped provider, model, encrypted credential, allowed capabilities, and a bounded policy ceiling. It powers shared and automated workflows (such as story validation, change-impact review, or webhook-triggered analysis) and may be enabled as a workspace default for members without a personal provider configuration.
- **User-specific agent**: Configured by an individual workspace member and scoped strictly to `(user, workspace)`. It lets a member bring their own model provider, encrypted credential, and preferred agent profile for both in-app Pi Durable sessions and personal MCP access. Its effective authority is always bounded by the member's current workspace role and enabled capabilities; if the member loses access or leaves the workspace, the profile can no longer execute.
- **Credential & authority boundaries**: Bot and user credentials are encrypted at rest, never returned to browsers or logs, and never mounted into untrusted execution sandboxes (Pi Durable runs in `apps/worker` and routes file/command tools to offline `apps/runner` containers). Other workspace members—including workspace owners—cannot read or use another member's personal credentials. Neither a bot agent nor a user-specific agent can self-approve command requests, bypass Forgejo PR review, or make unreviewed drafts authoritative.
- **Provenance & audit**: Every session, finding, draft, and audit record identifies whether a `workspace_bot` or `user_agent` ran, along with its profile ID, initiating human or trigger, and resolved provider/model.

### Live Agent Workbench

The web UI provides a live, multi-session workbench for watching agents in flight across a workspace:

- **In-flight session list**: A persistent sidebar lists active and recent sessions with live status badges (`queued`, `running`, `waiting_for_approval`, `completed`, `failed`, `cancelled`), agent identity (`workspace_bot` vs. `user_agent`), provider/model, and originating story, feature, or task.
- **Live execution stream**: Selecting a session streams its persisted events over SSE (with `Last-Event-ID` replay on reload or reconnect), showing conversation turns, tool calls and outputs, command execution progress, and findings as they happen.
- **Inline review & inspection**: Waiting command requests surface inline approve/deny controls for authorized second-user reviewers (hidden or disabled for the requester and unauthorized roles), alongside a live changed-files/diff inspector (including inline RevEngine review comments and merge advice), pinned context/code revisions, and links to any resulting context drafts or Forgejo pull requests.
- **Control & responsiveness**: Authorized users can steer (where supported by Pi Durable), cancel, or retry sessions directly from the workbench. The layout works on both desktop (split session list, live stream, and diff/evidence inspector) and narrow/mobile screens.

### RevEngine Automated Code Review

The [decision to keep code review on Pi Durable](../../docs/adr/0002-keep-code-review-on-pi-durable.md) supersedes this RevEngine proposal.

Concord integrates **RevEngine** (`laude-institute/rev-engine`) as a read-only, multi-pass automated code review stage for both agent-authored worktrees/PRs and human pull requests:

- **Execution & safety**: RevEngine runs in read-only mode against the pinned base and head commits (never executing PR code), reading repository rules and Concord's authoritative base-branch context so a PR cannot rewrite the rules it is reviewed against. Both `human` mode (ranked high/medium inline findings + merge advice) and `agent` mode (dense verifier-confirmed findings for an agent fixing a PR) are supported.
- **Where comments are displayed**:
  - **Live Agent Workbench diff inspector**: Line-anchored RevEngine comments render inline on the changed-files diff alongside severity, verifier confidence, and the overall merge-advice summary banner. Authorized users can resolve/dismiss findings or send unresolved findings back to the Pi Durable agent as a follow-up turn.
  - **Pull request / delivery review view**: Displays the full RevEngine review summary, grouped inline comments, and per-finding decision state (`open`, `fixed`, `dismissed`), with optional mirroring to Forgejo PR review comments.
  - **Linked story / feature delivery evidence**: Surfaces the latest RevEngine merge advice and open finding count pinned to the reviewed head/base SHAs.
- **Decision memory & provenance**: Maintainer decisions on earlier findings are persisted in PostgreSQL and passed into subsequent RevEngine runs so decided findings are not repeated unless the code at HEAD still exhibits the issue. Every RevEngine review records its model/verifier configuration, base/head SHAs, and findings provenance.

### AgentsView Session Intelligence

Concord integrates **AgentsView** (`agentsview.io`) to give teams retrospective visibility into agent sessions so they can systematically improve prompts, workspace rules, canonical context, and tool configurations:

- **Session export & sync**: Completed and interrupted Pi Durable sessions (transcripts, tool calls and results, token/cost usage, command approvals/denials, RevEngine review outcomes, and Git/PR outcomes) are exported in a sanitized, workspace-scoped format consumable by AgentsView.
- **Search, analytics & tool-effectiveness review**: Teams can search historical transcripts, inspect cost/token and active-work analytics, compare outcomes across models and agent profiles (`workspace_bot` vs. `user_agent`), and run tool-effectiveness assessments with citations back to specific tool calls and Concord session receipts.
- **Feedback loop**: Insights from AgentsView (repeated tool failures, missing rules, high-retry areas, or recurring RevEngine findings) inform updates to canonical context artifacts and repository rules through normal draft/PR review—never mutating authoritative context automatically.
- **Privacy & isolation**: Exports are strictly workspace-scoped, obey RBAC, and redact credentials, private tokens, and unauthorized user secrets before indexing or display.

## MCP Server

Concord exposes an authenticated, workspace-scoped Model Context Protocol (MCP) server so external coding agents and AI tools can read revisioned product context and trigger policy-governed actions directly:

- **Authentication & authorization**: Every MCP connection authenticates with a workspace-scoped credential and passes through the same RBAC, capability, and audit-logging policy as the HTTP API. Cross-workspace reads and writes are refused.
- **Read tools & resources**: Search and read authoritative canonical context artifacts (features, stories, requirements, decisions), traverse typed relationship neighborhoods and backlinks, inspect pinned code-index files/symbols, and read Penpot design snapshot metadata and object references. Every read response reports its exact source revision or snapshot identity and marks stale or unavailable sources explicitly.
- **Write & workflow tools**: Create or update context drafts, check/preview draft diffs, and start or inspect analysis sessions. MCP tools never bypass draft validation, stale-base checks, Forgejo PR review policy, or second-user command approval; an external agent cannot make unreviewed changes authoritative.
- **Safety boundaries**: The MCP server never exposes encrypted repository/connector credentials, internal runner tokens, or direct shell/Git execution outside Concord's policy and runner boundary. All mutations record actor and client provenance in the workspace audit log.

## Product Workflows

V1 shares one traceability model across three workflows:

1. **Feature proposal validation**: a product user creates a feature, links design work, and receives a code-aware review of feasibility, affected areas, gaps, and risks.
2. **Implementation planning**: approved requirements and designs produce a plan with affected files, tests, dependencies, acceptance evidence, and an optional Forgejo pull request or issue.
3. **Change-impact review**: a changed requirement or design revision produces an evidence-backed impact report across available product, design, code, and tests.

Product users work through forms, rich editing, relationship navigation, review queues, and summaries. Engineers can inspect the underlying files, diffs, revisions, and evidence.

## Collaboration And Provenance

Exploratory notes, meetings, research, ideas, and agent conversations do not automatically become requirements. Promotion into canonical artifacts requires validation and review.

AI changes follow the same branch and review path as human changes. Every generated finding or artifact records:

- Agent and model/provider.
- Input context revision and code revision.
- Penpot or connector snapshot revision where applicable.
- Timestamp and workspace.
- Evidence references and uncertainty.

Generated claims distinguish human-confirmed relationships from agent-discovered relationships. Unsupported or unavailable context is visible to the user.

## Security And Operations

- Self-hosted installation keeps repositories, indexes, credentials, and agent execution under customer control.
- Forgejo, Penpot, and AI provider credentials (both workspace bot and user-specific) are encrypted and scoped per workspace (and per user for personal agents).
- Roles include administrator, owner, product contributor, designer, engineer, reviewer, and viewer.
- Agents receive only explicitly permitted repositories, revisions, files, and secrets.
- Workspaces have resource, retention, cleanup, network, and command policies.
- Every sensitive operation is audited.
- V1 starts with local accounts. OIDC is the first deferred identity provider; LDAP may follow it.
- Reference deployment documentation covers HTTPS, health checks, upgrades, and backups.
- Backups include Forgejo repositories, Penpot data, context repositories, database state, object storage, and connector secrets.

If a source is unavailable, the UI marks it unavailable rather than presenting old data as current. Connector imports are revisioned and retryable. Interrupted sessions retain partial output and can resume when state is recoverable; otherwise they restart from recorded inputs. Failed commands and tests remain visible.

## Verification

- Schema tests cover artifact types and capability combinations.
- Forgejo integration tests use a disposable instance for branches, commits, webhooks, pull requests, and stale revisions.
- Penpot connector tests use fixtures and a disposable deployment where practical.
- Workspace-runner tests verify isolation, limits, cleanup, command approval, and secret exclusion.
- Pi Durable tests first use a deterministic fake runner, then the real executable.
- End-to-end tests cover code-only, product-enabled, and design-enabled workspaces; all three product workflows; concurrent edits; conflicts; and human-approved Pi Durable pull requests.
- Security tests cover cross-workspace isolation, capability enforcement, unauthorized repository access, and audit completeness.
- Agent evaluation measures evidence coverage, revision correctness, explicit uncertainty, and useful findings, not only prose quality.

Unit tests use Vitest for schemas, domain rules, policies, Markdown parsing, and job idempotency. PostgreSQL integration tests run against disposable databases with real migrations. Forgejo tests use a disposable Forgejo instance. Penpot tests use fixtures first and a disposable deployment for supported API paths. Runner tests verify filesystem, process, resource, network, and secret isolation. Pi Durable tests use a deterministic fake before the installed executable. Playwright covers desktop and mobile browser workflows. Contract tests verify that the web application, API, workers, and runner interpret shared messages identically.

## Delivery Milestones

V1 uses a walking-skeleton sequence. Every milestone extends the same API, job, audit, policy, revision, and evidence contracts.

1. **Walking skeleton**: monorepo, local authentication, workspace creation, Drizzle migrations, `pg-boss`, audit events, server-sent events, object storage, health checks, and Docker Compose.
2. **Canonical context**: Markdown schemas, YAML front matter, stable IDs, wikilinks, typed relationships, capability validation, drafts, revision checks, and Git publication.
3. **Forgejo and indexing**: repository connections, authenticated webhooks, branches, commits, pull requests, full-text search, backlinks, typed graph queries, and stale-source status.
4. **Isolated agent sessions**: rootless Docker runner, limits, approvals, resumable events, pinned revisions, deterministic fake agent, and real Pi Durable integration.
5. **Product workflows**: feature proposal validation, implementation planning, and change-impact review using the shared artifact and evidence models.
6. **Penpot integration**: connections, authenticated webhooks, revisioned snapshots, file and board mappings, design links, unavailable-source reporting, and retryable imports.
7. **Operational release**: backup and restore, retention and cleanup, secret handling, HTTPS documentation, upgrade procedures, security tests, and full end-to-end verification.

A milestone is complete only when the Docker Compose deployment starts from empty volumes, migrations succeed, its end-to-end acceptance path passes, and every persisted state category has a documented backup owner.

## V1 Boundaries

Included:

- Self-hosted reference deployment with Forgejo and Penpot.
- One context repository and one primary application repository per workspace.
- Product-friendly Markdown editing and Obsidian-compatible layout.
- Independently enabled product, design, and delivery capabilities.
- Penpot and Forgejo integrations.
- Search, backlinks, typed graph relationships, provenance, and audit.
- Code-aware analysis, planning, impact review, and Pi Durable execution.
- Isolated branches/worktrees, policies, human-approved pull requests, backups, and stale-state handling.

Deferred:

- Multiple primary code repositories.
- Full Jira/Confluence replacement experiences.
- Real-time collaborative editing.
- Deep Figma integration.
- Autonomous merging and production deployment.
- Artifact-level permissions.
- Automatic semantic conflict resolution.
- Hosted SaaS and multi-tenant operation.
- Full sprint management and general-purpose issue tracking.

## Guiding Principle

Every meaningful product or engineering decision should be readable, reviewable, revisioned, and available to agents in one combined workspace. No AI-generated change becomes authoritative without human review.
