# 05: Add windowed transcript paging ("Load earlier") and full-history transcript export

**What to build:** Keep Workbench thread SSE streams bounded to `pi-durable`'s live sliding window while exposing a `before` cursor and backward paging endpoint so users can load earlier history on demand in long Workbench threads and exported transcripts include the full conversation history.

**Blocked by:** 02: Switch Workbench thread storage to SQLite (`openNodeSqliteStorage`)

**Status:** completed

- [x] Normalized thread views include the pagination cursor from `ConversationView.before` (`beforeEntryId` / `hasEarlier`) while keeping SSE updates bounded to the live window.
- [x] `GET /api/workspaces/:workspaceId/workbench/threads/:threadId/entries` accepts `before` and `limit` query parameters, enforces workspace membership authorization, and returns normalized older transcript items plus the next `before` cursor via `conversation.entries(...)`.
- [x] OpenAPI spec and Orval web client are regenerated and used by the Workbench UI.
- [x] When `hasEarlier` is true, the Workbench transcript displays a "Load earlier" control at the top that fetches older pages and prepends/deduplicates them cleanly alongside incoming SSE updates on both desktop and narrow viewports.
- [x] Transcript export (`syncThreadToAgentsView`) pages the full conversation history rather than writing only the current watch window.
- [x] Session, API, and UI/E2E tests verify multi-page backward paging, deduplication during live updates, and complete history export on threads exceeding the watch window.
