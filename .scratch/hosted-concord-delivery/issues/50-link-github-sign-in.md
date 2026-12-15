# 50: Link GitHub sign-in

**What to build:** Require authenticated linking, refuse automatic email merges and never grant Git rights through sign-in.

**Blocked by:** 07: Keep registration closed by default

**Status:** completed

Public registration | [Local acceptance](../spec.md#testing-decisions)

- [x] Sign in with a linked GitHub identity. Require authenticated confirmation to link or unlink and preserve a usable sign-in method.
- [x] Reject automatic merges on email match, stale callbacks and attempts to bypass closed registration. Keep configured OIDC provisioning independent.
- [x] Confirm sign-in creates no Git repository authorization. Test locally with simulated provider responses.
- [x] Verify the affected workflow on premises without hosted credentials. Record regression coverage, upgrade impact and any migration or recovery steps. Stop on lost data, changed access or feature lockout.

## Local checks on 2026-12-14

The start and unlink requests first returned 404. The browser could not find **Link GitHub**. A second link request for an already linked user then returned 200 instead of 409.

At `11ec6e39`, 27 focused API tests passed on Node 24.22.0 with disposable PostgreSQL 17 Alpine under Podman, image `sha256:aa90e97ee862e558111d34cfb8b2c4bec768c2b039fb791341686928560263b3`. Set `TEST_DATABASE_URL` to a disposable database. GitHub and OIDC responses came from local fixtures. No hosted credentials or live provider requests were involved.

```sh
pnpm exec vitest run apps/api/src/{github-sign-in,oidc,impersonation}.test.ts --maxWorkers=1
pnpm exec vitest run apps/api/src/app.test.ts -t 'account deletion|administrators manage local users|GitHub App selection' --maxWorkers=1
pnpm test:e2e github-sign-in.spec.ts
pnpm lint:ui
```

With registration closed, a matching email did not start a session. The linked numeric GitHub ID did. Concord rejected stale and replayed callbacks, a changed session and a token with repository scope. Sign-in created no personal Git account. Unlinking required a password or a link to the active OIDC issuer. Four browser cases at `51cc75c2` covered disabled and enabled sign-in, cancellation, confirmation, unlinking and failed sign-in on desktop and narrow screens in both themes.

## Upgrade and recovery

Back up PostgreSQL and run `pnpm db:migrate` before restarting the API. Migration `0058_github_sign_in` adds identity and attempt tables without backfilling links.

On disposable PostgreSQL 17.11, a fresh install and an upgrade from `0057_runner_turns` at `a06c8625` each recorded 59 migrations through timestamp `1797047175450`. Both had empty GitHub sign-in tables and the expiry index. Running the upgrade twice preserved the administrator's ID, name, privileges and OIDC identity.

GitHub sign-in defaults to off. To disable it again, remove both GitHub sign-in variables and restart the API. Existing links remain available for removal in Account settings. Verify password or OIDC access before disabling the provider. Stop the upgrade if access changes or a user loses their last sign-in method.
