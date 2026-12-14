# 06: Enforce inherited and direct access

**What to build:** Show effective rights, limit Outside collaborators, audit grants and revoke stale sessions, tokens and jobs on membership changes.

**Blocked by:** 05: Create an organization; 03: Exercise two isolated workspaces

**Status:** completed

Private pilot | [Local acceptance](../spec.md#testing-decisions)

- [x] Show the source of each grant. Members can read organization workspaces subject to capability checks. Outside collaborators see only assigned workspaces.
- [x] Remove a member during a session and job. Stop affected access through tokens, live updates and delivery. Keep a direct role only after explicit retention as an Outside collaborator.
- [x] Audit self-grants. Verify organization authority grants no private conversation, repository or machine access by itself.
- [x] Verify the affected workflow on premises without hosted credentials. Record regression coverage, upgrade impact and any migration or recovery steps. Stop on lost data, changed access or feature lockout.

## Local evidence

Revision `20bc8774` passed 18 focused API and worker tests and both Playwright projects on Linux with Node 24.22.0. Fastify and Vite used local accounts without hosted credentials. The disposable PostgreSQL 17 Alpine image ran under rootless Podman with digest `sha256:aa90e97ee862e558111d34cfb8b2c4bec768c2b039fb791341686928560263b3`.

```sh
pnpm exec vitest run --no-file-parallelism apps/api/src/{app,workspace-access-tokens,workbench-command-grants,workbench-search}.test.ts apps/worker/src/service.test.ts -t 'organization|owners manage members|final admin|live Workbench updates|revocation stops in-flight|pending notification loses|revoked watch|restoring a role|scoped Workspace Access Token|bearer auth fails closed|creates, exposes, auto-approves|legacy ownership'
pnpm test:e2e organizations.spec.ts --retries=0
```

The desktop and narrow browser sessions showed the organization role, Direct assignment and effective rights. An Owner retained one assignment during removal. The Outside collaborator lost the workspace when the Admin removed that assignment. Organization authority alone could read workspace details and workspace changes. It could not list repositories, Workbench threads, command access policies or access tokens. The audit identified the Owner who granted themselves a direct admin role.

The API tests used two workspaces and the same signed-in participant. Removal cancelled queued analysis and revoked the token in the workspace the participant left. Restoring the role did not restore the token or deliver an earlier notification. Separate regressions verified that removal stopped live Workbench updates and blocked analysis output during execution. Work in another workspace continued.

## Upgrade and recovery

No schema or configuration changes follow migration `0047_organizations` for this ticket. Drain older API and worker processes before changing memberships. Compare personal workspace access and direct assignments before resuming writes. Stop on any unexpected difference. To restore access, grant the intended roles, issue fresh tokens and review paused Schedules before resuming them. Keep cancelled work and revoked grants inactive. See [the upgrade checks](01-protect-current-installs.md) for installation evidence.
