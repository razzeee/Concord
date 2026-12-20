# <picture><source media="(prefers-color-scheme: dark)" srcset="apps/web/public/brand/werkli-on-dark.svg"><img src="apps/web/public/brand/werkli-on-light.svg" alt="Werkli" width="260"></picture>

Werkli is a self-hosted workspace for teams that write product specs in Git. Link a story to a Penpot board, inspect the application code at a recorded revision, and ask an agent to review the story against that evidence. The team decides which edits to publish.

See the [brand guide](docs/branding.md) for the logo, mascot and editable SVGs.

## Run with Compose

For an invite-only site, follow [Host Werkli with HTTPS](docs/hosting.md). For an existing installation, [keep your environment and volumes](docs/hosting.md#upgrade-an-existing-installation).

For local use on x86-64 Linux, download [`compose.yaml`](compose.yaml) and [`init-env.sh`](scripts/init-env.sh) from the same successful [image build](https://github.com/razzeee/Concord/actions/workflows/publish-images.yml). In a new directory, run these commands with the build's full commit SHA and your email. For private images, first run `docker login ghcr.io` with a classic GitHub token with `read:packages`.

```bash
bash init-env.sh FULL_COMMIT_SHA
docker compose up -d --wait
read -rsp 'Admin password (12+ characters): ' BOOTSTRAP_PASSWORD; echo
export BOOTSTRAP_PASSWORD
docker compose exec -e BOOTSTRAP_EMAIL=admin@example.com -e BOOTSTRAP_PASSWORD \
  api node packages/auth/dist/bootstrap.js
unset BOOTSTRAP_PASSWORD
```

Sign in at <http://localhost:4180>. If you change `WEB_PORT`, update `WEB_ORIGIN` to match. For the optional Penpot profile, follow [Penpot setup](docs/integrations.md#penpot).

### Optional runner setup

The included Instance runner handles Git checkouts without KVM or pairing. [Enable sandboxed commands](docs/runner-setup.md) on that runner or [connect another device](docs/runner-devices.md) for local checkouts and read-only Workbench turns.

### Create your first workspace

For automatic Git setup, [configure Forgejo](docs/integrations.md#automatic-workspace-sources) **before** creating the workspace.

1. Choose **New workspace**, enter a name, select **Product** under **Capabilities**, and choose **Create workspace**.
2. Open **Sources**. If you skipped automatic setup, enter your repository URL and branch under **Context repository**. Supply a token with write access to publish stories, even in a public repository. Direct publication also requires permission to push to the selected branch. Save the connection and choose **Synchronize** if needed.
3. When the context repository shows **Current** and a pinned revision, open **Stories**. Follow the [product owner guide](docs/product-owner-guide.md) to save and publish your first story.

## Develop locally

To build containers from a checkout, add `COMPOSE_FILE=compose.yaml:compose.build.yaml` to `.env`. Run `CONCORD_BUILD_COMMIT="$(git rev-parse HEAD)" docker compose up -d --build`. **Admin > System settings** shows the web commit, or `Unknown` if you omit `CONCORD_BUILD_COMMIT`. The commit excludes uncommitted edits.

Install Node.js 26, pnpm 10, and Docker with Compose. For a fresh checkout, run `bash scripts/init-env.sh latest`. Add `BOOTSTRAP_EMAIL` and `BOOTSTRAP_PASSWORD` to `.env` for `pnpm db:bootstrap`. Use at least 12 characters and quote shell metacharacters. See [`.env.example`](.env.example) for optional settings.

```sh
docker compose up -d postgres
pnpm install
pnpm --filter './packages/*' build
set -a
. ./.env
set +a
export DATABASE_URL="postgres://concord:${CONCORD_DB_PASSWORD:-concord}@127.0.0.1:${POSTGRES_PORT:-5432}/concord"
export RUNNER_URL="http://127.0.0.1:${RUNNER_PORT:-4102}"
pnpm db:migrate
pnpm db:bootstrap
pnpm dev
```

Open <http://localhost:5173>. For local Git hosting, also start `docker compose up -d forgejo`.

The web image includes the `concord-acp` downloads under workspace **Settings > Connections**. To include them when running Vite from a checkout, install Bun 1.4.5 and `zip`, then run `sh scripts/build-acp-downloads.sh` before starting Vite.

| Service    | Default port                         | Configuration                                |
| ---------- | ------------------------------------ | -------------------------------------------- |
| Web        | 4180 in Compose, 5173 in development | `WEB_PORT` in Compose                        |
| API        | 4100                                 | `API_HOST_PORT` in Compose                   |
| Worker     | 4101                                 | Internal                                     |
| Runner     | 4102                                 | Loopback in development, internal in Compose |
| PostgreSQL | 5432                                 | `POSTGRES_PORT`                              |
| Forgejo    | 3000                                 | `FORGEJO_PORT`                               |
| Penpot     | 9090                                 | `PENPOT_PORT` with `--profile penpot`        |

## Architecture and state ownership

The [architecture diagram](docs/werkli-overview.png) shows how the React app, Fastify API and worker fit together. The worker runs repository sync, indexing, Penpot imports and agent analysis through `pg-boss`. The Instance runner manages isolated Git checkouts.

| Where                   | What to keep                                                                                             |
| ----------------------- | -------------------------------------------------------------------------------------------------------- |
| Git repositories        | Published product specs and application source                                                           |
| PostgreSQL              | Accounts, workspaces, drafts, indexes, audit events, jobs, analysis state, and Workbench thread metadata |
| `CONCORD_WORKTREE_ROOT` | Workbench journals with conversation history, pending tool calls, and their signals                      |
| `CONCORD_ARTIFACT_DIR`  | Penpot snapshots, command worktree captures, and large outputs                                           |

To resume a pending Workbench question after a restore, recover its journal and its database record from the same stopped interval.

## Checks and tests

On Linux with Podman, `pnpm verify:local` runs the checks below and the API and worker integration tests against disposable PostgreSQL. It creates a temporary directory beside the checkout and needs at least 1 GiB free there. It reports the Git revision and whether the checkout had local changes. Run any browser, guest or live integration checks for your change separately.

Run `pnpm check`, `pnpm test`, `pnpm build`, `pnpm format:check`, `pnpm lint`, and `pnpm lint:ui` before submitting changes. Use `pnpm format` to fix formatting. `pnpm lint` checks tracked files changed since the branch diverged from `origin/main`. Stage new files to include them. `pnpm lint:ui` checks web source against the Tailwind theme, including when a theme change affects unmodified components. To lint staged files before each commit, run `git config core.hooksPath .githooks`.

| When                                      | Command                                                                                                                                                                                    |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| API routes or schemas change              | `pnpm api:generate` regenerates OpenAPI and the web client.                                                                                                                                |
| Test the API and worker with PostgreSQL   | Set `TEST_DATABASE_URL` to a migrated, disposable local database and run `pnpm test:integration`.                                                                                          |
| Test desktop and narrow layouts           | Install Chromium with `pnpm exec playwright install chromium`, then run `pnpm test:e2e` against Compose. Set `PLAYWRIGHT_BASE_URL`, `BOOTSTRAP_EMAIL`, and `BOOTSTRAP_PASSWORD` as needed. |
| Test a live Penpot import                 | Build first, then run `pnpm test:penpot` against its disposable stack.                                                                                                                     |
| Test command isolation and the full stack | Run `pnpm test:acceptance` with a pinned guest and disposable `TEST_DATABASE_URL`. `pnpm test:acceptance:compose` rebuilds the separate `concord-acceptance` Compose project.              |

## Guides

- Follow the [product owner guide](docs/product-owner-guide.md) to write a story or request review.
- [Configure integrations](docs/integrations.md) for Git hosting, design, authentication, and monitoring.
- Check the [V1 host requirements and deployment limits](docs/v1-release-notes.md).
- [Manage runner upgrades, recovery and guest images](docs/runner-host.md).
- [Back up the Compose volumes and rehearse a restore](docs/reference-recovery.md).
- [Test a live Penpot import](docs/penpot.md) or inspect the [retained demo stories](docs/local-demo.md).
