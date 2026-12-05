# Workbench Pi Durable Runtime Upgrades

**Status:** completed

## Problem Statement

Concord's Workbench threads run on `@earendil-works/pi-durable`, but runtime gaps degrade reliability, memory usage, and user experience as Workbench threads grow longer:

- **Memory and image overhead:** Workbench threads still store journals in JSONL (which holds the entire history in memory) and decode/resize images on the main Node thread with Photon, risking slow turns and high memory usage now that users attach images to threads.
- **Truncated long threads:** `conversation.watch()` streams a sliding window of the newest 50–100 entries, so long Workbench threads silently drop older messages from the UI and from exported transcripts.
- **Incomplete live visibility and recovery:** Active tool identifiers use array indices instead of stable call/task identifiers, nested tool calls (such as `codemode` sub-calls) and provider retry backoffs are invisible during runs, and a `Harness` that closes on a storage failure is not immediately evicted from the active handle cache when no subscriber is attached.
- **Unscaled compaction and bloated tool prompts:** Compaction token thresholds are fixed regardless of model context window, every Concord MCP tool schema is loaded eagerly on every turn, and volatile system-context output can bust provider prompt caches.
- **Non-durable waiting and missing context reset:** Delegated `subagent` calls hold an in-memory wait instead of parking durably, `request_command` ends the agent's turn with a receipt rather than waiting durably for human approval and sandboxed execution to complete, and users have no way to reset a Workbench thread's model context with a handoff note without starting a brand-new thread.

## Solution

Upgrade Concord's Workbench runtime to `@earendil-works/pi-durable` `1.8.0` and adopt its built-in storage, paging, signaling, and reporting APIs:

- Move to `pi-durable` `1.8.0` and `createNodePiImages` (worker-thread WASM image processor with idle drop), fixing the `watch()` / `observeConversation()` memory leak and gaining `codemode` truncated-output warnings.
- Switch Workbench thread storage directly to SQLite (`openNodeSqliteStorage`), including consistent SQLite handling on thread fork and read-only lookups.
- Fix live state normalization (`activeTools` IDs, `nestedTools`, `generation.retry`), evict failed handles immediately via `harness.closed`, forward `onReport` to structured logging, scale compaction thresholds to the active model's context window, and keep the workspace system-context section deterministic across turns for prompt-cache warmth.
- Keep SSE streams bounded to the live window with a `before` cursor, add a paging endpoint and "Load earlier" UI control for older transcript entries, and page full history when exporting transcripts.
- Defer Concord MCP tools behind `tool_search` (while keeping them directly callable in `codemode`), park `subagent` durably on `SubmissionSettled`, and park `request_command` durably on a signal (with `cancel()` cleanup on abort and an internal worker-to-API wake-up callback + reopen reconciliation) so approved commands feed their results straight back into the paused turn.
- Expose **Reset context** (`reset(handoff?)`) in the Workbench API, thread menu, and `⌘K` command palette, rendering a clear reset divider in the multiplayer transcript.

## User Stories

