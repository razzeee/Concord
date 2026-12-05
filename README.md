# Concord

Concord is a self-hosted workspace platform for product specs, Penpot designs, application code, and AI agent runs. Git holds your published product context and source repositories, PostgreSQL tracks workspace state and jobs, and local disk stores snapshots and large outputs.

The monorepo contains four apps and their shared packages:

- `apps/api` runs the Fastify HTTP API, OpenAPI spec, and MCP server.
- `apps/worker` runs background `pg-boss` jobs for repository sync, indexing, Penpot imports, and agent analysis.
- `apps/runner` handles isolated Git checkouts and optional sandboxed command execution.
- `apps/web` serves the React application and proxies API and AgentsView traffic in Compose.

## Requirements

- Node.js 26
- pnpm 10
- Docker with Compose

## Local setup

For local development:

1. Copy `.env.example` to `.env` and replace the placeholder values for `REPOSITORY_ENCRYPTION_KEY` and `RUNNER_TOKEN`.
2. Start PostgreSQL with `docker compose up -d postgres`. Add `forgejo` if you want local Git hosting.
3. Install dependencies with `pnpm install` and build the workspace packages with `pnpm --filter './packages/*' build`.
4. Load the local settings and apply the checked-in migrations:

   ```sh
   set -a
   . ./.env
   set +a
   export DATABASE_URL="postgres://concord:concord@localhost:${POSTGRES_PORT:-5432}/concord"
   export RUNNER_URL="http://127.0.0.1:${RUNNER_PORT:-4102}"
   pnpm db:migrate
   ```

5. Set `BOOTSTRAP_EMAIL` and `BOOTSTRAP_PASSWORD` to your admin credentials and run `pnpm db:bootstrap`.
6. Start the API, worker, runner, and web app with `pnpm dev`.
7. Open `http://localhost:5173`.

To run Oxlint on staged files before each commit, enable the tracked hook with `git config core.hooksPath .githooks`.

To run the full Compose stack instead, set `REPOSITORY_ENCRYPTION_KEY` and `RUNNER_TOKEN` in `.env`, then run `docker compose up --build`. Bootstrap the first admin account from the API container:

```sh
docker compose run --rm \
  -e BOOTSTRAP_EMAIL=admin@example.com \
  -e BOOTSTRAP_PASSWORD='replace-with-a-long-password' \
  api node packages/auth/dist/bootstrap.js
```

Open `http://localhost:4180` once the stack is healthy. Set `WEB_PORT` and a matching `WEB_ORIGIN` to use another host port. To include the bundled Penpot 2.19.5 services, add `--profile penpot` to `docker compose up`.

For Sentry or GlitchTip, see the optional settings in [`.env.example`](.env.example). To resolve browser stack traces, upload the JavaScript and source maps from `apps/web/dist/assets` to `~/assets` in the matching release. Compose uses `SENTRY_RELEASE` for the web build. When building with Vite directly, set `VITE_SENTRY_RELEASE` to the same value.

### Default ports

| Service                        | Port   | Env override                         |
| ------------------------------ | ------ | ------------------------------------ |
| Web in Compose                 | `4180` | `WEB_PORT`                           |
| Web in dev                     | `5173` | Vite default                         |
| API                            | `4100` | `API_HOST_PORT`                      |
| Worker                         | `4101` | Internal                             |
| Runner                         | `4102` | Loopback in dev, internal in Compose |
| PostgreSQL                     | `5432` | `POSTGRES_PORT`                      |
| Forgejo                        | `3000` | `FORGEJO_PORT`                       |
| Penpot with `--profile penpot` | `9090` | `PENPOT_PORT`                        |

AgentsView is optional. Set `AGENTSVIEW_WORKSPACE_ID` to the workspace UUID,
set `AGENTSVIEW_AUTH_TOKEN` to a random hex secret, and
start Compose with `--profile agentsview`. The web proxy at `/agentsview/`
requires membership in that workspace; the index is separate for each workspace.

