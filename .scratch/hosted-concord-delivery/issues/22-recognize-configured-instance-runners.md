# 22: Recognize configured Instance runners

**What to build:** Represent existing endpoints with unchanged grants, journals, pending work and deployment settings. Require no pairing on upgrade.

**Blocked by:** 01: Protect current installs; 02: Enforce architectural boundaries

**Status:** ready-for-agent

Runner pilot | [Local acceptance](../spec.md#testing-decisions)

- [ ] Start from existing endpoint configuration. Show an Instance runner without requiring registration, new variables, license checks or changes to grants.
- [ ] Upgrade with a pending question and prior command receipts. Verify the same executor remains responsible and no command is reissued.
- [ ] Disable execution prerequisites and verify safe refusal while imports and ordinary collaboration still work.
- [ ] Verify the affected workflow on premises without hosted credentials. Record regression coverage, upgrade impact and any migration or recovery steps. Stop on lost data, changed access or feature lockout.
