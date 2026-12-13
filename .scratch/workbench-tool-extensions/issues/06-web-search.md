# 06: Web search

**What to build:** Let participants search by query and domain through an administrator-selected provider and distinguish snippets from pages the agent read.

**Blocked by:** 05: Public fetch

**Status:** ready-for-agent

- [ ] Start disabled. Apply disclosure approval, destination limits and origin-bound credentials. Verify the provider receives only explicit search fields and its own authentication.
- [ ] Label snippets with source and retrieval details. Test an unreachable result, hostile content, quota exhaustion and a truncated fetch without presenting snippets as fetched evidence.
- [ ] Verify that an unavailable provider leaves direct fetch and ordinary Workbench use available.
