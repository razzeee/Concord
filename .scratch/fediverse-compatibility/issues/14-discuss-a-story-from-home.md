# 14: Discuss a Story from home

**What to build:** Reply to a followed Story and read nested answers and mentions on the follower's installation.

**Blocked by:** 07: Read remote Stories

**Qualification blocked by:** 18: Qualify two Concord installations

**Classification:** local-acceptance

**Status:** ready-for-agent

Follow the [local acceptance requirements](../spec.md#local-acceptance). Test observable behavior through the API and worker with disposable PostgreSQL and a controlled peer. Cover changed views in Playwright on desktop and narrow screens.

- [ ] Open a followed Story and send an explicitly public reply from the selected Personal identity without a second account. Verify the originating workspace receives the correct parent and author.
- [ ] Receive a signed answer under the original reply. Show nested replies and in-thread mentions to the addressed participant without a second root, a global broadcast or standalone posts.
- [ ] Check consent, remote rejection, pending delivery, retry and duplicate receipt. Exclude restricted messages, sanitize displayed content and reject spoofed parents and authors.
