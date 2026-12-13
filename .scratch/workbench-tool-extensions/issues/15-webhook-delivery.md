# 15: Webhook delivery

**What to build:** Let a Schedule owner activate an approved mapping, pause delivery and inspect receipts for accepted, skipped and rejected requests.

**Blocked by:** 14: Webhook preview

**Status:** ready-for-agent

- [ ] Reserve the Run and enqueue durable work once. Store a digest per Schedule and delivery ID. Return the prior outcome for matching retries and reject conflicting reuse.
- [ ] Apply pause, overlap, owner access and capability checks at receipt and execution. Do not replay skipped events on resume.
- [ ] Exercise simultaneous signed requests, invalid signatures, changed permissions and worker restart through HTTP. Verify one terminal outcome and preserve recurring and one-off Schedules.
