# 45. Turn Workspace Overview into a role-aware "Needs your attention" inbox

Status: completed

## Problem

Workspace **Overview** currently displays generic counts and a recent activity feed. Different roles (`product_contributor`, `designer`, `engineer`, `reviewer`, `owner`, `viewer`) have to click into multiple sidebar pages to find what actually needs their attention.

## Goal

Replace the generic top section of Overview (`WorkspacePage` in `apps/web/src/main.tsx`) with a concise, **role-aware** _"Needs your attention"_ inbox so each user immediately sees their next actionable items.

## Scope

1. Tailor the inbox sections and quick actions to the signed-in user's role & `workspace.actions`:
   - **Reviewer (`reviews.manage`)**: Pending command approvals, open PRs awaiting review, story drafts in `reviewing` state.
   - **Product contributor (`product.use`)**: Active/stale/conflicted story drafts, recently validated stories with open findings, stories missing designs.
   - **Designer (`design.use`)**: Unlinked or stale Penpot boards, stories with pending design impact reviews, personal Penpot counterpart setup prompt if not linked.
   - **Engineer (`engineering.use`)**: Active coding threads, validated stories ready to implement, open PRs with unresolved code-review findings.
   - **Owner**: All actionable queues above + any failed workspace setup/sync issues.
   - **Viewer**: Read-only workspace summary & recent published stories/PRs.
2. Keep the filtered human **Team activity** feed below/beside the inbox.

## Acceptance criteria

- Each role lands on an Overview page that surfaces only relevant, permitted items with one-click navigation.
- Empty queues collapse cleanly so the page never shows walls of "0 items" cards.

## Comments
