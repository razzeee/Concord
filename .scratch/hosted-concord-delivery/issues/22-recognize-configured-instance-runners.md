# 22: Recognize configured Instance runners

**What to build:** Represent existing endpoints with unchanged grants, journals, pending work and deployment settings. Require no pairing on upgrade.

**Blocked by:** 01: Protect current installs; 02: Enforce architectural boundaries

**Status:** completed

Runner pilot | [Local acceptance](../spec.md#testing-decisions)

- [x] Start from existing endpoint configuration. Show an Instance runner without requiring registration, new variables, license checks or changes to grants.
- [x] Upgrade with a pending question and prior command receipts. Verify the same executor remains responsible and no command is reissued.
- [x] Disable execution prerequisites and verify safe refusal while imports and ordinary collaboration still work.
- [x] Verify the affected workflow on premises without hosted credentials. Record regression coverage, upgrade impact and any migration or recovery steps. Stop on lost data, changed access or feature lockout.

## Comments

Local checks on 2026-12-14 used Linux, Node 24, rootless Podman and disposable storage without hosted credentials. The client identifies the configured endpoint after validating its response. Older clients reject extra fields in `GET /capabilities`, so the wire format stays the same.

`node scripts/runner-status.mjs` reported `Instance runner: runtime_not_provisioned` against the historical `22834fa6` Runner image with ID `sha256:cee0924e4ecbd39a2a83f3f9eb2a2fcf6f022cfc5f12c2a45396aab9999fa564`. An invalid token returned exit code 1 without printing the endpoint or token.

The 40 Runner tests in `commands.test.ts`, `import.test.ts` and `app.test.ts` passed. Before the fix, the upgraded journal fixture returned no Runner kind. After discovery it returned the original receipt with a fresh nonce and rejected the old nonce. The execution count stayed at one after restart. The fixture uses a simulated runtime. With a missing guest image the operator check reported `runtime_unavailable` and the signed command returned HTTP 503. Local imports and draft publication passed without guest execution.

The PostgreSQL 19 test in `acp-bridge-integration.test.ts` answered a parked question through HTTP after reopening the original Workbench journal. [Ticket 01](01-protect-current-installs.md) records the separate Compose upgrade with the original grant and one attributed answer. These checks do not qualify live KVM execution or a production upgrade.

No migration, pairing or grant changes are required. The API and worker keep their existing responsibilities. Preserve the Workbench journal and both command journals. If access changes, a receipt disappears or an operation has an unknown outcome, stop dispatch and [reconcile on the original executor](../../../docs/runner-host.md#upgrade-or-restore).
