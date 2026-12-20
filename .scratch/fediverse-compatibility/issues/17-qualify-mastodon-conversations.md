# 17: Qualify Mastodon conversations

**What to build:** Verify discovery, follow, moderated replies in both directions and an in-place update.

**Blocked by:** 08: Update a shared Story; 13: Answer from a local Story

**Classification:** live-qualification

**Status:** ready-for-human

**External prerequisites:** The integration maintainer verifies HTTPS reachability, WebFinger, actor discovery and a signed test follow using a disposable Mastodon server, test account, candidate Concord workspace, moderation access and redacted delivery records.

- [ ] Resolve and follow a workspace from Mastodon. Capture signed acceptance, one readable Story and the exact anonymous revision link.
- [ ] Post a public Mastodon reply without a local account. Capture pending and approved visibility and the Concord answer nested in the original Mastodon thread.
- [ ] Approve a Story update and verify identity and thread continuity. Record discrepancies and leave failed checks open.
- [ ] Attach redacted candidate evidence with revision, image digests, peer versions, environment, operator, time, links, delivery outcomes and cleanup. Missing access or results block qualification. Simulations cannot substitute for live checks.
