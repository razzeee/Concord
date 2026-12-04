# Concord

Concord is a self-hosted workspace platform for product specs (canonical context), Penpot designs, application code, and AI agent runs. Git holds published product context and source repositories, PostgreSQL tracks workspace state and `pg-boss` jobs, and local disk (`CONCORD_ARTIFACT_DIR`) stores snapshots and large outputs.

## Core principles

### 1. Clear state ownership

- **Git** owns published canonical context artifacts and application source code.
- **PostgreSQL** owns users, sessions, workspaces, memberships, drafts, indexed metadata, audit events, `pg-boss` jobs, analysis session state, and Workbench thread metadata.
- **Workbench execution journals** under `CONCORD_WORKTREE_ROOT` own Pi Durable conversation history, parked tool calls, and their signals. Recover a thread with its journal; its database row alone cannot resume a pending question.
- **Local artifact storage** (`CONCORD_ARTIFACT_DIR`) owns Penpot snapshot documents, command worktree captures, and large outputs.

Drafts and AI agent findings never become authoritative product knowledge merely by being saved or generated; publication and review determine the authoritative revision.

### 2. Fail-closed security and isolation

- Workspace RBAC and capability gating (`core`, `product`, `design`, `delivery`) are enforced server-side via `packages/policy`. UI gating is convenience, never the security boundary.
- Sandboxed command execution requires a dedicated Linux host with rootless Podman. The existing executor requires XFS project quotas; the Pi Workbench backend verifies the size of its tmpfs workspace and the effective cgroup limits inside the guest. Neither backend falls back to Docker.
- Penpot callback URLs are bearer secrets (Penpot does not sign webhooks) and scoped command secrets are sealed one-use files. Keep both redacted from logs, receipts, and audit events.

### 3. Simple systems, minimal scope

Favor simple systems and software that feels obvious. Do not preserve complexity just because it already exists, and do not introduce machinery because it looks architecturally impressive. Understand the real constraint, then build the smallest model that makes correct behavior unsurprising.

Channel "measure twice, cut once" and YAGNI. Fight scope creep, and honor the developer's intent in a minimal, realistic way. Treat this document as strong defaults—the developer's explicit preferences override anything here.

### 4. Multiplayer by default

Multiple users work in the same Concord workspace at the same time, especially in Workbench chat threads. Users follow and participate in the same thread together. Shared views update when other users act. Concurrent edits detect conflicts instead of overwriting earlier changes. Every message and action records which user made it.

## Terminology and domain docs

- **you** = the agent reading this file. **we / maintainers** = the people building Concord. **user** = a person using Concord. **agent** = an AI agent running inside Concord.
- Domain terms and bounded contexts start at [GLOSSARY-MAP.md](GLOSSARY-MAP.md). The [canonical context glossary](packages/context/GLOSSARY.md) defines terms such as _Feature_, _Story_, and _Requirement_.
- Read [docs/agents/domain.md](docs/agents/domain.md) before exploring a domain area. Use glossary terms verbatim and flag any ADR conflict explicitly instead of silently overriding it.

## Ways to hurt yourself

1. **Killing processes by pattern.** Never run `pkill -f`, `pgrep | kill`, or kill a PID matched by name or worktree string—your own agent process has this worktree path in its argv, and other dev servers may be running. Kill only a PID you captured at spawn, or confirm `/proc/<pid>/cwd` matches this worktree.
2. **Stale workspace package builds.** `apps/*` consume compiled outputs from `packages/*` (`pnpm dev` builds `packages/*` first). After editing a package under `packages/`, rebuild it (`pnpm --filter @concord/<pkg> build` or `pnpm build`) before expecting running apps or scripts to reflect the change.
3. **API contract drift.** When Fastify routes or Zod schemas in `apps/api` or `packages/contracts` change, regenerate the OpenAPI spec and Orval web client with `pnpm api:generate`. Never hand-edit generated files in `apps/web/src/api/`.
   Use Orval's hooks for API queries and mutations in React. Use its query options in route loaders and its query keys for cache updates. Use the generated request functions for calls outside React Query, including requests that keep secrets out of the cache.
4. **Hardcoding dev origins.** Vite proxies `/api` and `/health` to `http://localhost:4100` in dev, and Nginx proxies them in Compose. Keep web API calls relative so local dev and Compose deployments both work.

## Hit every surface

Before calling a feature change done, walk this list and verify every entry that applies:

