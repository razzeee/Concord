# Forgejo & Git Import Mechanics

Date: 2026-12-04
Ticket: `.scratch/workspace-import/issues/01-forgejo-git-import-mechanics.md`

## Executive Summary

Concord bundles **Forgejo `17.0.2`** (`compose.yaml:19`) and provisions every workspace's managed primary application repository ahead of time with an initial seed commit on `main`, a Forgejo webhook, a `repository_connections` row, and an initial `application_index_runs` job (`apps/worker/src/service.ts:570-687`).

**Recommendation:** Import external HTTPS Git repositories into the already-provisioned managed Forgejo repository via a **worker-orchestrated, `apps/runner`-executed explicit-refspec fetch and push** (`+refs/heads/*:refs/heads/*` and `+refs/tags/*:refs/tags/*`), exposed through a new client method in `packages/git/src/index.ts` and a hardened endpoint in `apps/runner`.

Do **not** use Forgejo's `POST /api/v1/repos/migrate` endpoint (it cannot target an existing repository, runs synchronously up to 600s, does not support bearer-token auth for plain Git, and forces destructive delete-and-recreate that churns `externalRepositoryId` and webhooks), and do **not** run `git` directly in `apps/worker` (the `worker` container image does not install `git`; `apps/runner` owns Git binaries and hardened mirror execution) or use blind `git push --mirror` (which pushes provider-internal refs like `refs/pull/*` and fails when trying to delete Forgejo's default `main` branch).

---

## 1. Bundled Forgejo Version & Current Provisioning Mechanics

### Bundled Forgejo configuration

