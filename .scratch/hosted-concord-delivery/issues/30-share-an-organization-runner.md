# 30: Share an Organization runner

**What to build:** Grant selected workspaces access independently of the registrant. Revoke and show impacted Schedules without exposing credentials.

**Blocked by:** 06: Enforce inherited and direct access; 24: Choose an authorized Personal runner

**Status:** completed

Runner pilot | [Local acceptance](../spec.md#testing-decisions)

- [x] Register an organization-owned device and restrict its use to selected workspaces. Deny access from another workspace in the same organization.
- [x] Remove the registrant and verify the organization retains control. Show grants and affected Schedules without revealing secrets.
- [x] Revoke a grant with work pending. Stop new dispatch and recheck delivery without disrupting unrelated workspaces.
- [x] Verify the affected workflow on premises without hosted credentials. Record regression coverage, upgrade impact and any migration or recovery steps. Stop on lost data, changed access or feature lockout.

## Comments

Local checks on 2026-12-14 used disposable PostgreSQL 17, Linux, Node 24 and loopback connections without hosted credentials. Run `pnpm db:migrate` before starting the new API. Migration `0060_organization_runners` adds an optional organization owner. An existing Personal runner kept its ID and individual owner after the upgrade from `0058`. A fresh database also passed the focused tests. Keep older API processes stopped once you pair Organization runners. Their cleanup treats devices without individual owners as expired pairings.

The API initially rejected organization pairing and lacked a workspace grant route. Six pairing and access tests now cover registrant removal, continued device access by the organization, denial in a second workspace, grant removal and independent pending work. A Schedule fixture returned no names before the fix. The view now lists only Schedules with active Runs whose Workbench threads use that device in the granted workspace. It omits finished Runs, prompts and credentials. [Issue #29](29-run-a-schedule-within-grants.md) covers future Run dispatch.

A delayed reply initially reached the thread after revocation and a new grant. The merged disconnect recovery checks the original grant ID. Both selected ACP cases and both OpenAPI tests passed. A rejected reply stays out of retained history. To restore access, [grant the workspace access again](../../../docs/runner-devices.md#prepare-a-local-worktree) and request new work.

The browser initially lacked a Runner owner selector. Desktop and narrow Chromium covered pairing, granting, removing access and revoking the device. The browser supplied a Schedule name on a real grant response. The API tests used database fixtures for the Run and thread bindings.
