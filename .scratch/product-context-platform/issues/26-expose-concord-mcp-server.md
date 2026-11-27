# 26: Expose Concord MCP server

**What to build:** Expose an authenticated, workspace-scoped Model Context Protocol (MCP) server so external coding and product agents can query pinned canonical context, traceability relationships, code indexes, and Penpot snapshots, and create drafts or start analysis sessions through Concord's existing policy and audit gates.

**Blocked by:** 11: Search and navigate traceability; 12: Index application code symbols.

**Status:** needs-triage

## Acceptance criteria

- [ ] Concord serves a standards-compliant MCP endpoint (Streamable HTTP) authenticated with workspace-scoped credentials, enforcing the same RBAC, capability checks, and audit logging as the HTTP API.
- [ ] Read tools/resources expose workspace overview/source revisions, artifact search and detail (features, stories, requirements, decisions), typed relationship neighborhood traversal, indexed code search/file inspection, and Penpot snapshot metadata when the Design capability is enabled.
- [ ] Every read result includes exact source revision/snapshot provenance and surfaces stale or unavailable sources explicitly rather than presenting stale data as current.
- [ ] Write tools allow creating/updating context drafts, running deterministic draft checks/diffs, and starting or inspecting analysis sessions without bypassing publication policy, Forgejo review requirements, stale-base checks, or second-user command approvals.
- [ ] Cross-workspace access, disabled-capability requests, and insufficient-role calls fail closed without disclosing foreign workspace data.
- [ ] MCP responses never expose repository tokens, connector secrets, runner credentials, or internal service URLs.
- [ ] Automated tests cover MCP protocol handshake, tool schemas, auth/RBAC enforcement, cross-workspace isolation, provenance fields, draft/session policy enforcement, and audit recording.
