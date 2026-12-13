# 12: Enforce private repository access

**What to build:** Check individual Git host access as well as Concord rights on reads, indexing and publication. Revoke cached and derived access on loss or uncertainty.

**Blocked by:** 11: Connect an existing project

**Status:** ready-for-agent

Private pilot | [Local acceptance](../spec.md#testing-decisions)

- [ ] Test a user with only Concord rights, one with only provider rights and one with both. Only the last can read protected source, search results and derived evidence.
- [ ] Revoke access or make verification unavailable during indexing and publication. Block dependent work and cached reads immediately without exposing names or paths.
- [ ] Restore verified access and keep independently authored drafts usable during the outage. Shared service credentials never substitute for individual proof.
- [ ] Verify the affected workflow on premises without hosted credentials. Record regression coverage, upgrade impact and any migration or recovery steps. Stop on lost data, changed access or feature lockout.
