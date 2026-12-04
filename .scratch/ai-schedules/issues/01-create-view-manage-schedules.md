# 01: Create, view, and manage workspace Schedules

**What to build:** Give workspace members a complete end-to-end **Schedules** surface where any non-viewer can create, edit, pause, resume, and delete workspace-scoped recurring or one-off **Schedules** with live timing feedback, while viewers get read-only visibility. Every **Schedule** binds to an enabled shared workspace bot profile, validates against a connected primary application repository, and appears in a responsive split operational ledger under **Build → Schedules** and in the `⌘K` command palette.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] A new `schedules.manage` workspace action under the `core` capability is granted to `admin`, `product_owner`, `designer`, and `engineer`, denied to `viewer` (who retains read-only access via `workspace.view`), and denied fail-closed when the workspace is archived.
- [ ] Non-viewers can create a recurring **Schedule** (Hourly, Daily, Weekly presets, or custom cron) or a one-off **Schedule** (future date and time) with Name, skill-aware Prompt (`/skill` autocomplete), explicit IANA timezone (defaulting to the creator's browser timezone), enabled `workspace_bot` agent profile, optional model override, and optional base branch.
- [ ] Personal `user_agent` profiles are rejected server-side and excluded from the UI agent profile selector.
- [ ] While creating or editing a **Schedule**, a live preview translates the timing into plain English and displays the next 3 upcoming run times in monospace, handling IANA timezones and DST transitions accurately; invalid cron expressions or past one-off timestamps fail validation clearly.
- [ ] Non-viewers can edit, pause, resume, and delete a **Schedule**, with every mutation recording the acting user in the workspace audit trail and recalculating `nextRunAt` on edit/resume; viewers see no mutating controls and receive `403` on mutating endpoints.
- [ ] When a workspace has no connected `primary_application` Forgejo repository, the **Schedules** screen displays an actionable empty state linking directly to **Sources**, and schedule creation fails cleanly server-side.
- [ ] **Build → Schedules** appears in the workspace sidebar next to **Workbench**, and **Schedules** / **New schedule** entries appear in the `⌘K` command palette.
- [ ] The **Schedules** view renders a left-aligned split operational ledger grouped by status (Active, Paused, Completed) with a detail panel showing prompt summary, bot/model/branch metadata, and next 3 run times, collapsing cleanly to a full-width detail view with a back control on narrow viewports.
- [ ] Pure unit tests cover timing/cron/DST/plain-English evaluation and the `schedules.manage` RBAC matrix, and DB-backed HTTP integration tests cover Schedule CRUD, role permissions, bot-only validation, and archived-workspace fail-closed behavior.
