# Enable sandboxed commands with Compose

The [standard installation](../README.md#run-with-compose) includes QEMU. The Instance runner starts a fresh KVM guest for each approved command. Only the runner gets access to `/dev/kvm`. [Workbench editing guests](runner-host.md#workbench-editing-guests) need separate API configuration.

Use this guide once, before the runner has any command history. For an existing command deployment, follow [Upgrade or restore](runner-host.md#upgrade-or-restore) or [re-enable sandboxed commands](runner-host.md#disable-sandboxed-commands).

## Configure the runner

Check that `/dev/kvm` exists and prepare a [trusted guest image](runner-host.md#storage-and-deployment). If your runner image lacks QEMU, [upgrade Concord](runner-host.md#upgrade-an-older-compose-installation) first.

Download [compose.runner-kvm.yaml](../compose.runner-kvm.yaml) from the same commit as `compose.yaml`. Set these values in `.env`:

| Variable                         | Value                                                                                                                         |
| -------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `COMPOSE_FILE`                   | Use `compose.yaml:compose.runner-kvm.yaml`. For source builds, use `compose.yaml:compose.build.yaml:compose.runner-kvm.yaml`. |
| `KVM_GID`                        | Use the output of `stat -c %g /dev/kvm` on the host.                                                                          |
| `CONCORD_WORKBENCH_GUEST_DIR`    | Use the absolute host path to the directory containing `kernel` and `boot.cpio`.                                              |
| `CONCORD_WORKBENCH_GUEST_SHA256` | Join the independently verified lowercase SHA-256 digests of `kernel` and `boot.cpio` in that order without a separator.      |
| `RUNNER_SIGNING_KEY`             | Generate a key with `openssl rand -base64 32`.                                                                                |
| `RUNNER_VERIFICATION_TOKEN`      | Generate a separate token with `openssl rand -hex 32`.                                                                        |

## Initialize and verify

[Stop the Compose services](runner-host.md#stop-compose-services-before-changing-kvm-access) before initializing the journals. Pass the API's database URL only to the offline journal command:

```sh
docker compose up --wait postgres
docker compose run --rm --no-deps api node packages/database/dist/migrate.js
DATABASE_URL="$(docker compose run --rm --no-deps -T api printenv DATABASE_URL)" \
  docker compose run --rm --no-deps -e DATABASE_URL \
  runner node scripts/command-journal.mjs fresh
docker compose up --no-build --wait runner api web
docker compose exec api node scripts/runner-status.mjs
```

If the check prints `Instance runner: ready`, run `docker compose up --no-build --wait` to start the worker. Reopen traffic once the services pass their health checks. If initialization stops, [check the journal](runner-host.md#fresh-installation) before retrying.
