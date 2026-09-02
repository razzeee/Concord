# 22: Qualify the V1 operational release

**What to build:** Qualify the complete self-hosted V1 against its product, security, recovery, and deployment boundaries so an operator can install, upgrade, use, and restore it with documented evidence.

**Blocked by:** 16: Produce an implementation plan; 17: Review requirement and design impact; 19: Map Penpot designs into product workflows; 21: Back up and restore the self-hosted platform.

**Status:** ready-for-agent

- [ ] A fresh-volume reference deployment starts behind documented HTTPS configuration with passing health checks and no manual database changes.
- [ ] Desktop and mobile end-to-end suites pass for code-only, product-enabled, design-enabled, and delivery-enabled workspaces and all three product workflows.
- [ ] Concurrent drafts, conflicts, stale revisions, unavailable sources, failed commands, retries, cancellation, and human-approved pull requests pass end to end.
- [ ] Security tests pass for every role, cross-workspace isolation, capability enforcement, repository permissions, network denial, secret exclusion, command approval, and audit completeness.
- [ ] Upgrade and rollback procedures preserve authoritative context, operational state, jobs, sessions, provenance, and evidence references.
- [ ] A restore test passes from release backups, and the release notes document V1 boundaries, known limits, resource requirements, and deferred work.
