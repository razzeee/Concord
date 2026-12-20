# 16: Recover interrupted conversations

**What to build:** Exercise pause, transfer, blocks, withdrawal and late retries together. Show recovery without duplicate or revived content.

**Blocked by:** 08: Update a shared Story; 09: Pause and resume federation; 10: Withdraw and reshare a Story; 12: Review remote edits and deletions; 15: Withdraw personal replies

**Qualification blocked by:** 19: Qualify moderation and recovery

**Classification:** local-acceptance

**Status:** ready-for-agent

Follow the [local acceptance requirements](../spec.md#local-acceptance). Test observable behavior through the API and worker with disposable PostgreSQL and a controlled peer. Cover changed views in Playwright on desktop and narrow screens.

- [ ] Interrupt the worker before and after peer receipt during an update and a nested reply. Restart and verify stable activity IDs, one visible result and actionable status for any failed delivery.
- [ ] Pause or transfer a workspace, revoke consent and block a sender while work is pending. Recheck authority before retry. Verify no former grant, skipped send or blocked reply becomes active after resume.
- [ ] Withdraw during a pause and outage. Verify removal requests still run after recovery, stale updates and late replies stay rejected and approved resharing opens a clean conversation.
- [ ] Exercise the combined journey in independent browser sessions and check existing local discussion, follows and anonymous revision access for regressions.
