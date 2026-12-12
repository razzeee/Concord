# Back up and restore the reference Compose deployment

Back up the environment and local named volumes during one stopped interval. A Workbench thread with a pending question needs both its PostgreSQL record and its execution journal. Back up external databases, object stores, Git hosts, and dedicated command hosts separately.

Run `scripts/reference-recovery.sh` on Linux as the deployment owner, with the original container engine and user namespace. For local Podman volumes, set `CONTAINER_ENGINE=podman`. The default is Docker. Pin `RECOVERY_IMAGE` to a trusted local image digest with GNU tar and POSIX ACL support.

Record the release commit, Compose project, image digests, profiles, and volume driver. Use the same image versions and architecture for the first restored boot, including the PostgreSQL major versions.

| State                                                                                                                  | Owner                       | Restore verification                                                                                                                                  |
| ---------------------------------------------------------------------------------------------------------------------- | --------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `postgres-data`: identities, encrypted credentials, drafts, mappings, audit, sessions, outbox, evidence references     | Concord database operator   | Sign in; inspect a retained draft, mapping, session, audit event and pinned evidence.                                                                 |
| `artifact-data`: Penpot snapshot documents, frozen command worktrees and retained outputs under `CONCORD_ARTIFACT_DIR` | Concord deployment operator | Follow a pinned design mapping and a command request. Compare the snapshot and both capture archives with their recorded sizes and SHA-256 checksums. |
| `forgejo-data`: Forgejo database, context and application repositories, reviews                                        | Forgejo administrator       | Inspect a restored review and run `git fsck --full` on its repository; verify pinned commit IDs.                                                      |
| `penpot-db` and `penpot-assets`: design data and corresponding files                                                   | Penpot administrator        | Open a known design and read a referenced asset. Both volumes must be present when Penpot is enabled.                                                 |
| `worktree-data`, `agentsview-data`: uncommitted work, conversations and views                                          | Workspace operator          | Reopen a retained thread and compare its edits and conversation.                                                                                      |
| `runner-cache`: checkout and execution receipts                                                                        | Runner operator             | Reconcile outstanding commands against recorded receipts before allowing dispatch.                                                                    |
| Deployment environment: connector encryption key, signing keys, service configuration                                  | Installation administrator  | Verify a restored connector authenticates without printing its credential. Escrow secrets supplied outside this file separately.                      |

Keep two independent copies and offline recovery keys. A suggested retention period is seven daily and four weekly bundles, plus the last verified pre-upgrade bundle. Verify a replacement before expiring a whole bundle.

## Backup

Drain jobs, resolve in-flight commands, stop incoming traffic, and disable
automatic restarts and external writers. Stop all services, including the
optional Penpot profile, without removing volumes (`docker compose --profile
penpot stop`). Keep the project stopped until backup exits. The script checks
for running containers before and after copying; it cannot fence other
operators or direct host writes. Supply the actual deployment environment file.
Stop AgentsView if enabled. Backup includes every workspace index for the
project and the legacy shared index if present.
Confirm custom Compose overrides do not add unlisted volumes or bind mounts.

```sh
bash scripts/reference-recovery.sh backup concord /backups/concord-2026-11-29 \
  /secure/concord.env "$RECIPIENT_FINGERPRINT" "$SIGNER_FINGERPRINT"
```

Each tar stream and the environment file are encrypted to the recovery
recipient. A detached signature binds the names and SHA-256 checksums of all
ciphertexts. The final directory appears only after signing. Export the
signer's public key to a separately trusted keyring (`gpg --export
"$SIGNER_FINGERPRINT" > backup-signers.gpg`). Keep the corresponding recipient
private key off the installation. Resume the source only when appropriate.

## Restore drill

Use a separate host or unused Compose project with **no existing volumes**.
Keep it isolated from external connectors, users, and command infrastructure.
The script verifies the signature and complete inventory before creating any
volume. It refuses existing destinations, removes volumes it created on a
handled failure, and never launches the restored services. After an unclean
host shutdown discard the incomplete drill project or use a fresh name.

```sh
bash scripts/reference-recovery.sh restore concord_drill /backups/concord-2026-11-29 \
  /secure/drill.env /secure/backup-signers.gpg "$SIGNER_FINGERPRINT"
