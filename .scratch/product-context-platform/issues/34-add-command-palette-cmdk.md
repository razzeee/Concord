# 34. Add global `⌘K` command palette (`cmdk` + shadcn `Command` & `Kbd`)

Status: ready-for-agent

## Problem

Navigating across workspaces, stories, code files, symbols, workbench threads, and account settings currently requires clicking through the sidebar and per-page search forms.

## Goal

Add a T3 Code–style global `⌘K` / `Ctrl+K` command palette built with shadcn `Command` (`cmdk`) and `Kbd` for instant keyboard navigation and quick actions.

## Scope

1. Install shadcn `command` and `kbd` components in `@concord/web`.
2. Mount a global `CommandDialog` in `AppLayout` (`apps/web/src/main.tsx`) triggered by `⌘K` / `Ctrl+K` and a subtle search trigger in the top header.
3. Populate the palette with:
   - Workspace navigation (Overview, Stories, Design, Code, Workbench, Delivery, AgentsView, Sources, Agents & skills, Members)
   - Current workspace's published stories and active workbench threads
   - Quick actions (New story, Open account settings, Switch workspace)

## Acceptance criteria

- Pressing `⌘K` (macOS) or `Ctrl+K` (Linux/Windows) opens the command palette from any authenticated route.
- Selecting any item navigates immediately and closes the palette.
- Keyboard navigation (arrows, Enter, Escape) works cleanly in both light and dark modes.

## Comments
