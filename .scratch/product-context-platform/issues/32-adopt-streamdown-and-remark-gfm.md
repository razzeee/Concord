# 32. Adopt `streamdown` and `remark-gfm` for Markdown & streaming AI output

Status: ready-for-agent

## Problem

`apps/web` currently uses plain `react-markdown` without a GFM plugin. GitHub-style tables, strikethrough, and task lists (`- [x] ...`) in stories, acceptance criteria, and agent replies do not render cleanly, and incomplete Markdown/code fences flicker while streaming in the Workbench.

## Goal

Adopt `streamdown` (with `remark-gfm`) for streaming assistant responses in the Workbench and GFM support in story/artifact Markdown, routing fenced code blocks into the existing Shiki-powered shadcn `CodeBlock`.

## Scope

1. Install `streamdown` and `remark-gfm` in `@concord/web`.
2. Replace `react-markdown` in `InteractiveWorkbenchPanel` (`apps/web/src/interactive-workbench-view.tsx`) with `Streamdown` (`isAnimating` while streaming), routing fenced code blocks to shadcn `CodeBlock` + `useHighlightedCode`.
3. Enable `remark-gfm` in story/artifact Markdown rendering (`apps/web/src/artifact-markdown.tsx`, `apps/web/src/main.tsx`) so tables and task lists render cleanly.

## Acceptance criteria

- Streaming assistant messages in Workbench render incomplete code fences, bold text, and tables smoothly without flicker.
- Fenced code blocks in assistant responses render using shadcn `CodeBlock` with syntax highlighting and copy button.
- GFM tables, strikethrough, and task lists render cleanly in stories, drafts, and Workbench replies.

## Comments
