# Scheduled AI tasks (Schedules) in Concord

Date: 2026-12-04

Status: `ready-for-agent`

Glossary: [packages/agents/GLOSSARY.md](../../packages/agents/GLOSSARY.md), [GLOSSARY-MAP.md](../../GLOSSARY-MAP.md)

## Goal and agreed scope

Teams need unattended, recurring or one-off AI tasks in Concord — such as nightly test/codebase cleanup, canonical context hygiene/drift checks, and periodic repository summaries — that run on a defined cadence and produce reviewable outputs without silently mutating authoritative product context or pushing directly to `main`.

A **Schedule** is a workspace-scoped recurring or one-off timing definition that triggers AI work in a **Workbench thread**. Each triggered execution is a **Run** linked to the **Workbench thread** it creates.

### In scope (V1)

- Workspace-scoped **Schedules** and **Run** history, multiplayer by default, with full audit attribution (`createdByUserId`, `updatedByUserId`, `triggeredByUserId`).
- Recurring triggers (presets: Hourly, Daily, Weekly + custom cron) and one-off triggers (`at` date/time), each storing an explicit IANA timezone (defaulting to the creator's browser timezone).
- Each **Run** launches a fresh **Workbench thread** against the workspace's connected `primary_application` Forgejo repository.
- Unattended human-in-the-loop boundaries: parked `question` tool calls and pending `request_command` approvals surface as **Needs attention** so workspace members can step in and resume.
- Reverse states and controls: Active ↔ Paused ↔ Completed (one-off), Edit, manual **Run now**, **Cancel** active Run, **Delete** (preserving historical Workbench threads), and auto-pause after 3 consecutive failed Runs with one-click **Resume**.
- In-app surfacing: **Build → Schedules** sidebar destination with attention badge, `⌘K` command palette entries, **Scheduled** filter/pill in **Workbench**, and a compact summary on Workspace **Overview**.

### Out of scope (V1)

- External notifications (email, Slack, webhooks).
- Variable templating, multi-step pipelines, or story linking on Schedules.
- Repo-less Workbench execution (V1 inherits Workbench's `primary_application` Forgejo repository prerequisite).
- Configurable per-schedule overlap/concurrency policies (V1 uses the fixed skip-if-active rule).

## Domain rules & edge cases

### Execution identity & fail-closed boundaries

- Schedules bind exclusively to an enabled **`workspace_bot`** agent profile in `workspace_agent_profiles` (never a personal `user_agent` profile), so Schedules continue working if the creator leaves the workspace.
- Firing fails closed (does not start a Run and surfaces a visible reason) if the workspace is archived or the selected `workspace_bot` profile is disabled or missing.
- Outputs are reviewable artifacts (Workbench thread summaries, context drafts, or git branches/PRs). Scheduled Runs never auto-publish canonical context or force-push `main`.

### Authorization (RBAC)

- Add a workspace action `schedules.manage` under the `core` capability, granted to every non-viewer role (`admin`, `product_owner`, `designer`, `engineer`).
- `viewer` has read-only visibility into Schedules and Run history via `workspace.view`.
- Any role with `schedules.manage` can create, edit, pause/resume, delete, trigger **Run now**, cancel an active Run, and answer parked **questions** on scheduled Workbench threads.
- **Command execution approvals** (`reviews.manage`) and **push/PR** remain restricted to `admin` and `engineer` (fail-closed).

### Overlap & missed-run behavior

- **Overlap policy (fixed in V1)**: When a Schedule's next tick arrives while a prior Run for the same Schedule is still `running` or `waiting` ("Needs attention"), skip the new tick and record a `skipped` Run with the reason rather than stacking duplicate Runs or branches.
- **Downtime / missed ticks**:
  - **Recurring** Schedules never burst-catch-up after worker/host downtime; they skip past missed ticks and schedule the next future tick.
  - **One-off** Schedules fire if recovered within a **15-minute grace window**; otherwise they record a `missed` Run with a one-click **"Run now"** recovery action.

### Failure handling

- Track consecutive failed Runs per Schedule.
- After **3 consecutive failed Runs**, automatically transition the Schedule to `paused` (with a clear auto-pause reason) and offer a one-click **Resume** action. A successful Run or manual Resume resets the consecutive failure counter.

### Git worktree & branch hygiene

- Scheduled Workbench threads use the branch prefix `concord/schedule-<slug>-<shortId>` branched from the Schedule's configured `baseBranch` (defaulting to the primary repository's default branch).
- When a scheduled Run completes with **no git diff** and **no open PR**, automatically clean up its git worktree and branch while preserving the Run record and Workbench thread transcript.
- Deleting a Schedule preserves all historical Workbench threads created by its Runs.

### Repository prerequisite

- Schedules require a connected `primary_application` Forgejo repository (matching Workbench's current requirement). If none is connected, the **Schedules** page renders an actionable empty state linking directly to **Sources**.

## Authoring fields (V1)

- **Name**: Short label (e.g., `Nightly test cleanup`).
- **Prompt**: Instructions for the agent, reusing Workbench's skill-aware composer (`/` skill autocomplete).
- **Timing**:
  - Recurring preset (`Hourly`, `Daily`, `Weekly`, or `Custom cron`) OR One-off (`date` + `time`).
  - Explicit **IANA timezone** (defaults to creator's browser timezone).
  - Live plain-English cadence translation and preview of the **next 3 upcoming run times**.
- **Agent profile**: Enabled `workspace_bot` selector (defaults to the workspace's default bot) + optional **Model override**.
- **Base branch**: Optional override (defaults to the repository's default branch).

## Frontend design plan

### Visual system (native to Concord)

Uses Concord's existing tokens in `apps/web/src/styles.css` and shadcn `base-nova` primitives in `apps/web/src/components/ui/`:

- **Palette**:
  - Light: `#f8f9fb` canvas (`--background`), `#ffffff` ledger surface (`--card`), `#0f172a` ink (`--foreground`), `#526075` secondary ink (`--muted-foreground`), `#dde3ee` hairlines (`--border`).
  - Dark: `#0e1116` canvas, `#151a22` ledger surface, `#eef2f7` ink, `#94a3b8` secondary ink, `#252e3d` hairlines.
  - Semantic accents: `#1d4ed8` / `#60a5fa` primary action, `#b45309` / `#fef3c7` (`#fbbf24` / `#2e2412` dark) Needs attention / parked, `#15803d` / `#4ade80` completed, `#c81e1e` / `#f87171` failed / auto-paused.
- **Typography**:
  - `Schibsted Grotesk` for page headings, schedule names, and plain-English cadences (sentence case, no all-caps eyebrows).
  - `IBM Plex Mono` strictly for machine-scannable timing and git metadata (next-run timestamps/countdowns, durations, cron expressions, branch slugs).

### Layout & navigation

- **Entry points**:
  - Dedicated **Schedules** item under **Build** in the workspace sidebar (next to **Workbench**), showing a quiet attention count when any Run is parked or failed.
  - `⌘K` command palette entries for Schedules and creating a new Schedule.
  - **Scheduled** filter/pill in **Workbench** for threads originated by a Schedule.
  - Compact attention/upcoming summary on Workspace **Overview**.
- **Operational ledger + detail layout** (left-aligned, no generic card grid, no decorative KPI tiles, no idle pulsing animations):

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

- **Responsive behavior**: On narrow viewports, selecting a row opens the full-width detail view with a back control. Create/Edit uses a focused sheet/drawer with live plain-English cadence translation and next-3-runs preview.

## Architectural notes for implementation

- **Contracts & API**: Add shared Zod schemas in `packages/contracts`, Fastify endpoints in `apps/api`, and regenerate OpenAPI + Orval hooks via `pnpm api:generate`.
- **Database**: Add `workspace_schedules` and `workspace_schedule_runs` tables in `packages/database` (with `interactive_threads` referencing or linked from `workspace_schedule_runs`) and Drizzle migrations.
- **Worker / runtime seam**: `pg-boss` runs in `apps/worker`, while live interactive Pi Durable journals and `CONCORD_WORKTREE_ROOT` are currently owned by `apps/api` (`compose.yaml` mounts `worktree-data` on `api`, not `worker`). During implementation, ensure only one process owns live Pi Durable journal handles for a thread (e.g., `apps/worker` drives due-schedule ticks and dispatches Run creation/start through `apps/api` or a dedicated single-owner execution boundary).
- **Policy**: Add `schedules.manage` in `packages/auth/src/workspace-roles.ts` and `packages/policy/src/index.ts`, and update Workbench question-response authorization for scheduled threads.
