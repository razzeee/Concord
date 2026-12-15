# 39: Accept private abuse reports

**What to build:** Let users report accounts, projects and content. Restrict the queue to authorized moderators and record decisions and reasons.

**Blocked by:** 37: Publish and withdraw a Story

**Status:** completed

Public collaboration | [Local acceptance](../spec.md#testing-decisions)

- [x] Report an account, public workspace or public contribution. Keep the report and reporter private to authorized moderators.
- [x] Require a reason and record actor, time, target and outcome of each action. Deny unrelated users access by direct request.
- [x] Check temporary throttling does not cause automatic permanent suspension or deletion.
- [x] Verify the affected workflow on premises without hosted credentials. Record regression coverage, upgrade impact and any migration or recovery steps. Stop on lost data, changed access or feature lockout.

## Local checks on 2026-12-14

The first submission and decision returned 404. The eleventh report in a minute succeeded, and the Story and report form lacked reporting controls. After the fixes, the API accepted reports about the Public revision, its workspace and its contributor. Only system administrators could read reports or decide them. Direct requests from the reporter, an unrelated user and a workspace administrator failed. Two concurrent decisions recorded one result and returned one conflict. Withdrawal removed the public link and blocked new reports.

The private queue keeps the original report and one decision together, including both actors, reasons and times. Upholding or dismissing a report closes it without changing access. After ten submissions the reporter received 429. Another user could still report, the contributor remained visible and the reporter could submit again after one minute with the same session.

```sh
pnpm exec vitest run --no-file-parallelism apps/api/src/{app,openapi,invitations}.test.ts -t 'private abuse reports|anonymous publication|valid public OpenAPI|temporary limits|account deletion|impersonation'
pnpm test:e2e admin-settings --retries=0 -g 'private abuse reports'
pnpm lint:ui
```

The 23 focused API checks passed with local PostgreSQL 17. Both report tests also passed on a fresh database. Desktop light and narrow dark Chromium runs covered submission, access denial and a reasoned decision. On the upgraded database, Chromium opened the Story, reported the workspace and account, and dismissed both reports through Fastify. No hosted credentials were needed.

## Upgrade and recovery

Run `pnpm db:migrate` before deploying the API and web app. Migration `0074_abuse_reports` adds an empty table. Applying migrations twice to a disposable database from `468084be` preserved both accounts, their administrator flags, workspace membership and the Public revision. Keep the table during application rollback. Restrict its backups to authorized operators. After a restore, reconcile reports and decisions since the backup before reopening moderation. Stop if records, access or publication visibility differ.
