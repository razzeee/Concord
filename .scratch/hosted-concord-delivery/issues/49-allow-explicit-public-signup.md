# 49: Allow explicit public signup

**What to build:** Add verified email signup and independent emergency shutdown. Reject stale forms, links and callbacks. Keep the same opt-in flow on premises.

**Blocked by:** 09: Stop invitations and abuse

**Status:** completed

Public registration | [Local acceptance](../spec.md#testing-decisions)

- [x] Enable public signup explicitly and require email verification. Verify a fresh and upgraded on-premises deployment can opt in without a hosted service.
- [x] Disable registration after opening the form and during verification or provider callbacks. Confirm no new account, grant or session on completion.
- [x] Keep invitation controls independent. Confirm existing login and allowed OIDC provisioning still work. Enabling this capability does not open the hosted service.
- [x] Verify the affected workflow on premises without hosted credentials. Record regression coverage, upgrade impact and any migration or recovery steps. Stop on lost data, changed access or feature lockout.

## Comments

The signup and pause routes first returned 404. A simulated OIDC callback signed in after a pause and resume. A stale form also returned 204 after a deployment shutdown and restart. Concord now checks the registration and signup revisions before it accepts a request and again before it commits an account. A deployment override change invalidates pending requests.

At `cd34cba6`, 36 focused Fastify, OIDC and OpenAPI checks passed on Linux with fresh disposable PostgreSQL 17.11 and loopback SMTP. They covered single-use links, mismatched addresses, expired links, concurrent verification, shutdown during delivery and a blocked verification write, and a pause during OIDC token exchange. Stale requests created no account or session. Invitations, password sign-in and configured OIDC provisioning retained their independent controls. API and web type checks, changed-file lint and UI lint passed.

All 18 desktop and narrow Playwright checks in `admin-settings` and `oidc-login` passed with mocked responses. Two OIDC checks needed a separate rerun. A separate local browser fixture used the real API and loopback mail after upgrading from `66468cce` through migration `0053`. The administrator ID and invitation-only revision survived. At 1440 and 412 pixels in light and dark themes, the administrator enabled public signup, paused it, resumed it and restored invitation-only mode. Four recipients verified their addresses and signed in. Only the original administrator had administrator access. No workspaces, memberships, queued jobs or pending verifications remained.

## Upgrade and recovery

Apply `0053_public_signup` after `0052`. It adds signup controls, verification records and a nullable signup version on OIDC attempts. Fresh installations default to closed. Existing choices stay in place. Check for an existing `CONCORD_REGISTRATION_MODE=public` override before upgrading. Earlier builds treated that value as closed.

For email signup, set `WEB_ORIGIN`, `CONCORD_SMTP_URL` and `CONCORD_SMTP_FROM`. Select Public under Admin > Authentication or enforce `CONCORD_REGISTRATION_MODE=public`. Pause signup there to invalidate pending requests without stopping invitations. Verification links expire after 30 minutes. Ask for a new link after reopening.

Stop rollout on lost data, changed access or lockout. Pause signup, select Closed and drain API processes before rollback. If the deployment sets registration, enforce `CONCORD_REGISTRATION_MODE=closed` on all API processes. Keep the migration and check the saved mode before removing the override. No hosted credentials or live changes were involved. Tickets 51 and 57 cover live qualification and the hosted decision.
