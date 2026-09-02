# 02: Enforce workspace roles and capabilities

**What to build:** Let workspace owners manage members and roles while Concord consistently limits actions and navigation to each member's permissions and the workspace's enabled capabilities.

**Blocked by:** 01: Complete the walking-skeleton acceptance gate.

**Status:** ready-for-agent

- [x] An owner can add a member, change the member's role, and remove the member, with every change audited.
- [x] Administrators, owners, product contributors, designers, engineers, reviewers, and viewers receive the documented permissions.
- [x] Product, design, and delivery controls appear only when their capability is enabled and the member is permitted to use them.
- [x] API authorization rejects direct requests that the UI hides, including access across workspace boundaries.
- [x] Queued work rechecks membership and capabilities when execution starts.
- [x] Automated tests cover every role and code-only, product-enabled, design-enabled, and delivery-enabled workspaces.

## Comments

Implemented and reviewed against the approved authorization design. Verified with `pnpm check`, `pnpm test`, `pnpm build`, and the fresh-volume `pnpm test:acceptance` gate on 2026-09-03.
