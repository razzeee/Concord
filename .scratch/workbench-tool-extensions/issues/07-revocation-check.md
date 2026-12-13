# 07: Revocation check

**What to build:** Demonstrate a cited answer followed by a denied call after an administrator disables the connection. Use controlled services before adding integrations.

**Blocked by:** 04: Approved calls; 06: Web search

**Status:** completed

- [x] Drive database-backed workspace settings and a shared Workbench thread with deterministic agent responses. Compare citations with captured outbound fields, fetched excerpts and snippets.
- [x] Verify discovery and stale invocation through direct calls, tool search, code composition, a child, a Run and scoped ACP. Count calls and prove no new request crosses the boundary after revocation.
- [x] Test in-flight revocation, schema drift, credential rotation, profile changes, archived workspaces and a second workspace. Check redaction and external MCP isolation.
- [x] Exercise concurrent settings changes and restoration in the browser. Record the local outcome separately from live qualification.

## Comments

At `3142d532`, the controlled MCP service received 7 requests including 1 business call. The web services received 1 search and 2 fetches. The shared answer distinguished an unverified snippet from a fetched excerpt. After the administrator disabled the connection, stale calls failed and the services received no further requests.

Local checks passed 69 API tests and 6 desktop and narrow browser tests. The suite skipped 3 guest tests. Live qualification remains pending.
