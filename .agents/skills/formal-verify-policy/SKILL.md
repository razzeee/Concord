---
name: formal-verify-policy
description: "Formally verify Concord's RBAC/capability authorization matrix (exhaustive 1,008 states) and command sandbox policy (decideCommand) against security invariants. Use whenever touching packages/policy/, packages/auth/src/workspace-roles.ts, or command execution boundaries."
---

# Formal verification: Policy & Command Sandbox

## What is verified

1. **RBAC + Capability Authorization (`decideWorkspaceAction` & `getWorkspaceActions`)** — exhaustive verification over all `7 × 16 × 9 = 1,008` combinations of `(role × capability_subset × action)`:
   - **P1 (Membership required):** `role === null` is always denied with `membership_required`.
   - **P2 (Capability gating):** No action is ever allowed unless its required capability is enabled on the workspace.
   - **P3 (Viewer read-only):** `viewer` is never allowed any action other than `workspace.view`.
   - **P4 (Owner completeness):** `owner` is allowed every action whose required capability is enabled.
   - **P5 (Projection consistency):** `getWorkspaceActions(role, capabilities)` equals the exact set of actions allowed by `decideWorkspaceAction`.

2. **Command Sandbox Policy (`decideCommand`)** — structured adversarial verification directly against the production TypeScript policy function:
   - **P6 (Executable allowlist):** Only `git`, `node`, `npm`, `pnpm` can ever avoid `deny`.
   - **P7 (No unattended local tools):** `node`, `npm`, `pnpm` never return `allow`.
   - **P8 (No remote or config-injection git forms):** `push`, `pull`, `fetch`, `clone`, `remote`, `config`, `-c`, `--git-dir`, `--work-tree`, `--ext-diff`, `--textconv`, `--output`, etc. are always denied.
   - **P9 (No path escape):** Traversal (`..`), absolute paths (`/`), Windows drives (`C:`), backslashes (`\`), empty segments (`//`), and git pathspec magic (`:`) are always denied across all local git subcommands, with or without `--`.
   - **P10 (Bounded unattended `git grep`):** Flag smuggling (`-*`), >256-byte patterns, and extra operands are never `allow`.

## Tool choice & scope

- **Tool:** Vitest running directly against the real TypeScript exports in `@concord/policy` (no hand-translated model that can silently drift from the code).
- **Bounds:**
  - `decideWorkspaceAction`: **100% exhaustive** over all finite roles, capability subsets, and actions (zero bounds).
  - `decideCommand`: covers all forbidden executable classes, 27 forbidden git subcommands, 12 flag/config injection vectors, 15 path-escape encodings across all 9 local git subcommands (with and without `--`), and `git grep` boundary cases.
- **Out of scope:** OS-level container isolation (rootless Podman, XFS `prjquota`, network egress proxy), database row-level locking during command approval, and runtime shell/argument parsing inside `apps/runner/supervisor`.

## Covered files & sync commit

- [packages/policy/src/index.ts](../../../packages/policy/src/index.ts) (`decideWorkspaceAction`, `getWorkspaceActions`)
- [packages/policy/src/commands.ts](../../../packages/policy/src/commands.ts) (`decideCommand`)
- [packages/auth/src/workspace-roles.ts](../../../packages/auth/src/workspace-roles.ts) (`roleActions`, `roleAllowsAction`, `getRoleActions`)
- Verifier: [packages/policy/src/policy-formal.test.ts](../../../packages/policy/src/policy-formal.test.ts)
- **Last confirmed in sync at commit:** `78ab3e1`

## How to run

```bash
pnpm --filter @concord/policy test -- src/policy-formal.test.ts
```

## Interpreting failures & maintenance

- If a property fails after a code change:
  - **Real bug:** A role gained unintended write access, a capability gate was bypassed, or a dangerous command/path escaped `decideCommand`. Fix the policy code — never weaken the invariant.
  - **Intended policy change:** If a new role, capability, action, or permitted git form was intentionally added, update `ALL_ROLES` / `ALL_CAPABILITIES` / `ALL_ACTIONS` / `REQUIRED_CAPABILITY` or the command properties in `packages/policy/src/policy-formal.test.ts`, re-run the check, and advance the **Last confirmed in sync at commit** line above.
- Run `/maintain-formal-verification-skill` after any commit touching the covered files.
