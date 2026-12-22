# 06: Track work outside Workbench

**What to build:** Let a member coordinate implementation in Story details without opening a thread. Follow the [Story delivery spec](../spec.md).

**Blocked by:** 05: Read delivery from Git

**Qualification blocked by:** 21: Verify publication policy

**Classification:** local-acceptance

**Status:** ready-for-agent

- [ ] Offer all four statuses. Start work adds the starter without replacing other Assignees. Allow review without a pull request. Confirm completion over open work. Reopen returns to In progress with prior links and Assignees intact.
- [ ] Enforce product editor or engineering access on the server, including Product workspaces without Delivery enabled. Reject unauthorized and archived workspace writes. Preserve approval and ownership.
- [ ] Where policy permits direct writes, credit the actor in Git and show the accepted change, time and cause in Delivery history. Record accepted external changes. Keep manual decisions across refreshes.
- [ ] Preserve independent Git edits, surface competing changes and reconcile uncertain writes before retry. Keep indexed data readable during outages. Disable unsafe writes and fail closed when review is required.
- [ ] Exercise transitions through details and API integration tests with disposable PostgreSQL and a controlled forge. Verify the resulting Git file and a second session after reload.