```

Inspect the recovered environment before starting Compose: choose unused ports
and the drill project's name, preserve encryption keys, and ensure absolute
paths still resolve. Older bundles containing `minio-data` restore that volume
for use with their original release; restoring does not convert it to local
artifact storage. For the current release, start PostgreSQL and Forgejo
with the recovered volumes. Start Penpot if it was enabled. Mount `artifact-data`
at the configured artifact directory before starting Concord. New backups preserve
access and default ACLs. For older archives made without ACL support, reapply
the [artifact directory permissions](runner-host.md#command-service-configuration)
to restored directories and files before enabling a distinct runner UID.
Verify both service UIDs can read existing artifacts and write new ones. Check
the table above before enabling workers. Inspect queued jobs and command
receipts, reconcile with external systems, then enable synchronization.
Confirm a changed upstream revision marks the old evidence stale and an
unavailable source retains the last snapshot. Record the script's elapsed
time, service readiness time, checksums and pinned revisions compared,
unresolved work, operator actions, and time to restore traffic.

## Upgrade and rollback

Before upgrading, record each open Workbench thread ID, parked task ID,
Schedule ID and next occurrence in UTC. Record the pinned Git revisions and
artifact checksums. For each uncertain write, retain the original operation,
arguments, repository and source generation with the request ID. The digest
alone cannot reconstruct a request.

Block ingress and drain the deployment. Stop the worker first. Use the same
project, environment and profiles as the running installation.

```sh
docker compose stop worker
docker compose exec -T postgres psql -U concord -d concord -c \
  'SELECT id, thread_id, actor_id, created_at FROM workbench_forge_requests WHERE receipt IS NULL'
docker compose --profile penpot stop
```

Take the [cold backup](#backup). Keep the old images and configuration.
With traffic still blocked, select the candidate images and start only the
stores. Check the migration exit status before starting the API. The API also
checks for pending migrations on startup.

```sh
docker compose up -d --wait postgres forgejo
docker compose run --rm --no-deps api node packages/database/dist/migrate.js
```

If the migration fails or a journal, revision or artifact differs, stop the
candidate. Save its logs and volumes. Follow the [restore drill](#restore-drill)
with a fresh project and the pre-upgrade bundle. Start the previous release
against the restored stores. Never point the old API at the migrated database.
If anyone wrote data after backup, keep both projects offline until you have
accounted for those changes and any external effects.

On either path, restore optional services and check runner receipts first.
Start `docker compose up -d --wait runner api` behind the traffic block.
Open the original threads and check the pending tasks and Schedule history.
Run the pending request query again. For each Forge issue or comment, look for
exactly one `concord-request:<requestId>` marker in the original repository.
If the reservation is absent, the marker is missing or ambiguous, or the host
cannot attribute a CI retry, keep dispatch paused and ask the forge
administrator to resolve it. A new request ID can repeat the write.
Only for a matching reservation and marker, repeat the Workbench operation
with the same actor, thread, arguments and request ID. Check that the receipt
now identifies the original remote item and the remote count stayed the same.

Only after reconciliation, run `docker compose up -d --wait worker`.
Compare each due occurrence with its Run history and check each answered task
for one attributed response. Stop the worker again if counts disagree.
Reopen traffic only after the deployment owner accepts the results.

## Disposable rehearsal

Use a full Git checkout with the workspace dependencies installed. The drill
builds the prior revision at `e21bc3c9` with the same dependencies as the
candidate. It needs GNU tar, ACL tools, GnuPG and enough temporary space for
both builds and the backup.

```sh
pnpm build
CONTAINER_ENGINE=podman RECOVERY_IMAGE=docker.io/library/postgres:17 \
  bash scripts/reference-recovery-test.sh
```

The script uses disposable PostgreSQL 17 and 15, Forgejo 11 and Penpot 2.19.5.
It prints the identities and counts before migration, discards a successful
Forgejo response before Concord saves the receipt, then stops the upgraded
project before dispatch. It restores the signed bundle to a new project,
opens the parked Structured question on the previous release and upgrades
again. A second member answers through the scoped Workbench API. The script
calls the Schedule worker handler twice at the same occurrence and dispatches
through the internal API. It verifies the restored connector, design document,
command archives and Git revision, then checks stale evidence after a ref
change and source outage. It removes its projects and keys on exit.

This local exercise does not qualify the release staging deployment. Repeat
the procedure there with the intended images, worker service, queue delivery
and traffic controls. Record the revision, timings, evidence and operator
decision before approving a cutover.

### Local rehearsal on 2026-12-12

On rootless Podman 6.2.1, the drill upgraded `e21bc3c9` at migration `0026`
to `065aa33d` at `0028`. Backup took 10 seconds. Restoring nine volumes
and the environment took 11 seconds, excluding service startup. The old API
reopened the parked task at `0026` before the second upgrade.

| Before upgrade                                                                                          | Observed after recovery                                                                                   |
| ------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| Workbench thread `0b8c26b6-d6cc-4f0e-853a-d5a68e55fff3`, task `12` pending                              | One attributed answer, one resumed reply and no pending question.                                         |
| Schedule `4cf3a31a-4f6b-4e2d-b1bd-15da802b4430`, occurrence `2026-12-12T17:22:02.189Z`, zero Runs       | Run `fee84203-53d3-4b9e-82be-93fec8723683` completed once. A second sweep dispatched nothing.             |
| Request `faf2a617-bc45-4a8d-8790-5fc1064bb1d4`, no receipt, one remote Forge issue                      | Both releases recovered the receipt for issue number 1. The repository still had one issue after restart. |
| Git revision `c88a067fd0c0771c39518ed1c6235a66261fd85e`, command `f84d3d55-0af2-4079-8549-2f15dcb780e3` | Git passed `fsck`. Both releases read the original base and worktree archives and mapped design document. |
