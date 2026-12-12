# 05: Test interrupted private delivery

**What to build:** An operator can demonstrate that competing responses, interruptions and retries never expose a private value or let a command consume it twice.

**Blocked by:** 04: Deliver one private response

**Status:** completed

**External prerequisites:** Confirm access to a disposable runner that the tester can interrupt and restart. Use two authorized test accounts.

- [x] Race two authorized responders using distinct synthetic values. Verify that only the winning value reaches the command once.
- [x] Interrupt delivery before and after consumption, restart the affected service and retry. Record the observed command count and outcome for each case.
- [x] Revoke access, cancel, expire the request and disconnect the runner in separate cases. Verify that no pending grant can be consumed afterward.
- [x] Inspect retained client, agent, server and runner data for both values. Record zero matches and verify cleanup of one-use files.

## Comments

Two reviewers raced with distinct values. The signed KVM command identified the winning value by its digest. Each test stopped the runner before the worker recorded the result, restarted it with both journals and retried the same operation. The runner returned the original receipt without another claim.

| Interruption                                          | Grants consumed | Commands run | Outcome   |
| ----------------------------------------------------- | --------------: | -----------: | --------- |
| Connection lost before the claim                      |               0 |            0 | Failed    |
| Connection lost after the claim, before file delivery |               1 |            0 | Failed    |
| Receipt lost after execution                          |               1 |            1 | Completed |

The API refused an answer while the runner was unavailable. Cancellation, expiry and revoked access blocked repeated claims. Restoring reviewer access after a denied claim used to revive the grant. The API now discards it.

The two values had zero matches in the API replies, next model input, execution journal, events, jobs, receipts, audit data, runner logs and retained files. No pending response or guest execution directory remained. Browser tests with simulated success and conflict replies found zero matches in page content, URLs, console output and browser storage on desktop and narrow screens in both themes.
