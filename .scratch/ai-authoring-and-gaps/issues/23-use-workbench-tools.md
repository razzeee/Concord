# 23: Use Workbench tools

**What to build:** Run scoped searches and prepare proposals. Require explicit user action for changes and enforce participant permissions.

**Blocked by:** 09: Scope a scan; 19: Act on a finding

**Qualification blocked by:** 27: Check Workbench permissions

**Classification:** local-acceptance

**Status:** ready-for-agent

- [ ] Exercise a scoped Workbench request to find gaps and prepare proposals. Apply participant, profile, capability, archive and token restrictions through existing tools.
- [ ] Verify preparation alone saves nothing. Require explicit action to create a draft, attribute it to the requester and preserve normal publication rules. Reject access after revocation.
- [ ] Cover these outcomes with local automated checks through the existing browser or public API and worker flows. Use deterministic fixtures for external services.
