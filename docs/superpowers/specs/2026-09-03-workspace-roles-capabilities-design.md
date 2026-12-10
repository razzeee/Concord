# Workspace roles and capabilities

**Date:** 2026-09-03
**Issue:** `.scratch/product-context-platform/issues/02-enforce-workspace-roles-capabilities.md`
**Status:** Approved in conversation

## Purpose

Issue 02 establishes the authorization model used by later repository, context, agent, and connector work. Workspace owners must be able to manage existing local users as members. The API, worker, and web application must use one permission model, and workspace boundaries must remain intact for system administrators.

## Decisions

- Administrator is a system-level user attribute. It does not grant access to workspace content. An administrator must also have a workspace membership.
- Each membership has one or more workspace roles. A member can take an action if any assigned role grants it and the workspace has the required capability.
- Owners may grant, remove, or change the owner role, but every workspace must retain at least one owner.
- Owners add existing local accounts by normalized email. Invitations and account creation are out of scope.
- The API derives effective actions. Clients never infer permissions from role names.
- Workers reload membership and capabilities immediately before protected side effects.
- Core is mandatory for every workspace. Capability validation rejects unknown values, duplicates, and any set without `core`.

## Permission model

The policy package defines these actions:

| Action            | Required capability | Allowed roles                  |
| ----------------- | ------------------- | ------------------------------ |
| `workspace.view`  | `core`              | all workspace roles            |
| `workspace.setup` | `core`              | `owner`                        |
| `members.manage`  | `core`              | `owner`                        |
| `product.use`     | `product`           | `owner`, `product_contributor` |
| `design.use`      | `design`            | `owner`, `designer`            |
| `delivery.use`    | `delivery`          | `owner`, `engineer`            |
| `engineering.use` | `core`              | `owner`, `engineer`            |
| `reviews.manage`  | `core`              | `owner`, `reviewer`            |

Viewers receive only `workspace.view`. Reviewers receive `workspace.view` and `reviews.manage`. A missing required capability denies the action even when the role allows it.

Administrator has one system action, `system.operate`. It covers later installation-wide job and backup operations, but no issue 02 endpoint consumes it. Within a workspace, an administrator receives only the actions granted by their membership roles.

The `auth` package owns role grants and loads memberships. The new `@concord/policy` package combines a role grant with workspace capabilities and returns `allow`, `deny`, or `approval_required`, matching the approved policy decision contract. Issue 02 actions return only `allow` or `deny`; later command and secret policies may require approval. Stable denial reasons are `membership_required`, `role_forbidden`, and `capability_disabled`, evaluated in that order. The policy package has no database or HTTP dependencies. Contracts define the role, action, capability, member, workspace-access, policy-decision, and job-envelope schemas, but contain no policy behavior.

## Persistence

Add `users.is_administrator boolean not null default false`. The bootstrap command inserts an administrator or promotes the existing matching account, making repeated runs idempotent.

The existing workspace membership key remains sufficient. Member mutations use a PostgreSQL transaction advisory lock derived from the workspace ID before changing an owner membership. This serializes concurrent owner changes. A mutation that would remove the final owner returns a conflict and changes nothing.

The migration adds a database check that capabilities contain `core`, contain only known values, and contain no duplicates. Contracts enforce the same rules before writes. The column remains `text[]` because replacing it with an enum does not improve these invariants.

## API

Workspace list responses add the current membership roles and effective actions. A shared API authorization function loads the workspace, membership, and current capabilities, then calls `@concord/policy`.

Member management uses these routes:

- `GET /api/workspaces/:workspaceId/members`
- `POST /api/workspaces/:workspaceId/members` with normalized email and roles
- `PATCH /api/workspaces/:workspaceId/members/:userId` with the expected and replacement role sets
- `DELETE /api/workspaces/:workspaceId/members/:userId`

All four routes require `members.manage`. List returns `200` with an ordered member array, add returns `201` with the member, patch returns `200` with the member, and delete returns `204`. Successful mutations write `workspace.member_added`, `workspace.member_role_changed`, or `workspace.member_removed` audit events in the same transaction as the membership change. Audit metadata records old and new roles where applicable. A role edit returns `409` if the expected roles no longer match. Otherwise, submitting the current roles returns `200` without an audit event.

`GET /api/workspaces/:workspaceId/modules/:module` is the issue 02 boundary for product, design, and delivery sections. It accepts those three module names, maps each to its matching action, and returns `200` with the module name and availability. This small endpoint gives the visible navigation a real server-authorized destination without implementing later workflows. Direct requests receive the same `403` or non-disclosing `404` decisions as other workspace routes.

An unknown workspace or absent membership returns `404` to avoid revealing workspace existence. An authenticated member who lacks the action receives `403`. Invalid identifiers and request bodies receive structured `400` responses. Duplicate membership returns `409`. An unknown email or target member returns `404`. Repeated deletion also returns `404`. Self-removal and self-demotion are allowed only when another owner remains. The API trims and lowercases email before a case-insensitive exact lookup; the client does not normalize identity data.

Member changes and each SSE polling batch coordinate on the same workspace advisory lock. The polling transaction takes a shared lock, rechecks `workspace.view`, fetches events, writes them to the response, then releases the lock. Member removal takes the exclusive lock. Once removal commits, no later polling batch can send another event to that connection. A failed polling authorization check ends the SSE response and stops both polling timers.

## Queued work

The workspace-created job contract includes `workspaceId`, `operationId`, `requestedByUserId`, and `action: workspace.setup`. The API records those values in the outbox transaction.

The worker performs authorization and its database side effects in one transaction. It locks the workspace and requesting membership rows, reloads current capabilities and roles, evaluates the recorded action, and records the result before releasing those locks. An allowed job records the existing audited `workspace.ready` result. A denied job records one idempotent `workspace.setup_denied` event and an audit row with outcome `denied`; it does not retry as a transient failure. Setup status is represented by the latest setup event rather than a separate workspace column, so activity distinguishes ready, denied, and still-pending work. The denied operation is terminal, while the workspace remains created. Retrying setup through a user-facing command is outside issue 02.

No compatibility parser will accept the old payload. Concord has not released this queue contract, and the fresh-volume deployment is the supported upgrade point for the current milestone.

## Web application

Workspace navigation uses the effective actions returned by the API. Product, design, and delivery links appear only for their matching actions and open the server-authorized module route. Member management appears only for `members.manage`. Core activity remains available through `workspace.view`.

The member screen lists name, email, and assigned roles. Owners can add an existing account by email, change a role, and remove a member. API errors, including final-owner conflicts, appear in an alert without optimistic changes.

The API remains authoritative. Hiding a control is not an authorization decision.

## Verification

- Contract tests cover every role, administrator state, malformed inputs, workspace access responses, and job payloads.
- Policy tests exercise every role against every action across code-only, product-enabled, design-enabled, and delivery-enabled profiles.
- PostgreSQL API tests cover audited add, role change, and removal; duplicate membership; final-owner protection; direct unauthorized requests; and cross-workspace isolation.
- Worker tests enqueue work, then change membership or capabilities before execution and assert an idempotent denied result.
- Browser tests cover the owner member lifecycle and confirm on desktop and mobile that role and capability combinations hide or show the matching navigation.
- The existing fresh-volume acceptance command remains the final gate.
