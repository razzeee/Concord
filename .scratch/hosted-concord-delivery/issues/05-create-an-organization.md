# 05: Create an organization

**What to build:** Create organization-owned workspaces and assign Owner, Admin and Member roles. Protect the last human Owner and preserve existing instance authority.

**Blocked by:** 04: Preserve personal ownership

**Status:** completed

Private pilot | [Local acceptance](../spec.md#testing-decisions)

- [x] Create an organization and an organization-owned workspace. Verify Member read, Admin management and Owner-only organization actions through both UI and API.
- [x] Reject concurrent changes that would remove the last human Owner. Record role changes and show the result to other administrators.
- [x] Leave existing personal workspaces and instance administrators unchanged. Respect local creation policy without adding seat limits.
- [x] Verify the affected workflow on premises without hosted credentials. Record regression coverage, upgrade impact and any migration or recovery steps. Stop on lost data, changed access or feature lockout.

## Local evidence

Revision `3a361997` passed the following checks on Linux with Node 24.22.0 and disposable PostgreSQL 17 Alpine under rootless Podman. The database image digest was `sha256:aa90e97ee862e558111d34cfb8b2c4bec768c2b039fb791341686928560263b3`. The API and browser used local accounts without hosted credentials.

```sh
pnpm --filter @concord/api exec vitest run --no-file-parallelism src/app.test.ts src/impersonation.test.ts -t 'organization|legacy ownership|workspace creation commits|impersonat'
pnpm test:e2e organizations.spec.ts --retries=0
```

Nine API tests passed with `TEST_DATABASE_URL` set to a disposable database. Two Owners tried to demote themselves at the same time. One change succeeded and the other returned 409. The audit recorded only successful changes. An instance administrator could neither deactivate the remaining Owner nor see an unrelated organization. Restarting with `CONCORD_CREATION_POLICY=administrators` blocked new organizations and workspaces for ordinary accounts without changing existing ownership. The default allows everyone to create personal workspaces and organizations. Only an Admin or Owner can create a workspace for an organization.

Desktop and narrow Playwright runs passed against Fastify and Vite. An Admin added a Member and created a workspace. The Member could read its details. Organization roles alone did not grant repository access. The Owner promoted the Member to Owner and reversed the change. The Admin saw both changes without reloading. The Owner could delete an empty organization but could not delete one with a workspace.

## Upgrade and recovery

Fresh and upgraded databases recorded migrations `0045`, `0046` and `0047` in order. Running `pnpm db:migrate` twice on a populated `017055b6` database preserved the personal workspace ID, slug, owner ID, admin role and instance administrator flag. The migration created no organization memberships.

Back up PostgreSQL and drain writers before migration. Migration `0047_organizations` adds organizations and memberships and requires exactly one person or organization per workspace owner record. Compare personal ownership and access before admitting writes. Stop on any difference. Before the first organization write, the previous reader can use the existing personal records. After organization creation, keep writers stopped and repair forward. Older versions cannot enforce organization access or protect the last Owner during account deactivation.
