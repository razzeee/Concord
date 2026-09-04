# 09: Provision workspace sources automatically

**What to build:** Give each new workspace ready-to-use context and application sources by provisioning and connecting dedicated repositories in the bundled Forgejo through the durable workspace setup flow.

**Blocked by:** 07: Connect a Forgejo repository.

**Status:** ready-for-agent

- [ ] An operator can configure one platform Forgejo service account for automatic workspace provisioning without exposing its credential to workspace users, API responses, logs, or audit metadata.
- [ ] Creating a workspace durably creates dedicated context and application repositories, seeds each with a valid initial commit, connects both sources, installs authenticated webhooks, and records their exact initial revisions.
- [ ] Repository names and provisioning operations are deterministic and idempotent, so retries and worker restarts do not create duplicate repositories, connections, webhooks, commits, or setup effects.
- [ ] Workspace setup reports provisioning progress and actionable failure states; administrators can retry failed setup after Forgejo or its credential becomes available.
- [ ] Owners can later replace an automatically provisioned source through the existing source-management rules without retaining hidden access from the platform service account.
- [ ] Existing workspaces are not provisioned by migration; automatic provisioning applies when a workspace is created after the feature is enabled.
- [ ] Tests cover fresh Compose deployment, concurrent workspace creation, partial failure at each external effect, retry recovery, credential revocation, cross-workspace isolation, and secret exclusion.
