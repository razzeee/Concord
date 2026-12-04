# 03: Server-side thread-scoped "Always allow" command grants (API + Web Workbench)

**What to build:** Authorized users approving a sandboxed command on a **Workbench thread** can choose "Always allow" to store a server-side auto-approval grant scoped to that thread and command form. Subsequent matching commands in that thread that workspace policy classifies as `approval_required` are automatically approved (attributed to the granting user) without prompting again, while policy `deny` rules are never bypassed. Users viewing the **Workbench thread** in the Concord web UI can see all active "Always allow" grants (including matched command form and granting user) and revoke any grant at any time.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] Thread-scoped command auto-approval grants are persisted per **Workbench thread**, storing workspace ID, thread ID, normalized command match (executable/form), granting user ID, creation timestamp, and revocation state.
- [ ] Approving a pending Workbench command supports an `alwaysAllow` option that records both the immediate approval and a thread-scoped grant, writing an audit event identifying the granting user.
- [ ] When a subsequent command on that **Workbench thread** evaluates to `approval_required` under workspace command policy and matches an active grant on that thread, Concord automatically records an approved command review attributed to the granting user and proceeds to execution.
- [ ] Commands evaluated as `deny` by workspace command policy are never auto-approved, regardless of any active thread grant.
- [ ] Thread details expose active "Always allow" grants, and a revoke endpoint allows authorized workspace members to revoke a grant (with an audit event), immediately restoring manual approval prompts for future matching commands.
- [ ] The Workbench command approval dock in the web UI offers "Always allow" alongside one-time approve/deny and displays active grants with a revoke control on both desktop and narrow viewports; shared contracts, OpenAPI spec, and Orval client hooks are regenerated.
- [ ] DB-backed API integration tests verify grant creation, automatic approval of matching `approval_required` commands, refusal to override `deny`, revocation, and audit logging; Playwright E2E tests verify granting and revoking in the Workbench dock across desktop and narrow viewports.
