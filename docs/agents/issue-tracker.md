# Issue tracker: Local Markdown

Issues and specs for this repo live as Markdown files in `.scratch/`.

## Conventions

- One feature per directory: `.scratch/<feature-slug>/`
- The spec is `.scratch/<feature-slug>/spec.md`
- Implementation issues are one file per ticket at `.scratch/<feature-slug>/issues/<NN>-<slug>.md`, numbered from `01`. Never use a single combined tickets file.
- Triage state is recorded as a `Status:` line near the top of each issue file. See `triage-labels.md` for the role strings.
- Comments and conversation history append to the bottom of the file under a `## Comments` heading.
- Run `pnpm tickets:check <feature-slug>` to validate one feature or `pnpm tickets:check` for all features. The list shows `ready-for-agent` tickets whose dependencies are completed or resolved. Check any external prerequisites before starting.
- Write `Blocked by: None` or separate blockers with semicolons, for example `Blocked by: 01: Open a preview; 02: Select a viewport`. Put infrastructure, access checks and approvals under `External prerequisites:` instead.

## When a skill says "publish to the issue tracker"

Create a new file under `.scratch/<feature-slug>/`, creating the directory if needed.

## When a skill says "fetch the relevant ticket"

Read the file at the referenced path. The user will normally pass the path or issue number directly.

## Wayfinding operations

The `/wayfinder` skill uses one map file and one child file per ticket.

- Map: `.scratch/<effort>/map.md`, containing Notes, Decisions-so-far, and Fog.
- Child ticket: `.scratch/<effort>/issues/NN-<slug>.md`, numbered from `01`, with the question in the body. A `Type:` line records `research`, `prototype`, `grilling`, or `task`. A `Status:` line records `claimed` or `resolved`.
- Blocking: a `Blocked by: NN, NN` line near the top. A ticket is unblocked when every listed file has `Status: resolved`.
- Frontier: scan `.scratch/<effort>/issues/` for open, unblocked, and unclaimed files. The lowest ticket number wins.
- Claim: set `Status: claimed` and save before starting work.
- Resolve: append the answer under an `## Answer` heading, set `Status: resolved`, then append a short context note and link to Decisions-so-far in `map.md`.
