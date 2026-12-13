# 04: Approved calls

**What to build:** Let an administrator enable reviewed operations for selected repositories and profiles. Let a participant approve what leaves a Workbench thread.

**Blocked by:** 02: Remote catalog; 03: Profile and skill limits

**Status:** completed

- [x] Show destination and outbound fields before first use. Require participant consent or a fixed template approved by the Schedule owner. Keep writes and command approvals unavailable.
- [x] Use only the approved origin credential. Never forward cookies, user tokens or command secrets. Validate contracts and treat results as untrusted. Keep large evidence in protected storage.
- [x] Exercise rotation, disabling and schema changes during a controlled call. Cancel where possible, suppress revoked results and disclose that cancellation cannot retract sent data.
- [x] Test version conflicts and live updates. Audit actor, workspace, thread or Run, connection version, operation, timing and outcome. Check logs and audit records for secrets, private URLs and payloads.

## Comments

Controlled Runs used fixed requests that the Schedule owner approved for fetch, search and MCP. The API rejected another participant's approval, a changed URL and stale edits. Credential rotation, disabling and schema changes interrupted MCP calls and withheld results. Logs and audit records omitted the test credential, private path and payloads.

At `d1fbea05`, 68 API tests, 39 agent tests and 12 browser tests passed. Three guest tests skipped. After the merge, all migrations through `0036_approved_calls` applied to a fresh PostgreSQL 17 database. Existing grants and approvals default to empty lists.
