# 42: Suggest a document change

**What to build:** A registered nonmember edits a Public revision without Git access. Save a draft, preview, submit, revise and withdraw under maintainer rules.

**Blocked by:** 39: Accept private abuse reports

**Status:** completed

Public collaboration | [Local acceptance](../spec.md#testing-decisions)

- [x] A registered nonmember without Git access can edit an allowed Public revision, preview changes and submit a Contribution proposal.
- [x] Preserve a draft, allow revision and withdrawal, and enforce posting policy. Reject private bases, unauthorized fields and executable changes.
- [x] Show status and attribution without writing to Git or replacing the authoritative revision.
- [x] Verify the affected workflow on premises without hosted credentials. Record regression coverage, upgrade impact and any migration or recovery steps. Stop on lost data, changed access or feature lockout.

## Local checks on 2026-12-14

The policy and draft requests first returned 404. The first editor accepted executable markup, and anonymous readers could not see a suggestion posted under immediate posting. Starting a draft after withdrawal also showed the previous submission as public. Regression tests cover each failure.

The suggestion policy defaults to disabled. A workspace administrator can require review of every submission, require review until the contributor has an accepted suggestion in that workspace, or post immediately. The first submission stays private under either review policy. [Issue #43](43-review-and-publish-a-proposal.md) covers reviewer decisions and publication. A later policy change does not post an earlier submission.

The contributor edited the public Story text, saved a private draft, reloaded, previewed both versions, submitted, revised and withdrew. A second session could not read or overwrite the draft. Concurrent saves returned one success and one conflict. The API rejected private and withdrawn bases, stale posting consent, unauthorized fields and executable markup. The public page showed the contributor's name and posted text separately from the Story. Withdrawal removed the submission. The original revision stayed intact.

```sh
pnpm exec vitest run --no-file-parallelism apps/api/src/{app,openapi,invitations,impersonation}.test.ts -t 'document suggestions|suggestion policy|anonymous publication|private abuse reports|valid public OpenAPI|impersonation|account deletion|temporary limits|guardrails'
pnpm test:e2e publication-preview --retries=0
pnpm lint:ui
```

All 29 focused API checks, four browser checks and UI lint passed. The browser checks covered both desktop and narrow screens.

## Upgrade and recovery

Run `pnpm db:migrate` before deploying the API and web app. Migration `0075_document_suggestions` adds two empty tables. The integration check used disposable PostgreSQL 17 for a fresh setup and an upgrade from `0074_abuse_reports` at `289f58a8`. Both recorded 76 migrations through timestamp `1797349333228`. Repeating the upgrade preserved both accounts, administrator flags, workspace ownership, membership and the Public revision. The nonmember still had no workspace role. Both suggestion tables stayed empty.

Before integration, desktop light and narrow dark Chromium sessions exercised Fastify without a Git connection or hosted credentials. The integration check reran all 29 focused API checks with the renumbered migration.

Keep both tables on application rollback. Back up policies, proposal versions, users and Public revisions together. After a restore, reconcile withdrawals and policy changes since the backup before reopening public access. Stop if records, access or visibility differ.
