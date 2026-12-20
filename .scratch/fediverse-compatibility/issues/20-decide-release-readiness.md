# 20: Decide release readiness

**What to build:** Approve or hold the candidate against the live evidence and pilot boundary.

**Blocked by:** 17: Qualify Mastodon conversations; 18: Qualify two Concord installations; 19: Qualify moderation and recovery

**Classification:** human-decision

**Status:** ready-for-human

**External prerequisites:** The release maintainer verifies access to local results, all three live reports and candidate identifiers. Only the release maintainer can approve release.

- [ ] Compare the candidate revision and image digests across local and live evidence. Check privacy, authorization, moderation, outage recovery and any discrepancies for both peer types.
- [ ] Record the maintainer, date, candidate, decision and reasons. Missing prerequisites or failed checks hold approval and compatibility claims until resolved and retested.
- [ ] Confirm the hosted pilot stays disconnected and release approval never enrolls operators, workspaces or people. A hold leaves the release gate open.
