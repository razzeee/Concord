# 20: Handle a selection

**What to build:** Preview drafts or resolve and dismiss in bulk. Explain skipped, stale or inaccessible items.

**Blocked by:** 07: Create linked drafts; 16: Browse workspace gaps; 19: Act on a finding

**Classification:** local-acceptance

**Status:** ready-for-agent

- [ ] Preview proposals across selected gaps and create only confirmed drafts. Support separate bulk dismissal and resolution with attribution.
- [ ] Simulate a stale item, revoked access and a partial retry. Report skipped actions without leaking evidence, changing unaffected records or duplicating drafts.
- [ ] Cover these outcomes with local automated checks through the existing browser or public API and worker flows. Use deterministic fixtures for external services.
