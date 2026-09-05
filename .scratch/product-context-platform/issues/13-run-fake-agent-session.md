# 13: Run an evidence-backed fake agent session

**What to build:** Let a user start a deterministic analysis session that pins available context and code, streams durable progress, and returns findings whose evidence and uncertainty can be inspected and replayed.

**Blocked by:** 02: Enforce workspace roles and capabilities; 11: Search artifacts and navigate traceability; 12: Index application code and symbols.

**Status:** completed

- [x] Starting a session records its user, originating artifact or task, capabilities, context revision, code revision, and available source snapshots.
- [x] The deterministic fake backend moves through queued, running, and completed or failed lifecycle states using durable jobs and ordered events.
- [x] Findings identify evidence references, evidence coverage, uncertainty, and human-confirmed versus agent-discovered relationships.
- [x] The UI reconnects and replays conversation, progress, findings, and failures without losing ordering.
- [x] Source changes mark the session stale but do not alter its pinned inputs or completed findings.
- [x] Tests cover missing optional capabilities, unavailable sources, cancellation, failure, event replay, retries, and cross-workspace access.

## Comments

Implemented immutable context and code pins, durable attempts and ordered SSE replay, deterministic streamed findings, cancellation and retry handling, stale-source tracking, capability-scoped evidence inspection, and task or artifact origins. Worker validation rejects fabricated evidence, coverage, and human-confirmed provenance while bounding each source to 500 deterministic evidence items.

Verified on 2026-09-05 with `pnpm check`, `pnpm test`, `pnpm build`, `git diff --check`, 47 PostgreSQL API tests, 72 PostgreSQL worker tests, 8 fresh-volume desktop and narrow browser tests, and 5 live Forgejo integration tests. The final standards and spec review reported no findings.
