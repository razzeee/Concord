# 03: Run due Schedules automatically with overlap skipping, downtime recovery, and 3-failure auto-pause

**What to build:** Make active **Schedules** fire automatically on time via the worker's periodic `pg-boss` sweep dispatching through the single-owner API Workbench execution boundary, with safe overlap skipping, clean downtime recovery, and automatic pausing after repeated consecutive failures.

**Blocked by:** `02: Run a Schedule on demand in a Workbench thread with Run history and no-op cleanup`

**Status:** ready-for-agent

- [ ] A periodic `pg-boss` sweep in the worker claims due active **Schedules** (`nextRunAt <= now`) with concurrency-safe row locking so multiple worker instances cannot double-fire the same tick, advances `nextRunAt`, and dispatches **Run** execution through the single-owner API Workbench boundary.
- [ ] The due-schedule sweep accepts an injectable clock (`now`) and deterministic tick trigger so tests verify timing transitions without sleeping.
- [ ] Overlap protection (fixed V1 rule): if a prior **Run** for the same **Schedule** is still `running` or `waiting_for_attention` when the next tick arrives, the sweep skips starting a new thread and records a `skipped` **Run** with a clear reason visible in the **Run** timeline.
- [ ] Downtime recovery for recurring **Schedules**: missed past ticks during worker or host downtime are skipped without firing a catch-up burst, advancing `nextRunAt` directly to the next future tick.
- [ ] Downtime recovery for one-off **Schedules**: if recovered within a 15-minute grace window after `runAt`, the **Schedule** fires normally and transitions to `completed`; if past the 15-minute grace window, it records a `missed` **Run**, transitions the **Schedule** to `completed`, and surfaces a one-click **Run now** recovery button in the UI.
- [ ] Failure handling: each failed **Run** increments the **Schedule**'s consecutive failure count; at 3 consecutive failures, the **Schedule** automatically transitions to `paused` with a visible auto-pause reason banner and a one-click **Resume** action. Any successful **Run** or manual **Resume** resets the consecutive failure counter to 0.
- [ ] Firing still fails closed if the workspace was archived or the configured `workspace_bot` profile was disabled/deleted between authoring and firing, recording a visible failure reason.
- [ ] Deterministic clock-injected HTTP/DB integration tests cover due-tick firing, concurrency-safe single firing, overlap skipping, recurring downtime skip, one-off grace-window firing vs `missed` recording, and 3-consecutive-failure auto-pause + resume reset.
