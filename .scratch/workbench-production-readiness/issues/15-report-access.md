# 15: Verify report access after restart

**What to build:** A report author can control a shared report after a restart. An authorized ACP reader can inspect the complete report without rendering HTML.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] Require the author's own preview before sharing. Verify that another participant cannot share a private preview.
- [ ] Share, restart, revoke and restore access. Test a stale concurrent change and verify the next read reflects the latest authorized state.
- [ ] Verify isolated HTML rendering and compare the complete paged text through scoped ACP with the same report revision. Check page boundaries for missing or duplicated text.
- [ ] Confirm a revoked reader cannot fetch another page or reopen the report through a saved link.
