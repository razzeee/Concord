# 39. Style code inside the diff sidebar with proper code typography and syntax highlighting

Status: ready-for-agent

## Problem

Code rendered inside the Workbench Diff sidebar (`UnifiedDiffViewer` in `apps/web/src/components/ai-elements.tsx`) currently renders raw plain text lines without language-aware syntax highlighting (or proper code styling), so diffs do not look like real code.

## Goal

Render diff lines inside the Diff sidebar with proper code typography and language-aware syntax highlighting (via Shiki / `useHighlightedCode` or `@pierre/diffs` per [33-upgrade-diff-viewer-with-pierre-diffs.md](./33-upgrade-diff-viewer-with-pierre-diffs.md)), inferring language from each file's extension while keeping added/removed line tints and markers crisp.

## Scope

1. Infer language from each diff file's extension (`.ts`, `.tsx`, `.js`, `.css`, `.html`, `.md`, `.json`, etc.).
2. Syntax-highlight the diff code lines (either via `@pierre/diffs` when implementing issue 33, or via `useHighlightedCode` on the stripped diff lines inside `CodeBlockLine`).
3. Ensure monospace font, tab width, line height, and diff background tints (`added` / `removed` / hunk header) read cleanly as code in both light and dark modes.

## Acceptance criteria

- Code inside the Workbench Diff sidebar is syntax-highlighted per file language and styled cleanly as code.
- Added (`+`), removed (`−`), and context lines remain clearly distinguishable in both light and dark themes.

## Comments
