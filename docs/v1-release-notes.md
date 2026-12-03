# Concord V1 Release Notes & Operational Boundaries

## What V1 delivers

Concord V1 is a self-hosted product-context, design, code, and AI-delivery platform built around Git-backed canonical context and application repositories:

- **Workspaces, auth & RBAC**: Local accounts with Argon2 password hashing, HTTP-only session cookies, workspace roles (`owner`, `product_contributor`, `designer`, `engineer`, `reviewer`, `viewer`), capability gating (`core`, `product`, `design`, `delivery`), audit logging, account avatar upload/crop, and light/dark/system theme preferences.
- **Canonical context & stories**: Markdown artifacts with frontmatter validation, full-text + facet search, traceability & relationship neighborhoods, draft authoring with live preview, conflict/stale resolution, direct or Forgejo-PR publication, and AI story reviews.
- **Penpot design integration**: Workspace Penpot synchronization (polling + webhook), snapshot retention under `CONCORD_ARTIFACT_DIR`, story-to-board linking, per-user Penpot counterpart provisioning with automatic workspace team invitations, and requirement/design impact reviews.
- **Application code & Workbench**: Application file and symbol indexing, syntax-highlighted code browser, interactive Pi Durable coding threads in isolated Git worktrees, streaming Markdown (`streamdown`), live per-message model switching from provider-discovered model catalogs, resizable `@pierre/diffs` diff viewer, and `⌘K` command palette.
- **Delivery & observability**: Story-grouped Forgejo pull requests with attached AI code reviews and finding decisions, tandem PR merge + story status updates, OpenAPI documentation, MCP server (`@concord/api`), and AgentsView transcript synchronization.
- **Operations & recovery**: Failed job/session diagnostics and operator controls, documented backup & restore procedures ([docs/reference-recovery.md](./reference-recovery.md)), and Fastify security headers + rate limiting.

## Operational boundaries & known limits

- **Single-host Docker Compose reference deployment**: Default `compose.yaml` targets a single Linux host running PostgreSQL 17, Forgejo, Penpot (optional `penpot` profile), AgentsView, `runner`, `api`, `worker`, and `web`. The `artifact-data` volume holds retained artifacts.
- **Isolated command execution (`compose.runner-rootless.yaml`)**: Full rootless Podman + XFS project-quota command sandboxing requires administrator host provisioning (dedicated non-root runner service account, lingering systemd user session, delegated cgroups v2, rootless Podman socket, and XFS mount with `prjquota`). See [docs/runner-host.md](./runner-host.md). Without that host overlay, the runner refuses sandboxed execution fail-closed.
- **Workbench execution environment**: Production Workbench threads currently open in a scoped Git worktree (`NodeExecutionEnv`). With a pinned base revision and local command artifact storage, `request_command` freezes the worktree and submits the command to Concord's policy and approval pipeline. Full cutover to Pi `RemoteExecutionEnv` remains tracked under [Issue #14](../.scratch/product-context-platform/issues/14-approve-execute-isolated-command.md).
- **Network & secret command grants**: Scoped HTTPS destination grants support bounded one-use HTTPS `GET` reads (not arbitrary outbound sockets); scoped secrets are mounted as sealed files for one command and redacted from receipts and audit logs.
- **AI provider credentials**: Provider API keys are encrypted at rest using `REPOSITORY_ENCRYPTION_KEY`. At least one enabled workspace or personal AI provider must be configured in **Agents & skills** for live AI workflows.

## Minimum resource requirements (reference host)

- **CPU**: 4 vCPUs (8 vCPUs recommended when running Penpot + local/rootless sandboxes)
- **RAM**: 8 GB minimum (16 GB recommended with Penpot enabled)
- **Disk**: 40 GB SSD minimum; dedicated XFS volume with project quotas when enabling rootless command execution
- **Software**: Linux with Docker Compose 2.24.4+, Node.js 24, pnpm 10, and Podman 5+ (rootless) for isolated runner hosts

## Deferred / post-V1 work

- Full production cutover of Workbench file/process tools onto Pi `RemoteExecutionEnv` in rootless Podman guests (Issue 14)
- End-to-end reference-host qualification of rootless command network/secret enforcement and fresh-volume HTTPS soak testing (Issues 14, 15, 16, 24)
- External SSO / OIDC identity providers and multi-host horizontal worker scaling
