# 08: Add Workbench thread context reset (`reset(handoff?)`)

**What to build:** Allow workspace members with `engineering.use` to reset a Workbench thread's model context (with an optional handoff note) via API, thread menu, and `⌘K` command palette, rendering a clear reset divider in the multiplayer transcript so teammates see where the agent's context window started fresh.

**Blocked by:** 02: Switch Workbench thread storage to SQLite (`openNodeSqliteStorage`)

**Status:** completed

- [x] `InteractiveSessionHandle` exposes `reset(handoff?: string)` backed by `conversation.reset(handoff, context)`.
- [x] `POST /api/workspaces/:workspaceId/workbench/threads/:threadId/reset` accepts `{ handoff?: string }`, enforces writable workspace + `engineering.use` server-side (matching `compact`), and records an audit event.
- [x] OpenAPI spec and Orval web client are regenerated for the reset endpoint.
- [x] `normalizeConversationView` renders `pi.reset` entries as a visible system divider item (including the handoff note when provided) instead of dropping them.
- [x] The Workbench UI exposes **Reset context** (with optional handoff note input) in both the thread action menu and the `⌘K` command palette on desktop and narrow viewports, hidden/disabled when the user lacks permission.
- [x] Session, API (including RBAC denial), and UI/E2E tests verify that resetting clears prior model context, carries the handoff note forward, and displays the reset divider to multiplayer participants.
