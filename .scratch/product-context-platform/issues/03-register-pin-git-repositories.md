# 03: Register and pin Git repositories

**What to build:** Let a workspace owner register one context repository and one primary application repository, verify access, and pin each source to a recorded revision that users and later jobs can inspect.

**Blocked by:** 02: Enforce workspace roles and capabilities.

**Status:** ready-for-agent

- [x] An owner can register, update, and remove the context and primary application repository connections allowed by V1.
- [x] Concord verifies repository access before accepting a connection and never exposes stored credentials in responses or audit metadata.
- [x] Each successful synchronization records the exact repository revision and source timestamp.
- [x] Repository-dependent operations can request an immutable checkout of a recorded revision through the runner boundary.
- [x] The UI distinguishes current, stale, unavailable, and never-synchronized sources.
- [x] Tests use local Git fixtures to cover valid access, invalid access, missing revisions, and source changes during an operation.

## Comments

Implemented with staged repository verification, encrypted credentials, durable revision history, generation-safe synchronization, and read-only runner checkouts. Verified with `pnpm check`, focused API, worker, contract, policy, and runner tests, `pnpm build`, and the fresh-volume `pnpm test:acceptance` gate on 2026-09-03. The required two-axis code review found one remaining low-priority duplication smell in the worker validation path; correctness and security findings were addressed before completion.
