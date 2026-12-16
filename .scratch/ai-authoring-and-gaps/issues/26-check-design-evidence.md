# 26: Check design evidence

**What to build:** Capture the proposed link, confirmation and unavailable-source result.

**Blocked by:** 14: Compare Penpot designs; 19: Act on a finding

**Classification:** live-qualification

**Status:** completed

**External prerequisites:** The operator verifies a disposable Penpot 2.19.5 project and confirms the candidate can read a known object in an accepted snapshot and simulate source loss.

- [x] Record the known snapshot, object and proposed link before confirmation. Verify the scan leaves the mapping unchanged and capture the authorized confirmation.
- [x] Make the disposable source unavailable and verify the report identifies incomplete coverage without inventing a missing link.
- [x] Attach redacted evidence with candidate revision, environment and roles. Record missing prerequisites as blockers. Simulations cannot qualify the release.

## Live evidence, 2026-12-16

Concord `9039292bff148347f030ca3f8300743262a7b27c` ran with its API and worker, PostgreSQL 19, Forgejo 17.0.2 and Penpot 2.19.5 in a disposable environment. A workspace administrator with `core`, `product` and `design` access ran the scans and confirmed the link.

Before scanning, the administrator read `story-receipts` at authoritative revision `cec8a28e7a35439b7b41b01eff93b96f9802ec4e`. Concord returned the "Download receipts" board `4d65ea09-eaf7-442b-9cf5-84e4d3562589` in current snapshot `851102ac-7bae-4ad2-a3e4-c0a3a160352e` of "Receipt designs", revision `[1,0,"2026-12-16T09:01:20.908856Z","Receipt designs"]`.

The initial scan included application code and reported `repository_unavailable`. The following full scans covered the published story and Penpot source only.

1. Scan `267bbb0e-2d04-4fca-99bb-aac846ec2f27` completed. Gap `25979703-8f27-41f8-a489-e9515a448476` reported `unlinked` and `match: suggested` for that story, snapshot and board. The story's design links response was identical before and after the scan, with `links: []`.
2. The administrator posted the source, board, snapshot and story revision to `stories/story-receipts/design-links`. Concord returned link `f5674b7a-8699-4866-a2c7-a4eae5df7151` pinned to that snapshot. Scan `547f1a0f-2e22-4820-b4fd-08a978e64cdb` completed with zero open gaps and the same link with `stale: false`.
3. Scan `cec4688d-a304-4090-bc4c-cb5bb134f06d` queued while the snapshot was current. The operator stopped the Penpot frontend and requested synchronization before the worker processed the scan. The source became `stale`, then `unavailable` with `penpot_unavailable`. The scan reported `partial`, `design_unavailable` and `selection: null`. The gaps response contained zero items.
4. After the operator restarted Penpot and synchronized again, the same snapshot was `current`. The confirmed link still had `stale: false` and the open gap count was zero.
