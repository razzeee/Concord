# Issue tracker: Local Markdown

Issues and specs for this repo live as Markdown files in `.scratch/`.

## Conventions

- One feature per directory: `.scratch/<feature-slug>/`
- The spec is `.scratch/<feature-slug>/spec.md`
- Implementation issues are one file per ticket at `.scratch/<feature-slug>/issues/<NN>-<slug>.md`, numbered from `01`. Never use a single combined tickets file.
- The active ticket defines what to implement. The spec supplies context. Keep proposals in `deferred/` out of the dependency graph until a maintainer promotes them to `issues/`.
- Start each ticket with `# NN: Title` matching its filename. Write each metadata field once. Replace `Status:` in place. See `triage-labels.md` for the role strings.
- Comments and conversation history append to the bottom of the file under a `## Comments` heading.
- Run `pnpm tickets:check <feature-slug>` to validate one feature or `pnpm tickets:check` for all features. The checker lists agent work, human decisions and Wayfinder questions separately once their blockers are completed or resolved. Verify the listed prerequisites before starting. An empty agent queue does not mean the work is complete.
- Write `Blocked by: None` or separate blockers with semicolons, for example `Blocked by: 01: Open a preview; 02: Select a viewport`. Put infrastructure, access checks and approvals under `External prerequisites:` instead.
- Use `Qualification blocked by:` for release gates. The checker validates each graph separately. A completed implementation can unblock later work while its qualification remains pending. For example, a Runner can require a live check for release even when that check needs a Schedule built on the Runner.
- Set `Classification:` to `local-acceptance`, `live-qualification` or `human-decision`. The checker treats older tickets without this field as `local-acceptance`.
- Live qualification, human decisions and all tickets with `Status: ready-for-human` require `External prerequisites:`. Name who can verify access and what they must check. Keep missing evidence out of completion claims.

## When a skill says "publish to the issue tracker"

Create a new file under `.scratch/<feature-slug>/`, creating the directory if needed.

## When a skill says "fetch the relevant ticket"

Read the file at the referenced path. The user will normally pass the path or issue number directly.

## Wayfinding operations

The `/wayfinder` skill uses one map file and one child file per ticket.

- Map: `.scratch/<effort>/map.md`, containing Notes, Decisions-so-far, and Fog.
- Child ticket: `.scratch/<effort>/issues/NN-<slug>.md`, numbered from `01`. Choose `research`, `prototype`, `grilling`, or `task` for the type.
- Blocking: a `Blocked by: NN, NN` line near the top. A ticket is unblocked when every listed file has `Status: resolved`.
- Run `pnpm tickets:check <effort>` after creating or resolving tickets. Pick the lowest numbered ticket in the Wayfinder list.
- Claim: set `Status: claimed` and save before starting work.
- Resolve: append the answer under an `## Answer` heading, set `Status: resolved`, then append a short context note and link to Decisions-so-far in `map.md`.

Example for `issues/01-ownership.md`:

```markdown
# 01: Who controls a workspace after transfer?

Type: grilling
Status: unclaimed
Blocked by: None

## Question

Which permissions should the previous owner retain?
```
