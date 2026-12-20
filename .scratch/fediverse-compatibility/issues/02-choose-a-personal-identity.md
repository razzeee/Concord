# 02: Choose a Personal identity

**What to build:** Reserve one optional handle, choose workspaces and revoke consent without exposing membership.

**Blocked by:** 01: Discover an opted-in workspace

**Qualification blocked by:** 17: Qualify Mastodon conversations; 18: Qualify two Concord installations

**Classification:** local-acceptance

**Status:** ready-for-agent

Follow the [local acceptance requirements](../spec.md#local-acceptance). Test observable behavior through the API and worker with disposable PostgreSQL and a controlled peer. Cover changed views in Playwright on desktop and narrow screens.

- [ ] Allow a person on an enabled installation to opt into one discoverable identity. Reject concurrent duplicate claims and collisions with workspace or retired handles.
- [ ] Explain cross-project linkability and show the selected handle. Verify per-workspace consent, revocation and isolation between two signed-in users. Never publish membership or enroll anyone automatically.
- [ ] Verify changing a display name preserves the actor. Revocation survives restart and account deletion never releases the handle. Exclude personal follows and personal feeds.
