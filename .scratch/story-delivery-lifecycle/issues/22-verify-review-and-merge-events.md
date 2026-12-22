# 22: Verify review and merge events

**What to build:** Demonstrate that real provider events produce consistent Story delivery outcomes across Git and two clients. Follow the [Story delivery spec](../spec.md).

**Blocked by:** 11: Complete verified work; 15: Keep teammates in sync

**Classification:** live-qualification

**Status:** ready-for-agent

**External prerequisites:** The operator verifies disposable application and context repository identities on each supported forge, test credentials, webhook delivery, review and merge permissions and two authorized sessions. Confirm readiness reporting support before each run.

- [ ] Record the candidate revision, forge version and initial Git revisions. Open a current linked request externally. Exercise draft and ready states where supported and verify the unknown-readiness fallback elsewhere.
- [ ] Observe a partial merge with work outstanding and a final qualifying merge. Compare the authoritative Story, permitted receipt, Delivery history and both sessions without refreshing.
- [ ] Verify that the application merge leaves approval and existing Markdown evidence intact. Reopen and check that previously processed events do not restore Done.
- [ ] Retain redacted event identifiers and before and after Git revisions for each provider. Record missing access, webhook failures or unverified behavior as blockers. Local simulations cannot close this ticket.