1. As a workspace member, I want Workbench threads to run on `pi-durable` 1.8.0 with worker-thread image processing, so that attaching screenshots or reading images does not stall the API server or spike memory.
2. As a workspace member, I want long Workbench threads to stay fast and memory-bounded on the server, so that extended engineering sessions do not degrade server stability.
3. As a workspace member, I want to fork an active SQLite-backed Workbench thread without corrupting its database, so that I can branch an investigation safely.
4. As a workspace member, I want to see stable, accurate live tool activity including nested tool calls from `codemode`, so that I know what the agent is doing during multi-step scripts.
5. As a workspace member, I want to see when a model request is waiting on a transient retry backoff, so that the Workbench thread does not look frozen during rate limits or provider hiccups.
6. As a workspace member, I want a Workbench thread whose underlying storage fails to recover cleanly on my next action without waiting for an idle timeout or server restart, so that transient errors do not wedge my thread.
7. As a workspace operator, I want `pi-durable` extension, hook, and storage reports logged with structured context, so that runtime faults are diagnosable instead of silent.
8. As a workspace member using a smaller-context model, I want automatic compaction thresholds to scale to the active model's context window, so that compaction triggers at sensible points rather than overflowing or compacting prematurely.
9. As a workspace member, I want the Workbench system-context section to remain stable across turns, so that provider prompt caches stay warm and turns stay fast and cost-effective.
10. As a workspace member in a long Workbench thread, I want the live SSE stream to stay lightweight while letting me click "Load earlier" to page older messages on demand, so that I never lose history and never suffer slow stream updates.
11. As a workspace member exporting or syncing a long Workbench thread transcript, I want the full paged history included rather than only the last 50–100 entries, so that exported records are complete.
12. As a workspace member, I want Concord MCP tools to be loaded on demand via `tool_search` while remaining directly callable in `codemode`, so that every turn does not pay prompt-token overhead for dozens of unused tool schemas.
13. As a workspace member, I want core coding tools and `workspace_context` to remain immediately available without a search step, so that common file and canonical-context lookups stay single-turn.
14. As a workspace member, I want delegated `subagent` calls to park durably until the child conversation settles, so that a server restart while a subagent is running does not lose or double-run the delegation.
15. As a workspace member in Supervised mode, I want `request_command` to pause the agent's turn durably until a reviewer approves or denies the command and the sandboxed runner finishes, so that the agent receives the real command output and continues automatically without me manually prompting it again.
16. As a workspace member, I want a parked `request_command` to wait indefinitely until reviewed or aborted, so that commands waiting on asynchronous human review do not fail prematurely due to an arbitrary timeout.
17. As a workspace member, I want a parked `request_command` to survive an API server restart and still resume with the command result once the worker finishes (or reconcile immediately on thread reopen if the worker finished while the API was down), so that approvals and executions are never orphaned.
18. As a workspace member, I want aborting a Workbench thread while a `request_command` is parked to cancel the underlying command request in Concord, so that stale commands disappear from the approval queue and stop running in the runner.
19. As a workspace member with `engineering.use`, I want to reset a Workbench thread's model context with an optional handoff note from the thread menu or `⌘K` command palette, so that I can start a fresh context window inside the same worktree and branch without losing visible thread history.
20. As a multiplayer teammate following a Workbench thread, I want to see a clear reset divider (and handoff note if provided) in the transcript when someone resets context, so that everyone understands what the agent can and cannot see going forward.
21. As a workspace member without `engineering.use`, I want the **Reset context** endpoint and UI controls to be denied/hidden consistently with **Compact**, so that workspace RBAC is enforced server-side and reflected in the UI.
22. As a desktop and narrow-screen Workbench user, I want "Load earlier", **Reset context**, live nested tool activity, and retry backoff indicators to work cleanly across viewports, so that the experience is ergonomic on any screen size.

## Implementation Decisions

### 1. Package Upgrade and Worker-Thread Image Processing

- Upgrade `@earendil-works/pi-durable` and its synchronized `@earendil-works/*` peer packages (`chord`, `pi-ai`, `pi-codemode`, `pi-schema`) from `1.6.1` to `1.8.0`.
- Replace main-thread `createNodePhotonImages({ worker: false })` with `createNodePiImages` from `@earendil-works/pi-durable/images/pi-images/node` (configured with worker-thread execution and idle instance drop) for both the `fit-images` tool-result extension, `read` tool image handling, and user image attachment fitting. Remove any now-unused direct Photon dependency if nothing else in the repo imports it.
- Update any hardcoded `piDurableVersion` adapter string (`1.6.1` → `1.8.0`) and corresponding provenance assertions.

### 2. SQLite Storage for Workbench Threads

