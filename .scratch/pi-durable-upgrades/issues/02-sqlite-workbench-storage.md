# 02: Switch Workbench thread storage to SQLite (`openNodeSqliteStorage`)

**What to build:** Replace JSONL storage (`openNodeJsonlStorage`) with per-thread SQLite storage (`openNodeSqliteStorage`) for interactive Workbench threads, so long threads have bounded server memory, read-only lookups work against SQLite, and forking a Workbench thread copies a consistent SQLite database without WAL corruption.

**Blocked by:** 01: Upgrade `@earendil-works/pi-durable` to 1.8.0 and switch to `createNodePiImages`

**Status:** completed

- [x] Opening an interactive Workbench thread uses `openNodeSqliteStorage` under the thread's storage directory (no JSONL dual-read or migration path).
- [x] Read-only inspection paths (`readInteractivePendingQuestions`, `getEntryImage`, and thread live-status fallback) read from the thread's SQLite storage cleanly without mutating or corrupting active databases.
- [x] Forking a Workbench thread produces a consistent SQLite copy (flushing/checkpointing or cleanly closing an open parent handle before copying) so the forked thread opens and continues independently without SQLite/WAL errors.
- [x] Removing a Workbench thread cleans up its SQLite files (including any WAL/SHM sidecars).
- [x] Interactive session tests and Workbench fork/lifecycle integration tests pass against real SQLite storage.
