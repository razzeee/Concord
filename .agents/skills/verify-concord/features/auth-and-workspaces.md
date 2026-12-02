# Auth & Workspaces

Signing in to Concord, browsing workspaces, switching tabs with the persistent sidebar, and jumping via the `⌘K` / `Ctrl K` command palette.

## Sub-features

- `auth.login-page`: Login screen renders the workflow showcase and sign-in form without console errors.
- `auth.sign-in`: Submitting valid credentials authenticates and navigates to `/`.
- `workspaces.navigation`: Opening a workspace mounts the persistent sidebar and switches tabs without unmounting `<aside>` or shifting layout horizontally.
- `workspaces.command-palette`: Clicking the top-bar search button or pressing `Ctrl+K` / `Meta+K` opens the command palette with workspace destinations.

## How to get to it (user POV)

- Direct visit to `http://localhost:4180/login` (or any protected route when signed out).
- Top-bar search button (`Search or jump to…`) or keyboard shortcut `Ctrl+K` / `⌘K`.

## Driving it with Playwright

Preconditions: `.agents/skills/verify-concord/scripts/doctor.sh` passes.

- **Visit `/login`**: Navigate to `http://localhost:4180/login`; assert heading `Product, design, and code in sync.`, form inputs `Email` and `Password`, and `0` `pageerror`s.
- **Sign in**: Fill `Email` and `Password`, click button `Sign in`; assert URL navigates to `/` and heading `Workspaces` is visible.
- **Open workspace & switch tabs**: Click a workspace card; assert sidebar `nav[aria-label="Workspace"]` is visible; click `Stories`, `Code`, `Workbench`, `Sources`; assert `0` `pageerror`s and sidebar remains visible throughout.
- **Open command palette**: Click button `Search or jump to commands`; assert dialog input `Search pages, stories and threads…` is focused.

## Gotchas

- Password input enforces `minLength={12}` in HTML validation.
- Unauthenticated `GET /api/session` returns `401` by design on `/login`; do not treat that expected `401` as a failure.
