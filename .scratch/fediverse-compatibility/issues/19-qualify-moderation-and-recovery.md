# 19: Qualify moderation and recovery

**What to build:** Verify edits, blocks, duplicate delivery, interrupted withdrawal and fresh sharing on both peer types.

**Blocked by:** 16: Recover interrupted conversations

**Classification:** live-qualification

**Status:** ready-for-human

**External prerequisites:** The test operator verifies baseline delivery on disposable Mastodon and independent Concord peers, moderation rights and isolated control of traffic and worker restarts. Confirm interruption and restoration affect only test traffic.

- [ ] On both peer types verify a duplicate delivery, an edited reply awaiting renewed review, actor and domain blocks, author removal and absence of hidden parent previews.
- [ ] Interrupt delivery, pause and withdraw. Capture immediate local removal, pending requests, worker restart, retries and actual peer results. Record retained copies and distinguish delivery from erasure.
- [ ] Reshare with fresh approval. Verify a new ID at the same Story permalink and no replayed replies. Restore test traffic and verify cleanup.
- [ ] Attach redacted candidate evidence with revision, image digests, peer versions, environment, operator, time, links, delivery outcomes and cleanup. Missing access or results block qualification. Simulations cannot substitute for live checks.
