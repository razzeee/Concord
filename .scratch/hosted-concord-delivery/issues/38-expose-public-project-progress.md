# 38: Expose public project progress

**What to build:** Show Features, Requirements, roadmap, decisions and project activity under source visibility rules. Never expose private repository details through delivery status.

**Blocked by:** 37: Publish and withdraw a Story

**Status:** ready-for-agent

Public collaboration | [Local acceptance](../spec.md#testing-decisions)

- [ ] Show authorized public product artifacts, progress and activity. Apply public-context exclusions and require explicit selection for private context.
- [ ] Publish a delivery status without repository details. Hide private code, paths, activity, permissions and audit events even in counts.
- [ ] Change source visibility and verify removal across the project view without automatic restoration.
- [ ] Verify the affected workflow on premises without hosted credentials. Record regression coverage, upgrade impact and any migration or recovery steps. Stop on lost data, changed access or feature lockout.
