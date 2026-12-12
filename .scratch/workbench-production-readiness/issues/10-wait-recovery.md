# 10: Recover waits after interruptions

**What to build:** A returning participant gets one outcome for a completed wait even when a signal arrives early, repeats or goes missing during a restart.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] Exercise an event before parking, duplicate events, a missed notification and a worker restart during delivery. Verify one result in the recovered thread.
- [ ] Recover the parked call from its execution journal and reconcile outstanding subscriptions and retries from PostgreSQL.
- [ ] Recheck access, cancellation and the expected head revision before delivery. Suppress stale or unauthorized results.
- [ ] Remove a journal from a disposable copy. Verify a visible recovery error without starting a replacement conversation, then restore it and deliver once.
