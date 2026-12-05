# Connect external ACP clients through a scoped Workbench API bridge

External Agent Client Protocol (ACP) clients such as T3 Code or Zed connect to Concord through a local stdio bridge (`concord-acp`) that talks HTTPS and SSE to Concord's Workbench HTTP API using user-scoped and workspace-scoped bearer tokens (`concord_pat_...`). Clients do not connect to `@earendil-works/pi-durable` or read `CONCORD_WORKTREE_ROOT`.

## Considered options

- **Expose a shared Pi Durable daemon or worktree storage.** Rejected because `@earendil-works/pi-durable` runs embedded per thread under a shared `CONCORD_WORKTREE_ROOT` without Concord workspaces, `packages/policy` RBAC, `user_agent` profile ownership, multiplayer actor attribution, or command approval gates. Direct access would leak threads across workspaces.
- **Native remote ACP (HTTP/WebSocket) endpoint on `apps/api`.** Deferred because ACP v1 stabilizes only `stdio` transport; remote HTTP/WebSocket transport remains an unstabilized RFD. Wrapping the bearer-authenticated Workbench HTTP and SSE API in a stdio bridge works with all ACP v1 clients and standard reverse proxies.
- **Reuse `concord_mcp_` tokens without scopes.** Rejected to preserve least privilege so MCP credentials cannot steer Workbench threads or approve commands.

## Consequences

- The API server enforces every ACP operation (`session/list`, `session/new`, `session/load`, `session/prompt`, `session/cancel`, `session/request_permission`, `elicitation/create`) as the intersection of the token's scopes (`workbench:read`, `workbench:write`, `workbench:approve`) and the user's workspace RBAC, capabilities, and archived status.
- Concord runs all file operations and commands inside its server-side worktree and sandboxed runner. The bridge ignores client `cwd` and strips server worktree prefixes before sending tool paths to the client.
- Concord stores thread-scoped `allow_always` command grants on the Workbench thread for `approval_required` commands only and never overrides `deny`. Both the web Workbench and ACP share this visible, revocable, audited approval state.
