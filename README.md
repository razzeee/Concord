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

## Automatic workspace sources

Create a dedicated account in the bundled Forgejo and give its token permission to create private repositories, write repository contents, and administer repository webhooks. Set `PROVISIONING_FORGEJO_URL` and `PROVISIONING_FORGEJO_TOKEN` for the worker. Compose also passes the URL, but not the token, to the API. For a non-Compose deployment, set the same URL in the API environment. Set `PUBLIC_API_URL` to an address Forgejo can reach and allow that host in Forgejo's webhook settings.

The API records provisioning eligibility in the workspace-creation transaction when `PROVISIONING_FORGEJO_URL` is set. Restart both API and worker after changing this configuration. Workspaces created before enablement, including queued setup jobs, are not provisioned later. Already eligible workspaces fail visibly rather than silently skip provisioning if worker configuration disappears.

Setup activity reports progress and sanitized failures. After restoring Forgejo or replacing a revoked token and restarting the worker, a signed-in administrator can send `POST /api/system/workspaces/:workspaceId/provisioning/retry` to retry a failed operation. The operation resumes its deterministic repositories rather than creating new ones.

Setup being ready means repositories and authenticated webhooks are provisioned, not that every selected ref is currently healthy. Credential refresh preserves source status, errors, and pinned revisions. Use Synchronize on the Sources page to verify the ref with the refreshed credential; a deleted branch remains stale until its source is repaired and synchronized.

Automatically provisioned repositories remain platform-owned after a source is replaced or removed. Their contents and the service account's access are retained; replacement is not deletion or ownership transfer. Replacement sources never inherit the platform credential. Supply your own credential for a private replacement, even when using the original repository URL.

Each workspace can retain one platform-managed Forgejo connection and configure one owner connection. Saving owner credentials does not overwrite the platform connection or disconnect its sources and authenticated webhooks. Selecting an owner repository stages a replacement; only successful synchronization switches the active source. The sibling source remains connected to its original provider.

Provisioning serializes external effects per workspace using a PostgreSQL session advisory lock, without a transaction spanning Forgejo requests. Competing setup jobs retry before making external requests. Authorization-denied provisioning records a failed state and exposes administrator retry; the worker rechecks the retrying administrator's current authority.

## Penpot

Enable the workspace's design capability, then open **Design**. An owner can test and save a Penpot instance URL and personal access token, add file UUIDs, and request synchronization. Workspace members can inspect source health, imported object IDs, and retained snapshot metadata. Imported designs never publish product context into Git.

Concord supports structured file, board, flow, and local-component imports from Penpot 2.17.2, including retained saved versions. It does not render PNG/SVG previews or resolve linked-library definitions automatically. Snapshot documents live in S3/MinIO; PostgreSQL retains revisions, provenance, checksums, and object references.

Penpot imports require `S3_ENDPOINT`, `S3_BUCKET`, `S3_ACCESS_KEY_ID`, and `S3_SECRET_ACCESS_KEY`. `S3_REGION` defaults to `us-east-1`. The normal Compose stack wires these to bundled MinIO and creates the bucket on first import if missing. Storage checks happen inside bounded import attempts, so unavailable Penpot storage does not prevent unrelated worker queues from starting. Use non-placeholder credentials outside disposable deployments. Existing MinIO volumes must use their configured credentials.

Generate a callback URL explicitly in Design, then configure it as an active JSON webhook in the Penpot team's settings. The URL is a bearer secret shown only after generation; rotating it or saving the connection invalidates the previous URL. Set `PUBLIC_API_URL` to a URL Penpot can reach. Allow that exact callback host in Penpot's SSRF configuration when using a private network.

Native Penpot does not sign callbacks or supply delivery IDs. Concord authenticates the secret URL, durably records callbacks, and deduplicates their exact payload checksums. Only hints for selected files trigger imports. Polling reconciles sources every five minutes, including missed callbacks. Sources become stale if no successful synchronization occurs for five minutes, even if the worker is offline. Failed synchronization retains earlier evidence and exposes owner retry.

Concord's API and bundled Nginx redact callback paths from access logs. Nginx suppresses callback-location error logs because their request URLs cannot be redacted; the API retains sanitized diagnostics. Configure any additional proxies or observability tools to avoid recording callback secrets, request bodies, or generated callback responses. Use HTTPS outside an isolated local network.

Run `pnpm test:penpot` after building to qualify a fresh disposable Penpot deployment. See [live acceptance](docs/penpot.md) for scope, cleanup, and protocol evidence.

## Runner host setup

Isolated command execution uses a dedicated rootless Podman 5.8.4/crun 1.28 service on Linux, separate from Docker Compose. Explicit bootstrap and quiesced cross-store activation are required; old Docker execution identities cannot be replayed through Podman. XFS project quotas enforce disk limits independently of container memory. Dedicated-host isolation and browser acceptance remain required before deployment qualification.

Start the administrator-guided setup with:

```sh
bash scripts/setup-runner-host.sh
```

The wizard walks through compatible rootless packages, a dedicated service account, systemd delegation, and an administrator-selected XFS mount with project quotas. It does not install packages, format storage, change accounts, or restart services itself. It shows the manual steps and asks before running the read-only diagnostic with sudo. See [runner host operations](docs/runner-host.md) for scope and deployment requirements.

The diagnostic checks prerequisites only. Pool provisioning remains an administrator task; runtime integration and enforcement tests require explicit activation and a qualified dedicated host. Passing the diagnostic alone does not enable command execution. The existing application stack still starts with `docker compose up --build` without this setup.

## State ownership

- PostgreSQL owns users, sessions, workspaces, memberships, audit events, durable jobs, and ordered session events.
- MinIO owns large outputs and immutable Penpot snapshot documents.
- Git will own published context artifacts beginning in milestone 2.

## Checks

Run `pnpm check`, `pnpm test`, and `pnpm build` before submitting changes.

Database-backed acceptance tests require a migrated PostgreSQL database:

```sh
TEST_DATABASE_URL=postgres://concord:concord@localhost:5432/concord pnpm test:integration
```

Run `pnpm test:e2e` against the production Compose stack. The browser suite uses desktop and narrow-screen projects and reads `BOOTSTRAP_EMAIL`, `BOOTSTRAP_PASSWORD`, and `PLAYWRIGHT_BASE_URL` when set.

`pnpm test:acceptance` removes the isolated `concord-acceptance` Compose volumes, builds the full stack, waits for all seven health checks, verifies bootstrap idempotency, runs the browser suite, and runs the PostgreSQL and Forgejo integration tests. Install Chromium once with `pnpm exec playwright install chromium` before running it.