## Single sign-on

Register Concord with your OpenID Connect provider as a confidential client using authorization code flow, S256 PKCE, `client_secret_basic`, and RS256 ID tokens. Set the redirect URI to `https://<concord-host>/api/auth/oidc/callback`.

Set `WEB_ORIGIN` to the public HTTPS origin and `COOKIE_SECURE=true`. You can configure your OpenID Connect provider in **Admin → Authentication** (`/admin/auth`) — including optional just-in-time (JIT) user creation with verified emails and allowed email domains — or via `OIDC_ISSUER`, `OIDC_CLIENT_ID`, and `OIDC_CLIENT_SECRET` environment variables on the API. Apply migrations and restart the API if using environment variables. Exclude callback query strings from reverse proxy logs.

When JIT user creation is disabled (or when using environment-variable configuration), link the provider's exact issuer and client-specific subject to an existing Concord user from **Admin → Users** (`/admin/users`), or in `psql`:

```sql
INSERT INTO oidc_identities (issuer, subject, user_id)
VALUES ('https://identity.example.org', 'provider-subject', '00000000-0000-4000-8000-000000000001');
```

With JIT disabled, email matches never create links. With JIT enabled, Concord requires `email_verified: true` from the configured provider and only auto-provisions brand-new non-admin users (with zero workspace access until added by a workspace admin); email matches never auto-link to existing local accounts. Delete a user's link to prevent future OIDC sign-ins. Password login stays available. Signing out ends only the Concord session.

## Automatic workspace sources

Concord can create private Forgejo repositories and webhooks for new workspaces.

Create a dedicated service account in Forgejo with permission to create private repositories, write contents, and manage webhooks. Set `PROVISIONING_FORGEJO_TOKEN` in `.env`. Compose defaults `PROVISIONING_FORGEJO_URL` to `http://forgejo:3000` when that token is present. Outside Compose, set `PROVISIONING_FORGEJO_URL` on both the API and the worker. Set `PUBLIC_API_URL` to an address Forgejo can reach and allow that host in Forgejo's webhook settings.

Restart both the API and the worker after changing these variables. The API only marks workspaces created after enablement as eligible, so older workspaces do not provision retroactively. If the worker loses its Forgejo configuration later, eligible workspaces fail visibly instead of skipping provisioning.

After you restore Forgejo or rotate a revoked token and restart the worker, a signed-in admin can retry a failed setup with `POST /api/system/workspaces/:workspaceId/provisioning/retry`. The retry resumes the same deterministic repositories instead of creating new ones.

Platform-provisioned repositories stay platform-owned if you replace or remove a source in Concord. Replacement sources never inherit the platform credential, so you must supply your own credential for a private replacement even when reusing the same URL. Each workspace can keep its platform Forgejo connection alongside one owner connection. Picking an owner repository stages the switch and only flips the active source after a clean sync.

## Penpot

Enable the design capability on a workspace, then open Design. Compose bundles Penpot 2.19.5 behind the `penpot` profile and sets `PENPOT_BASE_URL` to `http://penpot-frontend:8080`. You can use that bundled instance, which auto-provisions a project and starter file, or connect an external Penpot instance with a personal access token and file UUIDs.

Concord imports files, boards, flows, local components, and saved versions from Penpot 2.19.5. It links boards to stories and can generate or iterate on story mockups. It does not render PNG or SVG previews or resolve linked libraries.

Snapshot documents live on local disk under `CONCORD_ARTIFACT_DIR`, which Compose mounts at `/var/lib/concord-artifacts` using the `artifact-data` volume. PostgreSQL stores revisions, provenance, checksums, and object references.

To receive push updates, generate a callback URL in Design and add it as an active JSON webhook in Penpot's team settings. Native Penpot does not sign webhook payloads or send delivery IDs, so the callback URL itself is a bearer secret. Rotating the URL or saving the connection invalidates the old one. Set `PUBLIC_API_URL` to an address Penpot can reach and allow that exact host in `PENPOT_SSRF_ALLOWED_HOSTS`. Polling reconciles sources every five minutes to pick up missed callbacks.

