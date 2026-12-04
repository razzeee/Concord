# Scheduled AI Tasks (Schedules)

Status: ready-for-agent

## Problem Statement

Teams using Concord have recurring and timed maintenance work — nightly test and codebase cleanup, canonical context drift checks, dependency audits, and periodic repository summaries — that currently requires someone to manually open a **Workbench thread** and paste a prompt each time. Because this work is manual, hygiene tasks get forgotten, run inconsistently, or rely on an individual's personal setup rather than being shared, visible, and auditable across the workspace.

## Solution

Add workspace-scoped **Schedules** to Concord. Any non-viewer workspace member can define a recurring (Hourly, Daily, Weekly, or custom cron) or one-off **Schedule** with an explicit IANA timezone, a skill-aware prompt, a shared workspace bot agent profile, and an optional base branch. When a **Schedule** comes due (or is triggered manually with **Run now**), Concord creates a **Run** linked to a fresh **Workbench thread** against the workspace's primary application repository.

Scheduled **Runs** stay fail-closed and multiplayer by default: outputs are always reviewable artifacts (thread summaries, **Context drafts**, or git branches/PRs) rather than silent authoritative mutations. When an unattended **Run** pauses on an agent question or a command approval, it surfaces as **Needs attention** in the **Schedules** operational ledger, the workspace sidebar, and Workspace Overview so a workspace member can step in and resume it.

## User Stories

