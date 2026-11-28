# 33. Upgrade diff viewer with `@pierre/diffs`

Status: ready-for-agent

## Problem

Diffs in the Workbench (`UnifiedDiffViewer` in `apps/web/src/components/ai-elements.tsx`) and Draft previews (`DraftPreview` in `apps/web/src/main.tsx`) rely on hand-rolled unified diff splitting without syntax highlighting inside diffs, word-level change highlights, or side-by-side split mode.

## Goal

Replace the custom diff parser/renderer with `@pierre/diffs` (built on Shiki, which is already in `@concord/web`) to provide syntax-highlighted unified and side-by-side diffs with intra-line highlights and expandable context.

## Scope

1. Install `@pierre/diffs` in `@concord/web`.
2. Upgrade `UnifiedDiffViewer` (`apps/web/src/components/ai-elements.tsx`) to render diffs with `@pierre/diffs`, supporting a Unified / Split view toggle in the resizable Diff Sheet header.
3. Reuse the upgraded diff viewer in `DraftPreview` (`apps/web/src/main.tsx`) for context draft Git diffs.

## Acceptance criteria

- Workbench Diff Sheet supports both Unified and Side-by-side (Split) views with syntax highlighting and intra-line word diff highlights.
- Clicking a file in `ChangedFilesTree` focuses that file's diff cleanly.
- Light and dark themes match Concord's semantic theme tokens cleanly.

## Comments
