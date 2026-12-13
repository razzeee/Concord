# 24: Forge lifecycle

**What to build:** Verify watches, guide freshness and confirmed writes on each supported forge.

**Blocked by:** 17: PR stacks and guides; 18: Lifecycle watches; 20: Published reviews

**Status:** ready-for-agent

**External prerequisites:** Use disposable repositories with separate author and reviewer accounts. Check advertised permissions, obtain actor approval to create a test pull request and observe a completed CI check. Obtain separate authorized confirmation for each external write.

- [ ] Record a late review after green CI, a changed head, a stale guide and a rejected stale write.
- [ ] Confirm a reply and verify one external effect. Record terminal closure and explicit unavailable outcomes with manual links for unsupported operations.
- [ ] Record the candidate revision, environment, enabled capabilities, sanitized evidence and outcome. Leave missing access or approvals open with the reason. Use live observations for each claim.

## Comments

Live qualification is blocked. We lack disposable Forgejo and GitLab repositories with working CI, separate author and reviewer accounts, and actor approval to create a test pull request and confirm each external write. Neither adapter advertises conditional review publication, so a live confirmed reply remains unverified.
