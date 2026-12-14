# 55: Measure production capacity

**What to build:** Exercise realistic traffic and queue pressure, disk response, monitoring, admission controls and recovery. Record limits and costs, not arbitrary user quotas.

**Blocked by:** 49: Allow explicit public signup; 15: Share background capacity fairly; 16: Warn about workspace storage

**Classification:** live-qualification

**Status:** ready-for-agent

**External prerequisites:** Operator: check intended hardware, approved isolated load window, representative fixtures, stop controls and readable infrastructure metrics.

Public registration | [Live qualification](../spec.md#live-checks)

- [ ] Measure baseline and representative concurrent traffic, queue progress, error rates, disk headroom and estimated cost on the intended hardware.
- [ ] Verify disk response and independent admission controls without endangering production. Confirm interactive work continues and delayed work recovers.
- [ ] Record observed capacity and stop conditions, including any variance from the provisional thresholds. Treat EUR 50 as a review target, not a cutoff.
- [ ] Record candidate revision, image digests, environment and redacted results. Leave missing prerequisites or unverified behavior open. Simulations do not count as live evidence.
