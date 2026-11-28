# 35. Add shadcn Base UI `Toast` notifications for mutation feedback

Status: ready-for-agent

## Problem

Action feedback across the app (saving drafts, pushing PRs, merging in tandem, copying credentials, theme/avatar updates, background errors) currently uses ad-hoc `useState` strings (`mergeResult`, `pushNotice`, `copiedField`) and inline `<Alert>` banners that shift page layout.

## Goal

Install shadcn's Base UI `toast` component (already backed by `@base-ui/react`) and use it for consistent, non-blocking feedback across mutations and clipboard actions.

## Scope

1. Add the shadcn `toast` component in `apps/web/src/components/ui/`.
2. Mount the toast provider/viewport at the root of `apps/web/src/main.tsx`.
3. Replace ad-hoc inline notice banners (`pushNotice`, `mergeNotice`, `mergeResult`, `copiedField`, etc.) in `InteractiveWorkbenchPanel`, `DeliveryHubView`, `AccountSettingsDialog`, and `PenpotArea` with `toast(...)` calls.

## Acceptance criteria

- Saving, pushing PRs, merging PRs, copying credentials, and updating account settings emit clean, auto-dismissing toasts without shifting layout.
- Errors remain actionable and readable in both light and dark themes.

## Comments
