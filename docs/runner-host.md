# Runner host operations

For first-time setup, [enable sandboxed commands](runner-setup.md) on the Instance runner or [pair a Personal or Organization runner](runner-devices.md).

## Upgrade an older Compose installation

If the `runner` target at your pinned commit lacks `qemu-system-x86_64`, complete the [Compose upgrade](reference-recovery.md#upgrade-and-rollback) before enabling KVM. Choose a [published build](https://github.com/razzeee/Werkli/actions/workflows/publish-images.yml) that installs QEMU in the `runner` target.

After the cold backup, select the new images:

1. Download `compose.yaml` from the new commit. If `compose.override.yaml` is a copy of the old `compose.ghcr.yaml`, move it aside. Preserve any custom settings.
2. Keep your `.env` and set `WERKLI_IMAGE_TAG` to the new full commit SHA. Remove the old image override from `COMPOSE_FILE` if present. For an existing KVM deployment, replace `compose.runner-kvm.yaml` with the matching version. Keep the guest settings, credentials and journals.
3. Run `docker compose pull api worker runner web` to fetch all four matching images. Finish the upgrade and verify the standard installation.

## Stop Compose services before changing KVM access

Block traffic and drain jobs. Wait for cancellations and cleanup to finish. Stop the worker with `docker compose stop worker`, then run `docker compose stop web api runner`. Restarting `web` after the API lets Nginx resolve the new API address. Keep the runner volume, both journals, credentials and guest settings.

## Disable sandboxed commands

[Stop the Compose services](#stop-compose-services-before-changing-kvm-access). Remove `:compose.runner-kvm.yaml` from `COMPOSE_FILE` in `.env`. Run `docker compose up --no-build --wait runner api web` to recreate the runner without KVM access. Check that `docker compose exec api node scripts/runner-status.mjs` prints `Instance runner: runtime_not_provisioned`. Start the remaining services with `docker compose up --no-build --wait` before reopening traffic.

To re-enable sandboxed commands, [stop the Compose services](#stop-compose-services-before-changing-kvm-access) again. Restore the KVM override in `COMPOSE_FILE` and run `docker compose up --no-build --wait runner api web`. Check for `Instance runner: ready` before starting the worker and reopening traffic. Reuse the journals. Never run `fresh` again.

## Storage and deployment

Use one non-root runner on x86-64 Linux. It needs read/write access to `/dev/kvm`, QEMU, Git, GNU tar, coreutils, util-linux and e2fsprogs. Use a private, persistent `RUNNER_CHECKOUT_ROOT` on a filesystem that supports `flock`, SQLite and preallocation. Keep the runner and its keys off public networks.

Reserve 4 GiB free for each active command. Before boot the runner allocates a 1 GiB writable disk, a 1 GiB read-only base and, for commands with a context pin, a separate 1 GiB read-only context disk. Source preparation checks for another 8 GiB per target, 4 GiB per repository and 2 GiB free beyond reservations. The guest limits commands to one CPU, 512 MiB of memory, 128 processes and five minutes. Allow 1344 MiB of guest RAM for the browser image.

Supply the [guest directory and digests](runner-setup.md) on the runner. Obtain the digests independently of the files. The runner checks private copies before boot. Use a kernel with built-in virtio PCI, block and console drivers, ext4, devtmpfs and cgroup v2 controllers. Build the initramfs with [guest init](../tests/guest/init), the [command launcher](../tests/guest/command), the pinned Pi daemon and the executables you approve. Rebuild images that predate the writable checkout and `/inputs/context` mounts.

## Command service configuration

- Share `RUNNER_TOKEN` with API and worker. Set `RUNNER_SIGNING_KEY` to a separate base64 key of at least 32 bytes on worker and runner. `RUNNER_SIGNING_KEY_ID` defaults to `v1`. During rotation, the runner accepts previous keys through `RUNNER_SIGNING_KEYS_JSON`, a map from key ID to base64 key.
- Share a separate `RUNNER_VERIFICATION_TOKEN` of at least 32 bytes with the API. Set `INTERNAL_API_URL` on the runner. The API verifies the signed operation against PostgreSQL. Keep credentials and request bodies out of logs.
- Share `WERKLI_ARTIFACT_DIR` with the API and worker. Grant their service users read, write and traversal rights, including on new files. Keep this directory outside the guest. The default Compose services all use UID 1000.
- Use credential-free HTTPS repository URLs. For private HTTP servers set `RUNNER_TRUSTED_REPOSITORY_HTTP_ORIGINS` to a comma-separated list of exact origins. The runner rejects redirects. `RUNNER_ALLOW_LOCAL_REPOSITORIES` does not permit local paths for signed preparation.

## Fresh installation

For Compose, follow [Initialize and verify](runner-setup.md#initialize-and-verify). The status command reads `GET /capabilities`. If the runner reports `runtime_unavailable`, check the signing keys, journal binding, guest image, tools, capacity and KVM access.

After migrating PostgreSQL, run `node scripts/command-journal.mjs fresh` once as the runner user with `DATABASE_URL` and `RUNNER_CHECKOUT_ROOT` set. Only the offline journal command needs database access. A restart uses the existing journals. If initialization stops before the runner starts, run `verify`. If the runtime directory has not appeared yet, rerun `fresh` to finish publishing the journal. Keep any staged directories until verification succeeds.

## Upgrade or restore

When upgrading a guest that still uses `/bin/concord-command`, rebuild it with the matching Werkli checkout and pin the new digests before enabling commands. The runner checks `/bin/werkli-command` at startup in each guest. Rebuild browser guests with `--browser` to install the tools under `/opt/werkli/browser-qa`.

1. [Stop the Compose services](#stop-compose-services-before-changing-kvm-access). For other deployments, block traffic, drain jobs and verify cleanup before stopping the worker, API and runner. Keep PostgreSQL available for the offline check.
2. [Back up](reference-recovery.md) PostgreSQL, artifacts and the whole runner root together. For a former Podman deployment, copy the private bind-mounted runner root and source store into the new runner volume while stopped. Preserve file permissions, `command-runtime/identity`, both SQLite databases, their sidecars and locks. Put the original source store at `command-sources`.
3. Use the journal command above with `upgrade` instead of `fresh` for the old pool. It checks PostgreSQL, the original store binding, outstanding requests, executions and leases before enabling guests. If it refuses, resolve the outstanding work on the original deployment. Do not delete rows or abandon a quarantined slot.
4. For a restored guest deployment use `verify` instead. Keep the trusted image digests, signing keys and the matching journals. Historical receipts keep their original runtime. Reuse an operation only with its original body and a fresh signed nonce.
5. Start one runner, check capabilities and compare historical receipts before resuming dispatch. Never start the old executor against a converted store.

The runner records launch before passing the argument vector to Pi. It retries slot cleanup before publishing a saved receipt. A launch without a saved result, including `workbench_dispatch_unconfirmed`, has an unknown outcome. Preserve its operation ID and investigate before requesting another command. A new request could run it twice.

## Workbench editing guests

To enable editing guests, set both image variables on every API instance and restart them together. The API needs the same host tools and KVM access. The Compose runner override configures only the runner. Reserve 2 GiB per editing guest plus staging space under `WERKLI_WORKTREE_ROOT`. Keep the journal and Git worktree on the same filesystem and preserve the `editing-guest` marker across restore.

Route collaborators on a thread to the same API process. Only the process that holds the [editing guest lock](../packages/agents/src/workbench-guest.ts) can serve it. Close the session before moving a thread. Remove ignored files and populated submodules before enrollment. Once enrolled, the thread requires a guest to open the session, list skills or publish changes.

Pi writes in the guest. Werkli checks for concurrent edits and updates the thread's Git copy before confirming a write. A command request freezes that copy and the pinned base outside the guest. The runner checks the restored diff before claiming the command. The receipt compares the final files with the pinned base. Command writes never update the thread. Each compressed archive can use 20 MiB and expand to 128 MiB. The shared store admits up to 8 GiB of captures. Retain captures until their reviews and executions finish.

## Exploratory previews

Use the browser image on the runner and route preview steps to the API process that opened the thread's preview. The runner admits one preview at a time. Reserve another 4 GiB for it. Keep response streaming enabled through the proxy. Closing the stream stops the guest.

The captured application must export `startDraftPreview` from `draft-preview.mjs` at the repository root. Start a loopback HTTP server on a free port and return it once it is listening. The [browser driver](../apps/runner/browser-qa/explore.mjs) passes the `persistent` fixture and a synthetic account. Keep account data in the guest. The browser accepts only the preview origin. A session lasts up to five minutes and allows 60 steps.

## Qualify command guests

After `pnpm build`, run `pnpm test:isolation` with both image variables. Install Chromium with `pnpm exec playwright install chromium`, set `TEST_DATABASE_URL` to a **disposable PostgreSQL database** and run `pnpm test:acceptance`. The tests reset that database. They exercise isolation, browser approval and denial, frozen files, interruption, replay, grants and browser evidence. Allow five minutes for the timeout case alone. Signed preparation uses a local Git fixture with the production materializer. Run `pnpm test:acceptance:compose` for Forgejo and the full stack. It removes the acceptance project's volumes.

The [development probe](research/2026-12-12-workbench-sandboxes.md#run-the-probe) also needs a readable host kernel, a compiler, `curl`, `jq`, `uuidgen` and OpenSSL. Set `TMPDIR` to disk-backed storage with room for source preparation. To build a disposable browser image, run [build.sh](../tests/guest/build.sh) in an empty directory with the path to the pinned `pi-env` daemon followed by `--image-only --browser`. Copy the matching kernel to `kernel`. The builder needs npm, `ip`, `fc-match`, a sans font and Chromium headless shell libraries. Record the two digests before testing.

## One-use HTTPS reads for approved commands

The guest has no external network interface. A separate review permits one HTTPS GET to an approved origin. Connect to `WERKLI_DESTINATION_SOCKET`, send an absolute URL under `WERKLI_DESTINATION_ORIGIN` followed by a newline, then read the JSON response to EOF. The [relay](../tests/guest/destination.mjs) and [runner](../apps/runner/src/command-destination.ts) limit the request and response sizes. The runner rejects redirects and other origins. It spends the review before opening TLS, even if the request fails.

## One-use secret files for approved commands

During the stopped interval, change the read-only mount target from `/run/concord-command-secrets` to `/run/werkli-command-secrets`. Keep the same source, workspace directories and runner journals. Verify the mount before resuming commands. Restore the old target on rollback. The runner reads only the new target and never retries a consumed grant.

Provision a regular file of 1 to 8192 bytes at `/run/werkli-command-secrets/<workspace UUID>/<approved name>` in the runner namespace. Keep the directory read-only to the runner and outside the guest. The runner records use before delivery. Only the command receives the sealed file at `$WERKLI_SECRET_FILE`. The receipt retains exit status and withholds output, diff and filenames.
