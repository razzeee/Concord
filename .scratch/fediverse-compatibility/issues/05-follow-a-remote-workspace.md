# 05: Follow a remote workspace

**What to build:** Look up a handle or URL, confirm the workspace and follow or unfollow from a personal list.

**Blocked by:** 02: Choose a Personal identity; 03: Block actors and domains

**Qualification blocked by:** 18: Qualify two Concord installations

**Classification:** local-acceptance

**Status:** ready-for-agent

Follow the [local acceptance requirements](../spec.md#local-acceptance). Test observable behavior through the API and worker with disposable PostgreSQL and a controlled peer. Cover changed views in Playwright on desktop and narrow screens.

- [ ] From an enabled installation, look up a remote workspace by handle or URL. Check reverse discovery, actor type, destination and blocks before showing the verified identity for confirmation.
- [ ] Use the consenting Personal identity without requiring local workspace membership. Show pending, accepted, rejected and failed follows in the initiating user's view. Verify signed delivery and safe retry against a controlled peer.
- [ ] Unfollow and refollow from the personal list. Ignore stale acknowledgements and verify another session sees the change while unrelated users cannot see the list. Keep local Story follows independent.
