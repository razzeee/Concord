# Workbench & Delivery

Running interactive AI coding threads in Git worktrees, inspecting diffs, pushing pull requests, and reviewing/merging PRs in Delivery.

## Sub-features

- `workbench.threads`: Viewing existing coding threads and starting a new thread on a branch.
- `workbench.diff-sheet`: Opening the resizable Diff / Code review sheet for changed files.
- `delivery.prs`: Viewing open pull requests grouped with story context and AI code reviews.

## How to get to it (user POV)

- Sidebar → **Workbench** (`/workspaces/$workspaceId/workbench`).
- Sidebar → **Delivery** (`/workspaces/$workspaceId/modules/delivery`).
- Overview → **Active threads** or **Open PRs** card.

## Driving it with Playwright

Preconditions: Signed in to a workspace with a connected primary application repository and `delivery` capability enabled.

- **Open Workbench**: Click sidebar link `Workbench`; assert thread list and composer render with `0` `pageerror`s.
- **Open Delivery**: Click sidebar link `Delivery`; assert PR list or empty state renders cleanly without `5xx` responses.

## Gotchas

- Starting an AI agent turn requires an enabled workspace or personal agent profile configured under **Agents & skills**.
- Pushing a PR requires the workspace's primary application repo to be backed by Forgejo (managed or external).
