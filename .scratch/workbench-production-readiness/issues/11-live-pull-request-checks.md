# 11: Qualify live pull request checks

**What to build:** A reviewer can trust that reviews, checks and log excerpts refer to the selected repository and pull request head on Forgejo and GitLab.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

**External prerequisites:** Confirm access to disposable Forgejo and GitLab repositories with working CI jobs and readable logs.

- [ ] Use disposable repositories with overlapping pull request numbers on both providers. Verify review decisions, comments and job links against the remote records.
- [ ] Push a new head during a wait. Verify that earlier checks and logs cannot be reported as current.
- [ ] For a failed job, verify a bounded, redacted excerpt and a link. If logs are unavailable, show the reason and a usable fallback link.
- [ ] Record host versions, repository identities, revisions and outcomes. Mark unavailable live environments as blockers rather than counting simulated results.
