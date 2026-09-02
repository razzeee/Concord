# 17: Review requirement and design impact

**What to build:** Let a user compare a changed requirement or design revision with its prior version and receive an evidence-backed impact report across available context, code, symbols, and tests.

**Blocked by:** 15: Validate a feature proposal.

**Status:** ready-for-agent

- [ ] A user can select recorded before and after revisions for a requirement or linked design source.
- [ ] The review identifies changed meaning and traces affected features, decisions, plans, code, symbols, tests, and acceptance evidence.
- [ ] Every impact claim links to evidence from pinned revisions and states uncertainty and evidence coverage.
- [ ] Unavailable product, design, code, or test sources are visible and never represented as unchanged.
- [ ] The report remains reviewable draft context until a human publishes it.
- [ ] End-to-end tests cover relationship cycles, deleted artifacts, stale indexes, code-only workspaces, unavailable sources, and unsupported claims.
