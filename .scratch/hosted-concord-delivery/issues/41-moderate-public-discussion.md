# 41: Moderate public discussion

**What to build:** Allow comments under configurable posting rules. Review, hide, lock and block with attribution and immediate visibility updates.

**Blocked by:** 39: Accept private abuse reports

**Status:** completed

Public collaboration | [Local acceptance](../spec.md#testing-decisions)

- [x] Exercise disabled, first-post review, review-all and immediate posting policies with nonmembers. Show only approved comments to visitors.
- [x] Hide a comment, lock a thread and block a participant. Enforce each action through direct requests as well as the UI.
- [x] Record reasons and attribution. Verify undo actions restore only permitted participation and never expose hidden content implicitly.
- [x] Verify the affected workflow on premises without hosted credentials. Record regression coverage, upgrade impact and any migration or recovery steps. Stop on lost data, changed access or feature lockout.

## Local checks on 2026-12-14

The first request returned 404. First-post review initially rejected comments, moderation rejected hide requests and the browser lacked posting controls. The 21st comment in a minute succeeded before the rate limit.

On disposable PostgreSQL 17, a nonmember could post under each enabled policy. Two posts before the first approval stayed private. Approval allowed subsequent posts under first-post review. Review-all still held the next comment. Switching to immediate posting never released earlier comments. The anonymous Story showed approved text without JavaScript and kept comments under Ghost after account deletion.

Direct requests enforced locks and blocks after each reversal. Only explicit approval restored a hidden comment. A stale decision returned 409. A moderator who lost access while a request waited received 403. Withdrawal and republication did not restore old comments. A restart preserved the policy. The 21st comment returned 429 without blocking another participant.

```sh
pnpm exec vitest run --no-file-parallelism apps/api/src/{app,openapi,invitations}.test.ts -t 'public discussion|suggestion policy|document suggestions|private abuse reports|anonymous publication|valid public OpenAPI|temporary limits|account deletion|impersonation'
pnpm test:e2e discussion.spec publication-preview.spec --retries=0
pnpm lint:ui
```

Chromium used separate moderator and nonmember sessions against Fastify on desktop in light mode and a narrow screen in dark mode. Both runs exercised all four policies, approval, hiding, locking, blocking and their reversals. Moderators had to enter a reason. The participant view refreshed within the two-second polling cycle. No hosted credentials were needed.

The combined API test posted a suggestion while comments were disabled. After the administrator enabled immediate comments and switched suggestions to review-all, the same Story showed both contributions and both links. Withdrawing its only Public revision returned 404 for the page and for reads and writes through both APIs. All six desktop and narrow browser cases passed without retries.

## Upgrade and recovery

Run `pnpm db:migrate` before deploying the API and web app. Migration `0077_story_comments` adds empty comment and moderation tables. Comments start disabled independently of suggestions. Applying migrations twice to a database from `2ab74957` preserved all three accounts, administrator flags, workspace membership and the Public revision. Fresh setup also passed.

On PostgreSQL 17, both a fresh database and an upgrade from `0076_gap_triage` recorded 78 migrations through `0077_story_comments`.

Keep both tables on rollback. Restore them together with their workspace, account and revision records. Reconcile decisions since the backup before restoring public access. Stop if visibility, roles or moderation history differ.
