# 02: Run a Schedule on demand in a Workbench thread with Run history and no-op cleanup

**What to build:** Enable non-viewers to trigger **Run now** on any active or paused **Schedule**, launching a fresh **Workbench thread** on a dedicated scheduled branch, tracking its lifecycle in the **Schedule** detail panel's chronological **Run** timeline, supporting cancellation and thread-preserving deletion, and automatically cleaning up empty no-op worktrees when a **Run** finishes without changes.

**Blocked by:** `01: Create, view, and manage workspace Schedules`

**Status:** ready-for-agent

- [ ] Clicking **Run now** (or calling the manual run endpoint) creates a **Run** (`triggerSource: "manual"`, audited with `triggeredByUserId`) and starts a fresh **Workbench thread** branched from the Schedule's configured base branch (defaulting to the primary repo's default branch) onto `concord/schedule-<slug>-<shortId>` using the Schedule's `workspace_bot` profile and optional model override.
- [ ] Firing fails closed (does not start a thread and surfaces a clear reason) if the workspace is archived or the Schedule's `workspace_bot` profile is disabled or missing.
- [ ] Any non-viewer can cancel an in-progress **Run** from the **Schedule** detail panel, transitioning the **Run** to `cancelled` and aborting the underlying **Workbench thread** turn.
- [ ] Deleting a **Schedule** preserves all historical **Workbench threads** created by its past **Runs** (clearing the schedule foreign key cleanly rather than deleting threads).
- [ ] The **Schedule** detail panel renders a chronological **Run** timeline showing each **Run**'s status, relative timestamp, duration, diff/PR badge or "No changes (cleaned)" indicator, and a direct **Open in Workbench** link to its **Workbench thread**.
- [ ] When a scheduled **Run** completes with no git diff relative to its base revision and no open PR, Concord automatically removes its git worktree and local branch, marks the **Run** as worktree-cleaned, and preserves both the **Run** record and the **Workbench thread** transcript.
- [ ] DB-backed HTTP integration tests verify manual **Run now** end-to-end (including branch naming, audit attribution, fail-closed checks, cancellation, no-op worktree cleanup, and thread preservation on Schedule deletion).
