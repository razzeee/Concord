# 01: Protect current installs

**What to build:** Capture sign-in, permissions, draft publication, pending questions, Schedules and bundled execution before and after a disposable upgrade. Deny hosted network access.

**Blocked by:** None

**Status:** completed

Private pilot | [Local acceptance](../spec.md#testing-decisions)

- [x] Start the previous release with disposable volumes, an administrator, a member, a linked repository, a draft, a pending Structured question and scheduled work. Record the baseline.
- [x] Upgrade with unchanged settings, keys and volumes while blocking Concord-operated endpoints. Compare access, publish the draft and answer the question once. Verify one Run and the original Runner grant.
- [x] Exercise a fresh private installation too. Fail the check on unexpected signup, lost state or duplicate work. Leave real deployment to the installation owner.
- [x] Verify the affected workflow on premises without hosted credentials. Record regression coverage, upgrade impact and any migration or recovery steps. Stop on lost data, changed access or feature lockout.

## Comments

The release operator needs the previous and candidate Git commits and their local GHCR images. Run `bash scripts/install-upgrade.sh PREVIOUS_SHA CANDIDATE_SHA` with both full hashes. The script checks the source and revision labels and prints the image digests. It creates two disposable Compose projects on internal networks without published ports. It reads each revision's Compose files, generates local keys and removes the projects and volumes on exit.

Local rehearsal on 2026-12-14 with Linux, rootless Podman 6.2.1 and Compose 5.8.1. The default services used PostgreSQL 19 Alpine, Forgejo 17.0.2 and a local model fixture. The web container needed a writable `/run` for the Nginx PID file. Both historical workers needed their existing `RUNNER_VERIFICATION_TOKEN` for Schedule dispatch. The fixture supplies it only to workers that read it.

```sh
CONTAINER_ENGINE=podman bash scripts/install-upgrade.sh \
  653c60b2c828f7be76e53c5ffe7c50e3043b6c43 \
  22834fa65d96568d85078f7e850a80ed33ae39bd
```

| Image  | Previous SHA-256                                                   | Historical candidate SHA-256                                       |
| ------ | ------------------------------------------------------------------ | ------------------------------------------------------------------ |
| API    | `3a5ebd8fc8254b7def6deda569934e86e76fac8d112bb8a502b28d4a584b0bf3` | `9b634a1bf38dc191ff15aa447d61be1b61d94304c047faf90e7c21a17a034713` |
| Worker | `7bc37452109727ae5c8a695482d5a765325920f344a61fbff2972b40736b726e` | `c567781faf4f5870774a506f06e8a37965f4739d214700f234a36e7f05576e1b` |
| Runner | `e30f91b4ece7efe6892f58ce29c6e74a2e6b5bb50a0fd5a9108700d93f879ded` | `b2f7c9149baae86cf88618fc843daf964719e960b9b4f0ab33214e3e3ae272cb` |
| Web    | `763be1eebeeb335cd34f0bc6bc5672d37b8e20a82a60a85025783c5d491ec778` | `b60f4f326cdaf3296e1ca581cb4dd8920aab62dbb8d90449bfe57e65b2f1fe92` |

The SHA-256 checksums of the API server source in both images, the previous schema and the candidate migration `0006_workbench_application_repositories` matched their Git revisions.

After migration and before worker dispatch, the administrator and engineer signed in again with their original IDs, roles and actions. An unrelated user could not read the thread. Anonymous signup and registration requests created no accounts. The draft preview hash, command grant and pending task matched the baseline in thread `f9a4f518-40ed-43e4-8df1-91d1d11590d1`. Schedule `ee370af1-6565-4e97-9720-e016c134f66a` still had zero Runs.

The rehearsal in `85599c2d` passed on both the upgraded project and a fresh `22834fa6` project. The Runner published the draft to Git at `a8499538` and `ba6ba8d2` respectively. The check read the published file and matched Git HEAD to the API revision. Each project rejected an outsider's answer and a replay by the engineer. After restart each retained one attributed answer, one completed Run and the original grant. The model received one answer and one Schedule request per project. Compose removed both projects and their volumes.

The labels and Git ancestry do not establish which release the installation owner deployed. Preflight for `3cee112e` stopped before startup because the API image was missing. The host had 7.5 GB free. Repeat with the confirmed release and candidate images before promotion. The check covers bundled repository operations and a saved thread command grant. It does not qualify KVM commands.

The test adds no application migration. Before a real upgrade, the installation owner must drain workers and preserve the matching database, keys, volumes and journals. Stop on changed access, missing work, duplicate effects or failed health checks. Follow [upgrade and rollback](../../../docs/reference-recovery.md#upgrade-and-rollback) and reconcile later writes and uncertain operations before restarting execution.

### Local acceptance on 2026-12-14

The installation owner confirmed `58f342efbf2d4a69c2ef99b3d72d463519ca7cd9` as the production revision. The upgrade and a fresh installation both passed with candidate `9708b6d88b01ee26c06ef465b1f2bcdb15fec6c5`.

```sh
CONTAINER_ENGINE=podman bash scripts/install-upgrade.sh \
  58f342efbf2d4a69c2ef99b3d72d463519ca7cd9 \
  9708b6d88b01ee26c06ef465b1f2bcdb15fec6c5
```

GHCR denied manifest access. The following SHA-256 digests identify local builds under the tags that Compose expects. Both builds used separate Git archives, Node 26 Alpine and a shared frozen pnpm 10.33.2 dependency layer. Nginx 1.30 Alpine served each revision's web build without the optional ACP downloads. The API and worker source checksums matched each revision's `platform-extensions.ts` and `service.ts`. The release operator still needs to qualify published images and hosted staging. The installation owner retains responsibility for production verification.

| Image  | Production source                                                  | Candidate source                                                   |
| ------ | ------------------------------------------------------------------ | ------------------------------------------------------------------ |
| API    | `32aa726030c12931fa881c057b2f303db248d9872bdb1676cd8807ed0ab5384e` | `d09d93dfd569ee734442ce92f8f5da63b0116e7750e88bb05c75887c657f4454` |
| Worker | `b92bdfa004f66a637b028e6be57513abfde4cdbaae585d70168ad8c22f2d272a` | `8a285c8d80544e54cf47798b058222857baa99c31a53ee0fc7f511036ed71725` |
| Runner | `0a53146cc928931ad24daf610569a241e1ad05d57d54174dca3e50fb3dae6848` | `a262d8cb449b65232caeb8e428e895ef746e7349b64a1fd3613ae26aa4615ab9` |
| Web    | `430e83c5a77786a716635850891e88d3b76e9490357e31385cf7123077d5f06b` | `d8221f8b55d0066655605a5a9d95f99e2a6dfb52e845fd06adc400f8cdc7c770` |

The default services ran on Linux with rootless Podman 6.2.1, Compose 5.8.1 and a local model. Preload PostgreSQL 19 Alpine and Forgejo 17.0.3 before running with pulls disabled. The first database startup passed the socket health check before PostgreSQL accepted TCP connections. The API migration failed with `ECONNREFUSED`. Compose and the fixture now check TCP readiness. Neither revision requires a schema change for this upgrade.

The upgrade reused the settings, keys and volumes on an internal network without hosted credentials. The administrator and engineer signed in with the same IDs, roles and actions. Thread `14ed9e02-d33a-4e1c-a337-347091fc0b5c` retained its pending Structured question and command grant. The draft preview hash matched. Schedule `3e8db479-7fbb-4fe1-9abd-c91815c711b9` had zero Runs before worker dispatch.

The bundled Runner published the draft at `711ffde4` after upgrade and `551afefd` on the fresh installation. Both Git revisions and file contents matched the expected publication. Both projects denied anonymous signup, outsider access and answer replay. After restart each retained the original grant, one answer attributed to the engineer and one completed Run: `c5d68fd2` after upgrade and `e3bed219` on the fresh installation. Compose removed both projects and their volumes.
