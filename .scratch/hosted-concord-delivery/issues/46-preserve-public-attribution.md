# 46: Preserve public attribution

**What to build:** Verify public links and threads survive account deletion under Ghost. Check suspension keeps the name and withdrawal stays effective.

**Blocked by:** 41: Moderate public discussion; 43: Review and publish a proposal; 45: Delete an account safely

**Status:** completed

Public collaboration | [Local acceptance](../spec.md#testing-decisions)

- [x] Compare the same public comment, reply and proposal before suspension, during suspension, after reinstatement and after account deletion.
- [x] Keep stable links and thread positions. Only deletion replaces the former name, handle, avatar and profile link with Ghost.
- [x] Verify hidden, withdrawn and private material stays unavailable in pages and direct responses.
- [x] Verify the affected workflow on premises without hosted credentials. Record regression coverage, upgrade impact and any migration or recovery steps. Stop on lost data, changed access or feature lockout.

## Local checks on 2026-12-14

On `d9dcd947` the API rejected replies with 400. The public Story lacked links to individual comments and proposals. The discussion had no Reply button.

With the fix, suspension and reinstatement preserved the anonymous HTML and the reader's comment list. Deletion changed only the author's name to Ghost. An older Public revision lost the author's avatar and account report link. The proposal review still credited the reviewer and publisher separately.

A nonmember could not read hidden comments, withdrawn wording or a private draft. Replies to hidden comments returned 404. Hiding a parent removed its link from the visible reply. Withdrawing the Public revision returned 404 for the page, discussion and suggestion requests.

The focused suite passed 38 tests on disposable PostgreSQL 17 Alpine without hosted credentials. Four Playwright cases passed on desktop in light mode and a narrow screen in dark mode. Cancelling a reply kept the draft. Chromium also resolved the proposal, comment, reply and parent links in captured Fastify HTML with JavaScript disabled.

```sh
pnpm exec vitest run --maxWorkers=1 apps/api/src/{app,openapi,impersonation}.test.ts -t 'public attribution|public discussion|document suggestions|suggestion policy|anonymous publication|valid public OpenAPI|account deletion|account suspension|impersonat'
pnpm test:e2e discussion.spec --retries=0
pnpm lint:ui
```

## Upgrade and recovery

Run `pnpm db:migrate` before deploying the API and web app. Migration `0080_comment_replies` adds a nullable reference to the parent comment. Existing comments have no parent.

Fresh setup and two migration runs on a populated `0079_suggestion_review` database reached timestamp `1797349333233`. The upgrade preserved both comment IDs and their approval and hiding decisions, the submitted proposal and private draft, and all three accounts and administrator flags.

Keep the column on rollback. Restore comments with their Public revisions, moderation decisions, proposals and account deletion records. Stop before reopening public access if links, visibility or attribution differ.
