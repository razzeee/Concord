# 04: Fix live tool IDs and surface `nestedTools` and `generation.retry` in Workbench UI

**What to build:** Fix live tool normalization so active tool calls carry stable call/task identifiers, extend the Workbench thread view contract to include nested tool calls (from `codemode` and nested executions) and active generation retry backoffs, and display both in the Workbench live activity strip on desktop and narrow viewports.

**Blocked by:** 01: Upgrade `@earendil-works/pi-durable` to 1.8.0 and switch to `createNodePiImages`

**Status:** completed

- [x] `normalizeConversationView` reads `live.tools` as a `ToolSlot[]` and assigns stable IDs (`callId`, falling back to `taskId`) instead of array indices.
- [x] Normalized thread view schemas and regenerated OpenAPI/Orval web client expose `nestedTools` (parent link, name, status, output tail, summary) and `retry` (`at` timestamp and `error` from `live.generation.retry`).
- [x] The Workbench live activity UI renders nested tool calls grouped under their parent active tool (such as `codemode` sub-calls) and displays a clear retry backoff indicator during transient provider retries.
- [x] Desktop and narrow-screen layouts remain clean and readable without continuously repainting GPU-heavy animations.
- [x] Unit tests verify normalization of `ToolSlot[]`, `nestedTools`, and `generation.retry`, and UI/E2E checks verify desktop and narrow-viewport rendering.
