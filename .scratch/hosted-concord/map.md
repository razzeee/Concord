# Hosted Concord

Label: `wayfinder:map`

## Destination

Settle the decisions needed to specify a sustainable free hosted Concord pilot and the conditions for opening registration. Preserve existing self-hosted upgrades, backups and recovery.

## Notes

Use [the hosted service decision](https://github.com/razzeee/Concord-context/blob/main/context/product/decisions/hosted-concord.md), [portable hosting](https://github.com/razzeee/Concord-context/blob/main/context/product/decisions/portable-hosting.md) and [private registration defaults](https://github.com/razzeee/Concord-context/blob/main/context/product/requirements/private-by-default.md) as constraints. Workspace and seat counts are unlimited.

Use `grilling` and `domain-modeling` for interviews. Follow the [tracker](../../docs/agents/issue-tracker.md) and [glossary map](../../GLOSSARY-MAP.md). Keep open questions here and publish settled product decisions and resulting Stories in Concord-context.

Apply [production compatibility and on-premises feature parity](https://github.com/razzeee/Concord-context/blob/main/context/product/requirements/rollout-parity.md) to every decision and resulting delivery step, including intermediate migrations. Each implementation ticket identifies affected workflows, regression tests, on-premises checks, stop conditions and any migration or recovery work. Ordinary changes need no recovery rehearsal. Verify a complete restore before inviting external users. No product feature may depend on a hosted entitlement.

## Decisions so far

- [Who controls a workspace after transfer?](issues/01-ownership.md) A single owner controls transfer. Organization membership grants read access, and transfers require acceptance and reauthorization.

- [What access can each Git host delegate?](issues/02-forge-access.md) A repository picker cannot narrow the permissions a Git host grants to a credential.

- [What obligations come with each license option?](issues/03-license-options.md) AGPL-3.0 requires a source offer for modified network services. Apache-2.0 and MIT permit private changes.

- [How do unlimited workspaces fit the pilot budget?](issues/04-usage.md) Measure costs, warn about storage and slow expensive jobs before interrupting collaboration.

- [What can a public visitor discover?](issues/05-visibility.md) Separate public access from Git publication, moderate external participation and require separate consent for federation.

- [How does a team connect its Git account?](issues/06-connection.md) Check individual provider access for private content. Keep new application repositories blank and support proposals without Git accounts.

- [What stays on a personal runner?](issues/07-private-execution.md) Keep execution journals and local credentials on runners. Synchronize collaboration history and usage. Preserve existing instance runners.

- [What evidence permits public registration?](issues/09-registration.md) Verify recovery before external invitations. Qualify the hosted pilot before an operator opens registration. Self-hosters control their own registration.

- [Which license and funding model support parity?](issues/10-funding.md) Target AGPL-3.0-or-later after review. The maintainers fund the pilot without accepting money.

- [What can the shared installation retain and operate?](issues/11-shared-service.md) Isolate workspaces on one Compose host. Protect interactive work, verify backups and match recovery checks to data risk.

- [How does an interrupted workspace transfer recover?](issues/12-transfer-recovery.md) Keep the original owner until the atomic change. Reconcile uncertain work without replaying it and reauthorize resources before use.

- [Which federation choices must the pilot preserve?](issues/13-federation.md) Reserve stable identities and links, and keep public revision and withdrawal records separate from Git history.

- [How can contributors propose document and design changes without Git access?](issues/14-proposal-support.md) Separate public suggestions from workspace drafts. Editable designs require more isolation than an in-place Penpot copy provides.

- [Which platforms can preserve runner isolation?](issues/15-runner-isolation.md) Require a qualified Linux QEMU/KVM runner for execution, regardless of the participant's operating system.

- [Which Dev Container settings can a runner honor?](issues/16-development-environments.md) Use repository metadata to select a verified guest profile. Keep repository setup off the host.

- [How can outbound runners serve private previews?](issues/17-runner-connections.md) Relay guest browser screenshots and approved inputs over an outbound connection with per-participant grants.

- [How can runner history sync without duplicate execution or usage?](issues/18-runner-journals.md) Retry event delivery independently of execution and count only the latest usage per provider attempt.

- [Which architecture tests would protect Concord's existing boundaries?](issues/19-architecture-tests.md) Use Oxlint for direct imports and Vitest with TypeScript for indirect dependencies. Verify isolation and upgrade compatibility at runtime.

## Not yet specified

- Implementation tickets, release sequencing and pilot support arrangements.

## Out of scope

- [Workspace export, import and moves between installations](issues/08-portability.md). These are deferred and do not block public registration.
- Building the service, changing the license or opening registration during wayfinding.
- Operating a public Git host, managed Penpot or subsidized inference for the pilot.
- Cloud-specific editions and feature restrictions for self-hosters.
- Implementing federation during the pilot. Preserve compatible identifiers and publication boundaries now.
- Private execution mode and encrypted private multiplayer during the pilot.
- Donations, sponsorships, commercial offerings, billing and public funding dashboards.
