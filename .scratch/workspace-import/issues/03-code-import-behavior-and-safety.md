# 03: Code import behavior and overwrite safety

Type: grilling
Status: resolved
Blocked by: 01

## Question

How should one-time Code import from a known HTTPS Git endpoint into Concord's managed Forgejo primary application repository behave in all edge cases?

Decisions to settle:

1. Which import mechanism to use (based on [01: Forgejo & Git import mechanics](./01-forgejo-git-import-mechanics.md)).
2. Exact behavior when the managed Forgejo repository is empty/fresh vs. already contains user commits (guardrails, destructive-replace confirmation, or refusal).
3. Default branch handling when the imported repo's default branch differs from the provisioned repo's default branch (e.g., `master` vs. `main`).
4. Size/timeout boundaries, failure modes, and how post-import synchronization and application indexing trigger.

## Answer

### 1. Import Mechanism

- **Worker-orchestrated, `apps/runner`-executed explicit-refspec fetch and push** (`+refs/heads/*:refs/heads/*` and `+refs/tags/*:refs/tags/*`) into the existing provisioned managed Forgejo primary application repository, exposed via a new `packages/git` client method and runner endpoint (`POST /repositories/import`).
- Preserves the managed repo's `externalRepositoryId`, Forgejo webhook, and `concord-workspace:<workspaceId>:primary_application` ownership marker. Do **not** use Forgejo `/api/v1/repos/migrate` or blind `git push --mirror`.

### 2. Preconditions & Overwrite Safety

- **Preconditions (fail-closed):** Require `workspace_provisioning.status === "ready"` (`provisioning_not_ready`) and a non-deleted `primary_application` row in `repository_connections` with `managed === true` (`managed_repository_required`).
- **Live pre-flight & lock-guarded seed-only check:**
  - Expose a lightweight live pre-flight check for the UI (`seed_only` vs. `has_existing_commits`) so destructive-replace confirmation can be shown upfront before submitting credentials.
  - Inside the worker, acquire the `repository:${connection.id}` advisory lock and re-verify live Forgejo/Git refs (0 tags, at most 1 branch matching the recorded `seedRevision` from `repository_revisions`).
- **Default refusal + explicit destructive replace:**
  - Refuse fail-closed (`repository_not_empty`) if non-seed commits, extra branches, or tags exist, unless the user explicitly confirms destructive replacement (`replaceExisting: true`).
  - On seed-only imports, guard pushing over the seed branch with `--force-with-lease=refs/heads/<seedBranch>:<seedRevision>`.
  - When `replaceExisting: true` is confirmed, fully align the managed repo to the source: push all source branches and tags, update Forgejo `default_branch` and Concord `repository_connections`, and **then** prune any pre-existing managed branches and tags not present in the source repo.
  - If an import fails mid-push (leaving the managed repo no longer seed-only), subsequent attempts remain strictly fail-closed and require explicit `replaceExisting: true`.

### 3. Default Branch Alignment & Empty Source Repos

- **Empty source repos:** Reject 0-commit / branchless external repositories fail-closed (`empty_source_repository`) without modifying the managed repo.
- **Default branch discovery & update sequence:**
  1. Discover the source default branch via `git ls-remote --symref <sourceUrl> HEAD`, falling back to `main` → `master` → first branch if detached/unspecified.
  2. Push all source branches and tags to Forgejo.
  3. If the imported default branch differs from Forgejo's current `default_branch`, call `PATCH /api/v1/repos/{owner}/{repo}` to set `default_branch`.
  4. Atomically update `repository_connections` (`defaultBranch`, `ref`, `currentRevision`, `sourceTimestamp`, `synchronizedAt`, `status: "current"`, `errorCode: null`, `sourceGeneration + 1`, `generation + 1`), insert a `repository_revisions` row, and enqueue `application-reindex`.
  5. Only **after** step 4 updates `repository_connections.ref`, delete the orphaned provisioned seed `main` branch (or stale managed branches on `replaceExisting: true`) so Forgejo's `delete` webhook is safely ignored as `unsupported_branch` instead of marking the connection `stale`/`unavailable`.

### 4. Transport, SSRF & Authentication

- **HTTPS-only & hardened Git transport:** Require `https://` for external sources (reject `http://`, `ssh://`, `file://`, `git://`, embedded URL credentials, query strings, fragments), disable redirects (`http.followRedirects=false`), and reuse `apps/runner/src/command-sources.ts` Git hardening (`GIT_CONFIG_NOSYSTEM=1`, `core.hooksPath=/dev/null`, `protocol.allow=never`, `protocol.https.allow=always`, `GIT_ALLOW_PROTOCOL=https`, zeroed `stderr`).
- **SSRF policy:** Always block loopback (`127.0.0.0/8`, `::1`), link-local / cloud metadata (`169.254.0.0/16`, `fe80::/10`), and Concord's internal Compose service hostnames. Block private/RFC 1918 networks by default, with an operator opt-in allowlist env var on the runner for self-hosted LAN Git hosts.
- **Auth:** Support public repos (no credentials), token-only (defaulting to HTTP Basic `x-access-token:<token>` for GitHub/GitLab Smart HTTP compatibility), and optional `username + token` (HTTP Basic), always passed via URL-scoped `http.<url>.extraHeader`.

### 5. Budgets, Indexing Boundary & Audit Trail

- **Limits:** Runner import timeout **600s**, `pg-boss` `expireInSeconds` **720s**, mirror size cap **4 GiB**, and **2 GiB** minimum free runner disk.
- **Indexing decoupling:** Code import succeeds once Forgejo and `repository_connections` are updated and `application-reindex` is enqueued. If the imported repo exceeds `applicationIndexRuns` limits (10,000 tracked files or 32 MiB UTF-8 text), `applicationIndexRuns` fails visibly with `snapshot_too_large` without failing or rolling back the Code import.
- **Audit events:** Emit redacted `audit_events` on terminal import outcomes recording the sanitized HTTPS source URL (never credentials/userinfo), `replaceExisting`, previous/new `defaultBranch` and `revision`, `sourceGeneration`, `branchCount`, `tagCount`, and any fixed error code.
