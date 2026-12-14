# 12: Enforce private repository access

**What to build:** Check individual Git host access as well as Concord rights on reads, indexing and publication. Revoke cached and derived access on loss or uncertainty.

**Blocked by:** 11: Connect an existing project

**Status:** ready-for-agent

Private pilot | [Local acceptance](../spec.md#testing-decisions)

- [x] Test a user with only Concord rights, one with only provider rights and one with both. Only the last can read protected source, search results and derived evidence.
- [x] Revoke access or make verification unavailable during indexing and publication. Block dependent work and cached reads immediately without exposing names or paths.
- [x] Restore verified access and keep independently authored drafts usable during the outage. Shared service credentials never substitute for individual proof.
- [ ] Verify the affected workflow on premises without hosted credentials. Record regression coverage, upgrade impact and any migration or recovery steps. Stop on lost data, changed access or feature lockout.

## Local checks on 2026-12-14

The first tests exposed private repository names through the shared account and allowed work to continue after personal access changed. The first upgrade test also returned 404 for an existing connection before activation.

With disposable PostgreSQL 17 and local Git adapter fixtures, 16 API tests and 73 worker tests passed. The focused cases cover membership alone, provider access alone, both permissions, cached file and symbol search, event stream closure, revocation during preview and indexing, and loss of write permission before publication. An actorless private index job stopped before reading the snapshot. A retry indexed the snapshot after relinking. During a provider outage the author listed, opened and edited an independent draft. The adapter and architecture run passed 95 tests.

The follow-up started from `89936a64`, which includes `1202fe9b`. On Linux with Node 24.22.0, local Git fixtures and disposable PostgreSQL 17 Alpine, 47 focused API and worker tests and seven architecture tests passed. The PostgreSQL image digest was `sha256:aa90e97ee862e558111d34cfb8b2c4bec768c2b039fb791341686928560263b3`. The auth, API and worker type checks passed.

```sh
pnpm exec vitest run --no-file-parallelism apps/{api/src/app,worker/src/service}.test.ts -t 'legacy access stays|private source reads|shared Git access|synchronization checks the selected|revoking a personal account|publication stops|application indexing|context indexing|repository synchronization|Forgejo|artifact collection|code mention|organization role|organization workspace|project setup'
pnpm exec vitest run scripts/architecture.test.mjs
```

Activation first succeeded without checking an inherited member. It now rolls back until that member proves access. Removing the Organization role stopped delivery. An unrelated historical source first blocked published context, file search, symbol mentions, synchronization and indexing. Each now checks the recorded source. Revocation still blocked the protected results. A public context remained readable when the personal account failed verification. After a host change, an administrator linked a new personal account and selected a new application. The same numeric repository ID on the new host did not unlock the previous index.

The author’s legacy draft first disappeared after revocation. The fixture used the default provenance value from migration 0048. Activation recovered an untouched product draft with a matching creation audit. The author could list, read and edit it after revocation. A second draft with a source draft in its audit stayed hidden.

## Upgrade and recovery

Migration 0048 inventories legacy sources separately. It activated none of the three upgrade fixtures. The managed connection stayed outside the inventory. The other two retained their connections. The operator check reported one known repository ID and one unresolved ID without printing paths or credentials.

1. Back up the installation and stop writes during the upgrade. Keep the previous images. With the installation database and repository encryption key configured, run `node packages/auth/dist/activate-repositories.js check` after the build and migration. A nonzero exit blocks admission. Check the inventory against the original installation.
2. Confirm the Git host, generation and immutable repository IDs against the provider and historical records. If the ID is zero, match the source ID to its record in `legacy_repository_sources` locally. Stop if the original identity cannot be proved. A URL can be reused.
3. Each member links their own account through `PUT /api/workspaces/:workspaceId/git-forge/personal` on the configured HTTPS host. Use `DELETE` on the same route to unlink. The shared account cannot prove individual access.
4. On a disposable copy, run `node packages/auth/dist/activate-repositories.js activate WORKSPACE_ID FORGE_ID GENERATION SOURCE_ID:REPOSITORY_ID`. Supply one mapping per unresolved source and omit known IDs. Activation checks the selected host, repository IDs, clone URLs and each participant's access in one transaction. Include both Direct assignments and Inherited access. Missing proof or an incorrect ID rolled back the test activation. Correcting the mapping and linking the accounts allowed activation. Recheck access and run `check` again.
5. Before activation, a failed rehearsal can return to the previous images with the additive schema. After activation, keep the access checks in place. Restore the original host and individual permissions or relink the account. Verify access before resuming work. Never clear source records to regain access.

## Open before admission

Keep the pilot closed pending the [installation rehearsal](01-protect-current-installs.md). No new migration is needed. Stop if the rehearsal changes access or loses work. An edited legacy draft or one without a reliable creation audit needs verified access. Do not mark it independent by hand. Restore the original host and account permissions to recover it. Work that combines sources, including publication, still needs proof for the full workspace. A new host cannot authorize old evidence. Personal linking requires the API. Live provider and guest qualification remain separate. No production installation was changed.