Concord's API and bundled Nginx redact callback paths from access logs, and Nginx suppresses error logs on callback locations so secret URLs do not leak. Configure any external proxy or log collector the same way, and use HTTPS outside a local network.

Run `pnpm test:penpot` after `pnpm build` to qualify a fresh disposable Penpot 2.19.5 deployment. See [docs/penpot.md](docs/penpot.md) for scope and protocol details.

## Isolated command runner

Sandboxed command execution runs on a dedicated Linux host with rootless Podman 5.8.4, crun 1.28, and an XFS mount with project quotas. It sits outside the Docker Compose daemon and has no Docker fallback. Without that host setup, the rest of Concord still runs fine with `docker compose up --build`, and the runner refuses sandboxed commands fail-closed.

Start the administrator-guided setup with:

```sh
bash scripts/setup-runner-host.sh
```

The wizard walks through packages, a dedicated service account, systemd delegation, and an XFS mount with project quotas. It does not install packages, format disks, edit accounts, or restart services on its own. It prints the manual steps and asks before running a read-only diagnostic with `sudo`.

The diagnostic checks host prerequisites. The [runner host guide](docs/runner-host.md) covers pool setup, the Compose override, and enforcement tests.

## State ownership

- PostgreSQL owns users, sessions, workspaces, memberships, drafts, indexed metadata, audit events, durable `pg-boss` jobs, and agent session state.
- Git owns published canonical context artifacts and application source code.
- Local artifact storage under `CONCORD_ARTIFACT_DIR` owns Penpot snapshot documents, command worktree captures, and large outputs.

## Checks and tests

Run these before submitting changes:

```sh
pnpm format:check
pnpm lint
pnpm check
pnpm test
pnpm build
```

`pnpm format:check` checks formatting across the repository with Prettier; run `pnpm format` to fix formatting. Oxlint checks tracked files changed since the branch diverged from `origin/main`. Stage new files to include them in local lint checks, or pass a base ref as an argument to `pnpm lint` to compare directly against a different revision.

When API schemas change, regenerate the OpenAPI document and web client with `pnpm api:generate`.

Database-backed integration tests need a migrated PostgreSQL database:

```sh
TEST_DATABASE_URL=postgres://concord:concord@localhost:5432/concord pnpm test:integration
```

`pnpm test:e2e` runs the Playwright desktop and narrow-screen suites against the Compose stack. Install Chromium once with `pnpm exec playwright install chromium`. The suite reads `BOOTSTRAP_EMAIL`, `BOOTSTRAP_PASSWORD`, and `PLAYWRIGHT_BASE_URL` when set.

`pnpm test:penpot` runs the disposable live Penpot 2.19.5 acceptance suite.

`pnpm test:acceptance` runs `scripts/acceptance.sh` against an isolated `concord-acceptance` Compose project. It runs rootless runner isolation tests, browser suites, and PostgreSQL and Forgejo integration tests, and expects a configured runner host.

## Private model discovery

For a model server on a private network, set `CONCORD_MODEL_DISCOVERY_ALLOWED_PRIVATE_HOSTS` in the API environment. Compose reads it from `.env`. Use a comma-separated list of trusted hostnames or addresses, for example `llm.internal,192.168.1.15`. Discovery also allows loopback model endpoints and `host.docker.internal`. On Linux Docker Engine, the API container needs a host gateway mapping to resolve `host.docker.internal`.

## More docs

- [V1 release notes and limits](docs/v1-release-notes.md)
- [Product owner guide](docs/product-owner-guide.md)
- [Penpot live acceptance](docs/penpot.md)
- [Runner host operations](docs/runner-host.md)
- [Backup and recovery](docs/reference-recovery.md)
- [Local demo notes](docs/local-demo.md)