- **Contracts & OpenAPI.** Put shared wire schemas in `packages/contracts` and run `pnpm api:generate` when HTTP contracts change.
- **Permissions & capabilities.** Enforce authorization on the server (`packages/policy`) and reflect it in the web UI.
- **Entry points & viewports.** Check primary views, workspace/account settings, the `⌘K` command palette, and both desktop and narrow-screen layouts.
- **Reverse states.** Every way in needs a way out and a way to see it (enable/disable capability, link/unlink, archive/restore, retry failed provisioning or jobs). A one-way door is a bug.
- **Async & failure visibility.** Background `pg-boss` jobs in `apps/worker` must fail visibly with a clear recovery or retry path rather than silently skipping work.
- **Docs.** Check whether the change makes existing docs inaccurate. Follow [Documentation](#documentation).

## Dev servers and test data

See [README.md](README.md) for local setup, ports, and Compose profiles. Agent-specific rules:

- **Process lifecycle:** Start dev servers and builds from your own shell so they exit with your session—never detach with `systemd-run`, `nohup`, `setsid`, or `tmux` unless asked.
- **Database safety:** Keep local dev migrations (`pnpm db:migrate`) and integration tests (`TEST_DATABASE_URL=...`) pointed at disposable local databases. Never run destructive commands against non-test data.
- **Extra checkouts:** Put `git worktree add` next to this worktree, not in `/tmp`, and remove it when done.

## Verifying

- Iterate quickly with targeted package commands: `pnpm --filter @concord/<pkg> check`, `pnpm --filter @concord/<pkg> test`, or `pnpm exec vitest run <file>`.
- Before finishing or pushing, run `pnpm check`, `pnpm test`, `pnpm build`, `pnpm format:check`, and `pnpm lint` (plus `pnpm api:generate` if API schemas changed).
- Run deeper suites when your change touches their surface:
  - DB-backed API and worker integration: `TEST_DATABASE_URL=postgres://concord:concord@localhost:5432/concord pnpm test:integration`
  - Playwright desktop + narrow-screen E2E: `pnpm test:e2e`
  - Disposable live Penpot 2.19.5 qualification (after `pnpm build`): `pnpm test:penpot`
  - Rootless command runner isolation / full acceptance (requires a configured runner host): `pnpm test:isolation`, `pnpm test:acceptance`
- For user-visible UI changes, inspect the rendered flow in a real browser when a dev server or Compose stack is available—check layout, visual hierarchy, and ergonomics on both desktop and narrow viewports.

## Pull requests and commits

- Never open a PR unless the developer explicitly asks.
- Match the repository's commit style: clear, plain-language imperative subject lines (see `git log`).
- PR body: state the problem in one or two sentences, then how you fixed it.
- UI changes need before and after screenshots. Brand-new views need after screenshots, and motion or timing changes need a short recording. Start a local stack, capture desktop and narrow viewports with Playwright or the Browser panel, and upload the files with `node scripts/upload-pr-evidence.mjs <files...>` instead of committing PR-only assets. If you cannot capture screenshots, explain why under `Not shown` in the PR body.
- One request is one PR. Split only when asked.

## Agent skills

### Issue tracker

Issues are local Markdown files under `.scratch/<feature>/`. See `docs/agents/issue-tracker.md`.

### Triage labels

Triage uses the canonical `needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, and `wontfix` status strings. See `docs/agents/triage-labels.md`.

### Domain docs

Domain documentation uses a multi-context layout. See `docs/agents/domain.md`.

## Documentation

Most code changes do not need a documentation update. Agents can read the code.

- Document architectural decisions, cross-component constraints, and non-obvious operational traps. Before adding a paragraph, ask what a maintainer would get wrong without it—if reading the source answers the question, leave it out.
- Avoid enumerating fields, methods, constants, or file catalogs that will drift; types, schemas, and tests already record the implementation.
- Put local reasoning in a short nearby code comment; put cross-boundary reasoning in a doc or ADR and link to the source instead of copying it.
- When a documented decision or constraint changes, rewrite or remove the affected text rather than appending a second account.

## Where code lives

- `apps/api` — Fastify HTTP API, OpenAPI export, and MCP server.
- `apps/worker` — `pg-boss` background jobs for repo sync, indexing, Penpot imports, and agent analysis.
- `apps/runner` — isolated Git checkouts and optional rootless Podman command execution.
- `apps/web` — React 19 / Vite / TanStack Router & Query / Tailwind v4 / shadcn (`base-nova`) UI.
- `packages/contracts` — shared Zod schemas and wire contracts.
- `packages/context` — canonical context artifact parsing, validation, and domain model.
- `packages/policy` — workspace RBAC, capability gating, and command approval policy.
- `packages/database` — Drizzle schema, migrations, and DB helpers.
- `packages/auth`, `packages/agents`, `packages/commands`, `packages/git`, `packages/index`, `packages/penpot`, `packages/audit` — focused domain packages consumed by the apps.

### Docs by area

Read the matching doc before changing code in that area:

| Area                                           | Read first                                                                                                                 |
| ---------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| Domain vocabulary & context boundaries         | [GLOSSARY-MAP.md](GLOSSARY-MAP.md), [docs/agents/domain.md](docs/agents/domain.md)                                         |
| Local issue tracker & triage                   | [docs/agents/issue-tracker.md](docs/agents/issue-tracker.md), [docs/agents/triage-labels.md](docs/agents/triage-labels.md) |
| Penpot integration & live acceptance           | [docs/penpot.md](docs/penpot.md)                                                                                           |
| Rootless command runner host setup             | [docs/runner-host.md](docs/runner-host.md)                                                                                 |
| Automatic workspace provisioning qualification | [docs/automatic-setup-qualification.md](docs/automatic-setup-qualification.md)                                             |
| Backup & recovery                              | [docs/reference-recovery.md](docs/reference-recovery.md)                                                                   |
| Product workflows & V1 boundaries              | [docs/product-owner-guide.md](docs/product-owner-guide.md), [docs/v1-release-notes.md](docs/v1-release-notes.md)           |

## Taste

- Complexity belongs at the adapter boundary. Orchestration and policy stay clear; UI stays focused on presentation and interaction.
- Inferred TypeScript types and Zod schemas over manual duplication. Avoid `any`.
- Keep shadcn/Base UI primitive styling inside `apps/web/src/components/ui` rather than ad-hoc restyling at call sites.
- Default to no comments. Write a short comment (1–4 lines) only for a constraint, external quirk, or invariant the code cannot show.
- React effects are only for synchronizing with external systems. Derive state in render and act in event handlers.
- Avoid continuously repainting animations that peg the GPU on high-refresh displays.
- If a rule here fights the task in front of you, say so clearly and get a human sign-off before breaking it.