- Switch interactive Workbench thread storage directly from `openNodeJsonlStorage` to `openNodeSqliteStorage` (one SQLite database file per Workbench thread under its existing `storagePath` directory). No JSONL-to-SQLite migration or dual-format reader is needed.
- Update read-only inspection paths (`readInteractivePendingQuestions`, `getEntryImage`, and any direct storage inspection) to open the thread's SQLite database safely.
- Ensure Workbench thread forking copies a consistent SQLite snapshot (checkpointing or cleanly flushing/closing the parent SQLite handle before copying the database into the forked thread's `storagePath`) so WAL state is never copied mid-write.

### 3. Live View Normalization, Resilience, Compaction, and Prompt-Cache Hygiene

- Fix `normalizeConversationView` so `activeTools` uses `slot.callId` (falling back to `slot.taskId`) instead of array indices when iterating `live.tools`.
- Extend the normalized Workbench thread view contract (shared wire schema + regenerated OpenAPI/Orval client) to expose:
  - `nestedTools`: active nested calls from `live.nestedTools` (including parent reference, name, status, output tail, and summary)
  - `retry`: active generation retry backoff from `live.generation.retry` (`at` timestamp and `error`)
  - `before` / `hasEarlier`: pagination cursor from `ConversationView.before`
- Surface `nestedTools` under their parent active tool and `generation.retry` backoff countdown/status in the Workbench live activity UI (desktop and narrow viewports).
- Attach a `harness.closed` listener when opening an interactive session so that if the `Harness` closes with `kind: "failed"`, the handle is immediately evicted from `activeHandles` (even with zero active subscribers).
- Pass an `onReport` callback to `Harness.open` that logs `pi-durable` reports (extension errors, storage failures, task faults) through the server's structured logger.
- Replace fixed compaction token constants (`16_384 / 20_000 / 32_768`) with model-aware thresholds derived from the resolved model's `contextWindow` (applied via `compaction.modelOverrides` and/or per-conversation `configure({ compaction })` on open and model switch), clamped to safe bounds for both small (e.g. 32k) and large (e.g. 200k–1M) context windows.
- Audit `loadSystemContext` and the `concord-workspace-context` section so its rendered text is deterministic across turns when canonical context has not changed, avoiding unnecessary positional system entries that invalidate provider prompt caches.

### 4. Windowed Transcript Paging

- Keep the Workbench SSE stream bounded to `conversation.watch()`'s live window plus the `before` cursor (`hasEarlier` / `beforeEntryId`).
- Add `GET /api/workspaces/:workspaceId/workbench/threads/:threadId/entries` accepting `before` (entry ID cursor) and `limit`, returning normalized older transcript items and the next `before` cursor via `conversation.entries(...)`.
- Add a "Load earlier" control at the top of the Workbench transcript in the web UI that fetches older pages and prepends/deduplicates them cleanly alongside live SSE updates.
- Update AgentsView/transcript export syncing (`syncThreadToAgentsView`) to page the full conversation history when writing out a thread rather than only the current watch window.

### 5. Deferred `concord-mcp` Tools with `tool_search`

- Mark all tools registered by the `concord-mcp` extension with `deferred: true` and install `createToolSearchExtension()` from `@earendil-works/pi-durable/tool-search` in interactive Workbench sessions.
- Keep core coding tools (`read`, `write`, `edit`, `grep`, `find`, `ls`, `bash` or `request_command`), `workspace_context`, `skill`, `question`, `codemode`, `subagent`, and `tool_search` eager.
- Preserve `concord-mcp`'s `namespace: { name: "concord", ... }` so `codemode` scripts can continue calling every Concord MCP tool directly without requiring `tool_search` first.

### 6. Durable Parked `subagent`

- Update the `subagent` tool to submit to its child conversation with `notify: { taskId: api.taskId, key: "answered" }` and return `{ kind: "sleep", signals: [SubmissionSettled.key("answered")] }` instead of awaiting `sub.wait(context)` in memory.
- On wake, read `SubmissionSettled` via `api.readSignal(...)`, extract the child's final assistant answer entry (or non-`done` error status), and return the tool result. Ensure `subagent` remains replay-safe across restarts.

### 7. Durable Parked `request_command` and Worker-to-API Wake-Up

- Define a typed `pi-durable` signal for command completion (`concord.command-result`) carrying the terminal command outcome (status, exit code, bounded stdout/stderr or failure/denial reason, command ID).
- Update `request_command` so that:
  - It memoizes an idempotency key (`api.memo`) before creating the Concord `commandRequest`, so a crash before parking does not create duplicate command requests.
  - After creating the `commandRequest` (recording the Workbench thread ID and `pi-durable` `taskId` linkage), it publishes tool `details` and returns `{ kind: "sleep", signals: [commandResultSignal.key("result")], checkpoint: { commandId } }` with **no `until` deadline** (waits indefinitely until reviewed/completed or aborted).
  - On wake (or reopen), if the signal is present it returns the formatted command result; if woken without a signal or reopened after an API outage, it reconciles against the stored `commandRequest` row in Postgres and returns immediately if already terminal.
  - Its `cancel()` handler cancels the underlying `commandRequest` in Concord (removing it from the approval queue or cancelling in-flight execution) when the Workbench thread is aborted while parked.
- Preserve the single-writer-process boundary for `pi-durable` SQLite storage (consistent with ADR-0001): `apps/api` remains the sole writer of Workbench thread journals.
  - When a command is denied or cancelled directly in `apps/api`, `apps/api` signals the parked Workbench thread task immediately.
  - When `apps/worker` finishes executing an approved Workbench command (completed, failed, or timed out), `apps/worker` notifies `apps/api` via an authenticated internal endpoint (using the existing internal service-secret pattern), and `apps/api` delivers the signal to the parked task (opening the thread handle if needed).

### 8. Context Reset (`reset(handoff?)`)

- Add `reset(handoff?: string)` to `InteractiveSessionHandle` calling `conversation.reset(handoff, context)`.
- Add `POST /api/workspaces/:workspaceId/workbench/threads/:threadId/reset` accepting `{ handoff?: string }`, gated by writable workspace + `engineering.use` (same authorization boundary as `compact`), and emit an audit event.
- Normalize `pi.reset` entries in `normalizeConversationView` as a visible system divider item (showing the handoff note when provided) so all multiplayer participants see where context was reset.
- Add a **Reset context** action to the Workbench thread menu and `⌘K` command palette (with an optional handoff note prompt), hidden/disabled when the user lacks permission.

## Testing Decisions

A good test verifies observable external behavior at the highest practical seam rather than asserting on private helpers or internal data structures. We will reuse Concord's three existing test seams without introducing new test harnesses:

1. **Interactive Pi Durable session seam (`@concord/agents/interactive`):**
   - Drive `openInteractivePiSession` with real `pi-durable` SQLite storage (`openNodeSqliteStorage`) and stubbed/local model streams (prior art: existing `interactive-environment`, `interactive-images`, and `interactive-skills` test suites).
   - Verify: `createNodePiImages` fitting on user attachments and tool outputs, `activeTools` stable IDs + `nestedTools` + `generation.retry` normalization, `harness.closed` + `onReport` callbacks, model-scaled compaction thresholds, `entries()` backward paging, parked `subagent` surviving close + reopen, `concord-mcp` `deferred: true` + `tool_search` discovery + `codemode` direct access, parked `request_command` (idempotent memo, sleep → signal → resume, abort → `cancel()`, reopen reconciliation), and `reset(handoff?)` producing a visible divider and fresh model context.

2. **Workbench HTTP API and lifecycle seam (`apps/api`):**
   - Drive Fastify routes via `inject()` and `interactive-workbench` lifecycle helpers against PostgreSQL (prior art: existing `platform-extensions`, `interactive-workbench`, `interactive-workbench-lifecycle`, and `workbench-context` test suites).
   - Verify: `GET .../entries` paging cursor behavior, `POST .../reset` RBAC + response + transcript divider, immediate eviction from `activeHandles` when `harness.closed` fails, consistent SQLite fork cloning, `deny` and internal worker-to-API completion callback waking a parked `request_command`, and `loadSystemContext` deterministic output across turns.

3. **Web Workbench UI / E2E seam (`tests/e2e` Playwright):**
   - Verify desktop and narrow-screen flows against a running stack: "Load earlier" transcript paging, **Reset context** via thread menu and `⌘K` with visible divider, live `nestedTools` and retry backoff display, and approving a parked `request_command` resuming the paused turn.

## Out of Scope

- Migrating or dual-reading legacy JSONL Workbench thread directories (existing instance will be reinstalled cleanly on SQLite).
- Per-thread `thinkingLevel` and `maxTurns` UI controls.
- Surfacing `pi.usage` cost/token breakdowns in the Workbench UI (existing `contextUsage` and profile usage accounting remain unchanged).
- `afterRun` and `onYield` durable hook workflows (e.g., automated post-edit test/review loops).
- Full ACP stdio bridge implementation (covered separately under `.scratch/acp-workbench-bridge/`).

## Further Notes

- Regenerate OpenAPI and Orval web client artifacts (`pnpm api:generate`) whenever Workbench HTTP contracts or normalized view schemas change.
- Verify no `packages/*` stale build artifacts remain before running integration or E2E suites.
