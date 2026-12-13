# 11: Connect an existing project

**What to build:** Choose an existing application and separate context repository. Show credential scope, supported operations and resumable setup. Keep legacy provisioning usable.

**Blocked by:** 03: Exercise two isolated workspaces; 04: Preserve personal ownership

**Status:** ready-for-agent

Private pilot | [Local acceptance](../spec.md#testing-decisions)

- [ ] Connect an existing application and a separate context repository. Distinguish the credential's actual reach from selected repositories and display unsupported operations.
- [ ] Interrupt setup and resume from a verified step without overwriting existing files or duplicating connections. Disconnect without deleting either repository.
- [ ] Exercise the existing Forgejo provisioning path on upgrade. Withhold unverified private content throughout setup.
- [ ] Verify the affected workflow on premises without hosted credentials. Record regression coverage, upgrade impact and any migration or recovery steps. Stop on lost data, changed access or feature lockout.
