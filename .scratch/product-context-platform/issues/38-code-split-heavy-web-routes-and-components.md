# 38. Code-split heavy routes and components in `@concord/web`

Status: ready-for-agent

## Problem

`apps/web` currently bundles into a single `~1.14 MB` JS entry chunk (triggering Vite's `>500 kB` chunk warning on every build) because `shiki`, `react-easy-crop`, and all workspace views are statically imported into `main.tsx`.

## Goal

Code-split heavy routes and modal/feature components using `React.lazy` + `Suspense` (or Vite `manualChunks`) to reduce initial bundle size and speed up first load.

## Scope

1. Lazy-load heavy views and dialogs:
   - `AccountSettingsDialog` (pulls in `react-easy-crop`)
   - `InteractiveWorkbenchPanel` / `AgentWorkbenchView`
   - `WorkspaceAgentsView`, `DeliveryHubView`, `AgentsViewAnalyticsView`
   - `PenpotArea` / `PenpotSettingsCard`
2. Ensure Shiki (`apps/web/src/lib/highlighter.tsx`) is only loaded dynamically when syntax highlighting is rendered.
3. Add lightweight shadcn `Skeleton` fallbacks for `Suspense` boundaries.

## Acceptance criteria

- `pnpm --filter @concord/web build` produces split chunks with a significantly smaller main entry chunk and no regressions in route navigation or e2e tests.

## Comments
