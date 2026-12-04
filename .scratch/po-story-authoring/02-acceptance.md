# Ticket 02 acceptance

Ticket 02 is implemented and verified, pending parent review and commit. Final deployment/service check: 2026-09-17 at 23:20:55 UTC. No repository commit or full-suite run was made.

## Delivered interfaces

- Product filters use URL state for text, artifact status, owner, and feature. The existing artifact collection endpoint accepts `feature=<stable-id>` or `feature=@unlinked`. PostgreSQL evaluates feature membership through resolved `part-of` edges and targets from the same index run. An unresolved parent is not treated as unlinked. Saved drafts remain separate from indexed results and retain their own lifecycle labels.
- Artifact navigation carries the displayed `revision`. If the current index has moved, the API returns `indexed_revision_changed` and the UI offers an explicit current-artifact link. Draft creation accepts `baseRevision` and rejects a different source revision.
- The browser carries an explicit `product=true` origin through artifact body links, parent features, backlinks, typed relationships, and related context. Product remains selected for authorized contributors even with no filters. Direct feature entry through Artifacts keeps its original navigation context.
- Imported story fields preserve the stable ID, path, multiple owners, other capabilities, unrelated relationships, YAML comments/metadata, and unowned Markdown. Relative paths, block/heading references, basenames, and titles use the shared canonical target resolver. The form preserves the original relationship target until the contributor changes it.
- Story rebase rejects replacement of the source ID or declared type with `story_source_replaced`, without changing the preserved draft. Review restart applies the same identity guard.
- Rebase and resolution preserve current upstream YAML. Explicitly restored proposals preserve their serialized metadata through later rebases even while both old and current upstream files are absent. Their recorded base content remains absent.
- Resolution requires explicit `restoreDeleted` for a deleted story and still runs full-snapshot validation, including duplicate IDs and parent validation. Story preview hashes bind the Markdown to draft identity, saved version, base revision, and generation; a same-byte rebase or no-op save invalidates the prior preview.
- Closed/stale reviews offer a new draft through the existing creation endpoint using `sourceDraftId`. Existing stories restart from current canonical content. Deleted existing stories require explicit restoration; preserved proposal metadata is retained. The old review and its receipts remain unchanged. Reviewing drafts cannot use normal rebase.
- Successful rebase/resolution updates the cached draft immediately. Automatic preview is a separate request with its own error/retry state. A failed preview cannot leave the editor showing an obsolete conflict or permit publication with an old hash.

## Automated verification

All final commands below passed. Database tests used `/tmp/concord/concord-story-tests.mjs`, which creates a fresh UUID database on port 15432 and drops only that owned database. No test truncation ran against the retained application database.

| Command                                                                                                                                                                                                                                                                                                       | Result                         |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------ |
| `pnpm --filter './packages/*' build`                                                                                                                                                                                                                                                                          | Passed                         |
| `pnpm check`                                                                                                                                                                                                                                                                                                  | Passed after the final changes |
| `pnpm --filter @concord/context test`                                                                                                                                                                                                                                                                         | 43 passed                      |
| `node /tmp/concord/concord-story-tests.mjs --filter @concord/api exec vitest run src/app.test.ts -t 'Product filters combine\|story previews expire\|story rebase rejects replacement\|story revision rejects\|restarting a\|review-routed publication\|clean rebase\|conflicting rebase\|upstream deletion'` | 11 passed, 56 unselected       |
| `node /tmp/concord/concord-story-tests.mjs --filter @concord/worker exec vitest run src/service.test.ts -t 'Forgejo review publication\|review webhooks approve\|merged Forgejo review\|review opening recovers\|publication waiting'`                                                                        | 8 passed, 116 unselected       |
| Targeted API, worker, and web Docker builds                                                                                                                                                                                                                                                                   | Passed                         |
| `git diff --check`                                                                                                                                                                                                                                                                                            | Passed                         |

These selected runs contain 62 passing tests. Earlier red runs reproduced missing feature filtering, absent revision guards, unchanged preview acceptance after rebase, deleted-source metadata loss, and both story replacement cases. Worker tests cover story review approval, rejection, staleness, closure, and merge/read-back, plus the existing unavailable opening/recovery flow, through real persistence with controlled provider callbacks. Browser publication below used real Forgejo and worker services, not mocked successful responses.

## Retained browser acceptance

The workspace is `22b0e68e-750e-4bc9-9916-363644da4ebc`. The contributor used the existing Product account. Account roles were not changed during this review-fix pass.

### Find, revise, and merge

The earlier ticket 02 browser journey entered text/owner/status/feature filters, reloaded them, checked unlinked empty results and Back navigation, followed a story to its feature and incoming story links, then revised an imported story.

