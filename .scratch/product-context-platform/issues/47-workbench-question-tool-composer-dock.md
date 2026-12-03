# 47. Add a Workbench question tool docked above the composer

Status: ready-for-agent

## Problem

Workbench agents currently have no structured way to ask a user a clarifying question mid-run. When an agent needs a decision (such as choosing between two approaches or clarifying an edge case), it either guesses or stops its turn with plain Markdown prose, forcing the user to read back through the transcript and type a free-form reply.

## Goal

Give Workbench agents a durable `question` tool that pauses execution until the user answers, and present pending questions in a T3 Code-style card docked directly above the bottom composer alongside command approvals.

## Scope

1. **Agent runtime (`packages/agents/src/interactive.ts`):**
   - Register a `question` tool accepting one or more structured questions (`id`, `header`, `question`, `options` with `label`, optional `description` / `value`, optional `multiSelect`, optional `allowCustomAnswer`).
   - Park the tool durably using `@earendil-works/pi-durable` signals (`{ kind: "sleep", signals: [...] }`) so the paused call survives server restarts without holding a process, and clean up cleanly on `abort()` / `cancel()`.
   - Expose active pending questions (`taskId`, `questions`, `createdAt`) on `InteractiveThreadView` so both snapshot fetches and SSE `/stream` updates surface them immediately.
2. **HTTP contracts & API (`packages/contracts`, `apps/api`):**
   - Add `pendingQuestions` to the Workbench thread view schema and add `POST /api/workspaces/:workspaceId/workbench/threads/:threadId/questions/:taskId/respond` accepting structured answers or a dismissal, gated by workspace membership and `engineering.use`.
   - Deliver the signal to the parked Pi Durable task via `harness.signal(...)`, handling duplicate/closed/not-found outcomes cleanly, and regenerate `apps/web/src/api/` with `pnpm api:generate`.
3. **Composer dock UI (`apps/web/src/components/composer-command-dock.tsx`, `apps/web/src/interactive-workbench-view.tsx`):**
   - Dock the active pending question directly above the bottom `InputGroup` composer in the same attached surface as command approvals (mirroring T3 Code's `ComposerPendingUserInputPanel`).
   - Support a collapsible header with `1/N` step navigation for multi-question prompts, radio/checkbox option rows with `1`–`9` keyboard shortcuts (when focus is not inside an editable field or dialog), single-select auto-advance, optional custom answer input via the composer below, and a dismiss action.
   - Update composer placeholder/status cues while a question is awaiting an answer, and preserve full responsiveness across desktop and narrow viewports in light and dark modes.
4. **Verification:**
   - Unit tests for the parked `question` tool lifecycle (park, signal answer, dismiss, abort, and reopen persistence) and question dock state helpers.
   - API tests for permission gating and duplicate/closed response conflicts.
   - Playwright E2E coverage across desktop and narrow viewports verifying docking above the composer, option selection, keyboard shortcuts, custom answer submission, and dismissal.

## Acceptance criteria

- When a Workbench agent invokes the `question` tool, the run pauses without failing and the question card appears docked directly above the bottom composer.
- Users can answer single-select or multi-select questions by clicking an option, pressing `1`–`9`, or entering a custom answer in the composer, and the agent immediately resumes with the submitted answer.
- Users can dismiss a pending question without answering so the agent receives the dismissal and continues or stops cleanly.
- Pending questions survive a page reload or server restart and remain clear and usable on both desktop and narrow viewports.
- Users without `engineering.use` cannot submit answers or dismiss questions; the API enforces authorization fail-closed.

## Comments
