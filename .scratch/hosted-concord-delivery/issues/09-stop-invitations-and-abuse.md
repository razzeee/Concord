# 09: Stop invitations and abuse

**What to build:** Revoke invites and stop issuance and redemption independently of sign-in. Rate-limit sensitive requests and prevent account enumeration.

**Blocked by:** 08: Invite a verified user

**Status:** ready-for-agent

Private pilot | [Local acceptance](../spec.md#testing-decisions)

- [ ] Revoke one link and stop all invitations separately. Recheck on redemption, including a request started before the change. Verify no account or session results.
- [ ] Exercise configured limits for sign-in, invitations, verification and recovery. Return neutral responses for existing and unknown addresses. Temporary restrictions expire.
- [ ] Restore issuance without reviving individually revoked links. Existing authorized users can still work. No CAPTCHA service is required.
- [ ] Verify the affected workflow on premises without hosted credentials. Record regression coverage, upgrade impact and any migration or recovery steps. Stop on lost data, changed access or feature lockout.