- [First revised story receipt](http://localhost:4180/workspaces/22b0e68e-750e-4bc9-9916-363644da4ebc/drafts/173c7919-1e87-42c6-85b5-a7b3041133dd), merged at `dc33189c1396da23768f777bf7b089bd3ad6e57d`.
- [Closed review](http://localhost:4180/workspaces/22b0e68e-750e-4bc9-9916-363644da4ebc/drafts/fde9ee77-816d-499e-9328-7158b95d417a), PR #3. Restart loaded current canonical fields rather than its abandoned proposed description.
- [Explicit conflict resolution receipt](http://localhost:4180/workspaces/22b0e68e-750e-4bc9-9916-363644da4ebc/drafts/72cae57c-51fe-4569-97d5-cdeeef33934b), PR #4, merged at `02b2e8269360e00367c912feeec9cc0f3fb1b0b8`.
- [Stale review](http://localhost:4180/workspaces/22b0e68e-750e-4bc9-9916-363644da4ebc/drafts/aedca061-3b96-4a1d-83ee-4647faa6da8f), PR #5. Its history remains retained.
- [Ambiguous imported story repair](http://localhost:4180/workspaces/22b0e68e-750e-4bc9-9916-363644da4ebc/drafts/54001a9d-b745-43b2-b1f8-2239a221e693), PR #6, merged at `6039d07af257aee7732e21fef0b2cd9017123be0`.

The conflict journey changed Markdown and the parent concurrently. Rebase preserved both conflicts as separate existing `markdown` and `relationships` fields. Explicit raw resolution retained upstream YAML, the dependency comment, both owners, the preamble, Notes, reference definitions, and appendix. Removing the parent had previously retained the unrelated dependency. The ambiguous story was opened despite its validation errors and repaired through full Markdown, preserving both description paragraphs instead of choosing one silently.

The imported revisions and repaired result were compared with exact Git bytes at their receipt revisions. The initial temporary evidence files were lost across the host reboot; the Git revisions and application receipts remain retained.

### Seven independent-review findings

| Finding                                                       | Fix and final verification                                                                                                                                                                                                                                                                                                                                                                                         |
| ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1. Rebase adopts a replacement story at the same path         | Stable ID and declared-type checks precede merge. Two API regressions went red with destructive adoption, then passed with `409 story_source_replaced` and unchanged saved content/base.                                                                                                                                                                                                                           |
| 2. Review restart adopts that replacement                     | The same guard applies before copying current source during restart. Closed and stale review tests cover both ID and type replacement while preserving history.                                                                                                                                                                                                                                                    |
| 3. Restored metadata disappears on a later absent-base rebase | The merge accepts the serialized draft as its rendering template when both upstream contents are absent. API tests restore through resolution and review restart, advance another revision, rebase, and verify custom YAML and comments remain.                                                                                                                                                                    |
| 4. Body links drop revision and filters                       | Markdown, wikilink, and embed links now use the same navigation helper as traceability. The browser first observed missing parameters; after deployment all three carried revision, filters, and Product origin. Unresolved-link rendering conditions were retained.                                                                                                                                               |
| 5. Parent feature resets Product context                      | An explicit Product origin survives parent and incoming-story navigation, sidebar navigation, and Back links. Browser checks passed with filters and with no active filters. A bare feature URL still selected Artifacts rather than forcing Product context.                                                                                                                                                      |
| 6. Feature selector disagrees with canonical resolution       | Snapshot parsing and the form use the shared browser-safe canonical resolver over a complete pinned artifact collection. Contract tests cover IDs, relative paths with `^block`, heading references, basename/title resolution, and ambiguity involving non-features. The browser selected the correct feature for `../features/review-seven-52af8fe4.md^block`; a no-op save retained that exact original target. |
| 7. Preview failure hides a committed rebase/resolution        | The browser aborted only each draft's preview request. Before the fix, a committed rebase remained hidden behind stale UI. After the fix, both successful commits immediately showed their saved forms, kept Publish disabled, and allowed Preview retry without repeating the mutation or receiving an obsolete-state 409.                                                                                        |

The isolated review fixtures were added through normal Forgejo/API authoring, without changing pre-existing published stories:

- [Clean-rebase fixture](http://localhost:4180/workspaces/22b0e68e-750e-4bc9-9916-363644da4ebc/drafts/3b5febde-5ffe-4424-8733-76221fa91f7a). Its clean rebase and preview retry passed. The later publication of the other fixture can make this retained draft stale again.
- [Resolved and published fixture](http://localhost:4180/workspaces/22b0e68e-750e-4bc9-9916-363644da4ebc/drafts/38e247df-28e5-4301-9b0e-d30873e1372a), actual Forgejo PR #7.
- Final Git and index revision: `9e85e462f59d46cccaf0303ad8959be6bc910c9a`.
- Exact Markdown SHA-256: `cc4ee944eaf7b8e7817b73748edc77ee6a3b06614b151002d9c44390804b838f`.
- The fixture's persisted Markdown, publication receipt, and Forgejo file bytes matched exactly. The current index contains the accepted result. This is a byte hash, distinct from the version-bound preview token.

The closed and stale restart buttons were also rechecked on the final deployment. They created drafts `2c899eac-c23e-4450-bf6a-c031fb25f68b` and `60d39ad2-2651-49b3-9ba4-85c08ed6c347`, both with the current canonical description. The previous closed/stale receipts remain unchanged.

## Pickup and environment

- Browser session: `story02`; auth vault entry: `concord-story-po`.
- Current verification helper: `/tmp/concord/story-02-seven-browser.mjs`.
- Fixture identities: `/tmp/concord/story-02-seven-fixture.json`.
- Fresh Git read-back evidence: `/tmp/concord/story-02-seven-readback.json`.
- Credentials are read privately from `.env.local`; no credentials are included here.
- Do not rerun fixture setup/advance operations blindly. They create or modify only their recorded regression fixtures, whose current state is already retained.

Changed API, worker, and web services were rebuilt and updated with `--no-deps --wait`; the final navigation-only update rebuilt web alone. All seven services are healthy. No volumes were removed and no account roles were changed in this pass.

No unresolved ticket 02 acceptance item remains. Parent review/commit and the later consolidated full-suite run are still outstanding. Ticket 03 and the genuinely blocked AI pipeline in ticket 04 are not marked complete by this work.
