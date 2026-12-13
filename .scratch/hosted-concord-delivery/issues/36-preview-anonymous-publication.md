# 36: Preview anonymous publication

**What to build:** Show a maintainer the exact public view. Default private, omit drafts and hidden relationships, flag personal data and stop detected secrets.

**Blocked by:** 06: Enforce inherited and direct access; 12: Enforce private repository access

**Status:** ready-for-agent

Public collaboration | [Local acceptance](../spec.md#testing-decisions)

- [ ] Preview the exact anonymous result for public and private sources without changing visibility. Include attachments and contributor attribution.
- [ ] Exclude private paths, drafts, hidden links, identifiers and counts. Block detected secrets and surface personal information for review.
- [ ] Reject unauthorized previews and stale approvals after visibility changes. New workspaces and upgrades remain private by default.
- [ ] Verify the affected workflow on premises without hosted credentials. Record regression coverage, upgrade impact and any migration or recovery steps. Stop on lost data, changed access or feature lockout.
