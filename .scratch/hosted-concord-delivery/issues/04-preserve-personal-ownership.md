# 04: Preserve personal ownership

**What to build:** Create personal workspaces and migrate existing ownership without inventing access or requiring an organization. Block ambiguous backfills.

**Blocked by:** 01: Protect current installs; 02: Enforce architectural boundaries

**Status:** ready-for-agent

Private pilot | [Local acceptance](../spec.md#testing-decisions)

- [ ] Create a personal workspace without an organization and verify its owner can administer it while unrelated users cannot.
- [ ] Upgrade populated fixtures including a legacy administrator. Preserve IDs, URLs, roles and effective permissions. Report ambiguous ownership without guessing or granting access.
- [ ] Rerun the migration without duplicating ownership. Keep the previous reader compatible until the backfill is verified.
- [ ] Verify the affected workflow on premises without hosted credentials. Record regression coverage, upgrade impact and any migration or recovery steps. Stop on lost data, changed access or feature lockout.
