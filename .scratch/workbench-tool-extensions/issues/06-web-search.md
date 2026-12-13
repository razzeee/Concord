# 06: Web search

**What to build:** Let participants search by query and domain through an administrator-selected provider and distinguish snippets from pages the agent read.

**Blocked by:** 05: Public fetch

**Status:** completed

- [x] Start disabled. Apply disclosure approval, destination limits and origin-bound credentials. Verify the provider receives only explicit search fields and its own authentication.
- [x] Label snippets with source and retrieval details. Test an unreachable result, hostile content, quota exhaustion and a truncated fetch without presenting snippets as fetched evidence.
- [x] Verify that an unavailable provider leaves direct fetch and ordinary Workbench use available.

## Comments

Controlled tests at `5dea8329` verified that denial sent nothing. The provider received only the approved query, optional domain and its own credential. Search blocked redirects and reported quota exhaustion. Hostile snippets retained their source and retrieval time even when the page was unreachable. A separate fetch marked its excerpt as truncated. The Workbench thread continued after a provider failure and fetched a page with search disabled.
