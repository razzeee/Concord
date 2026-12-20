# 03: Block actors and domains

**What to build:** Apply workspace and installation blocks to verified peers, with a reason and an audit record.

**Blocked by:** 01: Discover an opted-in workspace

**Qualification blocked by:** 19: Qualify moderation and recovery

**Classification:** local-acceptance

**Status:** ready-for-agent

Follow the [local acceptance requirements](../spec.md#local-acceptance). Test observable behavior through the API and worker with disposable PostgreSQL and a controlled peer. Cover changed views in Playwright on desktop and narrow screens.

- [ ] Let authorized moderators block and unblock an actor or domain in one workspace. Let operators apply installation-wide blocks that a workspace cannot override. Show effective scope and audit actor, reason, time and change.
- [ ] Verify a controlled peer's identity against the external HTTPS origin. Bound requests, reject invalid signatures and unsafe fetches or redirects into private networks, and keep restricted payloads out of logs.
- [ ] Exercise allowed and denied peer interactions, stale moderator actions and the reverse action across two workspaces. Confirm removal of a narrower block cannot undo a wider one.
