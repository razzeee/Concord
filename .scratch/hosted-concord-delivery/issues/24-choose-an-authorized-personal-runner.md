# 24: Choose an authorized Personal runner

**What to build:** Grant access explicitly, show capability and cost, remember preferences and deny less trusted fallback. Preserve local changes in isolated worktrees.

**Blocked by:** 23: Pair and revoke a Linux CLI Runner; 12: Enforce private repository access

**Status:** completed

Runner pilot | [Local acceptance](../spec.md#testing-decisions)

- [x] Explicitly grant a user or workspace access. Show ownership, capability, availability and possible cost. Membership without a grant gives no machine access.
- [x] Honor saved preferences only while eligible. On lost trust or authorization, explain why selection failed and do not silently substitute a less trusted device.
- [x] Use a local repository with uncommitted changes. Verify thread isolation, preservation of the active checkout and immediate denial after revocation.
- [x] Verify the affected workflow on premises without hosted credentials. Record regression coverage, upgrade impact and any migration or recovery steps. Stop on lost data, changed access or feature lockout.

## Comments

Local checks on 2026-12-14 used Linux, Node 24, disposable PostgreSQL 19 and loopback HTTP and WebSocket connections without hosted credentials. Migration `0055_personal_runner_access` ran on a fresh database and one at `0054`. Existing devices start without grants. The upgrade fixture rejected a changed initial reconnect signature. The CLI now waits for the server to advertise support before signing the worktree capability. All six runner host tests passed.

The first workspace request returned 404. Four Personal runner tests and two OpenAPI tests now pass. They cover owner and member access, individual and workspace grants, signed single-use requests, loss of capability with another device online, and denial after revocation. The separate private source and workspace deletion tests passed.

The browser initially lacked a workspace selector. `pnpm test:e2e personal-runner` passed on desktop and narrow Chromium. Both runs prepared two isolated copies of the committed revision. Changes in the first copy stayed there. Staged, unstaged and untracked files stayed in the active checkout. Removing access blocked an outstanding request. The API and web type checks, UI lint and focused formatting checks passed.

For recovery, [reconnect and request a new worktree](../../../docs/runner-devices.md#prepare-a-local-worktree). Removing a grant leaves local copies intact. This check covered preparation only. Workbench turns on the selected device belong to the next issue.
