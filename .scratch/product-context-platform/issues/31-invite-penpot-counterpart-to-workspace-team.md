# 31. Invite provisioned Penpot user counterparts to the workspace's Penpot team

Status: ready-for-agent

## Problem

When a Concord user creates their personal Penpot counterpart account (`POST /api/account/penpot/provision` or automatic provisioning on member add), `provisionPenpotUser` creates a Penpot profile and personal access token in their own private default team. It does not invite or add them to the workspace's Penpot team/project (which is owned by the workspace's `penpot_connections` account, e.g., `Concord Designer`).

As a result, signing into Penpot with their newly created counterpart account does not show the workspace's Penpot project or design files.

## Goal

When a user's Penpot counterpart is provisioned from a workspace (or when a user with an existing Penpot counterpart is added to a workspace with Penpot configured), automatically invite and add them to that workspace's Penpot team so they immediately have access to the workspace's Penpot projects and files.

## Scope

1. **Resolve workspace Penpot `team-id`**
   - Extract `team-id` from the workspace's `penpot_sources.source_url` (which already includes `team-id=<uuid>&project-id=<uuid>&file-id=<uuid>`), or fall back to querying Penpot's `get-file` / `get-teams` RPC using the workspace's `penpot_connections` credentials.
2. **Invite user to the Penpot team**
   - Add a helper in `packages/penpot/src/index.ts` (e.g. `inviteUserToPenpotTeam`) that authenticates as the workspace connection owner and calls Penpot's `create-team-invitations` RPC with `{ teamId, emails: [user.email], role }` (mapping Concord workspace roles: `owner` -> `owner`/`admin`, `designer`/`product_contributor`/`engineer`/`reviewer` -> `editor`, `viewer` -> `viewer`).
   - Handle idempotency gracefully if the user is already a member or already has a pending invitation.
3. **Auto-accept the invitation (if required by Penpot)**
   - Verify whether Penpot 2.17.2 with `disable-email-verification` adds the user directly or creates a pending invitation token; if a token is created, retrieve/accept it via `verify-token` using the user's Penpot credentials so no manual email step is required.
4. **Wire into Concord provisioning flows**
   - Call the team invite helper in `POST /api/account/penpot/provision` (`apps/api/src/penpot.ts`) when `workspaceId` is present (and even when an active `user_penpot_accounts` row already exists, to ensure membership in the current workspace's team).
   - Call the team invite helper inside `ensureUserPenpotCounterpart` when adding members to a workspace (`POST /api/workspaces/:workspaceId/members` in `apps/api/src/app.ts`).
   - Surface invitation status (e.g. `"Added to workspace Penpot team"` or actionable error) in `UserPenpotCounterpartCard` (`apps/web/src/penpot.tsx`).

## Acceptance criteria

- Provisioning a Penpot counterpart from a workspace's Design tab adds the user to that workspace's Penpot team.
- Opening the workspace's Penpot project URL while signed in as the user's Penpot counterpart succeeds without permission errors.
- Re-running provisioning or adding an existing user to a second workspace with Penpot configured idempotently invites them to the new workspace's Penpot team without failing on duplicate registration.
- Integration/unit tests cover `team-id` resolution, role mapping, invitation RPC calls, and idempotent re-invokes.

## Comments
