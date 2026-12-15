# 04: Preserve personal ownership

**What to build:** Create personal workspaces and migrate existing ownership without inventing access or requiring an organization. Block ambiguous backfills.

**Blocked by:** 01: Protect current installs; 02: Enforce architectural boundaries

**Status:** completed

Private pilot | [Local acceptance](../spec.md#testing-decisions)

- [x] Create a personal workspace without an organization and verify its owner can administer it while unrelated users cannot.
- [x] Upgrade populated fixtures including a legacy administrator. Preserve IDs, URLs, roles and effective permissions. Report ambiguous ownership without guessing or granting access.
- [x] Rerun the migration without duplicating ownership. Keep the previous reader compatible until the backfill is verified.
- [x] Verify the affected workflow on premises without hosted credentials. Record regression coverage, upgrade impact and any migration or recovery steps. Stop on lost data, changed access or feature lockout.

## Local evidence

Revision `0e158a13` passed five focused API tests on Linux with Node 24.22.0 and disposable PostgreSQL 17 Alpine under rootless Podman. The database image digest was `sha256:aa90e97ee862e558111d34cfb8b2c4bec768c2b039fb791341686928560263b3`. The tests used local accounts without hosted credentials.

With `TEST_DATABASE_URL` set to a disposable database, run:

```sh
pnpm --filter @concord/api exec vitest run --no-file-parallelism src/app.test.ts src/impersonation.test.ts -t 'legacy ownership|workspace creation commits|impersonat'
```

An ordinary account created and renamed a personal workspace. An unrelated instance administrator received 404 at the same URL. The administrator, viewer and outsider saw the same workspace lists, roles and actions before and after two backfills. Missing or multiple administrators and conflicting creation records blocked the entire batch.

The compiled migration ran twice against a populated copy of the `a312b596` schema. The original membership query returned the same workspace ID, slug, user ID, admin role and instance administrator flag. The workspace had one owner. On a second copy, a workspace with no administrator stopped the migration. The error identified its ID and the owner table stayed empty. After an explicit owner assignment, the retry preserved that assignment and added the other owner without creating any memberships.

## Upgrade and recovery

Back up the database and drain writers before running `pnpm db:migrate`. Migration `0044_workspace_owners` adds a table. For each unowned workspace, the migration assigns ownership to the creator if all successful creation events identify the same person and that person is still an active workspace administrator. Without a successful creation event, the workspace must have exactly one administrator and that account must be active. Memberships still determine access.

On ambiguity, keep the previous reader and stop the rollout. The installation owner must verify each reported workspace and account independently. Record the decision and insert the confirmed `workspace_id` and `user_id` into `workspace_owners` without editing roles. Rerun the command and compare access before reopening writes. If ownership cannot be established or access differs, retain the previous release. Run the backfill again after any writes by the previous release.
