# 11: Thread import

**What to build:** Let participants preview selected messages and findings from a related Workbench thread and import an attributed summary.

**Blocked by:** 07: Revocation check

**Status:** completed

- [x] Limit selection to the same workspace. Exclude private inputs, command grants, parked calls and inaccessible attachments.
- [x] Recheck source revisions, selection digest and target audience access at import. Reject stale previews and revoked access.
- [x] Test retry after a lost response. Append one summary with protected source links without splicing journals or changing files.

## Comments

Eight API and OpenAPI tests passed at `b089aca0` with disposable PostgreSQL. The API rejected cross-workspace sources, private sources for shared targets, changed digests and stale previews. Retrying after reopening the target journal left one attributed summary. Desktop and narrow Playwright tests used a controlled API to verify finding previews, source links and recovery after a stale preview.
