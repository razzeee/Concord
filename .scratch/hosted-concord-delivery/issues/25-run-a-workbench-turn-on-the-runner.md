# 25: Run a Workbench turn on the Runner

**What to build:** Use local credentials for direct model calls. Support a local model and read-only work. Keep ACP scoped through the API and retain existing threads on their original executor.

**Blocked by:** 24: Choose an authorized Personal runner

**Status:** ready-for-agent

Runner pilot | [Local acceptance](../spec.md#testing-decisions)

- [ ] Complete a read-only turn using a local model fixture and a provider fixture directly from the selected Runner. Never send local credentials to Concord.
- [ ] Verify scoped ACP access follows the same thread rules and cannot read journals, write files or launch commands in read-only mode.
- [ ] Keep existing threads assigned to their original executor during upgrade. Local inference needs no Concord-operated service.
- [ ] Verify the affected workflow on premises without hosted credentials. Record regression coverage, upgrade impact and any migration or recovery steps. Stop on lost data, changed access or feature lockout.
