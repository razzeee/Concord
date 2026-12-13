# 01: Thread restrictions

**What to build:** Let participants inspect effective built-in tools before sending a message, disable a tool for one Workbench thread and restore the inherited setting.

**Blocked by:** None

**Status:** completed

- [x] Show the source and reason for each restriction without revealing inaccessible resources. Preserve existing defaults and other threads.
- [x] Use one operation identity, input contract, source, permission and retry policy across discovery, direct calls, tool search and code composition. Recheck membership, role, capability, archive state, token scope and repository access at discovery, dispatch and delivery.
- [x] Test denial of a previously discovered call through web and scoped ACP. Keep thread-only operations unavailable to external MCP clients.
- [x] Verify live attributed updates with two participants. Reject stale edits. Exercise disable and restore by keyboard on desktop and narrow screens in supported color schemes with reduced motion.

## Comments

At `842b72df`, five database-backed API tests and 39 agent tests passed. Web sessions and scoped bearer requests to the ACP API could no longer find or call a disabled tool directly or through `codemode`. The API rejected stale edits and suppressed a result after token revocation. In four desktop and narrow browser tests, two simulated participants saw who disabled and restored the tool by keyboard in light and dark modes with reduced motion.
