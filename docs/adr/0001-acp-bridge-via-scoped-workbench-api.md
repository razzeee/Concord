# Connect external ACP clients through a scoped Workbench API bridge

External Agent Client Protocol (ACP) clients such as T3 Code or Zed connect to Concord through a local stdio bridge (`concord-acp`) that talks HTTPS and SSE to Concord's Workbench HTTP API using user- and workspace-scoped bearer tokens (`concord_pat_...`), rather than connecting directly to `@earendil-works/pi-durable` or reading `CONCORD_WORKTREE_ROOT`.

## Considered Options

- **Expose a shared Pi Durable daemon or worktree storage directly**: Rejected because `@earendil-works/pi-durable` runs embedded per thread under a shared `CONCORD_WORKTREE_ROOT` with no concept of Concord workspaces, `packages/policy` RBAC, `user_agent` profile ownership, multiplayer actor attribution, or command approval gates. Direct access would leak threads across workspaces.
- **Native remote ACP (HTTP/WebSocket) endpoint directly on `apps/api`**: Deferred because ACP v1 only stabilizes `stdio` transport; remote HTTP/WebSocket transport is still an unstabilized RFD. Wrapping the bearer-authenticated Workbench HTTP+SSE API with a thin stdio bridge works with all ACP v1 clients immediately and stays compatible with standard reverse proxies.
- **Reuse `concord_mcp_` tokens without scopes**: Rejected to preserve least privilege so MCP-only credentials cannot automatically steer Workbench threads or approve commands.

## Consequences

- Every ACP operation (`session/list`, `session/new`, `session/load`, `session/prompt`, `session/cancel`, `session/request_permission`, `elicitation/create`) is enforced server-side as the intersection of the token's scopes (`workbench:read`, `workbench:write`, `workbench:approve`) and the user's current workspace RBAC, capabilities, and archived status.
- All file operations and command executions remain 100% server-side in Concord's isolated worktree and sandboxed runner; client `cwd` is ignored and server worktree prefixes are stripped before streaming tool paths to the client.
- Thread-scoped `allow_always` command grants live server-side on the Workbench thread (for `approval_required` commands only, never overriding `deny`) so both the web Workbench and ACP share the same visible, revocable, audited approval state.
