# 01: Discover an opted-in workspace

**What to build:** Enable Fedify and WebFinger only with both approvals. Reserve the handle and preserve it on transfer.

**Blocked by:** None

**Qualification blocked by:** 17: Qualify Mastodon conversations; 18: Qualify two Concord installations

**Classification:** local-acceptance

**Status:** ready-for-agent

Follow the [local acceptance requirements](../spec.md#local-acceptance). Test observable behavior through the API and worker with disposable PostgreSQL and a controlled peer. Cover changed views in Playwright on desktop and narrow screens.

- [ ] On fresh and upgraded installations, confirm no federation traffic or private discovery by default. Keep the pilot disconnected. Show operators whether the configured HTTPS origin and trusted proxy are usable before activation.
- [ ] Require operator enablement, Product access, a Public workspace and maintainer consent. Verify direct URLs reject unauthorized changes. Visibility and directory listing alone never publish an identity.
- [ ] Resolve the reserved handle through WebFinger to a stable Fedify actor and back. Verify the public origin through the proxy. Reject conflicting reservations and keep retired handles unavailable.
- [ ] Verify rename, restart and Workspace transfer preserve the actor and links. Recheck authority after transfer and protect signing keys in storage, backups and logs. Document operator recovery checks.