- **Image:** `codeberg.org/forgejo/forgejo:17.0.2` (`compose.yaml:19`).
- **Database & URL:** SQLite (`FORGEJO__database__DB_TYPE: sqlite3`), internal `ROOT_URL: http://forgejo:3000/`, registration disabled, install lock enabled (`compose.yaml:21-26`).
- **Webhook allowlist:** `FORGEJO__webhook__ALLOWED_HOST_LIST: api` (`compose.yaml:27`).
- **Migration settings:** Not overridden in `compose.yaml`, so Forgejo `17.0.2` defaults apply: `ALLOWED_DOMAINS=""`, `BLOCKED_DOMAINS=""`, `ALLOW_LOCALNETWORKS=false`, `SKIP_TLS_VERIFY=false`, `ALLOW_UNENCRYPTED=false`, `MAX_ATTEMPTS=3`, `RETRY_BACKOFF=3` ([Forgejo v17.0.2 `modules/setting/migrations.go`](https://codeberg.org/forgejo/forgejo/raw/tag/v17.0.2/modules/setting/migrations.go), [Forgejo Configuration Cheat Sheet](https://forgejo.org/docs/latest/admin/config-cheat-sheet)).

### How `workspace_provisioning` creates the managed primary application repo

1. **Enqueue on workspace creation:** When `PROVISIONING_FORGEJO_URL` is configured (`apps/api/src/server.ts:23`), `createWorkspace` inserts a `workspace_provisioning` row with `status: "provisioning"`, `step: "starting"`, and a unique `operationId` (`apps/api/src/workspace-creation.ts:17`, `packages/database/src/schema.ts:311-324`).
2. **Advisory-locked provisioning worker:** `processWorkspaceCreated` acquires a PostgreSQL session advisory lock (`${workspaceId}:provisioning-effects`) and runs `processWorkspaceProvisioning` (`apps/worker/src/service.ts:472-515`, retry limit `2` in `apps/worker/src/queue-bootstrap.ts:6,10`).
3. **Managed `forgejo_connections` row:** Upserts a row in `forgejo_connections` with `managed: true`, `baseUrl: options.baseUrl`, encrypted `PROVISIONING_FORGEJO_TOKEN`, a random 32-byte `webhookSecretEncrypted`, and a unique `webhookId` UUID (`apps/worker/src/service.ts:544-567`, `packages/database/src/schema.ts:153-172`). Note the unique constraint `forgejo_connection_workspace_managed_unique` on `(workspaceId, managed)`.
4. **Managed Forgejo repository creation:** For each `kind` in `["context", "primary_application"]` (`apps/worker/src/service.ts:570-621`):
   - Computes repo name `${safeSlug}-application` (falling back to `${safeSlug}-${workspaceId.slice(0, 8)}-application` on `ForgejoRepositoryNameConflict`) and ownership marker `concord-workspace:${workspaceId}:primary_application` stored in Forgejo's `description` field (`apps/worker/src/service.ts:592-614`, `packages/git/src/forgejo.ts:400`).
   - Calls `ensureWorkspaceRepository` (`packages/git/src/forgejo.ts:290-328`):
     - `GET /api/v1/repos/{owner}/{name}`; if 404, `POST /api/v1/user/repos` with `{ name, description: marker, private: true, auto_init: true, default_branch: "main" }`.
     - Verifies `private === true`, `description === marker`, and `permissions.admin && permissions.push` (`packages/git/src/forgejo.ts:397-403`).
     - Reads the seed commit via `GET /api/v1/repos/{owner}/{name}/commits?sha=main&limit=1&page=1`. If Forgejo returned 404/empty despite `auto_init: true`, it explicitly creates `README.md` (`# ${name}\n`, message `"Initial commit"`) via `POST /api/v1/repos/{owner}/{name}/contents/README.md` (`packages/git/src/forgejo.ts:310-327`).
   - **Important consequence:** A freshly provisioned managed primary application repository is **not** a 0-commit empty Git repository—it always has a single initial seed commit on branch `main`.
5. **Webhook registration:** Calls `ensureRepositoryWebhook` (`packages/git/src/forgejo.ts:329-362`), registering an active `forgejo` webhook to `${publicApiUrl}/api/webhooks/forgejo/${connection.webhookId}` with `content_type: "json"`, HMAC secret, and events `["push", "create", "delete", "pull_request", "pull_request_review_approved", "pull_request_review_rejected"]`.
6. **Persisting `repository_connections` & triggering indexing:** `saveProvisionedRepository` (`apps/worker/src/service.ts:646-687`):
   - Upserts `repository_connections` (`kind: "primary_application"`, `managed: true`, `forgejoConnectionId`, `externalRepositoryId`, `fullName`, `defaultBranch: "main"`, `ref: "main"`, `url: repository.cloneUrl`, `credentialEncrypted: { username: owner, token }`, `status: "current"`, `currentRevision: seedCommit.revision`, `sourceGeneration: 1`, `generation: 1`).
   - Inserts one row into `repository_revisions` using `operationId: saved.id` and `revision: seedCommit.revision` (`apps/worker/src/service.ts:680`).
   - Calls `enqueueRepositoryReindex(tx, saved, repository.revision)` (`apps/worker/src/service.ts:448-453, 681`), enqueuing an `application-reindex` job in `job_outbox`.
   - Advances `workspace_provisioning.step` to `"application_repository_ready"` and finally `"ready"`.

---

## 2. Approach Comparison: Forgejo `/api/v1/repos/migrate` vs. Runner-Side Git Fetch/Push

### Critical Concord architecture constraint: `apps/worker` has no `git` binary

In `Dockerfile:41-49`:

- `FROM runtime AS worker` does **not** install `git`.
- `FROM runtime AS runner` installs `git` and `util-linux` (`RUN apk add --no-cache git util-linux`) and owns `/var/lib/concord-runner`.
- `packages/git/src/index.ts` is an HTTP client facade that delegates all Git operations (`/repositories/resolve`, `/repositories/snapshot`, `/repositories/application-snapshot`, `/repositories/draft-preview`, `/repositories/publish-draft`) to `apps/runner`.

Therefore, a "worker-side" Git import in Concord means **the worker orchestrates a new `apps/runner` endpoint** via `packages/git/src/index.ts`, reusing `apps/runner`'s hardened Git subprocess controls.

### Option A: Forgejo `POST /api/v1/repos/migrate`

Verified directly against Forgejo `v17.0.2` source code:

- **Cannot target an existing repository:** `Migrate` always calls `repo_service.CreateRepositoryDirectly(...)` with `Status: repo_model.RepositoryBeingMigrated` ([`routers/api/v1/repo/migrate.go`](https://codeberg.org/forgejo/forgejo/raw/tag/v17.0.2/routers/api/v1/repo/migrate.go)). If the managed repo already exists, Forgejo returns **HTTP 409 Conflict** (`"The repository with the same name already exists."`).
- **Delete-and-recreate breaks Concord invariants:** Deleting the managed repo (`DELETE /api/v1/repos/{owner}/{repo}`) and recreating it via `/api/v1/repos/migrate` would:
  - Mint a **new `externalRepositoryId`** in Forgejo, requiring coordinated updates to `repository_connections.externalRepositoryId`, `url`, `defaultBranch`, `ref`, and re-registration of the Forgejo webhook.
  - Create a **destructive window**: if the external clone fails (bad token, network timeout, invalid URL), Forgejo rolls back and deletes the migrating repo, leaving the workspace with no managed Forgejo repo at all until reprovisioned.
- **Synchronous HTTP call with 10-minute timeout:** `Migrate` executes `migrations.MigrateRepository(...)` synchronously before returning `201 Created` ([`routers/api/v1/repo/migrate.go`](https://codeberg.org/forgejo/forgejo/raw/tag/v17.0.2/routers/api/v1/repo/migrate.go)), with Forgejo's default `git.timeout.MIGRATE = 600` seconds ([`modules/setting/git.go`](https://codeberg.org/forgejo/forgejo/raw/tag/v17.0.2/modules/setting/git.go)). Concord's `createForgejoProvider` enforces a 10-second `AbortSignal.timeout(10_000)` (`packages/git/src/forgejo.ts:255`).
- **Plain-Git auth & wiki quirks:**
  - For plain Git (`service: "git"` or omitted), `PlainGitDownloader` ([`services/migrations/git.go`](https://codeberg.org/forgejo/forgejo/raw/tag/v17.0.2/services/migrations/git.go)) does **not** use `auth_token` (`GitServiceType.TokenAuth()` is `false` for `PlainGitService` in [`modules/structs/repo.go`](https://codeberg.org/forgejo/forgejo/raw/tag/v17.0.2/modules/structs/repo.go)). Instead, `forms.ParseRemoteAddr(form.CloneAddr, form.AuthUsername, form.AuthPassword)` embeds `auth_username:auth_password` directly into the clone URL passed to `git clone --mirror` ([`services/forms/repo_form.go`](https://codeberg.org/forgejo/forgejo/raw/tag/v17.0.2/services/forms/repo_form.go)).
  - When `downloader == nil` (plain Git), `newDownloader` sets `opts.Wiki = true` unconditionally ([`services/migrations/migrate.go`](https://codeberg.org/forgejo/forgejo/raw/tag/v17.0.2/services/migrations/migrate.go)), causing an extra `.wiki.git` clone attempt on every import.
  - On non-mirror migrations, `CleanUpMigrateInfo` removes the `origin` remote ([`services/repository/migrate.go`](https://codeberg.org/forgejo/forgejo/raw/tag/v17.0.2/services/repository/migrate.go)), but `OriginalURL` is stored on the Forgejo repository record (`form.CloneAddr`) and `repo.CloneURL` (which includes embedded credentials) is emitted to `log.Trace(...)` if trace logging is enabled ([`services/migrations/migrate.go`](https://codeberg.org/forgejo/forgejo/raw/tag/v17.0.2/services/migrations/migrate.go)).
- **DNS-rebinding SSRF gap:** Forgejo's `MigrateRepositoryGitData` validates the URL via `allowlist.IsMigrateURLAllowed()` (Go `net.LookupIP`) and sets `ProhibitHTTPRedirect: true`, but then spawns an external `git clone --mirror` subprocess that performs its own independent DNS resolution—a documented TOCTOU DNS-rebinding SSRF issue ([Forgejo issue #13433](https://codeberg.org/forgejo/forgejo/issues/13433)).
- **No disk-budget enforcement in Concord:** Forgejo clones directly into `forgejo-data` without Concord's runner capacity/quota guards.

### Option B: Runner-Side Git Fetch + Push (Explicit Refspecs vs. `--mirror`)

| Aspect                                                                            | Blind `git clone --mirror` + `git push --mirror`                                                                   | Explicit refspec `git fetch` + `git push` (Recommended)                                                                                                                                |
| --------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Targets existing provisioned repo**                                             | Yes (keeps `externalRepositoryId`, webhook, `marker` description)                                                  | Yes (keeps `externalRepositoryId`, webhook, `marker` description)                                                                                                                      |
| **Provider-internal refs (`refs/pull/*`, `refs/merge-requests/*`, `refs/for/*`)** | Fetched and pushed; Forgejo rejects hidden/PR refs or pollutes the repo                                            | Excluded by fetching only `+refs/heads/*:refs/heads/*` and `+refs/tags/*:refs/tags/*`                                                                                                  |
| **Default branch mismatch (e.g., external `master` vs. provisioned `main`)**      | `git push --mirror` implies `--prune` and tries to delete Forgejo's current `HEAD` (`main`), which Forgejo rejects | Push all branches & tags first -> `PATCH /api/v1/repos/{owner}/{repo}` to set `default_branch` -> optionally delete orphaned seed `main` branch afterward                              |
| **Empty external repo (0 commits)**                                               | Fails or leaves broken state                                                                                       | Detected cleanly after `ls-remote` / `fetch` (reject or treat as no-op with clear error code)                                                                                          |
| **TOCTOU guard against concurrent push to managed repo**                          | Blindly overwrites everything (`--mirror` force-updates and prunes)                                                | Can guard overwriting `main` with `--force-with-lease=refs/heads/main:<seedRevision>` (when `main` exists in source) and advisory-lock the connection                                  |
| **Disk, timeout & transport hardening**                                           | Needs custom wrapper                                                                                               | Directly reuses `apps/runner/src/command-sources.ts` patterns (`GIT_CONFIG_NOSYSTEM`, `http.followRedirects=false`, scoped `http.<url>.extraHeader`, bounded disk/time, zeroed stderr) |

### Recommended Runner-Side Import Sequence

1. **Pre-flight validation & empty/seed-only check** (see Section 3).
2. **Runner endpoint** (e.g. `POST /repositories/import` called from worker via `packages/git`):
   - Creates an ephemeral bare directory under `RUNNER_CHECKOUT_ROOT` (cleaned up in `finally`).
   - Runs `git ls-remote --symref <sourceUrl> HEAD` (with hardened env and URL-scoped auth header) to discover the source repository's default branch (`ref: refs/heads/<branch>\tHEAD`), falling back to `main`, `master`, or the first branch if `HEAD` is detached/unspecified.
   - Runs `git fetch --no-recurse-submodules --prune <sourceUrl> +refs/heads/*:refs/heads/* +refs/tags/*:refs/tags/*` under bounded timeout and disk monitoring.
   - Resolves the imported default branch's tip commit SHA and committer timestamp (`git rev-parse refs/heads/<defaultBranch>` and `git show -s --format=%cI <sha>`).
   - Pushes branches and tags to the managed Forgejo repository using the platform Forgejo credential scoped to the Forgejo URL:
     - If `refs/heads/<seedBranch>` is also in the source, `--force` (or `--force-with-lease=refs/heads/<seedBranch>:<seedRevision>`) replaces the unrelated seed commit cleanly.
     - Push `+refs/heads/*:refs/heads/*` and `+refs/tags/*:refs/tags/*`.
   - Returns `{ defaultBranch, revision, sourceTimestamp, branchCount, tagCount }`.
3. **Forgejo default-branch update (if changed):** If `importedDefaultBranch !== existing.defaultBranch`, call `PATCH /api/v1/repos/{owner}/{repo}` with `{ default_branch: importedDefaultBranch }` ([`modules/structs/repo.go`](https://codeberg.org/forgejo/forgejo/raw/tag/v17.0.2/modules/structs/repo.go): `EditRepoOption.DefaultBranch`).
4. **Atomic Concord DB commit** (see Section 3): update `repository_connections`, insert `repository_revisions`, enqueue `application-reindex`.
5. **Cleanup orphaned seed branch (if any):** If the imported repo did **not** contain Forgejo's original seed branch (`main`), delete `refs/heads/main` in Forgejo **after** step 3 (`PATCH default_branch`) and step 4 (updating `repository_connections.ref`) so neither Forgejo nor Concord's webhook handler rejects or trips over deleting the old default branch.

---

## 3. Interaction with Concord State (`repository_connections`, Webhooks, `applicationIndexRuns`, Seed Detection)

### Detecting empty / seed-only vs. user-committed managed repos

Because `workspace_provisioning` initializes the managed repo with `auto_init: true` (`packages/git/src/forgejo.ts:302`) and records 1 initial revision in `repository_revisions` (`apps/worker/src/service.ts:680`), an untouched managed repo has **1 commit on `main`**, not 0.

Checking Concord's database alone is **insufficient**: a user could have pushed directly to Forgejo while webhooks were delayed/offline, or pushed to a non-default branch (which `processForgejoWebhookDelivery` ignores at `apps/worker/src/service.ts:1079`).

A safe, fail-closed seed-only check must verify **both** Concord state and live Forgejo/Git state:

1. **Concord DB:** `workspace_provisioning.status === "ready"`, and the workspace's `primary_application` row in `repository_connections` has `managed === true` and `deletedAt === null`. Look up the initial provisioned seed revision from `repository_revisions` (where `connectionId = repo.id` and `operationId = repo.id`, written by `saveProvisionedRepository` at `apps/worker/src/service.ts:680`).
2. **Live Forgejo / Git refs:** Check all refs in the managed Forgejo repo (either via Forgejo API `GET /api/v1/repos/{owner}/{repo}/branches` + `/tags`, or via `git ls-remote` on the runner):
   - Must have **0 tags** and **at most 1 branch** (`repository.defaultBranch`, i.e., `main`).
   - If 1 branch exists, its tip SHA must equal the recorded `seedRevision` (or, if `empty: true`, 0 commits).
   - If any extra branch, tag, or newer commit exists, refuse the import fail-closed (unless an explicit destructive-overwrite confirmation is designed later).
3. **TOCTOU protection:** Acquire the connection advisory lock (`repository:${connection.id}`, matching `apps/worker/src/service.ts:708`) and use `--force-with-lease=refs/heads/${seedBranch}:${seedRevision}` when pushing over the seed branch so a concurrent direct push to Forgejo cannot be silently clobbered.

### Updating `repository_connections` (`sourceGeneration`, `generation`, `currentRevision`, `defaultBranch`, `ref`)

- **Increment `sourceGeneration` (`sourceGeneration + 1`):**
  - `application_index_runs` enforces a partial unique index on `(connectionId, revision, sourceGeneration)` where `status = 'completed'` (`packages/database/src/schema.ts:468`).
  - Code APIs, analysis sessions, and requirement-impact provenance pin `(connectionId, sourceGeneration, revision)` (`apps/api/src/app.ts:408-413, 538, 588-592`).
  - Replacing the provisioned seed commit with an unrelated imported Git history is a new source lineage; incrementing `sourceGeneration` cleanly separates the seed index from the imported repository's index and marks any prior analysis sessions stale.
- **Increment `generation` (`generation + 1`):**
  - `generation` is the optimistic-concurrency token checked by `processForgejoWebhookDelivery` (`apps/worker/src/service.ts:1090`), `processRepositorySynchronization` (`apps/worker/src/service.ts:716,757`), and `processApplicationIndex` (`apps/worker/src/service.ts:1568,1603`).
- **Update `defaultBranch`, `ref`, `currentRevision`, `sourceTimestamp`, `synchronizedAt`, `status: "current"`, `errorCode: null`:**
  - Keep `managed: true`, `forgejoConnectionId`, `externalRepositoryId`, `fullName`, `url`, and `credentialEncrypted` unchanged (still the platform-managed Forgejo repository).
  - Insert a new `repository_revisions` row with the import `operationId`, imported `revision`, `url`, `ref: importedDefaultBranch`, and new `sourceGeneration`.
  - Call `enqueueRepositoryReindex(tx, updatedConnection, importedRevision)` (`apps/worker/src/service.ts:448-453`) to immediately trigger `application-reindex`.

### Webhook interaction during multi-branch push

When `apps/runner` pushes branches and tags to Forgejo, Forgejo dispatches `push` and `create` webhooks to `/api/webhooks/forgejo/:webhookId` (`apps/api/src/app.ts:688-722`).

- **Non-default branches & tags:** `processForgejoWebhookDelivery` (`apps/worker/src/service.ts:1079-1082`) checks `event.ref !== refs/heads/${repository.ref}` and immediately marks all other branches and tags as `ignored` (`unsupported_branch`).
- **Tracked branch race:** If a `push` webhook for `main` arrives _during_ the import (before the import commits its DB update), `processForgejoWebhookDelivery` could resolve the new tip under the old `sourceGeneration: 1`. Once the import commits with `generation + 1` and `sourceGeneration + 1`, `selectionIsCurrent` (`apps/worker/src/service.ts:1086-1099`) detects the `generation`/`sourceGeneration` mismatch and marks the stale webhook `ignored` (`superseded`), while `processApplicationIndex` (`apps/worker/src/service.ts:1568,1603`) discards any stale reindex job for the old `generation`.
- **Orphaned seed-branch deletion hazard:** `processForgejoWebhookDelivery` does **not** special-case `event.deleted` (`apps/worker/src/service.ts:1074-1150`); if a `delete` event matches `repository.ref`, it calls `resolver(...)`, which fails and marks both `repository_connections` (`stale`) and `forgejo_connections` (`unavailable`). **Therefore, always update `repository_connections.ref` / `defaultBranch` to `importedDefaultBranch` BEFORE deleting an orphaned seed `main` branch** so the `delete` webhook for `refs/heads/main` is cleanly ignored as `unsupported_branch`.

### `applicationIndexRuns` size limits after import

After import, `processApplicationIndex` (`apps/worker/src/service.ts:1560-1630`) calls `apps/runner`'s `readApplicationSnapshot` (`apps/runner/src/app.ts:376-438`), which enforces:

- **Max 10,000 tracked files** (`apps/runner/src/app.ts:394` -> `snapshot_too_large`).
- **Max 1 MiB per file** (excluded as `oversized`, non-fatal, `apps/runner/src/app.ts:410`).
- **Max 32 MiB total indexed UTF-8 text** (`apps/runner/src/app.ts:422` -> `snapshot_too_large`).

Large imported repositories will succeed at the Git/Forgejo layer, but their `applicationIndexRuns` will fail visibly with `application_index_failed` if they exceed 10,000 tracked files or 32 MiB of indexable text. The import UX/status should distinguish "Git import succeeded" from "application indexing failed / exceeded limits."

---

## 4. Security, Auth, SSRF, Size/Timeout & Credential-Redaction Constraints

### Authentication over external HTTPS

- **Never embed credentials in URLs:** Both `saveRepositoryConnectionSchema` (`packages/contracts/src/index.ts:165`) and `commandRepositoryUrlSchema` (`packages/contracts/src/command-source-preparation.ts:7-13`) reject URLs with `user:pass@`.
- **Git Smart HTTP Basic vs. Bearer auth quirk:**
  - Currently `apps/runner/src/app.ts:176-178` and `apps/runner/src/command-sources.ts:104` send `Authorization: Bearer <token>` when `credential.username` is omitted, and `Authorization: Basic base64(username:token)` when `username` is present.
  - However, **GitHub** requires a non-empty username with HTTP Basic auth for PATs over Git HTTPS ([GitHub Docs: Managing your personal access tokens](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/managing-your-personal-access-tokens): _"If you do not enter a username, you will receive an error message that your credentials are invalid"_), and **GitLab** similarly requires any non-empty username (e.g., `oauth2`) with the token as password over Git HTTPS ([GitLab Docs: Personal access tokens](https://docs.gitlab.com/user/profile/personal_access_tokens)).
  - **Recommendation:** Support `{ username?: string; token: string }` via `repositoryCredentialSchema` (`packages/contracts/src/repository-credential.ts:3-6`), and when `username` is omitted for an HTTPS Git import, default to HTTP Basic auth with a standard placeholder username (e.g. `x-access-token`) rather than `Bearer`, or explicitly allow optional username with `x-access-token` fallback.
- **Scope headers to the exact URL:** Use `http.${sourceUrl}.extraHeader` (as in `apps/runner/src/command-sources.ts:104`), **not** global `http.extraHeader` (which `apps/runner/src/app.ts:182` currently uses and would leak the external token if a redirect or submodule ever occurred). Reject `\r`, `\n`, `\0` in tokens and `:` in usernames (`apps/runner/src/command-sources.ts:103`).

### URL validation & SSRF protection

- **Existing gap in `apps/runner/src/app.ts:228-233`:** `validateRepositoryUrl` only checks the scheme (`http://`, `https://`, `ssh://`)—it has **no** private-IP blocking and **no** `http.followRedirects=false`.
- **Hardened baseline to reuse from `apps/runner/src/command-sources.ts:92-107, 296-297`:**
  - Strict URL schema (`commandRepositoryUrlSchema`): reject whitespace, control characters, backslashes, credentials, query strings, and fragments.
  - **Require `https://` only** for external import sources (reject `http://`, `ssh://`, `file://`, `git://`, local paths). Allow plain `http://` only for the destination managed Forgejo origin via `RUNNER_TRUSTED_REPOSITORY_HTTP_ORIGINS` (`compose.yaml:123`).
  - Git transport hardening:
    - `GIT_CONFIG_NOSYSTEM=1`, `GIT_CONFIG_GLOBAL=/dev/null`, `GIT_TERMINAL_PROMPT=0`
    - `core.hooksPath=/dev/null`, `credential.helper=""`, `http.followRedirects=false`, `http.sslVerify=true`
    - `protocol.allow=never`, `protocol.https.allow=always`, `fetch.uriprotocols=""`, `transfer.bundleURI=false`, `GIT_ALLOW_PROTOCOL=https` (for external fetch)
- **Private-network / SSRF blocking:**
  - Reject single-label/internal hostnames (e.g., `localhost`, `forgejo`, `api`, `postgres`, `runner`, `penpot-backend`) and IP literals or DNS resolutions in loopback (`127.0.0.0/8`, `::1`), RFC 1918 (`10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`), link-local / cloud metadata (`169.254.0.0/16`, `fe80::/10`), CGNAT (`100.64.0.0/10`), and IPv6 ULA (`fc00::/7`).
  - **DNS-rebinding caveat:** As documented in [Forgejo issue #13433](https://codeberg.org/forgejo/forgejo/issues/13433), pre-flight DNS resolution before spawning `git` has a TOCTOU window because `git-remote-https` (libcurl) resolves DNS again on connect. `http.followRedirects=false` closes redirect-based SSRF, and pre-flight DNS checks block direct private-IP/internal-hostname SSRF; closing DNS rebinding completely requires either a dial-time-checked local HTTP proxy (`http.proxy`) on the runner or host/container egress firewall rules.

### Size & timeout limits

- `apps/runner/src/app.ts:187-189` uses `execFile` with **no timeout** and a 1 MiB `maxBuffer`—unsuitable for full-repo imports.
- Reuse `apps/runner/src/command-sources.ts`'s bounded `spawn` pattern (`detached: true`, process-group `SIGTERM` -> 2s `SIGKILL`, bounded `stderr` buffer, 250ms disk-usage polling, `statfs` free-space check) with import-appropriate limits:
  - Reference baseline in `packages/contracts/src/command-source-preparation.ts:61`: `fetchMs: 90_000`, `passMs: 240_000`, `mirrorBytes: 4 GiB`, `freeBytes: 2 GiB`.
  - For full-history multi-branch import + push to Forgejo, use a dedicated import budget (e.g., fetch/push timeout 300–600s matching Forgejo's `MIGRATE = 600s`, explicit repo size cap such as 2–4 GiB, and `pg-boss` job `expireInSeconds` strictly greater than the runner timeout so `pg-boss` does not redeliver an in-flight import).
  - Ensure `git push` to local Forgejo sets adequate `http.postBuffer` or uses chunked transfer if large packs are pushed over HTTP/1.1.

### Credential redaction & one-shot lifecycle

- **One-shot credential storage:** The external import token is **not** a permanent source credential (the managed Forgejo repo continues using the platform Forgejo token). If persisted for async `pg-boss` execution/retry, encrypt it with `encryptRepositoryCredential` (`packages/git/src/index.ts:12-17`) in a dedicated DB column (never inside `job_outbox.payload` or `pg-boss` job JSON), and **clear/null it immediately** upon terminal completion or failure.
- **No secret leakage in logs, events, or errors:**
  - Never include credentials in `session_events`, `audit_events`, or error messages (matching the invariant tested in `apps/worker/src/service.test.ts:973-980`).
  - Classify `git` stderr into fixed error codes and zero the `stderr` buffer in `finally` (`apps/runner/src/command-sources.ts:135-143`).
  - Keep worker-to-runner credential-bearing requests on the internal network and never behind body-logging proxies (`docs/runner-host.md:254`).

---

## Primary Sources Cited

- **Concord codebase:**
  - `compose.yaml:18-36, 76-135` (Forgejo `17.0.2`, worker, runner env & volumes)
  - `Dockerfile:34-49` (`api`, `worker`, `runner` container packages—`worker` has no `git`)
  - `packages/database/src/schema.ts:153-172, 255-294, 311-344, 445-477` (`forgejo_connections`, `repository_connections`, `workspace_provisioning`, `application_index_runs`)
  - `packages/git/src/index.ts:12-90` (credential encryption, runner HTTP clients)
  - `packages/git/src/forgejo.ts:238-403` (`createForgejoProvider`, `ensureWorkspaceRepository`, `ensureRepositoryWebhook`, 10s timeout)
  - `packages/contracts/src/index.ts:110-196`, `packages/contracts/src/repository-credential.ts:1-6`, `packages/contracts/src/command-source-preparation.ts:7-13, 61`
  - `apps/api/src/workspace-creation.ts:8-17`, `apps/api/src/app.ts:396-418, 538-592, 688-722, 1135-1197, 1820-1877`
  - `apps/worker/src/service.ts:448-687, 705-784, 1035-1215, 1560-1630`, `apps/worker/src/queue-bootstrap.ts:6-10`
  - `apps/runner/src/app.ts:173-233, 376-489`, `apps/runner/src/command-sources.ts:83-145, 257-320`
  - `docs/runner-host.md:254`
- **Forgejo `v17.0.2` official source & documentation:**
  - [`routers/api/v1/repo/migrate.go`](https://codeberg.org/forgejo/forgejo/raw/tag/v17.0.2/routers/api/v1/repo/migrate.go)
  - [`services/repository/migrate.go`](https://codeberg.org/forgejo/forgejo/raw/tag/v17.0.2/services/repository/migrate.go)
  - [`services/migrations/migrate.go`](https://codeberg.org/forgejo/forgejo/raw/tag/v17.0.2/services/migrations/migrate.go)
  - [`services/migrations/git.go`](https://codeberg.org/forgejo/forgejo/raw/tag/v17.0.2/services/migrations/git.go)
  - [`services/forms/repo_form.go`](https://codeberg.org/forgejo/forgejo/raw/tag/v17.0.2/services/forms/repo_form.go)
  - [`modules/structs/repo.go`](https://codeberg.org/forgejo/forgejo/raw/tag/v17.0.2/modules/structs/repo.go)
  - [`modules/setting/git.go`](https://codeberg.org/forgejo/forgejo/raw/tag/v17.0.2/modules/setting/git.go)
  - [`modules/setting/migrations.go`](https://codeberg.org/forgejo/forgejo/raw/tag/v17.0.2/modules/setting/migrations.go)
  - [Forgejo Configuration Cheat Sheet](https://forgejo.org/docs/latest/admin/config-cheat-sheet)
  - [Forgejo Issue #13433 (TOCTOU DNS-rebinding SSRF in plain Git migrations)](https://codeberg.org/forgejo/forgejo/issues/13433)
- **Git host HTTPS auth documentation:**
  - [GitHub Docs: Managing your personal access tokens](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/managing-your-personal-access-tokens)
  - [GitLab Docs: Personal access tokens](https://docs.gitlab.com/user/profile/personal_access_tokens)
