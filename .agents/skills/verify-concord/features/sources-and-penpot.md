# Sources & Penpot

Managing built-in vs. external Forgejo connections, repository synchronization, and connecting built-in Penpot in one click.

## Sub-features

- `sources.managed-forgejo`: Workspaces using Concord's built-in Forgejo display `Managed (built-in)` and collapse the external Forgejo form behind `Connect external Forgejo`.
- `sources.penpot-builtin`: Clicking `Connect built-in Penpot` connects the workspace to `http://penpot-frontend:8080` without manually creating a token.
- `design.studio`: Once connected, the Design tab embeds or links to Penpot at `http://localhost:9090`.

## How to get to it (user POV)

- Sidebar → **Sources** (`/workspaces/$workspaceId/repositories`) for workspace owners.
- Sidebar → **Design** (`/workspaces/$workspaceId/modules/design`).

## Driving it with Playwright

Preconditions: Signed in as workspace `owner`; `docker compose --profile penpot up -d` is running.

- **Inspect Sources**: Click sidebar link `Sources`; assert `Context repository` and `Primary application` cards show status badges (`Current`), and `Forgejo connection` shows `Managed (built-in)` when using built-in Forgejo.
- **Connect built-in Penpot**: If Penpot shows `Not connected`, click `Connect built-in Penpot`; assert badge updates to `Current` and persists after page reload.

## Gotchas

- Inside Docker Compose, Concord's `api` container reaches Penpot at `http://penpot-frontend:8080`, while the browser opens `http://localhost:9090` (rewritten automatically by `browserPenpotUrl`).
- If the Penpot profile containers are not running, `POST /api/workspaces/:workspaceId/penpot/built-in` returns `502` with a clear message.
