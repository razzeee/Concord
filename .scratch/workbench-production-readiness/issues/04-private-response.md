# 04: Deliver one private response

**What to build:** An eligible responder can supply a private value outside the composer. Only the approved command can consume it, once, on the dedicated runner.

**Blocked by:** 03: Review or decline a private request

**Status:** completed

**External prerequisites:** Verify that the dedicated runner can execute a signed test command before testing one-use delivery.

- [x] Bind the response to the workspace, pending command digest, permitted use, responder policy and expiry. Recheck authorization before consumption.
- [x] Accept only the first authorized response. Other responders see that the request has been answered without seeing the value.
- [x] Deliver the value through a sealed one-use file. Reject changed commands, expired or revoked grants, cancellation and unavailable runners.
- [x] Withhold secret-bearing output. Keep the value out of chat, model inputs, execution journals, URLs, caches, logs, receipts, audit metadata and artifacts.
- [x] A runner acceptance test verifies one consumption and shows who requested, answered and consumed the grant. External MCP cannot request or submit private input.

## Comments

The API tests raced two reviewers and two runner claims. They verified rejection after cancellation, expiry and loss of reviewer access. The signed KVM command read the sealed file and tried to disclose its contents through both output streams and a file. The runner withheld all three. Browser tests used simulated responses on desktop and narrow screens in both themes.
