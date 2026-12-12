# 05: Test interrupted private delivery

**What to build:** An operator can demonstrate that competing responses, interruptions and retries never expose a private value or let a command consume it twice.

**Blocked by:** 04: Deliver one private response

**Status:** ready-for-agent

**External prerequisites:** Confirm access to a disposable runner that the tester can interrupt and restart. Use two authorized test accounts.

- [ ] Race two authorized responders using distinct synthetic values. Verify that only the winning value reaches the command once.
- [ ] Interrupt delivery before and after consumption, restart the affected service and retry. Record the observed command count and outcome for each case.
- [ ] Revoke access, cancel, expire the request and disconnect the runner in separate cases. Verify that no pending grant can be consumed afterward.
- [ ] Inspect retained client, agent, server and runner data for both values. Record zero matches and verify cleanup of one-use files.
