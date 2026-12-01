# 44. Complete the Build → Review → Merge loop inside Workbench

Status: completed

## Problem

After an engineer clicks **Push PR** in Workbench, running an AI code review and inspecting review findings requires leaving Workbench and navigating to Delivery.

## Goal

Allow engineers (and reviewers who open a thread) to trigger **Review PR**, inspect attached code review findings, and merge in tandem directly from the Workbench thread header / Diff sheet, while keeping **Delivery** as the cross-story PR and release queue for reviewers and owners.

## Scope

1. When a Workbench thread has a `pullRequestNumber`, query its attached code reviews (`/api/workspaces/:workspaceId/rev-engine/reviews`) and show a compact review badge/status in the thread header.
2. Add a **Review PR** action (using `WorkspaceModelPicker`) inside the thread header or Diff sheet, gated by `engineering.use` / `reviews.manage`.
3. Render review findings and **Mark fixed / Dismiss** controls cleanly in the Diff sheet alongside `ChangedFilesTree` and `UnifiedDiffViewer`, so engineers can immediately send a follow-up message to fix findings in the same thread.

## Acceptance criteria

- Engineers can code, inspect diffs, push a PR, run AI code review, fix findings, and re-push without leaving Workbench.
- **Delivery** remains the focused multi-story PR & review hub for reviewers and leads.

## Comments
