# 01: Workspace Access Tokens management and fail-closed bearer authentication

**What to build:** Workspace members can create, list, and revoke scoped **Workspace Access Tokens** (`concord_pat_...`) in Workspace Settings—selecting least-privilege scopes (`workbench:read`, `workbench:write`, `workbench:approve`) and an optional expiry—and copy a one-time secret alongside a ready-to-paste ACP client config snippet. Workspace admins with member-management permissions can view and revoke any member's tokens in that workspace, and all creation/revocation actions are audited. Workbench read and SSE stream endpoints accept valid `workbench:read` bearer tokens, enforcing the strict intersection of token scopes and the user's current workspace membership, role, capabilities, and archived status (fail-closed, single-workspace only, leaving existing MCP tokens untouched).

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] A dedicated Workspace Access Token table, shared wire contracts, OpenAPI spec, and regenerated Orval client hooks support listing, creating (returning the `concord_pat_...` secret once), and revoking workspace-scoped tokens with scopes (`workbench:read`, `workbench:write`, `workbench:approve`) and optional expiry.
- [ ] Workspace Settings renders a Workspace Access Tokens section on both desktop and narrow viewports where members can create tokens, view the one-time secret and a copyable ACP client JSON config snippet, inspect active/expired/revoked tokens (with last-used timestamps), and revoke their own tokens.
- [ ] Workspace owners/admins with `members.manage` can list and revoke any member's Workspace Access Tokens in that workspace, and token creation and revocation write audit events.
- [ ] Workbench read endpoints (listing **Workbench threads**, reading thread details, reading thread skills/images, and subscribing to the live SSE stream) accept `Authorization: Bearer concord_pat_...` tokens with `workbench:read` scope while keeping existing browser-session auth and `concord_mcp_` tokens working as before.
- [ ] Bearer authentication fails closed when a token is revoked, expired, missing the required scope, used against a different workspace, or when the owning user is removed, demoted, lacks required capabilities, or the workspace is archived; existing `concord_mcp_` tokens are rejected on Workbench endpoints.
- [ ] DB-backed API integration tests verify token lifecycle, audit events, cross-workspace isolation, and fail-closed RBAC/scope intersection, and Playwright E2E tests cover Workspace Settings token creation, snippet display, and revocation on desktop and narrow viewports.
