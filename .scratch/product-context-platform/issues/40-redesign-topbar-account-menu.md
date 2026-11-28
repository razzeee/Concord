# 40. Redesign top bar user/account menu with shadcn `DropdownMenu`

Status: ready-for-agent

## Problem

The top header bar currently renders the signed-in user's avatar + name + settings icon as one button next to a separate `Sign out` button (`AppLayout` in `apps/web/src/main.tsx`). This is awkward and cluttered; account settings and sign out should be grouped cleanly under a proper user menu.

## Goal

Replace the separate user button + `Sign out` button in the top bar with a clean shadcn `DropdownMenu` account menu (referencing shadcn/ui's `DropdownMenu` / `Avatar` / sidebar user-menu patterns) where **Account settings** (avatar & appearance) and **Sign out** live as sub-items inside the dropdown.

## Scope

1. Inspect shadcn/ui's `DropdownMenu` (and `Sidebar` footer/header user menu patterns) for the cleanest trigger + menu layout.
2. Replace the current top-bar user button + `Sign out` button in `AppLayout` (`apps/web/src/main.tsx`) with a single `DropdownMenu` trigger (showing the user's `Avatar` and name/chevron).
3. Inside `DropdownMenuContent`, show:
   - User identity header (`name` + `email`)
   - `DropdownMenuSeparator`
   - `Account settings` item (opens `AccountSettingsDialog` for avatar & theme)
   - `DropdownMenuSeparator`
   - `Sign out` item (`variant="destructive"`)

## Acceptance criteria

- Top bar shows a single clean user menu trigger instead of separate settings + sign-out buttons.
- Clicking the user trigger opens a shadcn `DropdownMenu` with user info, **Account settings**, and **Sign out**.
- Keyboard navigation and focus management work cleanly in both light and dark modes.

## Comments

- Confirmed: move **Sign out** into the same top-bar user `DropdownMenu` alongside **Account settings**.
