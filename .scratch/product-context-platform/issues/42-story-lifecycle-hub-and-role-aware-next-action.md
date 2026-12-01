# 42. Make the Story page a lifecycle hub with a role-aware primary next action

Status: completed

## Problem

Today, a story's progress across drafting, design linking, AI validation, worktree coding, PR review, and merge is scattered across multiple sidebar sections. Users have no clear at-a-glance indicator of where a story stands or what they can/should do next given their role.

## Goal

Turn the Story detail page (`ArtifactPage` in `apps/web/src/main.tsx`) into the single hub for a unit of work, showing its live computed stage and a single **role-aware** primary next action.

## Scope

1. Compute live story stage from existing queries (published status, linked Penpot boards, latest AI validation session, active Workbench threads, linked Forgejo PRs, and merged status):
   - `Proposed` / `Designed` / `Validated` / `In progress` / `In review` / `Shipped`
2. Render a quiet, scannable stage strip in the Story header (no fake static wizard).
3. Highlight **one primary CTA tailored to the signed-in user's workspace role & permitted actions** (`workspace.actions`):
   - `product_contributor`: **Edit draft** → **Link design** (if design enabled) → **Validate with AI**
   - `designer`: **Link Penpot board** / **Open in Penpot** / **Check design impact**
   - `engineer`: **Start coding in worktree** → **Continue active thread** → **Open PR**
   - `reviewer`: **Review PR** / **Merge PR and update story**
   - `viewer`: read-only status & links, no mutation CTAs
   - `owner`: full lifecycle progression based on current stage

## Acceptance criteria

- Every role sees only actions they are permitted to perform, with the highest-leverage next step visually primary.
- Stage indicators reflect real backend state (threads, PRs, validation sessions, design links) rather than static step numbers.

## Comments
