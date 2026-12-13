# 03: Profile and skill limits

**What to build:** Let profile owners narrow available tools and skills. Let participants further restrict skills for one Workbench thread.

**Blocked by:** 01: Thread restrictions

**Status:** ready-for-agent

- [ ] Intersect profile ownership, repository binding and current grants with thread choices. Restoring inheritance never expands the parent grant.
- [ ] Recheck initiating authority for children and Runs. Deny a cached selection after a profile change, workspace archive or access loss, including during result delivery.
- [ ] Test conflicting changes by two participants, attributed live updates, restoration and cross-workspace isolation through the API and settings views.
