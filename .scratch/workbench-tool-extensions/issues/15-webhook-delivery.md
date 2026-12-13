# 15: Webhook delivery

**What to build:** Let a Schedule owner activate an approved mapping, pause delivery and inspect receipts for accepted, skipped and rejected requests.

**Blocked by:** 14: Webhook preview

**Status:** completed

- [x] Reserve the Run and enqueue durable work once. Store a digest per Schedule and delivery ID. Return the prior outcome for matching retries and reject conflicting reuse.
- [x] Apply pause, overlap, owner access and capability checks at receipt and execution. Do not replay skipped events on resume.
- [x] Exercise simultaneous signed requests, invalid signatures, changed permissions and worker restart through HTTP. Verify one terminal outcome and preserve recurring and one-off Schedules.

## Comments

At `559cf68f`, 23 database tests passed on PostgreSQL 19 and 12 browser tests passed on desktop and narrow screens. Concurrent signed HTTP retries reserved one Run. After the worker exited before dispatch, a new worker picked up the queued Run and it completed once. The API rejected invalid signatures and conflicting retries. Paused and overlapping deliveries stayed skipped, and the worker skipped a Run after the owner lost access. The tests simulated agent and repository operations.
