# Concord

Concord is a self-hosted workspace for teams that write product specs in Git. Link a story to a Penpot board, inspect the application code at a recorded revision, and ask an agent to review the story against that evidence. The team decides which edits to publish.

## Run with Compose

- [Host Concord](#standard-installation) with the included Instance runner for Git checkouts. It needs no pairing or KVM access.
- [Enable sandboxed commands](docs/runner-host.md#enable-sandboxed-commands-with-compose) on the same runner. It runs approved commands in KVM guests using a trusted guest image.
- [Connect another device](docs/runner-host.md#pair-a-personal-or-organization-runner-on-linux) as a Personal or Organization runner for local checkouts and read-only Workbench turns.

### Standard installation

On a Linux x86-64 host with Docker Compose, choose a successful [Publish container images run](https://github.com/razzeee/Concord/actions/workflows/publish-images.yml). Download [`compose.yaml`](compose.yaml), [`compose.ghcr.yaml`](compose.ghcr.yaml), and [`.env.example`](.env.example) from that run's commit into one directory. Copy `.env.example` to `.env` and configure these values:

- Set `CONCORD_IMAGE_TAG` to the full commit SHA from the run. This selects the same build for all four Concord services.
- Generate `REPOSITORY_ENCRYPTION_KEY` with `openssl rand -base64 32`.
- Generate `RUNNER_TOKEN` with `openssl rand -hex 32`.

For private images, run `docker login ghcr.io`. Enter a GitHub username with package access and use a classic personal access token with `read:packages` as the password.

```sh
cp compose.ghcr.yaml compose.override.yaml
docker compose up -d --pull always --no-build
docker compose ps
```

Once the services are healthy, create the first admin account. Replace the example email and password:

```sh
docker compose run --rm \
  -e BOOTSTRAP_EMAIL=admin@example.com \
  -e BOOTSTRAP_PASSWORD='replace-with-a-long-password' \
  api node packages/auth/dist/bootstrap.js
```

Sign in at <http://localhost:4180>. If you change `WEB_PORT`, update `WEB_ORIGIN` to match.

If you enable the Penpot profile, download [`scripts/penpot-security-headers.conf`](scripts/penpot-security-headers.conf) from the same commit and keep it under `scripts/`. To build Concord from a source checkout, omit the override and run `CONCORD_BUILD_COMMIT="$(git rev-parse HEAD)" docker compose up -d --build`.

**Admin > System settings** shows the web version and commit. Published images include the commit automatically. Source container builds show `Unknown` if you omit `CONCORD_BUILD_COMMIT`. A checkout's hash identifies its commit and does not account for uncommitted changes.

### Create your first workspace

For automatic Git setup, [configure Forgejo](docs/integrations.md#automatic-workspace-sources) **before** creating the workspace.

1. Choose **New workspace**, enter a name, select **Product** under **Capabilities**, and choose **Create workspace**.
2. Open **Sources**. If you skipped automatic setup, enter your repository URL and branch under **Context repository**. Supply a token with write access to publish stories, even in a public repository. Direct publication also requires permission to push to the selected branch. Save the connection and choose **Synchronize** if needed.
3. When the context repository shows **Current** and a pinned revision, open **Stories**. Follow the [product owner guide](docs/product-owner-guide.md) to save and publish your first story.

## Develop locally

Install Node.js 26, pnpm 10, and Docker with Compose. Prepare `.env` as described above. In `.env`, replace `BOOTSTRAP_EMAIL` and `BOOTSTRAP_PASSWORD` with your admin email and a password of at least 12 characters. Quote shell metacharacters because the commands below load `.env` in your shell.

```sh
docker compose up -d postgres
pnpm install
pnpm --filter './packages/*' build
set -a
. ./.env
set +a
export DATABASE_URL="postgres://concord:concord@localhost:${POSTGRES_PORT:-5432}/concord"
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

The React app calls the Fastify API. The worker runs repository sync, indexing, Penpot imports, and agent analysis through `pg-boss`. The Instance runner manages isolated Git checkouts.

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
- [Set up a runner host](docs/runner-host.md) for approved commands.
- [Back up the Compose volumes and rehearse a restore](docs/reference-recovery.md).
- [Test a live Penpot import](docs/penpot.md) or inspect the [retained demo stories](docs/local-demo.md).
