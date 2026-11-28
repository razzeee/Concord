# 36. Use `date-fns` for human-readable relative timestamps

Status: ready-for-agent

## Problem

Timestamps across Team Activity, Delivery code reviews, Analysis Sessions, and Workbench threads currently render with raw `new Date(...).toLocaleString()` (e.g., `11/28/2026, 2:14:33 AM`), which adds visual noise and makes recency harder to scan.

## Goal

Adopt `date-fns` to format timestamps as scannable relative times (`"3m ago"`, `"2h ago"`, `"Yesterday"`) with the exact localized timestamp available on hover (`title` attribute / `<time dateTime={...}>`).

## Scope

1. Install `date-fns` in `@concord/web`.
2. Create a small shared helper (e.g., `apps/web/src/lib/time.ts`) exporting `formatRelativeTime(iso)` and `formatExactTime(iso)`.
3. Update Team Activity (`apps/web/src/main.tsx`), Delivery reviews (`apps/web/src/platform-views.tsx`), Analysis Session events, and Workbench thread cards to use the shared relative time helper with exact timestamp tooltips.

## Acceptance criteria

- Relative timestamps render consistently across Team Activity, Delivery, Analysis Sessions, and Workbench.
- Hovering any `<time>` element shows the full localized date and time.

## Comments
