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
| `runner-cache`: checkout, command sources, journals and receipts                                                       | Runner operator             | [Verify the restored command journals](runner-host.md#upgrade-or-restore) before allowing dispatch.                                                   |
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

For command guests, restore the entire `RUNNER_CHECKOUT_ROOT` from the same
stopped interval as PostgreSQL. Include `command-state`, `command-runtime`,
`command-sources`, locks and SQLite sidecars. Older deployments used bind
mounts outside `runner-cache`. Restore those separately. Keep the trusted
image and digests with the deployment configuration. Run the
[journal check](runner-host.md#upgrade-or-restore) before starting dispatch.
Never initialize a fresh journal to replace missing replay records.

For a reproducible drill with disposable services, run `pnpm build`, then
`bash scripts/reference-recovery-test.sh`. It creates separate source and
restore volumes, ephemeral signing and encryption keys, PostgreSQL 17 and 15,
Forgejo 11 and Penpot 2.19.5. It reads a mapped snapshot and both frozen
command archives using their restored database references. It checks the
restored connector credential, and stale evidence through the Concord API
after the real Git ref changes and then becomes unavailable. A local model asks a
structured question before backup. After restore, a second workspace member
answers through the scoped Workbench API. The drill reopens the thread and
checks the answer, its audit attribution and the single resumed reply. It removes its
own containers, networks, keys and volumes on exit. This drill does not grant
permission to run restored jobs or switch live traffic.
