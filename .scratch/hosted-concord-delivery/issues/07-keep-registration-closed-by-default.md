# 07: Keep registration closed by default

**What to build:** Let operators choose closed or invitation-only with deployment precedence. Reject bypasses and preserve bootstrap, administrator accounts and explicit OIDC provisioning.

**Blocked by:** 01: Protect current installs; 02: Enforce architectural boundaries

**Status:** completed

Private pilot | [Local acceptance](../spec.md#testing-decisions)

- [x] Check fresh and upgraded installs with missing, malformed and unreadable policy. Hide signup and reject direct attempts without creating users, sessions or jobs.
- [x] Allow instance administrators to select invitation-only or closed. An enforced deployment setting wins over the UI and stale requests.
- [x] Keep existing sign-in, administrator creation, bootstrap and configured OIDC domain restrictions working in both modes. Keep public signup unavailable.
- [x] Verify the affected workflow on premises without hosted credentials. Record regression coverage, upgrade impact and any migration or recovery steps. Stop on lost data, changed access or feature lockout.

## Comments

Local checks used Fastify and disposable PostgreSQL 17 on Linux without hosted credentials. Before the change the administrator endpoint returned 404 and the browser had no registration selector. The first policy reader returned an internal error when the table was missing. It now reports closed and disables editing.

At `718039c7`, 27 focused API tests passed on a fresh database. They covered stale writes, administrator access, bootstrap, local account creation and sign-in. The OIDC fixture accepted verified users from the configured domain and rejected other domains in both modes. All 12 Playwright checks in `admin-settings` and `oidc-login` passed across desktop and narrow screens with mocked API responses. The selector saved both choices and disabled edits under deployment control. The login page offered no signup. API and web type checks and changed-file lint passed.

The local upgrade started with the `a312b596` schema and a signed-in administrator. Migrations `0044` and `0045` applied in order. The original session kept the same user ID. Registration defaulted to closed. A deployment override closed registration without erasing the saved invitation-only choice. Removing the override and restarting restored that choice. A malformed stored mode failed closed. Direct signup and registration attempts left one user, one session and zero outbox jobs throughout. Ticket 01 covers the previous release Compose baseline. Live provider and deployment qualification remain separate.

Migration `0045_registration_policy` adds an empty table. No backfill or new setting is required. Set `CONCORD_REGISTRATION_MODE=closed` and restart the API to enforce closure during recovery. The previous API ignores the table. Stop rollout on lost data, changed access or lockout.
