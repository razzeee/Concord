# 45: Delete an account safely

**What to build:** Resolve personal ownership and last-Owner duties. Explain deletion and substitute Ghost only after deletion. Test retained attribution in existing shared work.

**Blocked by:** 14: Suspend an abusive account; 44: Recover a deleted workspace

**Status:** completed

Public collaboration | [Local acceptance](../spec.md#testing-decisions)

- [x] Reject deletion that would orphan an organization or personal workspace. Explain how to appoint another Owner or dispose of the workspace without requiring a transfer feature.
- [x] Show which contributions remain before confirmation. Revoke active access and preserve shared history under Ghost with no former profile link.
- [x] Check that suspension retains the usual name and that deletion does not change content visibility or grant access.
- [x] Verify the affected workflow on premises without hosted credentials. Record regression coverage, upgrade impact and any migration or recovery steps. Stop on lost data, changed access or feature lockout.

## Local evidence

Revision `3fd48740` used disposable PostgreSQL 17 Alpine, local accounts and Workbench journals without hosted credentials. Set `TEST_DATABASE_URL` to a disposable database before running Vitest.

```sh
pnpm exec vitest run apps/api/src/{app,impersonation}.test.ts -t 'account deletion|account suspension|suspension cancels|organization role changes|only the owner can delete|impersonat' --maxWorkers=1
pnpm exec vitest run apps/api/src/workbench-search.test.ts --maxWorkers=1
pnpm test:e2e account-deletion.spec.ts
pnpm lint:ui
```

The route and button were missing at first. The first implementation left the old actor ID in activity and the former name in search. A reader now sees Ghost in activity, search and the original message link. Suspension kept the name. An outsider and a new account with the same email could not read the workspace. Deletion invalidated two sessions and a working bearer token. Administrators could neither impersonate a user to delete their account nor reactivate it after deletion.

The API rejected deletion by the last administrator, the last active Owner and a personal workspace owner. After appointing another Owner and deleting the personal workspace, the user could confirm deletion. Browser fixtures covered cancellation, email confirmation and return to sign-in on desktop and narrow screens in both themes.

## Upgrade and recovery

Stop writers, back up PostgreSQL and the journals together, then run `pnpm db:migrate`. Migration 0056 clears the derived Workbench search index so Concord can rebuild it with author IDs. Search results can be incomplete during the rebuild. Running the migrator twice on a populated 0055 fixture preserved the administrator's name, active status and workspace role. Fresh setup also passed.

Account deletion is permanent. It ends the user's ability to recover deleted personal workspaces. Git commits and journal records keep their original data. Restore a consistent database and journal set that includes all deletions. Keep the installation closed if a deleted account can sign in or a reader sees the former identity.
