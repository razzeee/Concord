# 02: Enforce architectural boundaries

**What to build:** Use Oxlint and TypeScript with Vitest to catch prohibited browser, policy, package and Runner dependencies without banning legitimate imports.

**Blocked by:** None

**Status:** completed

Private pilot | [Local acceptance](../spec.md#testing-decisions)

- [x] Run the checks across the full protected source set even when only lint configuration changes. Include generated client code in the dependency graph.
- [x] Catch forbidden app imports from packages, browser or Runner access to application database code and provider adapter bypasses. Cover aliases, re-exports, dynamic and type imports.
- [x] Show the offending path. Accept legitimate policy role types, registry wiring and local journals. Fail on unresolved internal paths. Use existing tooling without a runtime dependency.
- [x] Verify the affected workflow on premises without hosted credentials. Record regression coverage, upgrade impact and any migration or recovery steps. Stop on lost data, changed access or feature lockout.

## Comments

Local verification on Linux with Node 24.22.0 and pnpm 10.33.2. The checks ran with only `HOME` and `PATH` in the environment after an offline install. On `a9799058`, Oxlint accepted a browser re-export of `@concord/reporting/node`. With the new rules, `pnpm lint HEAD` rejected a disposable Runner import of `@concord/database` outside the Git diff. After removing the fixture, the same command checked 471 files with an empty diff on `ae3b086c`.

`pnpm test:scripts` passed nine Node tests and seven Vitest tests. After integrating `f971d49c`, `pnpm exec vitest run scripts/architecture.test.mjs` passed all seven again. The graph covered 2,069 production TypeScript files, including the generated client. Fixtures reported the path through a lazy alias and a type re-export to the database. They also caught unresolved paths, package dependencies on apps and concrete provider calls through namespaces and destructuring. Role types, registry calls and local SQLite journals passed.

These checks run during development and CI. They require no service upgrade, migration, credentials or data recovery. Revert the tooling commit if a check blocks a valid build. Stop rollout if an installation loses data, access or functionality.
