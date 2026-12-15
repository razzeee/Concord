# 08: Invite a verified user

**What to build:** Send an administrator invitation through configured SMTP. Bind acceptance to the email, expire after seven days and prevent reuse or implicit membership.

**Blocked by:** 07: Keep registration closed by default

**Status:** completed

Private pilot | [Local acceptance](../spec.md#testing-decisions)

- [x] Only instance administrators can invite an unregistered address. Deliver a protected link through a local SMTP fixture without logging its secret.
- [x] Accept once with matching verified identity. Reject mismatches, concurrent reuse and redemption at or after seven days.
- [x] Check the resulting account has no automatic administrator role, repository rights, workspaces or memberships. Report delivery failures without issuing duplicate accounts.
- [x] Verify the affected workflow on premises without hosted credentials. Record regression coverage, upgrade impact and any migration or recovery steps. Stop on lost data, changed access or feature lockout.

## Comments

The maintainer retired account invitations. Migration `0081_retire_account_invitations` invalidates outstanding links and switches invitation-only registration to closed. Drain previous API processes before applying it. Existing accounts keep their access. Use [Issue #10](10-collaborate-by-invitation.md) for in-app workspace invitations. The earlier implementation notes below describe the retired workflow.

The invitation endpoints first returned 404. The browser lacked both forms. A later test showed that signing out during delivery left a valid link. Concord now rechecks administrator access and registration before it stores the link digest. The recipient proves mailbox access with the emailed secret and enters the same address. Concord removes the fragment from browser history and consumes the invitation in the account creation transaction.

At `5e9a5fd4`, 12 focused Fastify, registration and OpenAPI tests passed. They covered unauthorized requests, mismatched addresses, concurrent reuse, seven-day expiry, policy changes, session loss, SMTP failure and secret redaction. API and web type checks passed. Regenerating the client after the integration merge produced no diff.

Local checks used Linux, disposable PostgreSQL 17 and a loopback SMTP server without hosted credentials. All 14 Playwright checks in `admin-settings` and `oidc-login` passed with mocked responses. Separate browser sessions exercised the real API, mail delivery, acceptance and password sign-in at 1440 and 412 pixels in light and dark themes. Four recipients joined. The original administrator remained the only administrator. There were no workspaces, memberships or repository connections.

Migration `0046_account_invitations` adds an empty table. Existing installations need no backfill or new settings. To send invitations, set `CONCORD_SMTP_URL` and `CONCORD_SMTP_FROM`, check `WEB_ORIGIN` and choose invitation-only registration. If delivery fails, correct the mail settings and send a new invitation. The failed link cannot create an account.

Stop rollout on lost data, changed access or lockout. Enforce `CONCORD_REGISTRATION_MODE=closed` and restart the API before recovery. The previous API ignores the new table. Ticket 01 covers the previous release upgrade. Live mail and deployment qualification remain separate.
