# 12: Enforce private repository access

**What to build:** Check individual Git host access as well as Concord rights on reads, indexing and publication. Revoke cached and derived access on loss or uncertainty.

**Blocked by:** 11: Connect an existing project

**Status:** completed

Private pilot | [Local acceptance](../spec.md#testing-decisions)

- [x] Test a user with only Concord rights, one with only provider rights and one with both. Only the last can read protected source, search results and derived evidence.
- [x] Revoke access or make verification unavailable during indexing and publication. Block dependent work and cached reads immediately without exposing names or paths.
- [x] Restore verified access and keep independently authored drafts usable during the outage. Shared service credentials never substitute for individual proof.
- [x] Verify the affected workflow on premises without hosted credentials. Record regression coverage, upgrade impact and any migration or recovery steps. Stop on lost data, changed access or feature lockout.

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

An edited legacy draft or one without a reliable creation audit needs verified access. Do not mark it independent by hand. Restore the original host and account permissions to recover it. Work that combines sources, including publication, still needs proof for the full workspace. A new host cannot authorize old evidence. Personal linking requires the API.

## Installation rehearsal on 2026-12-14

The [installation rehearsal](01-protect-current-installs.md) passed for the upgrade from the production revision and for a fresh installation. Both projects used rootless Podman, PostgreSQL 19 Alpine, Forgejo 17.0.3 and a local model on internal networks without hosted credentials.

```sh
CONTAINER_ENGINE=podman bash scripts/install-upgrade.sh \
  58f342efbf2d4a69c2ef99b3d72d463519ca7cd9 \
  5025fe548065811fe59a320cf1138830b73c82d0
```

Each local build used its own Git archive and frozen lockfile with Node 26 Alpine and pnpm 10.33.2. The web builds omitted optional ACP downloads. The script checked the source and revision labels on all eight images. The SHA-256 digests below identify the local builds.

| Image  | Production source                                                  | Candidate source                                                   |
| ------ | ------------------------------------------------------------------ | ------------------------------------------------------------------ |
| API    | `35333e19279ef3d8bd6b93188f477e030ed72d5572330f34e67a23d1ba0b9395` | `78e774989a88f0dab1aec8f80933e0bdf7a30d35d100cd914de3738ffb38f68b` |
| Worker | `d964a605351a3677a3f49588a040a6de64b4cc29f0297a22ca555a60808c7450` | `6cdfaa083ba187c9166c1b148fc29d0ea2e005f2cffae12ba4033541e14f3b9b` |
| Runner | `c569e56b00e02a3796623d59a0474867cf07c58c32b3f9f21a0dbfbcabe2deb0` | `cabddb41af9bff9bce735810b727abf334a2426ff1fde7f2be849771b5d67e6e` |
| Web    | `0e9cfd7a56c3deefe408a2e759ee55a6543968cca7847df9555f74c66bfeb09d` | `3c17d89a41c4e992a80d0bce51df83701a2369bc76f717b0f74eddd712aebe66` |

The upgrade reused the settings, keys and volumes. The administrator and engineer retained their IDs, roles and actions. The draft preview hash, pending Structured question and Runner grant matched the baseline. The Schedule had zero Runs before worker dispatch.

Both installations denied anonymous signup, outsider access and answer replay. The bundled Runner published the draft at `9208b040` after upgrade and `077f79a4` on the fresh installation. Git HEAD and the file contents matched each publication. After restart each project retained the original access and grant, one answer attributed to the engineer and one completed Run: `133a31be` after upgrade and `167a791d` on the fresh installation.

Compose removed both projects and their volumes. The rehearsal covered the bundled repository. Live provider and guest qualification remain separate. No production installation changed.
