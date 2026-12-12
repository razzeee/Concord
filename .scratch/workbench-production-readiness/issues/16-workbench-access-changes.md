# 16: Verify access changes across Workbench

**What to build:** A workspace member's current access determines what they can read, change or receive, even in a session opened before their permissions changed.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] Change membership, role, capability, profile access and archive state while two participants are active. Verify the next affected read or write enforces the change.
- [ ] Try to forward a private attachment or open a saved result link after revocation. Verify that neither content nor private metadata reaches the other participant.
- [ ] Revoke access while a notification is pending. Verify that delivery does not expose a private result and the audit record identifies the actor and outcome.
- [ ] Exercise the web and scoped ACP clients. Verify that external MCP cannot discover or invoke thread-only tools or private input.
