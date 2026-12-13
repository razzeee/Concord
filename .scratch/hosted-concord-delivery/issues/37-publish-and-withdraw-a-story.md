# 37: Publish and withdraw a Story

**What to build:** Serve stable, no-script public pages and public revision history. Revoke direct, cached and attachment access at withdrawal and require explicit republication.

**Blocked by:** 36: Preview anonymous publication

**Status:** ready-for-agent

Public collaboration | [Local acceptance](../spec.md#testing-decisions)

- [ ] Explicitly publish a reviewed revision. Load it without JavaScript, cookies or authentication. Show comparisons only between Public revisions.
- [ ] Withdraw it while a cached page and attachment link exist. Verify denial through direct requests, cache and pending notifications.
- [ ] Keep the public URL stable without disclosing withdrawn metadata. Require confirmation to publish again and preserve private edits.
- [ ] Verify the affected workflow on premises without hosted credentials. Record regression coverage, upgrade impact and any migration or recovery steps. Stop on lost data, changed access or feature lockout.
