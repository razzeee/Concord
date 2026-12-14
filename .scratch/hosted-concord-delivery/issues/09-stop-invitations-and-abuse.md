# 09: Stop invitations and abuse

**What to build:** Revoke invites and stop issuance and redemption independently of sign-in. Rate-limit sensitive requests and prevent account enumeration.

**Blocked by:** 08: Invite a verified user

**Status:** completed

Private pilot | [Local acceptance](../spec.md#testing-decisions)

- [x] Revoke one link and stop all invitations separately. Recheck on redemption, including a request started before the change. Verify no account or session results.
- [x] Exercise configured limits for sign-in, invitations, verification and recovery. Return neutral responses for existing and unknown addresses. Temporary restrictions expire.
- [x] Restore issuance without reviving individually revoked links. Existing authorized users can still work. No CAPTCHA service is required.
- [x] Verify the affected workflow on premises without hosted credentials. Record regression coverage, upgrade impact and any migration or recovery steps. Stop on lost data, changed access or feature lockout.

## Comments

The invitation request first returned 409 for registered addresses. The eleventh invitation succeeded, and a blocked insert delayed a pause. Concord now returns 204 for both addresses and only mails unregistered recipients. Before commit, issuance and redemption check both policy revisions under shared locks. A pause during SMTP delivery invalidates that delivery even if an administrator resumes before SMTP replies.

At `eb0ae450`, 30 focused Fastify, OpenAPI, OIDC and account tests passed on Linux with disposable PostgreSQL 17.11 and loopback SMTP. Tests blocked issuance and redemption in PostgreSQL, paused invitations and verified that neither write survived. After an API restart, sign-in still worked for the administrator. The rejected request created no account or session. Resuming preserved individual revocations. The tests checked that logs and responses omitted link secrets.

Five failed sign-ins for an address and IP trigger a 15-minute restriction. Each API process limits sign-in to 60 requests per minute per IP and mailbox verification to 10. Invitation mail and administrator password resets each allow 10 requests per minute per administrator. Tests advanced the clock and verified that restrictions expired.

API and web type checks passed. All 14 Playwright checks in `admin-settings` and `oidc-login` passed with mocked responses. Separate browser sessions used the real API with deployment-enforced invitation mode at 1440 and 412 pixels in light and dark themes. Each sent an invitation, paused, revoked the link, resumed and reloaded. Only the administrator remained, with no pending invitations. No hosted credentials or CAPTCHA service were needed.

## Upgrade and recovery

Migration `0049_invitation_policy` adds one row with invitations unpaused. Registration still defaults to closed. Existing links keep their original expiry. Apply `0048` before `0049` on the combined branch. Local verification included `0047` but `0048` was still pending.

Drain older API processes before relying on the pause. They ignore the new setting. Stop rollout on lost data, changed access or lockout. Enforce `CONCORD_REGISTRATION_MODE=closed` before reverting the API. Check pending links and revoke any unwanted invitations before reopening. Ticket 01 covers the previous release upgrade. Live qualification remains separate.
