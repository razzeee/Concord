# 01: Forgejo & Git import mechanics

Type: research
Status: resolved

## Question

How should Concord import a full Git repository (all branches and tags) from an external HTTPS endpoint (public or token-authenticated) into a workspace's managed Forgejo primary application repository?

Specifically, investigate against primary sources (Concord's codebase and Forgejo's API docs for the version bundled in `compose.yaml`):

1. What Forgejo version is bundled in Concord, and how does `workspace_provisioning` currently create and configure the managed primary application repo (`forgejoConnections`, `repositoryConnections`, webhooks, initial commits/branches)?
2. Compare Forgejo's native `/api/v1/repos/migrate` endpoint (including whether it can target an already-provisioned repo vs. creating a new repo) against a worker-side `git clone --mirror` / `git push --mirror` (or `git fetch` + `git push --all --tags`) using `packages/git`.
3. How does each approach interact with Concord's `repository_connections` (`sourceGeneration`, `currentRevision`, webhooks), `applicationIndexRuns`, and detecting whether the managed Forgejo repo is empty/template-only versus already containing user commits?
4. What authentication, SSRF/URL-validation, size/timeout, and credential-redaction constraints apply?

## Answer

Full cited findings: [docs/research/2026-12-04-forgejo-git-import-mechanics.md](../../../docs/research/2026-12-04-forgejo-git-import-mechanics.md)

### Recommendation

Use a **worker-orchestrated, `apps/runner`-executed explicit-refspec fetch and push** (`+refs/heads/*:refs/heads/*` and `+refs/tags/*:refs/tags/*`) into the already-provisioned managed Forgejo repository, exposed via a new client in `packages/git/src/index.ts`.

### Key Findings & Trade-offs

1. **Bundled Forgejo & current provisioning:** Concord bundles **Forgejo `17.0.2`** (`compose.yaml:19`). `workspace_provisioning` creates a private managed repo (`${safeSlug}-application`) with `auto_init: true` on `main` (always seeded with 1 commit, not 0), registers a Forgejo webhook, saves `repository_connections` (`managed: true`, `sourceGeneration: 1`, `defaultBranch: "main"`, `ref: "main"`), records the seed commit in `repository_revisions` (`operationId = connection.id`), and enqueues `application-reindex`.
2. **Why not `/api/v1/repos/migrate`:** In Forgejo `17.0.2`, `POST /api/v1/repos/migrate` always creates a new repo (409 on existing), runs synchronously up to 600s, does not support `auth_token` for plain Git, attempts an extra `.wiki.git` clone, has a documented DNS-rebinding SSRF gap (#13433), and forcing delete-and-recreate would churn `externalRepositoryId`, drop webhooks, and risk leaving a workspace with no repo on failure.
3. **Why `apps/runner` + explicit refspecs (not `apps/worker` or blind `--mirror`):** `apps/worker`'s Docker image does not install `git` (`Dockerfile:41-42`); `apps/runner` owns `git` and hardened mirror controls (`apps/runner/src/command-sources.ts`). Explicit `+refs/heads/*:refs/heads/*` and `+refs/tags/*:refs/tags/*` avoids pushing provider-internal refs (`refs/pull/*`, `refs/merge-requests/*`) and avoids `git push --mirror` failing when pruning Forgejo's current default branch (`main`).
4. **Concord state & empty/seed-only detection:**
   - Verify seed-only state against **both** DB (`managed: true`, recorded `seedRevision`) and live Forgejo/Git refs (0 tags, at most 1 branch at `seedRevision`), guarded on push with `--force-with-lease=refs/heads/<seedBranch>:<seedRevision>` under the connection advisory lock.
   - After pushing, `PATCH /api/v1/repos/{owner}/{repo}` to set `default_branch` if changed, atomically bump `sourceGeneration + 1` and `generation + 1` in `repository_connections`, insert `repository_revisions`, enqueue `application-reindex`, and **only then** delete any orphaned seed `main` branch (otherwise Forgejo's `delete` webhook triggers a resolution failure that marks the connection `stale`/`unavailable`).
   - Note that `applicationIndexRuns` caps indexing at 10,000 tracked files and 32 MiB UTF-8 text; large imports can succeed in Git while failing indexing visibly.
5. **Auth, SSRF, limits & redaction:**
   - For token-only HTTPS imports without a username, default to HTTP Basic auth (`x-access-token:<token>`) rather than `Bearer` (GitHub and GitLab require a non-empty username over Git Smart HTTP). Scope headers via `http.<url>.extraHeader`, never embed credentials in URLs.
   - Require `https://` only for external sources, disable redirects (`http.followRedirects=false`), disable hooks/submodules/ambient config, and block private/loopback/link-local IPs and internal service hostnames (noting that closing DNS rebinding completely requires a dial-time-checked egress proxy or runner egress firewall).
   - Use bounded `spawn` with import-specific timeouts (300–600s, `pg-boss` `expireInSeconds` > runner timeout) and disk quotas. Encrypt the one-shot external token at rest in DB (never in `job_outbox`/job JSON), wipe it on terminal outcome, and never log raw `git` stderr.
