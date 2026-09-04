# 13: Run an evidence-backed fake agent session

**What to build:** Let a user start a deterministic analysis session that pins available context and code, streams durable progress, and returns findings whose evidence and uncertainty can be inspected and replayed.

**Blocked by:** 02: Enforce workspace roles and capabilities; 11: Search artifacts and navigate traceability; 12: Index application code and symbols.

**Status:** ready-for-agent

- [ ] Starting a session records its user, originating artifact or task, capabilities, context revision, code revision, and available source snapshots.
- [ ] The deterministic fake backend moves through queued, running, and completed or failed lifecycle states using durable jobs and ordered events.
- [ ] Findings identify evidence references, evidence coverage, uncertainty, and human-confirmed versus agent-discovered relationships.
- [ ] The UI reconnects and replays conversation, progress, findings, and failures without losing ordering.
- [ ] Source changes mark the session stale but do not alter its pinned inputs or completed findings.
- [ ] Tests cover missing optional capabilities, unavailable sources, cancellation, failure, event replay, retries, and cross-workspace access.
