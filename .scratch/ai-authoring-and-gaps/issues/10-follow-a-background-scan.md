# 10: Follow a background scan

**What to build:** Leave and return, cancel, retry and receive completion notices. Preserve partial results and show unavailable sources.

**Blocked by:** 08: Find a missing story

**Qualification blocked by:** 25: Check scans and recovery

**Classification:** local-acceptance

**Status:** ready-for-agent

- [ ] Show durable progress, scan history and a completion notification after the initiator leaves and returns. Check cancellation, restart and retry without duplicate results.
- [ ] Simulate an unavailable source. Identify missing coverage, retain supported findings and never infer absence or resolution from a failed read. Restrict notifications to authorized viewers.
- [ ] Cover these outcomes with local automated checks through the existing browser or public API and worker flows. Use deterministic fixtures for external services.
