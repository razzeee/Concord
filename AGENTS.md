# Concord

Concord is a self-hosted workspace platform for canonical context product specs, Penpot designs, application code, and AI agent runs.

## Core principles

### 1. Clear state ownership

- **Git** owns published canonical context artifacts and application source code.
- **PostgreSQL** owns users, sessions, workspaces, memberships, drafts, indexed metadata, audit events, `pg-boss` jobs, analysis session state, and Workbench thread metadata.
- **Workbench execution journals** under `CONCORD_WORKTREE_ROOT` own Pi Durable conversation history, parked tool calls, and their signals. Recover a thread with its journal; its database row alone cannot resume a pending question.
- **Local artifact storage** (`CONCORD_ARTIFACT_DIR`) owns Penpot snapshot documents, command worktree captures, and large outputs.

Drafts and AI agent findings never become authoritative product knowledge merely by being saved or generated. Publication and review determine the authoritative revision.

### 2. Fail-closed security and isolation

- Enforce workspace RBAC and capability gating (`core`, `product`, `design`, `delivery`) on the server via `packages/policy`. UI gating is convenience, never the security boundary.
- Run approved commands only in fresh QEMU/KVM guests with pinned images. Missing guest prerequisites disable execution. Preserve both runner journals and never retry an uncertain launch as a new operation.
- Penpot callback URLs are bearer secrets because Penpot does not sign webhooks, and scoped command secrets are sealed one-use files. Keep both redacted from logs, receipts, and audit events.

### 3. Simple systems, minimal scope

Build the smallest model that handles the stated constraint instead of preserving incidental complexity or adding unrequested abstractions. Treat this document as strong defaults. Explicit instructions from a maintainer override anything here.

### 4. Multiplayer by default

Multiple users work in the same Concord workspace at the same time, especially in Workbench chat threads. Shared views update when other users act. Concurrent edits detect conflicts instead of overwriting earlier changes. Every message and action records which user made it.

## UI motion

Use brief animations to show what changed after a user action, such as advancing to the next question or confirming a copy. Prefer CSS or the Web Animations API for simple effects. Keep controls responsive during playback. When `prefers-reduced-motion` is set to `reduce`, show the same feedback without motion.

## Ways to hurt yourself

1. **Killing processes by pattern.** Never run `pkill -f`, `pgrep | kill`, or kill a PID matched by name or worktree string. Your own agent process has this worktree path in its argv, and other dev servers may be running. Kill only a PID you captured at spawn, or confirm `/proc/<pid>/cwd` matches this worktree.
2. **Stale workspace package builds.** `apps/*` consume compiled outputs from `packages/*`, and `pnpm dev` builds `packages/*` first. After editing a package under `packages/`, rebuild it with `pnpm --filter @concord/<pkg> build` or `pnpm build` before expecting running apps or scripts to reflect the change.
3. **API contract drift.** When Fastify routes or Zod schemas in `apps/api` or `packages/contracts` change, regenerate the OpenAPI spec and Orval web client with `pnpm api:generate`. Never hand-edit generated files in `apps/web/src/api/`. Use Orval's hooks for API queries and mutations in React. Use its query options in route loaders and its query keys for cache updates. Use the generated request functions for calls outside React Query, including requests that keep secrets out of the cache.
4. **Hardcoding dev origins.** Vite proxies `/api` and `/health` to `http://localhost:4100` in dev, and Nginx proxies them in Compose. Keep web API calls relative so local dev and Compose deployments both work.

## Dev servers and test data

See [README.md](README.md) for local setup, ports, and Compose profiles.

- Start dev servers and builds from your own shell so they exit with your session. Never detach with `systemd-run`, `nohup`, `setsid`, or `tmux` unless asked.
- Keep local dev migrations (`pnpm db:migrate`) and integration tests (`TEST_DATABASE_URL=...`) pointed at disposable local databases. Never run destructive commands against non-test data.
- Put `git worktree add` next to this worktree, not in `/tmp`, and remove it when done.

