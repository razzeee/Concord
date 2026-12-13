# 02: Enforce architectural boundaries

**What to build:** Use Oxlint and TypeScript with Vitest to catch prohibited browser, policy, package and Runner dependencies without banning legitimate imports.

**Blocked by:** None

**Status:** ready-for-agent

Private pilot | [Local acceptance](../spec.md#testing-decisions)

- [ ] Run the checks across the full protected source set even when only lint configuration changes. Include generated client code in the dependency graph.
- [ ] Catch forbidden app imports from packages, browser or Runner access to application database code and provider adapter bypasses. Cover aliases, re-exports, dynamic and type imports.
- [ ] Show the offending path. Accept legitimate policy role types, registry wiring and local journals. Fail on unresolved internal paths. Use existing tooling without a runtime dependency.
- [ ] Verify the affected workflow on premises without hosted credentials. Record regression coverage, upgrade impact and any migration or recovery steps. Stop on lost data, changed access or feature lockout.
