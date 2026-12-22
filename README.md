# ![Werkli](docs/werkli-banner.svg)

Werkli is a self-hosted workspace where product owners, designers and developers work on the same change. It connects product specs in Git with Penpot designs, application code and pull requests. Your team can ask AI agents to check a proposal against the current implementation or write code together in a shared Workbench thread.

[Run locally](#run-with-compose) · [Host with HTTPS](docs/hosting.md) · [Write your first story](docs/product-owner-guide.md) · [Develop locally](#develop-locally)

## What does "full refund" mean after a partial refund?

Your team wants support staff to issue a full refund in one click. A customer paid €80 and already got €30 back. How much should the button show?

1. **Find the mismatch.** Ask an agent to [review the proposal](docs/product-owner-guide.md#review-a-proposal-with-ai). The linked Penpot snapshot shows **Refund €80**. Follow the agent's reference to `remainingBalance` at the commit it reviewed. The payment service caps the refund at €50.
2. **Agree on the rule.** The team decides that "full refund" means the remaining balance. Use [Requirement impact](docs/product-owner-guide.md#compare-requirements-and-designs) to find the affected feature. In **Stories**, filter by that feature and open the refund story. Update the Penpot design and publish the story with this acceptance criterion: the button must show **Refund €50** and refund exactly €50.
3. **Implement and test it.** Start a Workbench thread from the published story. Ask the agent to use `remainingBalance` for the button label and add a regression test for the €80 order. Inspect the diff in the thread and run the test in a [sandbox](docs/runner-setup.md).
4. **Review and merge.** Choose **Push PR** to open a Forgejo pull request linked to the story. In Delivery, reviewers can check the implementation against the acceptance criterion, resolve findings and update the story's status when they merge.

You can start with just Product and a Git repository. This example also uses Design, Delivery and a connected Penpot project. The review needs an enabled agent profile with Product access to review the proposal, Core access to read the code and Design access to inspect the Penpot snapshot.

## Run with Compose

These steps start a fresh local installation on x86-64 Linux. You'll need Docker with Compose 2.24.4 or newer, Bash, curl and OpenSSL. For an existing installation, [keep your environment and volumes](docs/hosting.md#upgrade-an-existing-installation).

Copy the full 40-character commit SHA from a successful [image build](https://github.com/razzeee/Werkli/actions/workflows/publish-images.yml). Replace `FULL_COMMIT_SHA` below. For private images, first run `docker login ghcr.io` with a classic GitHub token with `read:packages`.

```bash
mkdir -m 700 werkli-local
cd werkli-local
rev=FULL_COMMIT_SHA
base=https://raw.githubusercontent.com/razzeee/Werkli/$rev
curl -fsSLO "$base/compose.yaml"
curl -fsSLO "$base/scripts/init-env.sh"
bash init-env.sh "$rev"
docker compose up -d --wait
```

Create the first admin account. Replace `admin@example.com` with your email.

```bash
read -rsp 'Admin password (12+ characters): ' BOOTSTRAP_PASSWORD; echo
export BOOTSTRAP_PASSWORD
docker compose exec -e BOOTSTRAP_EMAIL=admin@example.com -e BOOTSTRAP_PASSWORD \
  api node packages/auth/dist/bootstrap.js
unset BOOTSTRAP_PASSWORD
```

Sign in at <http://localhost:4180>. If you change `WEB_PORT`, update `WEB_ORIGIN` to match. For the optional Penpot profile, follow [Penpot setup](docs/integrations.md#penpot).

### Create your first workspace

The context repository stores your published specs. If your Git repository is empty, make an initial commit and push it so Werkli has a branch to synchronize. To have Werkli create the repository for you, [configure Forgejo](docs/integrations.md#automatic-workspace-sources) before creating the workspace.

1. Choose **New workspace**, enter a name, select **Product** under **Capabilities**, and choose **Create workspace**.
2. Open **Sources**. If you brought your own repository, enter its URL and branch under **Context repository**. Supply a token with write access to publish stories, even in a public repository. Direct publication also requires permission to push to the selected branch. Save the connection and choose **Synchronize** if needed.
3. When the context repository shows **Current** and a pinned revision, open **Stories**. Follow the [product owner guide](docs/product-owner-guide.md) to save and publish your first story.

### Optional runner setup

The included Instance runner handles Git checkouts without KVM or pairing. You can also [connect another device](docs/runner-devices.md) for local checkouts and read-only Workbench turns. [Sandboxed commands](docs/runner-setup.md) and [Workbench editing guests](docs/runner-host.md#workbench-editing-guests) require KVM.

## Develop locally

### Run the development servers

These instructions use Bash on Linux. Install Node.js 26, pnpm 10, OpenSSL and Docker with Compose. For a fresh checkout, run `bash scripts/init-env.sh latest`. Add `BOOTSTRAP_EMAIL` and `BOOTSTRAP_PASSWORD` to `.env` for `pnpm db:bootstrap`. Use at least 12 characters and quote shell metacharacters. See [`.env.example`](.env.example) for optional settings.

```sh
docker compose up -d postgres
pnpm install
pnpm --filter './packages/*' build
set -a
. ./.env
set +a
export DATABASE_URL="postgres://werkli:${WERKLI_DB_PASSWORD}@127.0.0.1:${POSTGRES_PORT:-5432}/werkli"
export RUNNER_URL="http://127.0.0.1:${RUNNER_PORT:-4102}"
pnpm db:migrate
pnpm db:bootstrap
pnpm dev
```

Open <http://localhost:5173>. For local Git hosting, also start `docker compose up -d forgejo`.

The web image includes the `werkli-acp` downloads under workspace **Settings > Connections**. To include them when running Vite from a checkout, install Bun 1.4.5 and `zip`, then run `sh scripts/build-acp-downloads.sh` before starting Vite.

### Build containers from source

In a fresh checkout, run `bash scripts/init-env.sh latest` to create `.env`. Add `COMPOSE_FILE=compose.yaml:compose.build.yaml` to `.env`, then run:

```sh
WERKLI_BUILD_COMMIT="$(git rev-parse HEAD)" docker compose up -d --build
```

**Admin > System settings** shows the web commit, or `Unknown` if you omit `WERKLI_BUILD_COMMIT`. The commit excludes uncommitted edits.

### Service ports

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

| Where                  | What to keep                                                                                             |
| ---------------------- | -------------------------------------------------------------------------------------------------------- |
| Git repositories       | Published product specs and application source                                                           |
| PostgreSQL             | Accounts, workspaces, drafts, indexes, audit events, jobs, analysis state, and Workbench thread metadata |
| `WERKLI_WORKTREE_ROOT` | Workbench journals with conversation history, pending tool calls, and their signals                      |
| `WERKLI_ARTIFACT_DIR`  | Penpot snapshots, command worktree captures, and large outputs                                           |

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
| Test command isolation and the full stack | Run `pnpm test:acceptance` with a pinned guest and disposable `TEST_DATABASE_URL`. `pnpm test:acceptance:compose` rebuilds the separate `werkli-acceptance` Compose project.               |

## Guides

- Follow the [product owner guide](docs/product-owner-guide.md) to write a story or request review.
- [Configure integrations](docs/integrations.md) for Git hosting, design, authentication, and monitoring.
- Check the [V1 host requirements and deployment limits](docs/v1-release-notes.md).
- [Manage runner upgrades, recovery and guest images](docs/runner-host.md).
- [Back up the Compose volumes and rehearse a restore](docs/reference-recovery.md).
- [Test a live Penpot import](docs/penpot.md) or inspect the [retained demo stories](docs/local-demo.md).
- Find the logo, mascot and editable SVGs in the [brand guide](docs/branding.md).
