# 03: Review or decline a private request

**What to build:** An eligible participant can inspect a pending command's request for a private value and decide whether to decline it or cancel the command without entering anything in chat.

**Blocked by:** None (can start immediately)

**Status:** completed

- [x] Show the exact command, requester, purpose, permitted use or destination, eligible responders and expiry.
- [x] Check eligibility on the server before offering a response. Reject Workbench captures and keep configured secrets separate.
- [x] Declining the request and cancelling the command produce distinct outcomes. Both prevent later consumption and tell the agent why work stopped.
- [x] Two participants see the same outcome after reopening the thread. The audit record identifies the actor and action.

## Comments

The API and worker tests covered decline and cancellation. The browser tests used simulated responses. One-use delivery still requires a dedicated runner.
