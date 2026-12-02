# Concord verification map

This directory is the maintained source for verifying user-facing behavior in Concord. Read this index before driving the app, then follow the matching feature recipe.

## Baseline preconditions

- Concord stack is running locally at `http://localhost:4180` (`docker compose --profile penpot up -d`).
- `.agents/skills/verify-concord/scripts/doctor.sh` exits `0`.
- Evidence is written to `/tmp/opencode/concord-verify-<run-id>/` and preserved after cleanup.

## Driving conventions

- Prefer ARIA roles, accessible names, and route paths over brittle CSS selectors.
- Assert `0` uncaught `pageerror`s and `0` unexpected `5xx` responses during every UI journey.
- Verify mutations with a reload or second read.

## Features

- [Auth & Workspaces](./auth-and-workspaces.md) — login page, workspace list, persistent sidebar navigation, and `⌘K` command palette.
- [Stories & Drafts](./stories-and-drafts.md) — story list, story lifecycle hub, draft editor, live preview, and AI validation.
- [Workbench & Delivery](./workbench-and-delivery.md) — interactive coding threads, diff sheet, pushing PRs, and Delivery PR review/merge.
- [Sources & Penpot](./sources-and-penpot.md) — managed vs external Forgejo, repository sync, and one-click built-in Penpot connection.
