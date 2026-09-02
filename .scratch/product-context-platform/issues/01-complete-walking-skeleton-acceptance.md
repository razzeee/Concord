# 01: Complete the walking-skeleton acceptance gate

**What to build:** Make the existing walking skeleton reproducible and automatically verified. From a fresh self-hosted deployment, an administrator can bootstrap an account, sign in, create a workspace, and watch its durable setup activity without manual database work or duplicate effects.

**Blocked by:** None (can start immediately).

**Status:** ready-for-agent

- [ ] A fresh Compose deployment migrates its empty PostgreSQL database and reports healthy API, worker, runner, web, PostgreSQL, and object-storage services.
- [ ] The bootstrap command is idempotent, and the administrator can sign in through the production web origin.
- [ ] Workspace creation atomically records the workspace, owner membership, audit event, activity event, and job outbox entry.
- [ ] Automated tests prove successful outbox dispatch, retry safety, and one visible worker result per logical operation.
- [ ] Automated tests prove SSE replay after a supplied event ID and rejection of unauthorized or invalid-origin requests.
- [ ] Browser tests cover sign-in, workspace creation, activity replay, sign-out, keyboard navigation, and desktop and narrow-screen layouts.