## Pull requests

- Never open a pull request unless a maintainer explicitly asks. One request is one pull request. Split only when asked.
- When writing or updating a PR body, use the [PR skill](.agents/skills/pr/SKILL.md) and fill in every section of the [PR template](.github/pull_request_template.md).

## Verifying

- While writing code or fixing review findings, run the checks that cover each change: `pnpm --filter @concord/<pkg> check`, `pnpm --filter @concord/<pkg> test`, or `pnpm exec vitest run <file>`.
- For code changes, run the full checks once on the final revision: `pnpm check`, `pnpm test`, `pnpm build`, `pnpm format:check`, and `pnpm lint`. If API schemas changed, run `pnpm api:generate` before those checks. For documentation-only changes, check the formatting of the files you edited.
- Run the suites that cover the affected areas:
  - Database-backed API and worker integration: `TEST_DATABASE_URL=postgres://concord:concord@localhost:5432/concord pnpm test:integration`
  - Browser flows: run `pnpm test:e2e <spec>` for each affected flow on desktop and narrow screens. Run `pnpm test:e2e` when a change affects behavior shared across flows.
  - Disposable live Penpot 2.19.5 qualification after `pnpm build`: `pnpm test:penpot`
  - Pinned KVM image and disposable `TEST_DATABASE_URL`: `pnpm test:isolation`, `pnpm test:acceptance`. For the full Compose stack use `pnpm test:acceptance:compose`.
- For user-visible UI changes, inspect the rendered flow in a real browser when a dev server or Compose stack is available. Check layout, visual hierarchy, and ergonomics on both desktop and narrow viewports.

## Navigation

- In these documents, "you" is the agent reading this file. "We" and "maintainers" are the people building Concord. "User" is a person using Concord. "Agent" is an AI agent running inside Concord.
- Read [CODING_STANDARDS.md](CODING_STANDARDS.md) when reviewing a diff with `/code-review`, finishing a feature change, or editing documentation.

### Documentation by area

Read the matching document before changing code in that area:

| Area                                   | Read first                                                                                                       |
| -------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| Penpot integration and live acceptance | [docs/penpot.md](docs/penpot.md)                                                                                 |
| KVM command runner host setup          | [docs/runner-host.md](docs/runner-host.md)                                                                       |
| Backup and recovery                    | [docs/reference-recovery.md](docs/reference-recovery.md)                                                         |
| Product workflows and V1 boundaries    | [docs/product-owner-guide.md](docs/product-owner-guide.md), [docs/v1-release-notes.md](docs/v1-release-notes.md) |

## Agent skills

Use [Unslop](.agents/skills/unslop/SKILL.md) every time you write or edit documentation or UI copy.

Before handoff, run [no-comments](.agents/skills/no-comments/SKILL.md) on the source code, scripts and configuration in the diff. Skip prose-only changes.

### Issue tracker

Issues are local Markdown files under `.scratch/<feature>/`. See [docs/agents/issue-tracker.md](docs/agents/issue-tracker.md).

For Concord's product intent, read [Concord-context](https://github.com/razzeee/Concord-context) at the revision pinned by the task or the workspace's authoritative revision. Cite the commit SHA. Run `pnpm context:check <repository>` to validate a local context checkout, including uncommitted changes.

### Triage labels

Triage uses the canonical `needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, and `wontfix` status strings. See [docs/agents/triage-labels.md](docs/agents/triage-labels.md).

### Domain documentation

Domain documentation uses a multi-context layout. Read [GLOSSARY-MAP.md](GLOSSARY-MAP.md), [packages/context/GLOSSARY.md](packages/context/GLOSSARY.md), and [docs/agents/domain.md](docs/agents/domain.md) before exploring a domain area. Use glossary terms verbatim and flag any ADR conflict explicitly instead of silently overriding it.
