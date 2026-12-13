# Which architecture tests would protect Concord's existing boundaries?

Type: research
Status: resolved
Blocked by: 07

## Question

Map actual TypeScript dependencies and compare Oxlint, Vitest and ArchUnitTS against concrete examples. Check browser access to server internals, policy dependencies, package imports of applications, hosted dependencies in shared code, provider adapters and runner isolation.

Which rules catch real regressions without breaking valid imports or existing Compose deployments? Identify what needs runtime tests instead. Recommend a new development dependency only for a demonstrated gap. Complete this investigation before implementing the hosted architecture.

## Answer

The [architecture test comparison](https://github.com/razzeee/Concord/blob/29f38df5a5f74330ffb3392215a7593c592b1013/docs/research/2026-12-13-hosted-architecture-tests.md) recommends Oxlint for direct imports and Vitest with TypeScript for indirect dependencies. ArchUnitTS 2.5.5 misses re-exports, dynamic imports and inline import types used in Concord. Keep the existing dependencies.

Start with browser, policy and package boundaries. Check actual source paths so policy can use workspace roles without importing the application database. Review existing paths before blocking new violations. Add hosted restrictions when concrete hosted entry points exist.

Keep runtime checks for cross-workspace access, runner isolation, upgrades, recovery and full on-premises functionality. The investigation tested Oxlint and inspected source. It did not qualify a release.
