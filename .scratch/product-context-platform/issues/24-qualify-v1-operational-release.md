# 24: Qualify the V1 operational release

**What to build:** Qualify the complete self-hosted V1 against its product, security, recovery, and deployment boundaries so an operator can install, upgrade, use, and restore it with documented evidence.

**Blocked by:** 09: Provision workspace sources automatically; 10: Add account-level dark mode; 18: Produce an implementation plan; 19: Review requirement and design impact; 21: Map Penpot designs into product workflows; 23: Back up and restore the self-hosted platform.

**Status:** ready-for-agent

**Qualification blocker:** [Issue #23](23-back-up-restore-platform.md) is open again. Its MinIO restore drill does not cover the current Compose `artifact-data` volume. Require a passing restore from the current layout before signing off recovery. Update the [release notes](../../../docs/v1-release-notes.md) to describe local artifact storage and distinguish verified release behavior from deferred remote sandbox and reference-host qualification.

- [ ] A fresh-volume reference deployment starts behind documented HTTPS configuration with passing health checks and no manual database or source-connection changes.
- [ ] Desktop and mobile end-to-end suites pass in light and dark mode for code-only, product-enabled, design-enabled, and delivery-enabled workspaces and all three product workflows.
- [ ] Concurrent drafts, conflicts, stale revisions, unavailable sources, failed commands, retries, cancellation, and human-approved pull requests pass end to end.
- [ ] Security tests pass for every role, cross-workspace isolation, capability enforcement, repository permissions, network denial, secret exclusion, command approval, and audit completeness.
- [ ] Upgrade and rollback procedures preserve authoritative context, operational state, jobs, sessions, provenance, and evidence references.
- [ ] A restore test passes from release backups, and the release notes document V1 boundaries, known limits, resource requirements, and deferred work.