1. As a workspace admin, engineer, product owner, or designer, I want to create a recurring **Schedule** using a preset (Hourly, Daily, Weekly) or a custom cron expression, so that routine AI maintenance runs automatically on a predictable cadence.
2. As a workspace admin, engineer, product owner, or designer, I want to create a one-off **Schedule** for a specific future date and time, so that I can defer a cleanup or audit task to run off-hours without setting up a recurring cadence.
3. As a schedule author, I want the **Schedule** form to default to my browser's IANA timezone while letting me pick any IANA timezone explicitly, so that schedules run at the intended local wall-clock time across DST changes.
4. As a schedule author, I want to see a plain-English translation of my cadence and a live preview of the next 3 upcoming run times while editing a **Schedule**, so that I never have to guess whether my cron expression or timezone is right.
5. As a schedule author, I want to write the **Schedule** prompt using Workbench's skill-aware composer with `/skill` autocomplete, so that scheduled tasks can reuse the workspace's existing skills cleanly.
6. As a schedule author, I want to select an enabled workspace bot agent profile (and optionally override its model) for a **Schedule**, so that the schedule uses shared workspace credentials and keeps running even if I later leave the workspace.
7. As a schedule author, I want personal user agent profiles to be excluded from **Schedule** configuration, so that shared workspace schedules never depend on a single person's private API key.
8. As a schedule author, I want to optionally specify a base branch (defaulting to the primary repository's default branch), so that scheduled tasks branch from the right integration line.
9. As a workspace member without a connected primary application repository, I want the **Schedules** view to show a clear empty state linking to **Sources**, so that I understand what to configure before creating a **Schedule**.
10. As a workspace viewer, I want to view all workspace **Schedules**, their configurations, and their **Run** histories in read-only mode without seeing mutating actions, so that I have full visibility into scheduled work without accidentally altering it.
11. As a workspace admin, engineer, product owner, or designer, I want to trigger **Run now** on any active or paused **Schedule**, so that I can test a prompt or run a maintenance task on demand while recording myself as the triggering user.
12. As a workspace admin, engineer, product owner, or designer, I want to pause and resume a **Schedule**, so that I can temporarily halt recurring runs during a release freeze and re-enable them later without losing configuration.
13. As a workspace admin, engineer, product owner, or designer, I want to edit an existing **Schedule** (name, prompt, timing, timezone, bot profile, model override, base branch) and see the recalculated next run time immediately, so that I can refine scheduled tasks as the repository evolves.
14. As a workspace admin, engineer, product owner, or designer, I want to cancel an in-progress **Run**, so that I can stop a runaway or no-longer-needed execution immediately.
15. As a workspace admin, engineer, product owner, or designer, I want to delete a **Schedule** while preserving all historical **Workbench threads** created by its past **Runs**, so that cleaning up obsolete schedules never destroys past audit trails or work.
16. As a workspace member, I want every **Schedule** creation, edit, pause/resume, deletion, and manual **Run now** to record the acting user in the workspace audit trail, so that shared schedules remain accountable in a multiplayer workspace.
17. As a workspace member, I want each **Run** to create a fresh **Workbench thread** on a clearly named branch (`concord/schedule-<slug>-<shortId>`), so that I can inspect the full transcript, diff, and continue the conversation interactively if needed.
18. As a workspace member, I want a completed **Run** that produced no git changes and no open PR to automatically clean up its worktree and branch while keeping its **Run** record and **Workbench thread** transcript, so that nightly no-op checks do not accumulate idle branches and disk clutter.
19. As a workspace member, I want overlapping ticks for a **Schedule** to be skipped whenever a prior **Run** of that same **Schedule** is still running or waiting for attention, recording a `skipped` **Run** with the reason, so that stalled tasks do not pile up duplicate branches while the team is away.
20. As a workspace member, I want recurring **Schedules** to skip missed past ticks after worker or host downtime and simply wait for the next future tick, so that recovering from an outage never triggers a burst of catch-up AI runs.
21. As a workspace member, I want a one-off **Schedule** whose fire time passed during brief downtime to still fire if recovered within a 15-minute grace window, and otherwise record a `missed` **Run** with a one-click **Run now** recovery button, so that missed one-off tasks fail visibly and recover cleanly.
22. As a workspace member, I want a **Schedule** to fail closed and refuse to fire (recording a clear reason) if the workspace is archived or the configured workspace bot profile is disabled or deleted, so that disabled workspaces and revoked bot credentials never execute unattended runs.
23. As a workspace member, I want a **Schedule** to automatically pause after 3 consecutive failed **Runs** with a visible failure reason and a one-click **Resume** action, so that broken prompts or provider outages do not fail silently forever.
24. As a product owner or designer, I want to answer a parked agent **question** on a scheduled **Workbench thread** directly from the **Needs attention** action, so that I can unblock a **Schedule** I manage without needing engineering permissions.
25. As a workspace admin or engineer, I want command execution approvals and push/PR actions on scheduled **Workbench threads** to remain restricted to `admin` and `engineer`, so that unattended schedules preserve Concord's fail-closed security boundary.
26. As a workspace member, I want to open **Schedules** from **Build → Schedules** in the sidebar (right next to **Workbench**) and via the `⌘K` command palette, so that schedules are a first-class destination alongside interactive agent work.
27. As a workspace member, I want a quiet count indicator on **Schedules** in the sidebar and a pinned **Needs attention** group at the top of the **Schedules** ledger whenever any **Run** is parked on a question/approval, failed, missed, or auto-paused, so that unattended issues surface immediately without noisy external alerts.
28. As a workspace member, I want to see a compact **Schedules** summary on Workspace **Overview** showing anything needing attention and upcoming runs, so that scheduled work fits naturally into my daily workspace check-in.
29. As a workspace member browsing **Workbench**, I want a **Scheduled** filter and pill on threads originated by a **Schedule**, so that I can distinguish scheduled **Runs** from manual threads and jump between a thread and its parent **Schedule**.
30. As a workspace member on a narrow screen, I want selecting a **Schedule** from the ledger to open a full-width detail and **Run** timeline view with a clear back control, so that I can triage and trigger schedules comfortably on mobile or split-pane viewports.

## Implementation Decisions

### Domain & Policy

- **Workspace action (`schedules.manage`)**: Add a `schedules.manage` action under the `core` capability in the auth role map and policy package, granted to `admin`, `product_owner`, `designer`, and `engineer`. `viewer` receives read-only visibility via `workspace.view`. Archived workspaces deny `schedules.manage` fail-closed.
- **Scheduled thread interaction policy**: Keep existing `engineering.use` gating for general Workbench thread creation and `reviews.manage` (`admin` + `engineer`) gating for command execution approvals and push/PR. Extend Workbench parked-question response authorization so any member with `schedules.manage` can answer parked `question` tool calls on a **Workbench thread** linked to a **Schedule** **Run**.

### Data Model & Contracts

- **Database schema**: Add two workspace-scoped tables in the database package with Drizzle migrations:
  - **Workspace schedules**: Stores `id`, `workspaceId`, `name`, `prompt`, `triggerKind` (`"recurring" | "once"`), `cronExpression` (for recurring), `runAt` (for one-off), `timezone` (IANA string), `agentProfileId` (FK to `workspace_agent_profiles`), `modelOverride`, `baseBranch`, `status` (`"active" | "paused" | "completed"`), `pauseReason` (nullable text, e.g. manual vs auto-paused after 3 consecutive failures), `consecutiveFailures` (integer, default 0), `nextRunAt` (nullable timestamptz), `lastRunAt` (nullable timestamptz), `createdByUserId`, `updatedByUserId`, timestamps.
  - **Workspace schedule runs**: Stores `id`, `workspaceId`, `scheduleId` (FK to workspace schedules, nullable or set-null on delete so history/threads survive if needed, or cascade-safe link from `interactive_threads`), `threadId` (nullable FK to `interactive_threads`, set when a thread is created), `triggerSource` (`"scheduled" | "manual"`), `triggeredByUserId` (nullable, set on manual **Run now**), `scheduledFor` (timestamptz), `status` (`"queued" | "running" | "waiting_for_attention" | "completed" | "failed" | "cancelled" | "skipped" | "missed"`), `statusReason` (nullable text for skip/miss/fail/waiting detail), `worktreeCleaned` (boolean, default false), `startedAt`, `finishedAt`, timestamps.
  - Link `interactive_threads` to its originating schedule/run metadata (e.g. nullable `scheduleId` and `scheduleRunId` on `interactive_threads` with `onDelete: "set null"`) so deleting a **Schedule** preserves historical **Workbench threads** and Workbench can filter/badge scheduled threads directly.
- **Shared wire contracts**: Define Zod schemas for **Schedule** creation/update, **Schedule** detail/list responses, **Run** records, preview-next-runs request/response, and attention counts in the contracts package. Regenerate OpenAPI and Orval web hooks via `pnpm api:generate`.

### Timing, Scheduling & Execution Seam

- **Pure timing module**: Implement a pure, dependency-light schedule-timing module (shared by API and worker, or exported from contracts/agents) responsible for validating presets and cron expressions, validating IANA timezones, computing the next N fire timestamps from a given instant (respecting DST transitions), formatting plain-English cadence descriptions, and evaluating downtime recovery (skipping missed recurring ticks; applying the 15-minute grace window for one-off schedules).
- **Single-owner runtime seam (`worker` ticks, `api` owns live Workbench journals)**:
  - `pg-boss` in the worker runs a periodic due-schedule sweep (e.g. every minute) that queries active **Schedules** with `nextRunAt <= now`, evaluates overlap/fail-closed/downtime rules transactionally (using row-level locking so concurrent worker instances never double-fire a tick), and advances `nextRunAt`.
  - Because live Pi Durable JSONL journals and `CONCORD_WORKTREE_ROOT` are owned in-process by the API server (and `worktree-data` is mounted on the API service), actual **Workbench thread** creation, execution, parked-call detection, cancellation, and no-op worktree cleanup are driven through a single-owner internal dispatch boundary on the API (avoiding two OS processes opening the same Pi Durable journal concurrently).
  - For deterministic testing, the due-schedule sweep accepts an injectable clock (`now`) and can be invoked directly without waiting on wall-clock timers.
- **Run lifecycle synchronization**:
  - When a scheduled **Workbench thread** parks on a `question` tool call or creates a `waiting_for_approval` command request, the linked **Run** reflects `waiting_for_attention` (with reason indicating question vs command approval). When answered/approved and resumed, it returns to `running`.
  - On completion, inspect the worktree diff and PR state: if there are no uncommitted/committed changes relative to `baseRevision` and no open PR, remove the worktree and local branch and mark `worktreeCleaned = true`, keeping the **Workbench thread** journal and **Run** record intact.
  - On failure, increment `consecutiveFailures`; at 3 consecutive failures, transition the **Schedule** to `paused` with an auto-pause reason. On success or manual **Resume**, reset `consecutiveFailures` to 0.
  - On one-off completion (or miss), transition the **Schedule** to `completed` (manual **Run now** remains available to re-run or recover a missed one-off).

### HTTP API Surface

- Workspace-scoped endpoints under the API server:
  - List **Schedules** (grouped/sortable with latest **Run** summary and workspace attention count)
  - Preview next 3 run times and plain-English cadence for a draft timing configuration
  - Create **Schedule** (`schedules.manage`)
  - Get **Schedule** detail + paginated **Run** history (`workspace.view`)
  - Update **Schedule** (`schedules.manage`)
  - Pause / Resume **Schedule** (`schedules.manage`)
  - Delete **Schedule** (`schedules.manage`, preserves historical **Workbench threads**)
  - Manual **Run now** (`schedules.manage`, records `triggeredByUserId`)
  - Cancel active **Run** (`schedules.manage`)
- Extend the Workspace Overview payload and Workbench thread list endpoint with lightweight schedule attention counts and scheduled-thread filter/badge metadata.

### Frontend Architecture & Visual Design

- **Navigation & entry points**: Add **Schedules** under **Build** in the workspace sidebar (right next to **Workbench**) with a quiet attention badge count, wire **Schedules** and **New schedule** into the `⌘K` command palette, add a **Scheduled** filter/pill in **Workbench**, and add a compact **Schedules** summary block to Workspace **Overview**.
- **Operational ledger layout**: Build a left-aligned split operational ledger (not a generic card grid, no decorative KPI tiles, no idle pulsing animations):
  - **Ledger column**: Rows grouped by urgency (**Needs attention** pinned at top → **Active** → **Paused / Completed**). Each row shows Schedule name, plain-English cadence + monospace next-run countdown, last Run status + relative timestamp, and inline **Run now** / **Pause** controls (hidden for `viewer`).
  - **Detail panel / narrow-screen full view**: Shows prompt summary, bot/model/branch metadata, next 3 upcoming fire times in `IBM Plex Mono`, action bar (**Run now**, **Pause/Resume**, **Edit**, **Delete**), and chronological **Run** timeline with status, duration, diff/PR or "No changes (cleaned)" badge, and direct action buttons (**Open in Workbench**, **Answer question**, **Review command**, **Cancel**).
  - **Create / Edit drawer**: Focused sheet reusing Workbench's skill-aware prompt composer, preset/cron/one-off timing controls, IANA timezone picker (defaulting to browser timezone), live plain-English cadence + next-3-runs preview, `workspace_bot` selector + model override, and optional base branch.
- **Visual tokens**: Strictly reuse Concord's existing light/dark CSS tokens (`Schibsted Grotesk` for headings/prose in sentence case, `IBM Plex Mono` for timing/cron/branch/duration metadata, semantic warning/success/destructive tokens, and shadcn `base-nova` primitives).

## Testing Decisions

### What makes a good test

Tests must verify **external behavior through public seams**, never internal helper calls, private state, or SQL query structure. A test should survive refactoring the internal implementation as long as the user-visible HTTP, policy, timing, and UI contracts hold.

### Modules & seams tested

1. **Primary backend integration seam (Fastify HTTP + PostgreSQL + injectable clock/tick trigger)**:
   - Covers end-to-end Schedule CRUD, RBAC across all 5 roles (`admin`, `product_owner`, `designer`, `engineer`, `viewer`), fail-closed guards (archived workspace, disabled/missing `workspace_bot`, missing `primary_application` repo), manual **Run now** audit attribution, due-tick firing, overlap skipping (`skipped` Run), downtime recovery (no recurring catch-up burst; 15-minute grace window + `missed` state for one-offs), 3-consecutive-failure auto-pause + resume reset, parked question answering by non-viewers vs `reviews.manage` command approval restriction, no-op worktree cleanup, and thread preservation on Schedule deletion.
   - **Prior art**: Existing DB-backed Fastify HTTP integration tests in the API package (the `createApp` + `TEST_DATABASE_URL` test suites for platform extensions and interactive worktrees).
2. **Pure unit seam (Timing & Policy)**:
   - Covers cron/preset parsing, invalid expression rejection, IANA timezone + DST boundary next-N-runs calculations, plain-English cadence formatting, grace-window evaluation, and the `schedules.manage` RBAC matrix.
   - **Prior art**: Existing unit test suites in the policy package and pure utility tests in the web/agents packages.
3. **Browser E2E seam (Playwright)**:
   - Covers desktop and narrow-screen viewports: empty state when no primary repo is connected, creating/editing a Schedule with live next-3-runs preview, triggering **Run now**, inspecting the **Run** timeline, resolving a **Needs attention** parked question in **Workbench**, verifying sidebar badge / Workspace Overview summary / Workbench **Scheduled** filter / `⌘K` entries, and confirming `viewer` read-only mode.
   - **Prior art**: Existing Playwright suites for Workbench questions, Workbench navigation, and Workspace Overview.

## Out of Scope

- External notification channels (email, Slack, Discord, outbound webhooks).
- Prompt variable templating, matrix parameters, or chained multi-step workflows.
- Story-linked or Penpot-linked Schedule authoring fields.
- Repo-less Workbench execution for workspaces without a connected `primary_application` Forgejo repository.
- Per-schedule configurable concurrency/overlap modes (V1 uses the fixed skip-if-active/waiting policy).
- Non-AI or event-driven automation triggers (e.g. webhook-triggered Schedules).

## Further Notes

### Visual wireframe (desktop split ledger)

```
┌─────────────────────────────────────────────────────────────────────────┐
│ Schedules                                            [ New schedule ]   │
├───────────────────────────────────────────────┬─────────────────────────┤
│ Needs attention (1)                           │ Nightly test cleanup    │
│ ● Nightly test cleanup   Waiting · 2h ago  ▸  │ Every day at 02:00 UTC  │
│   Daily 02:00 UTC · next skipped              │ [Run now] [Pause] [Edit]│
│                                               ├─────────────────────────┤
│ Active (2)                                    │ Prompt & bot summary    │
│ ● Dependency audit       OK · 14h ago      ▸  │ Next 3 runs (mono)      │
│   Mondays 07:00 UTC · in 4d 11h               ├─────────────────────────┤
│ ● Context drift check    OK · 6h ago       ▸  │ Run history             │
│   Every day 06:00 UTC · in 17h                │ ▸ Waiting · 2h ago      │
│                                               │   Parked on question    │
│ Paused (1)                                    │   [Answer in Workbench] │
│ ○ Release notes draft    Paused (3 fails)  ▸  │ ▸ Completed · 1d ago    │
│   Fridays 16:00 UTC                           │   +2 files · PR #48     │
│                                               │ ▸ Completed · 2d ago    │
│                                               │   No changes (cleaned)  │
└───────────────────────────────────────────────┴─────────────────────────┘
```

### Domain glossary

Canonical terms (**Schedule**, **Run**, **Workbench thread**) are defined in the Agents and Workbench glossary and linked from the repository Glossary Map. Use these terms verbatim across schemas, APIs, UI copy, and tests.
