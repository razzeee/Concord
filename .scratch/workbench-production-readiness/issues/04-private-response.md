# 04: Deliver one private response

**What to build:** An eligible responder can supply a private value outside the composer. Only the approved command can consume it, once, on the dedicated runner.

**Blocked by:** 03: Review or decline a private request

**Status:** ready-for-agent

**External prerequisites:** Verify that the dedicated runner can execute a signed test command before testing one-use delivery.

- [ ] Bind the response to the workspace, pending command digest, permitted use, responder policy and expiry. Recheck authorization before consumption.
- [ ] Accept only the first authorized response. Other responders see that the request has been answered without seeing the value.
- [ ] Deliver the value through a sealed one-use file. Reject changed commands, expired or revoked grants, cancellation and unavailable runners.
- [ ] Withhold secret-bearing output. Keep the value out of chat, model inputs, execution journals, URLs, caches, logs, receipts, audit metadata and artifacts.
- [ ] A runner acceptance test verifies one consumption and shows who requested, answered and consumed the grant. External MCP cannot request or submit private input.
