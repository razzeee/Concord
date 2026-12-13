# 41: Moderate public discussion

**What to build:** Allow comments under configurable posting rules. Review, hide, lock and block with attribution and immediate visibility updates.

**Blocked by:** 39: Accept private abuse reports

**Status:** ready-for-agent

Public collaboration | [Local acceptance](../spec.md#testing-decisions)

- [ ] Exercise disabled, first-post review, review-all and immediate posting policies with nonmembers. Show only approved comments to visitors.
- [ ] Hide a comment, lock a thread and block a participant. Enforce each action through direct requests as well as the UI.
- [ ] Record reasons and attribution. Verify undo actions restore only permitted participation and never expose hidden content implicitly.
- [ ] Verify the affected workflow on premises without hosted credentials. Record regression coverage, upgrade impact and any migration or recovery steps. Stop on lost data, changed access or feature lockout.
