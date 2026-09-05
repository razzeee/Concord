# Concord

Concord connects revisioned product context, source code, and isolated agent work. The repository currently implements the first walking-skeleton milestone.

## Requirements

- Node.js 24
- pnpm 10
- Docker with Compose

## Local setup

1. Copy `.env.example` to `.env` and replace all placeholder secrets.
2. Start dependencies with `docker compose up -d postgres minio`.
3. Install packages with `pnpm install`.
4. Generate and apply migrations with `pnpm db:generate` and `pnpm db:migrate`.
5. Export the variables from `.env`, then run `pnpm db:bootstrap`.
6. Start the API, worker, runner, and web application with `pnpm dev`.
7. Open `http://localhost:5173`.

To run production images instead, set `RUNNER_TOKEN`, then use `docker compose up --build`. Bootstrap the first administrator from the API image:

```sh
docker compose run --rm \
  -e BOOTSTRAP_EMAIL=admin@example.com \
  -e BOOTSTRAP_PASSWORD='replace-with-a-long-password' \
  api node packages/auth/dist/bootstrap.js
```

Open `http://localhost:4180` after the stack becomes healthy. Set `WEB_PORT` and the matching `WEB_ORIGIN` to use another host port.

The API listens on port `4100`, the runner on loopback port `4102`, MinIO on `9000`, and the MinIO console on `9001`.

## Runner host setup

Isolated command execution will use a dedicated systemd-managed rootless Docker daemon on a Linux host, separate from the Docker daemon running Compose. The workspace filesystem will enforce disk quotas independently of container memory limits.

Start the administrator-guided setup with:

```sh
bash scripts/setup-runner-host.sh
```

The wizard walks through compatible rootless packages, a dedicated service account, systemd delegation, and an administrator-selected XFS mount with project quotas. It does not install packages, format storage, change accounts, or restart services itself. It shows the manual steps and asks before running the read-only diagnostic with sudo. See [runner host operations](docs/runner-host.md) for scope and deployment requirements.

This tooling currently checks prerequisites only. Workspace-pool provisioning, actual enforcement tests, and executor integration are not implemented yet. Passing the diagnostic does not enable command execution. The existing stack still starts with `docker compose up --build` without this setup.

## State ownership

- PostgreSQL owns users, sessions, workspaces, memberships, audit events, durable jobs, and ordered session events.
- MinIO owns large outputs and snapshots. Milestone 1 starts the service but does not write objects yet.
- Git will own published context artifacts beginning in milestone 2.

## Checks

Run `pnpm check`, `pnpm test`, and `pnpm build` before submitting changes.

Database-backed acceptance tests require a migrated PostgreSQL database:

```sh
TEST_DATABASE_URL=postgres://concord:concord@localhost:5432/concord pnpm test:integration
```

Run `pnpm test:e2e` against the production Compose stack. The browser suite uses desktop and narrow-screen projects and reads `BOOTSTRAP_EMAIL`, `BOOTSTRAP_PASSWORD`, and `PLAYWRIGHT_BASE_URL` when set.

`pnpm test:acceptance` removes the isolated `concord-acceptance` Compose volumes, builds the full stack, waits for all seven health checks, verifies bootstrap idempotency, runs the browser suite, and runs the PostgreSQL and Forgejo integration tests. Install Chromium once with `pnpm exec playwright install chromium` before running it.
