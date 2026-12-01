# 43. Show AI story validation findings inline on the Story page

Status: completed

## Problem

Clicking **Validate with AI** on a Story navigates away from the Story to a standalone `/sessions/:sessionId` page ("Analysis session"). Product contributors, designers, and engineers lose context of the story itself and have to learn a separate "Analysis session" concept.

## Goal

Render the latest AI validation run (live progress while running, and structured Findings + `AiSourcesTrace` once complete) directly inline on the Story page, with a secondary link to the full session receipt when deep provenance or command approvals are needed.

## Scope

1. Fetch the latest analysis session(s) for `origin.artifactId === artifact.id` on `ArtifactPage` (`apps/web/src/main.tsx`).
2. Keep the user on the Story page when triggering **Validate with AI** (streaming live status via SSE/polling right inside a **Validation** section or tab on the Story).
3. Render Findings using the existing `AnalysisFindingCard` + `AiSourcesTrace`, with a compact **Open full receipt** link to `/sessions/:sessionId` and (for engineers) **Continue in worktree**.
4. Gate the trigger button by the user's role/capability (`product.use` or `engineering.use` + member AI validation setting) while allowing viewers/designers/reviewers to read existing findings cleanly.

## Acceptance criteria

- Clicking **Validate with AI** shows live progress and findings directly on the Story page without navigating away.
- Reloading the Story retains the latest validation findings and links to prior runs if any.
- Users without run permission still see read-only validation findings without broken controls.

## Comments
