# 46. Simplify workspace navigation and remove internal jargon

Status: completed

## Problem

Some navigation items and routes expose internal platform concepts ("Analysis sessions", "Artifacts") rather than user-facing workflows, and every role sees a similar sidebar layout even when they only live in part of the lifecycle.

## Goal

Streamline sidebar navigation so each role sees only the destinations relevant to their permissions, using plain user vocabulary while keeping deep views accessible via contextual links and the `⌘K` command palette.

## Scope

1. Keep top-level sidebar navigation focused on user-facing domains gated by role & workspace capabilities:
   - **Overview**
   - **Stories** (`product` capability)
   - **Design** (`design` capability)
   - **Code** & **Workbench** (`engineering.use` / read access)
   - **Delivery** (`delivery` capability)
   - **Workspace** settings (`Sources`, `Agents & skills`, `Members` — only shown to roles that can view/manage them)
2. Ensure raw "Analysis sessions" and "Artifacts" browsers remain accessible via contextual links (Story validation receipts, Workbench history, `⌘K` palette) without cluttering primary navigation for non-technical roles.
3. Verify `CommandPalette` (`⌘K`) respects the same role & capability gating so users never navigate to 403 screens.

## Acceptance criteria

- A `product_contributor`, `designer`, `engineer`, `reviewer`, and `viewer` each see a clean, role-appropriate sidebar without dead or forbidden links.
- All existing deep routes (`/sessions/:sessionId`, `/artifacts`, `/artifact`) continue to work via direct links and `⌘K`.

## Comments
