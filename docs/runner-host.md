# Runner host operations

The [standard Compose installation](../README.md#run-with-compose) includes an Instance runner. It can import repositories without KVM. Approved commands run only in fresh QEMU/KVM guests.

## Enable sandboxed commands with Compose

The published runner container includes QEMU and the host tools. You supply a separate [trusted guest image](#storage-and-deployment) with the programs that approved commands can use. The KVM override gives only the runner access to `/dev/kvm`. [Workbench editing guests](#workbench-editing-guests) require separate API configuration.

If you already run approved commands, follow [Upgrade or restore](#upgrade-or-restore). Preserve your signing keys, verification token and journals. Skip first-time initialization.

### Check the published build

Check the Dockerfile at your pinned commit. If the `runner` target installs `qemu-system-x86_64`, [configure KVM](#configure-kvm-for-the-first-time). Otherwise, complete the [Compose upgrade](reference-recovery.md#upgrade-and-rollback) before enabling KVM. Choose a [published build](https://github.com/razzeee/Concord/actions/workflows/publish-images.yml) that installs QEMU in the `runner` target.

After the cold backup, select the new images:

1. Download `compose.yaml` and `compose.ghcr.yaml` from the new commit. Copy `compose.ghcr.yaml` to `compose.override.yaml`.
2. Keep your `.env` and set `CONCORD_IMAGE_TAG` to the new full commit SHA.
3. Run `docker compose pull api worker runner web` to fetch all four matching images. Finish the upgrade and verify the standard installation.

### Configure KVM for the first time

For published images, download [compose.runner-kvm.yaml](../compose.runner-kvm.yaml) from the same commit as the other Compose files. Set these values in `.env` so subsequent Compose commands use the same files:

| Variable                         | Value                                                                                                     |
| -------------------------------- | --------------------------------------------------------------------------------------------------------- |
| `COMPOSE_FILE`                   | Use `compose.yaml:compose.override.yaml:compose.runner-kvm.yaml` for published images.                    |
| `KVM_GID`                        | Use the output of `stat -c %g /dev/kvm` on the host.                                                      |
| `CONCORD_WORKBENCH_GUEST_DIR`    | Use the absolute host path to the directory containing `kernel` and `boot.cpio`.                          |
| `CONCORD_WORKBENCH_GUEST_SHA256` | Join the trusted lowercase SHA-256 digests of `kernel` and `boot.cpio` in that order without a separator. |
| `RUNNER_SIGNING_KEY`             | For first-time setup only, generate with `openssl rand -base64 32`.                                       |
| `RUNNER_VERIFICATION_TOKEN`      | For first-time setup only, generate separately with `openssl rand -hex 32`.                               |

For a source checkout, set `COMPOSE_FILE=compose.yaml:compose.runner-kvm.yaml` instead and run `docker compose build` before startup.

Follow [first-time initialization](#fresh-installation) only if the runner has no command history.

### Stop Compose services before changing KVM access

Block traffic and drain jobs. Wait for cancellations and cleanup to finish. Stop the worker with `docker compose stop worker`, then run `docker compose stop web api runner`. Restarting `web` after the API lets Nginx resolve the new API address. Keep the runner volume, both journals, credentials and guest settings.

### Disable sandboxed commands

[Stop the Compose services](#stop-compose-services-before-changing-kvm-access). Remove `:compose.runner-kvm.yaml` from `COMPOSE_FILE` in `.env`. Run `docker compose up --no-build --wait runner api web` to recreate the runner without KVM access. Check that `docker compose exec api node scripts/runner-status.mjs` prints `Instance runner: runtime_not_provisioned`. Start the remaining services with `docker compose up --no-build --wait` before reopening traffic.

To re-enable sandboxed commands, [stop the Compose services](#stop-compose-services-before-changing-kvm-access) again. Restore the KVM override in `COMPOSE_FILE` and run `docker compose up --no-build --wait runner api web`. Check for `Instance runner: ready` before starting the worker and reopening traffic. Reuse the journals. Never run `fresh` again.

<a id="pair-a-personal-runner-on-linux"></a>

## Pair a Personal or Organization runner on Linux

Configured Instance runners need no pairing. To register a separate device, run these commands from a Concord checkout with dependencies installed:

```sh
pnpm --filter @concord/agents... build
node scripts/personal-runner.mjs pair https://concord.example.org "Linux laptop"
```

Use your installation's HTTPS origin. Open the link printed by the CLI or choose **Account settings** then **Runners**. Enter the pairing code within five minutes. Check the device ID against the CLI output. The CLI connects outbound over WebSocket and falls back to HTTPS if the proxy blocks upgrades. Pairing establishes connectivity only.

For an Organization runner, an Admin or Owner selects the organization under **Runner owner** before pairing. Select **Grant access** beside each workspace that can use the device. Other Admins and Owners can manage it after the registrant leaves. Before you remove access, check the listed Schedules with active Runs. You can only see Schedule names in workspaces you can read.

To reconnect, run `node scripts/personal-runner.mjs connect RUNNER_ID` as the same Linux user. The CLI uses `secret-tool` with the session keyring when available. On a headless machine without a session bus or `secret-tool`, it stores the key in a private file under `$XDG_STATE_HOME/concord/runners` or `~/.local/state/concord/runners`. Keep the key on that device. If you lose the key, revoke the device in Account settings and pair again.

### Upgrade the Linux CLI

For Structured questions, upgrade the API, contracts, agents and CLI together. Stop new turns and let the CLI finish sending results. Stop the CLI and API. Back up PostgreSQL, the API's Workbench journals and each device's state directory at the same recovery point. Keep the SQLite outbox and the device's Pi Durable journals together.

Apply migration `0061_runner_questions` on the server. On each device, install the matching checkout and dependencies, then run `pnpm --filter @concord/agents... build`. This builds the contracts too. A signed script upgrade alone cannot update those packages. Start the API and reconnect the same device with its original model. If you need to roll back the coordinated upgrade, stop both processes and restore the matching software and backups together. Check for work since the backup before restoring. Never replay a turn with an uncertain outcome.

Stop the CLI and keep a copy of the working `scripts/personal-runner.mjs`. Obtain the release publisher's Ed25519 public key through a trusted channel independent of the download. Save it as `scripts/personal-runner.pub` in PEM format. Keep the checkout writable only by trusted operators.

Run `node scripts/personal-runner.mjs --version` to see the installed release number and protocol. To pin that release, put its integer version alone in `scripts/personal-runner.pin`. Change the pin to the intended release number before upgrading, or remove the file to allow any newer compatible release. The CLI never checks for updates on its own.

Keep the downloaded script outside the checkout with its raw Ed25519 signature alongside it. For `release.mjs`, the publisher signs the exact script bytes and names the signature `release.mjs.sig`.

```sh
node scripts/personal-runner.mjs upgrade /path/to/release.mjs
node scripts/personal-runner.mjs connect RUNNER_ID
```

The CLI verifies the signature before it runs the staged script with `--version`. It replaces the installed file in one rename only if the new Linux Personal runner starts, speaks the installed protocol and passes the version checks. If an interruption leaves `scripts/.personal-runner-next.mjs`, confirm no upgrade is running before removing that file. After a rejection, reconnect with the existing CLI. To undo a completed upgrade, stop the CLI, restore the saved script and any previous pin, then reconnect with the same device ID.

### Limit new work

Apply migration `0063_runner_capacity` and update the API first. Finish any checkouts started with an older CLI. Install the matching checkout and dependencies on the device and run `pnpm --filter @concord/agents... build` before you save limits or pause the device. Older clients cannot confirm when a checkout finishes, so Concord refuses their checkout requests once you set limits.

In Account settings, select **Edit limits** on a Personal or Organization runner. Set the daily window in UTC. For example, 22 to 6 allows new work overnight. **Pause** stops new work until you select **Resume**. Active jobs can still finish and report results.

Concord reserves CPU, memory and disk for each active checkout or model turn. The CLI checks local resources before it starts. These checks govern admission. They do not cap a running process or account for disk space that completed checkouts still occupy.

If a result cannot reach Concord, reconnect the same device with its original state directory. The CLI resends saved results. A disconnect alone never frees a slot. If the device lost its state, check the original work before retiring the device. Do not retry an uncertain operation.

### Prepare a local worktree

In Account settings, choose a workspace under Runners. For a Personal runner, select **Share** on your device and grant access to one member by email or to the entire workspace. Grant yourself access if you plan to use your own device. Participants still need Workbench and repository access.

Choose **Prefer** on a trusted device, then **Request worktree**. Give the displayed command to the device owner. The owner keeps the CLI connected and runs the command in another terminal with the path to a local checkout. The request expires after five minutes. A new request replaces the previous one.

The CLI prints the path to a separate, shallow checkout of the committed `HEAD` under the device's state directory. Staged edits, unstaged changes and untracked files stay in the original checkout. The owner supplies the path locally. Concord receives neither the path nor the files. This step prepares a working copy without starting a Workbench turn.

**Remove access** cancels pending requests for that grant. **Clear preference** clears your choice for that workspace. Neither deletes local copies. If preparation fails, check Git and free space, inspect any partial copy and request a new worktree. If the device lacks worktree support, follow the [upgrade instructions](#upgrade-the-linux-cli) and reconnect with the same device ID.

### Run a read-only Workbench turn

On the device, choose an OpenAI-compatible Chat Completions endpoint and the model name used by the enabled Workbench agent profile. For example:

```sh
CONCORD_RUNNER_MODEL=local-code \
CONCORD_RUNNER_MODEL_URL=http://127.0.0.1:8080/v1 \
node scripts/personal-runner.mjs connect RUNNER_ID
```

For a provider, use an HTTPS base URL and supply `CONCORD_RUNNER_MODEL_KEY` through the device's secret manager. Leave it unset for a local model that needs no key. The CLI sends the key only to the configured endpoint and refuses redirects. The profile needs no provider credential in Concord for these turns.

Grant access and choose **Prefer** before starting a new Workbench thread in supervised mode. The device receives conversation text, including files you mention with `@`, and sends it to the model you configured. Grant access only to participants who may use that model and incur its costs. A Personal runner can return text or ask a Structured question. An Organization runner returns text only. Neither can edit files, run commands or launch previews. ACP uses the same Workbench API and permissions.

Migration `0057_runner_turns` leaves existing threads on their original executor. Clearing a preference affects new threads only. If the device goes offline, reconnect the same ID with the matching model. Check access before continuing. Keep the API process that owns the Workbench session and the device connection together. The API host keeps its own Workbench journal and the repository copy used for mentions. Answering a Structured question also requires the original grant and matching journal on the Personal runner. If the journal is missing, you can still read synchronized history. The separate checkout from **Request worktree** stays private to the device.

## Storage and deployment

Use one non-root runner on x86-64 Linux. It needs read/write access to `/dev/kvm`, QEMU, Git, GNU tar, coreutils, util-linux and e2fsprogs. Use a private, persistent `RUNNER_CHECKOUT_ROOT` on a filesystem that supports `flock`, SQLite and preallocation. Keep the runner and its keys off public networks.

Reserve 4 GiB free for each active command. Before boot the runner allocates a 1 GiB writable disk, a 1 GiB read-only base and, for commands with a context pin, a separate 1 GiB read-only context disk. Source preparation checks for another 8 GiB per target, 4 GiB per repository and 2 GiB free beyond reservations. The guest limits commands to one CPU, 512 MiB of memory, 128 processes and five minutes. Allow 1344 MiB of guest RAM for the browser image.

Supply the [guest directory and digests](#configure-kvm-for-the-first-time) on the runner. Obtain the digests independently of the files. The runner checks private copies before boot. Use a kernel with built-in virtio PCI, block and console drivers, ext4, devtmpfs and cgroup v2 controllers. Build the initramfs with [guest init](../tests/guest/init), the [command launcher](../tests/guest/command), the pinned Pi daemon and the executables you approve. Rebuild images that predate the writable checkout and `/inputs/context` mounts.

## Command service configuration

- Share `RUNNER_TOKEN` with API and worker. Set `RUNNER_SIGNING_KEY` to a separate base64 key of at least 32 bytes on worker and runner. `RUNNER_SIGNING_KEY_ID` defaults to `v1`. During rotation, the runner accepts previous keys through `RUNNER_SIGNING_KEYS_JSON`, a map from key ID to base64 key.
- Share a separate `RUNNER_VERIFICATION_TOKEN` of at least 32 bytes with the API. Set `INTERNAL_API_URL` on the runner. The API verifies the signed operation against PostgreSQL. Keep credentials and request bodies out of logs.
- Share `CONCORD_ARTIFACT_DIR` with the API and worker. Grant their service users read, write and traversal rights, including on new files. Keep this directory outside the guest. The default Compose services all use UID 1000.
- Use credential-free HTTPS repository URLs. For private HTTP servers set `RUNNER_TRUSTED_REPOSITORY_HTTP_ORIGINS` to a comma-separated list of exact origins. The runner rejects redirects. `RUNNER_ALLOW_LOCAL_REPOSITORIES` does not permit local paths for signed preparation.

## Fresh installation

After migrating PostgreSQL, run `node scripts/command-journal.mjs fresh` once as the runner user with `DATABASE_URL` and `RUNNER_CHECKOUT_ROOT` set. Only the offline journal command needs database access. A restart uses the existing journals. If initialization stops before the runner starts, run `verify`. If the runtime directory has not appeared yet, rerun `fresh` to finish publishing the journal. Keep any staged directories until verification succeeds.

For Compose, [configure KVM](#enable-sandboxed-commands-with-compose) first. If the standard stack is running, [stop the Compose services](#stop-compose-services-before-changing-kvm-access) before initialization. The following commands use the reference database credentials on the internal network:

```sh
docker compose up --wait postgres
docker compose run --rm --no-deps api node packages/database/dist/migrate.js
docker compose run --rm --no-deps \
  -e DATABASE_URL=postgres://concord:concord@postgres:5432/concord \
  runner node scripts/command-journal.mjs fresh
docker compose up --no-build --wait runner api web
```

Run `docker compose exec api node scripts/runner-status.mjs` to check the Instance runner. It uses the API's existing `RUNNER_URL` and `RUNNER_TOKEN`. No pairing is required. The check reads `GET /capabilities` and reports `Instance runner: ready` when `execution` is true. It does not check grants or move Workbench threads.

Once the runner reports `ready`, run `docker compose up --no-build --wait` to start the worker and remaining services. Reopen traffic after the services pass their health checks. If the runner reports that execution is unavailable, check the keys, journal binding, guest image, tools, capacity and KVM access before starting the worker.

## Upgrade or restore

1. [Stop the Compose services](#stop-compose-services-before-changing-kvm-access). For other deployments, block traffic, drain jobs and verify cleanup before stopping the worker, API and runner. Keep PostgreSQL available for the offline check.
2. [Back up](reference-recovery.md) PostgreSQL, artifacts and the whole runner root together. For a former Podman deployment, copy the private bind-mounted runner root and source store into the new runner volume while stopped. Preserve file permissions, `command-runtime/identity`, both SQLite databases, their sidecars and locks. Put the original source store at `command-sources`.
3. Use the journal command above with `upgrade` instead of `fresh` for the old pool. It checks PostgreSQL, the original store binding, outstanding requests, executions and leases before enabling guests. If it refuses, resolve the outstanding work on the original deployment. Do not delete rows or abandon a quarantined slot.
4. For a restored guest deployment use `verify` instead. Keep the trusted image digests, signing keys and the matching journals. Historical receipts keep their original runtime. Reuse an operation only with its original body and a fresh signed nonce.
5. Start one runner, check capabilities and compare historical receipts before resuming dispatch. Never start the old executor against a converted store.

The runner records launch before passing the argument vector to Pi. It retries slot cleanup before publishing a saved receipt. A launch without a saved result, including `workbench_dispatch_unconfirmed`, has an unknown outcome. Preserve its operation ID and investigate before requesting another command. A new request could run it twice.

## Workbench editing guests

To enable editing guests, set both image variables on every API instance and restart them together. The API needs the same host tools and KVM access. The Compose runner override configures only the runner. Reserve 2 GiB per editing guest plus staging space under `CONCORD_WORKTREE_ROOT`. Keep the journal and Git worktree on the same filesystem and preserve the `editing-guest` marker across restore.

Route collaborators on a thread to the same API process. Only the process that holds the [editing guest lock](../packages/agents/src/workbench-guest.ts) can serve it. Close the session before moving a thread. Remove ignored files and populated submodules before enrollment. Once enrolled, the thread requires a guest to open the session, list skills or publish changes.

Pi writes in the guest. Concord checks for concurrent edits and updates the thread's Git copy before confirming a write. A command request freezes that copy and the pinned base outside the guest. The runner checks the restored diff before claiming the command. The receipt compares the final files with the pinned base. Command writes never update the thread. Each compressed archive can use 20 MiB and expand to 128 MiB. The shared store admits up to 8 GiB of captures. Retain captures until their reviews and executions finish.

## Exploratory previews

Use the browser image on the runner and route preview steps to the API process that opened the thread's preview. The runner admits one preview at a time. Reserve another 4 GiB for it. Keep response streaming enabled through the proxy. Closing the stream stops the guest.

The captured application must export `startDraftPreview` from `draft-preview.mjs` at the repository root. Start a loopback HTTP server on a free port and return it once it is listening. The [browser driver](../apps/runner/browser-qa/explore.mjs) passes the `persistent` fixture and a synthetic account. Keep account data in the guest. The browser accepts only the preview origin. A session lasts up to five minutes and allows 60 steps.

## Qualify command guests

After `pnpm build`, run `pnpm test:isolation` with both image variables. Install Chromium with `pnpm exec playwright install chromium`, set `TEST_DATABASE_URL` to a **disposable PostgreSQL database** and run `pnpm test:acceptance`. The tests reset that database. They exercise isolation, browser approval and denial, frozen files, interruption, replay, grants and browser evidence. Allow five minutes for the timeout case alone. Signed preparation uses a local Git fixture with the production materializer. Run `pnpm test:acceptance:compose` for Forgejo and the full stack. It removes the acceptance project's volumes.

The [development probe](research/2026-12-12-workbench-sandboxes.md#run-the-probe) also needs a readable host kernel, a compiler, `curl`, `jq`, `uuidgen` and OpenSSL. Set `TMPDIR` to disk-backed storage with room for source preparation. To build a disposable browser image, run [build.sh](../tests/guest/build.sh) in an empty directory with the path to the pinned `pi-env` daemon followed by `--image-only --browser`. Copy the matching kernel to `kernel`. The builder needs npm, `ip`, `fc-match`, a sans font and Chromium headless shell libraries. Record the two digests before testing.

## One-use HTTPS reads for approved commands

The guest has no external network interface. A separate review permits one HTTPS GET to an approved origin. Connect to `CONCORD_DESTINATION_SOCKET`, send an absolute URL under `CONCORD_DESTINATION_ORIGIN` followed by a newline, then read the JSON response to EOF. The [relay](../tests/guest/destination.mjs) and [runner](../apps/runner/src/command-destination.ts) limit the request and response sizes. The runner rejects redirects and other origins. It spends the review before opening TLS, even if the request fails.

## One-use secret files for approved commands

Provision a regular file of 1 to 8192 bytes at `/run/concord-command-secrets/<workspace UUID>/<approved name>` in the runner namespace. Keep the directory read-only to the runner and outside the guest. The runner records use before delivery. Only the command receives the sealed file at `$CONCORD_SECRET_FILE`. The receipt retains exit status and withholds output, diff and filenames.
