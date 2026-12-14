# 36: Preview anonymous publication

**What to build:** Show a maintainer the exact public view. Default private, omit drafts and hidden relationships, flag personal data and stop detected secrets.

**Blocked by:** 06: Enforce inherited and direct access; 12: Enforce private repository access

**Status:** completed

Public collaboration | [Local acceptance](../spec.md#testing-decisions)

- [x] Preview the exact anonymous result for public and private sources without changing visibility. Include attachments and contributor attribution.
- [x] Exclude private paths, drafts, hidden links, identifiers and counts. Block detected secrets and surface personal information for review.
- [x] Reject unauthorized previews and stale approvals after visibility changes. New workspaces and upgrades remain private by default.
- [x] Verify the affected workflow on premises without hosted credentials. Record regression coverage, upgrade impact and any migration or recovery steps. Stop on lost data, changed access or feature lockout.

## Local checks on 2026-12-14

The first request returned 404. Subsequent tests caught a password in a decoded attachment, a review fingerprint for an empty selection and an internal identifier after a colon. The browser first lacked the preview action. A duplicate React key then produced two buttons.

After merging `5f1a4fde`, six Fastify tests passed with disposable PostgreSQL 17 Alpine and local Git provider fixtures. They covered public and private context with the opposite application visibility, individual access loss, anonymous and viewer denial, contributor credit, hidden relationships, embedded documents, secret detection and stale review. The previous installation's repository access tests also passed. The desktop light and narrow dark Playwright runs used local responses and reduced motion. Both passed selection by keyboard, warnings, review confirmation, blocking, removal and closing. The API and web type checks, UI lint, focused lint, formatting and 33 context tests passed. Regenerating the client produced no diff.

```sh
pnpm exec vitest run apps/api/src/app.test.ts -t 'anonymous publication|private source reads|legacy access stays'
pnpm test:e2e publication-preview --retries=0
```

The preview uses the current authoritative product index. It includes inline plain text attachments and embedded Markdown documents when both documents are selected. Contributor credit comes from Concord publications at the indexed revision.

## Repository attachments on 2026-12-14

The runner first rejected the request. The API then omitted images and accepted a review after the parent lost authority, the index changed or the repository became public. Further tests caught a mismatched file type, malformed inline data and an animated PNG that showed only its first frame. The browser first showed the label without the image.

The runner now reads regular Git blobs at the indexed commit. Reference images in the document's directory or a subdirectory. A preview supports up to eight static PNG, JPEG or WebP images. Each image must fit within four million pixels and 512 KiB both before and after conversion to PNG. Concord strips source metadata and blocks detected secrets. Reviewers must check visible image content for secrets and personal information. Missing files, unsafe paths and unsupported attachments block confirmation. Exclude the document or correct the attachment and wait for indexing. Deploy the runner with the API before reviewing images.

Twelve API checks passed with disposable PostgreSQL 17 Alpine and simulated providers. They covered selection, access loss during reads, metadata removal, stale reviews and blocked attachments. The 54 runner, context and Git tests included a local repository with a moving branch, a symlink and an oversized blob. Both browser sizes showed the decoded image, blocked confirmation for an unavailable attachment and restored the preview after exclusion.

```sh
pnpm exec vitest run apps/runner/src/app.test.ts packages/context/src/index.test.ts packages/git/src/index.test.ts
```

No migration or recovery command is needed. The preview stores no approval, changes no visibility and creates no public route. Closing it discards the selection. Existing installations and new workspaces stay private. A stale review requires reopening the preview. No live provider or hosted credentials were used.
