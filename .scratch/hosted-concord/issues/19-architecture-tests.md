# Which architecture tests would protect Concord's existing boundaries?

Type: research
Status: claimed
Blocked by: 07

## Question

Map actual TypeScript dependencies and compare Oxlint, Vitest and ArchUnitTS against concrete examples. Check browser access to server internals, policy dependencies, package imports of applications, hosted dependencies in shared code, provider adapters and runner isolation.

Which rules catch real regressions without breaking valid imports or existing Compose deployments? Identify what needs runtime tests instead. Recommend a new development dependency only for a demonstrated gap. Complete this investigation before implementing the hosted architecture.
