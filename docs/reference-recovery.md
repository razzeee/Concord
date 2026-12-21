# Back up and restore the reference Compose deployment

Back up the environment and local named volumes during one stopped interval. A Workbench thread with a pending question needs both its PostgreSQL record and its execution journal. Back up external databases, object stores, Git hosts, and dedicated command hosts separately.

Run `scripts/reference-recovery.sh` on Linux as the deployment owner, with the original container engine and user namespace. For local Podman volumes, set `CONTAINER_ENGINE=podman`. The default is Docker. Pin `RECOVERY_IMAGE` to a trusted local image digest with GNU tar and POSIX ACL support.

Record the release commit, Compose project, image digests, profiles, and volume driver. Use the same image versions and architecture for the first restored boot, including the PostgreSQL major versions.

| State                                                                                                                 | Owner                      | Restore verification                                                                                                                                  |
| --------------------------------------------------------------------------------------------------------------------- | -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `postgres-data`: identities, encrypted credentials, drafts, mappings, audit, sessions, outbox, evidence references    | Werkli database operator   | Sign in; inspect a retained draft, mapping, session, audit event and pinned evidence.                                                                 |
| `artifact-data`: Penpot snapshot documents, frozen command worktrees and retained outputs under `WERKLI_ARTIFACT_DIR` | Werkli deployment operator | Follow a pinned design mapping and a command request. Compare the snapshot and both capture archives with their recorded sizes and SHA-256 checksums. |
| `forgejo-data`: Forgejo database, context and application repositories, reviews                                       | Forgejo administrator      | Inspect a restored review and run `git fsck --full` on its repository; verify pinned commit IDs.                                                      |
| `penpot-db` and `penpot-assets`: design data and corresponding files                                                  | Penpot administrator       | Open a known design and read a referenced asset. Both volumes must be present when Penpot is enabled.                                                 |
| `worktree-data`, `agentsview-data`: uncommitted work, conversations and views                                         | Workspace operator         | Reopen a retained thread and compare its edits and conversation.                                                                                      |
| `runner-cache`: checkout, command sources, journals and receipts                                                      | Runner operator            | [Verify the restored command journals](runner-host.md#upgrade-or-restore) before allowing dispatch.                                                   |
| Deployment environment: connector encryption key, signing keys, service configuration                                 | Installation administrator | Verify a restored connector authenticates without printing its credential. Escrow secrets supplied outside this file separately.                      |

Keep two independent copies and offline recovery keys. A suggested retention period is seven daily and four weekly bundles, plus the last verified pre-upgrade bundle. Verify a replacement before expiring a whole bundle.

## Workspace discovery

Leave `WERKLI_FEDERATION` unset during the hosted pilot. Fresh installations
and upgrades default to off. Before enabling discovery on a self-hosted site:

1. Set `WEB_ORIGIN` to the canonical HTTPS origin without a trailing slash.
   Route `/.well-known/webfinger` and `/api/` to Werkli. Restrict access to
   the web port to your TLS proxy. Have it overwrite `Host` with the public
   host and `X-Forwarded-Proto` with `https`. Never accept these values from
   the client.
2. Set `WERKLI_FEDERATION_PROXY` to the exact IP address of the last proxy
   that connects to the API. In the reference Compose deployment, read the
   address after `web` starts and repeat this step whenever Compose recreates
   `web`. Save the address in the deployment environment.

   ```sh
   docker inspect -f '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' "$(docker compose ps -q web)"
   ```

3. Keep `WERKLI_FEDERATION=off` and recreate the API to apply the origin and
   proxy settings. A restart keeps the old environment. Reload Nginx so it
   resolves the new API address.

   ```sh
   docker compose up -d --wait --no-deps --force-recreate api
   docker compose exec -T web nginx -s reload
   ```

4. Visit workspace settings through the public host as a Product workspace
   administrator. Check the HTTPS origin and trusted proxy under Fediverse
   discovery. A failed check blocks activation. Only after both checks pass,
   set `WERKLI_FEDERATION=self-hosted` and repeat both commands in step 3
   with discovery enabled.
5. Have a maintainer choose a permanent handle in a Public workspace and
   enable discovery. From outside the proxy, request
   `/.well-known/webfinger?resource=acct:roads@example.org` with the actual
   handle and domain. Fetch the self link with `Accept: application/activity+json`.
   Check its ID and public key. Repeat WebFinger with the actor URL as the
   resource and check the account alias.

The database stores encrypted signing keys and reserved handles, including
retired handles. Protect the backup and escrow `REPOSITORY_ENCRYPTION_KEY`
separately. Never print decrypted keys. Keep an independent record of handle
reservations, actor URLs and public key fingerprints. Before restoring traffic,
reconcile that record with the restored database, including reservations
made after the backup. Keep discovery off if any reservation is missing.
Restore the same origin and encryption key. Repeat the checks above behind
an isolated proxy and compare the IDs and public key fingerprints. Stop
on any mismatch and recover the original records and key before reopening.

## Workspace deletion records

Keep a current, independently protected copy of the deletion records outside the
backup set. Refresh it after every deletion and recovery. Keep expired IDs for
as long as any older backup exists.

```sh
psql "$DATABASE_URL" -X -c '\copy workspace_deletions to stdout csv header' > deletions.csv
```

Before reopening a restore, start only PostgreSQL, apply migration 0054 and
verify that the export covers the last accepted deletion and recovery. Stop if the export
is missing or stale. With the API and workers stopped, run:

```sh
psql "$DATABASE_URL" -X -f scripts/apply-workspace-deletions.sql < deletions.csv
```

Replay rolls back if the backup contains a deletion missing from the export
or newer than its entry. Check the export and audit history. For each confirmed
recovery, restore `workspaces.archived_at` from `workspace_deletions.archived_at`
and remove that workspace's deletion record in the same transaction. Stop if
you cannot verify the recovery. Rerun replay until it succeeds.

Verify ownership and the reconciled records before you purge expired workspaces:

```sh
psql "$DATABASE_URL" -X -c 'SELECT purge_deleted_workspaces()'
```

Keep the API and workers stopped until then. Check pending jobs, external writes and command
journals separately. Never start an older reader that ignores deletion records.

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
at the configured artifact directory before starting Werkli. New backups preserve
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

## Concord cutover

Run this once for the original Compose installation with PostgreSQL 19 and local socket trust. Keep the Compose project name, volume names, mount paths and public origin. A different project can start with empty volumes. Keep the old Compose files and `.env` offline with the old release.

1. Ask users to save edits now and reload each open tab after the upgrade. Pause webhook senders and Personal runners. Record the workspace count with `docker compose exec -T postgres psql -U concord -d concord -c 'SELECT count(*) FROM workspaces'`. Follow [Upgrade and rollback](#upgrade-and-rollback) through the cold backup with the old files. Use `-U concord -d concord` for the pending request check.
2. Verify the backup and the existing `postgres-data` volume. With traffic blocked, run `docker compose up -d --wait postgres` using the old configuration. If `CONCORD_DB_PASSWORD` is absent or uses the old default, run `docker compose exec postgres psql -U concord -d postgres`, then `\password concord`. Store a fresh `openssl rand -hex 32` value in the password manager for the next step. Use SCRAM authentication.
3. Run the candidate's [rename script](../scripts/rename-concord.sql) with the old Compose files:

   ```sh
   docker compose exec -T postgres psql -X -U concord -d postgres < scripts/rename-concord.sql
   docker compose stop postgres
   ```

   The script uses a temporary local superuser to rename the database and its owner together. Check for the final `DROP ROLE`. On any error, stop and restore the cold backup before retrying.

4. In a private copy of `.env`, rename each `CONCORD_` setting to `WERKLI_`. Check for duplicate keys and update variable references in overrides and service environments. Preserve all secret values, including the repository encryption key. Set `WERKLI_STORAGE_PREFIX=concord` to keep the original mount paths. Set `WERKLI_DB_PASSWORD` to the current password and `WERKLI_IMAGE_TAG` to the candidate commit. Remove the old image prefix override or point it at the matching Werkli images. Install the candidate Compose files and the edited `.env` with mode 600.
5. Run `docker compose pull api worker runner web` and `docker compose up -d --wait postgres`. Compare `docker compose exec postgres psql -h 127.0.0.1 -W -U werkli -d werkli -c 'SELECT count(*) FROM workspaces'` with the previous workspace count. If the counts differ, stop and follow the rollback procedure below.
6. On each Personal runner, back up device state and install the matching checkout and dependencies. Run `pnpm --filter @werkli/agents... build`. Update any CLI version pin to `3` and rename `CONCORD_RUNNER_MODEL*` settings to `WERKLI_RUNNER_MODEL*`. The [signed CLI upgrade](runner-devices.md#upgrade-the-linux-cli) alone leaves the old packages in place.
7. Rebuild and pin command guest images before restarting the runner. The runner now expects `/bin/werkli-command`, `/bin/werkli-secret` and `/bin/werkli-destination.mjs`. Browser checks use `/opt/werkli/browser-qa`. Update external commands to read `WERKLI_SECRET_FILE` and `WERKLI_DESTINATION_*`.
8. Replace the ACP executable and client settings with `werkli-acp` and `WERKLI_*`. Change Schedule senders to `X-Werkli-Timestamp`, `X-Werkli-Delivery` and `X-Werkli-Signature`. Keep existing signing keys and valid access tokens.
9. Resume [Upgrade and rollback](#upgrade-and-rollback) at the stores and schema migration. Use the same backup for rollback. When the API is ready, refresh MCP discovery for `werkli-mcp` and the `werkli` namespace. Users must sign in again because the session cookie changed.

## Upgrade and rollback

Check the current mount targets before replacing Compose files. If the runner uses `/var/lib/concord-runner`, add `WERKLI_STORAGE_PREFIX=concord` to the candidate `.env` and retain it on restore and future upgrades. Keep the Compose project and volume names. Verify with `docker compose config` that the runner, artifact and worktree mounts still use `/var/lib/concord-*`. Git worktrees and pending jobs can contain absolute paths. Fresh installations default to `/var/lib/werkli-*`.

For services outside Compose, set `WERKLI_WORKTREE_ROOT`, `WERKLI_ARTIFACT_DIR` and `RUNNER_CHECKOUT_ROOT` to the paths in use before restarting. Include temporary roots such as `/tmp/concord-worktrees` and `/tmp/concord-runner` if they hold active state. Follow the [runner host instructions](runner-host.md) to remount command secrets.

Before upgrading, record each open Workbench thread ID, parked task ID,
Schedule ID and next occurrence in UTC. Record the pinned Git revisions and
artifact checksums. For each uncertain write, retain the original operation,
arguments, repository and source generation with the request ID. The digest
alone cannot reconstruct a request.

Block ingress and drain the deployment. Stop the worker first. Use the same
project, environment and profiles as the running installation.

```sh
docker compose stop worker
docker compose exec -T postgres psql -U werkli -d werkli -c \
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
with a fresh project and the pre-upgrade bundle. Keep the previous worker
stopped until you reconcile Forgejo. Never point the old API at the migrated database.
If anyone wrote data after backup, keep both projects offline until you have
accounted for those changes and any external effects.

Before restarting the previous worker, check for Forgejo repositories created
after the backup. Compare the repository IDs, owners and exact
`werkli-workspace:<workspace ID>:<kind>` descriptions with the restored
workspace records. The old worker treats a Werkli marker as a name conflict
and can create a second repository. If the restored records lack a repository,
keep provisioning paused. Resume that job only on a compatible Werkli release
with its matching database schema. Verify that it reused the original
repository ID before reopening access.

On either path, restore optional services and check runner receipts first.
For command guests, complete the [offline journal check](runner-host.md#upgrade-or-restore)
before starting the runner.
Start the application behind the traffic block. On rollback, use the previous
release with the restored stores. Use the published `WEB_PORT`
from the deployment environment. The web health check probes API liveness,
so also check the web page and API readiness through Nginx.

```sh
docker compose up -d --wait runner api web
```

If the site uses discovery, keep ingress blocked and repeat steps 2 through 4
of [Workspace discovery](#workspace-discovery) after `web` starts. An upgrade
or rollback can change its IP address. Verify an existing handle as in step 5
through the isolated proxy.

```sh
curl -fsS "http://127.0.0.1:${WEB_PORT:-4180}/" -o /dev/null
curl -fsS "http://127.0.0.1:${WEB_PORT:-4180}/health/ready"
```

Keep traffic blocked and the worker stopped if any check fails.
Open the original threads and check the pending tasks and Schedule history.
Run the pending request query again. For each Forge issue or comment, look for
exactly one `werkli-request:<requestId>` or legacy `concord-request:<requestId>` marker in the original repository.
If the reservation is absent, the marker is missing or ambiguous, or the host
cannot attribute a CI retry, keep dispatch paused and ask the forge
administrator to resolve it. A new request ID can repeat the write.
Only for a matching reservation and marker, repeat the Workbench operation
with the same actor, thread, arguments and request ID. Check that the receipt
now identifies the original remote item and the remote count stayed the same.

Upgrade the API and worker together. They derive a Schedule dispatch token
from the same `REPOSITORY_ENCRYPTION_KEY`. A worker from the previous release
cannot dispatch to the new API. Keep `RUNNER_VERIFICATION_TOKEN` limited to
the runner and API as required by the [runner credential policy](runner-host.md#command-service-configuration).

Only after reconciliation and the readiness checks, run
`docker compose up -d --wait worker`.
Compare each due occurrence with its Run history and check each answered task
for one attributed response. Stop the worker again if counts disagree.
Reopen traffic only after the deployment owner accepts the results.

## Qualify published images

Run [Release qualification](https://github.com/razzeee/Werkli/actions/workflows/release-qualification.yml) on `main` after [publishing the images](https://github.com/razzeee/Werkli/actions/workflows/publish-images.yml). Enter the full 40-character commit SHA. The workflow accepts first-parent releases starting at `2494387b`. It checks the source and revision labels on all four images. It never deploys them.

The install job builds Concord at `de1a3ce6` locally on the Actions runner. It upgrades a populated installation to the published images, then starts a fresh project with the Werkli storage defaults. Separate jobs run the [recovery drill](#disposable-rehearsal), live Penpot tests, live Forgejo tests and desktop and narrow Playwright tests. Browser tests that require additional fixture variables keep their normal skip conditions.

The browser test links a personal account over HTTPS and checks that its private context repository appears in the picker. It publishes through a separate public repository on the disposable Forgejo instance. This run does not qualify private repository publication. At `2494387b`, the worker cannot process private review webhooks without an individual user's repository access.

Select **Include isolation and acceptance** only when a dedicated, ephemeral Linux x64 runner with the `werkli-kvm` label is available. Restrict its runner group to this workflow on `main`. Give the runner user Docker and KVM access, the [guest host tools](runner-host.md#qualify-command-guests), Chromium dependencies and the trusted `WERKLI_WORKBENCH_GUEST_DIR` and `WERKLI_WORKBENCH_GUEST_SHA256` values. The job starts its own disposable PostgreSQL service. A run without this job does not qualify command isolation.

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
It stops the previous release's worker, discards a successful Forgejo response
before Werkli saves the receipt and queues a `schedule-sweep` job for a due
one-off Schedule. The drill must resume within the 15-minute grace period.
It checks that the same job remains unclaimed with zero Runs before Forgejo
reconciliation on the upgraded project and on the restored previous release.
It reopens the parked Structured question and upgrades again.

A second member answers through the scoped Workbench API. The drill checks
the stored receipt before repeating the request after migration and restart.
It starts the worker with the restored encryption key and waits for pg-boss
delivery and Run completion. After restart it queues another sweep and checks
for duplicate dispatch. It verifies the restored connector, design document,
command archives and Git revision, then checks stale evidence after a ref
change and source outage. It removes its projects and keys on exit.

This local exercise does not qualify the release staging deployment. Repeat
the procedure there with the intended images, Compose service controls,
automatic sweep scheduling and blocked ingress. Verify web readiness and
authenticated worker dispatch. Record the revision, timings, evidence and operator
decision before approving a cutover.

### Local rehearsal on 2026-12-12

On rootless Podman 6.2.1, the drill upgraded `e21bc3c9` at migration `0026`
to `20d1941a` at `0028`. Backup took 9 seconds. Restoring nine volumes
and the environment took 7 seconds, excluding service startup. The old API
reopened the parked task at `0026` before the second upgrade.
Sweep `cde50480-e49c-49bd-9172-00a63f5b2c66` stayed unclaimed through both
upgrades and the restore. The worker completed it without a retry.
Replay `8491b4c2-6f70-4e33-ac19-61ce2532c60a` completed without another
HTTP dispatch.

| Before upgrade                                                                                          | Observed after recovery                                                                                   |
| ------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| Workbench thread `a1c577a0-eeb5-4774-bc2d-5e71dba1ba19`, task `12` pending                              | One attributed answer, one resumed reply and no pending question.                                         |
| Schedule `1abeff90-3391-4d80-888d-169805619f96`, occurrence `2026-12-12T16:40:10.300Z`, zero Runs       | Run `dd41f30f-6514-493d-9df0-0997586d7aa0` completed once. Replay retained the same Run and thread.       |
| Request `b3fdd414-f31c-4101-888c-10d2e07c6154`, no receipt, one remote Forge issue                      | The receipt for issue number 1 survived migration and restart. The repository still had one issue.        |
| Git revision `bf6d5b9287674454987eedddfea0a4a5a1d046d6`, command `91ebae7f-e224-4b9e-99cd-ec195c994d2c` | Git passed `fsck`. Both releases read the original base and worktree archives and mapped design document. |
