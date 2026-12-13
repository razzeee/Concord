# 03: Profile and skill limits

**What to build:** Let profile owners narrow available tools and skills. Let participants further restrict skills for one Workbench thread.

**Blocked by:** 01: Thread restrictions

**Status:** completed

- [x] Intersect profile ownership, repository binding and current grants with thread choices. Restoring inheritance never expands the parent grant.
- [x] Recheck initiating authority for children and Runs. Deny a cached selection after a profile change, workspace archive or access loss, including during result delivery.
- [x] Test conflicting changes by two participants, attributed live updates, restoration and cross-workspace isolation through the API and settings views.

## Comments

Controlled tests showed that restoring a thread skill kept the profile restriction in force. Children and Runs lost access when the initiating participant lost permission. The agent withheld pending answers after a profile restriction, token revocation or workspace archive. The API rejected cross-workspace access. Two simulated participants saw attributed changes, stale edits and restoration in four browser variants.

The implementation passed 59 API integration tests and 59 agent tests. Three guest tests skipped. Nine API regression tests passed after integration. The migrations through `0034_profile_tools` applied to a fresh PostgreSQL 17 database.
