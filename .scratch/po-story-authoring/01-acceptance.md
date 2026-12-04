# Ticket 01 acceptance evidence

Verified on 2026-09-15, final service health check at 19:56:34 UTC. Implementation is uncommitted for parent review.

## Delivered interfaces

- `story` artifacts live under `context/product/stories/`. Common artifact fields and existing status values are unchanged.
- `part-of` permits zero or one story parent. The target must resolve to a valid feature in the pinned snapshot. Imported path targets work alongside stable IDs.
- `projectStoryMarkdown` and `updateStoryMarkdown`, exported from `@concord/context/story`, identify the two owned sections using Markdown syntax and source offsets. Duplicate headings and unfinished fenced examples require explicit full-Markdown repair. Unchanged sections and content outside owned ranges retain their original bytes.
- The YAML serializer retains unchanged nodes and reuses unchanged relationship nodes, including comments and unknown relationship metadata.
- `POST /api/workspaces/:workspaceId/stories/drafts` takes `{ requestId, artifact }`. The artifact contains title, status, owners, relationships, and Markdown. The server generates the stable story UUID and path and supplies type and Product capability. A repeated request ID returns the same draft; concurrent creation is serialized. Generated paths are checked against the pinned source and saved drafts.
- `GET /api/workspaces/:workspaceId/stories/drafts` returns `{ drafts }` through `storyDraftCollectionSchema`. It checks `product.use` before reading persistence and follows the existing workspace-wide draft visibility policy. Ownership labels do not grant access.
- Existing draft load, update, preview, publish, rebase, resolution, and review endpoints remain the lifecycle. Story PATCH preserves identity and type. Product-specific authorization also applies to generic creation/update and worker publication/review opening.
- Product offers New Story, saved draft discovery, indexed stories, and a source-preserving editor. Save and Preview are separate actions. Unsaved changes invalidate publication preview. Published artifact detail keeps Product selected.
- Direct story publication uses the existing deterministic draft branch and additionally advances the selected source through a normal fast-forward Git push. The internal optional `advanceSource` runner field is set by the worker for direct stories. The worker records the accepted revision and queues the existing index job. Review mode retains its existing branch/PR/merge behavior.

The direct-source step closes a gap found in the browser: the earlier generic direct flow recorded a branch receipt without advancing the selected source, so no current story could appear in Product. Feature and requirement publication behavior is retained.

## Automated verification

All listed commands passed. API and worker tests ran against newly created UUID-named databases on port 15432. Each run dropped only the database it created. The retained application database was never used by these tests.

| Command                                                                                                                                                                                                  | Result                                                             |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| `pnpm check`                                                                                                                                                                                             | Passed throughout implementation, including the final code changes |
| `pnpm --filter './packages/*' build`                                                                                                                                                                     | Passed                                                             |
| `pnpm --filter @concord/web build`                                                                                                                                                                       | Passed                                                             |
| `pnpm --filter @concord/contracts test`                                                                                                                                                                  | 42 passed                                                          |
| `pnpm --filter @concord/context test`                                                                                                                                                                    | 35 passed                                                          |
| `pnpm --filter @concord/index test`                                                                                                                                                                      | 15 passed                                                          |
| `node /tmp/concord/story-01-tests.mjs --filter @concord/api exec vitest run src/app.test.ts -t 'Product story\|contributors edit lossless drafts\|review-routed publication'`                            | 3 selected tests passed, 56 unselected                             |
| `node /tmp/concord/story-01-tests.mjs --filter @concord/worker exec vitest run src/service.test.ts -t 'story publication derives\|draft publication\|Forgejo review publication\|merged Forgejo review'` | 7 selected tests passed, 110 unselected                            |
| `pnpm --filter @concord/runner exec vitest run src/app.test.ts -t 'direct story publication\|previews the exact\|rejects stale'`                                                                         | 3 selected tests passed, 8 unselected                              |
| `git diff --check`                                                                                                                                                                                       | Passed                                                             |

Observed red-to-green failures included missing story recognition, lost owner/relationship YAML comments, absent story creation/discovery endpoints, a forged worker action reaching publication, missing direct source advancement, and invalid parent/unclosed-fence acceptance.

The API and worker integration fixtures use real PostgreSQL with controlled provider callbacks. The runner tests use real local Git repositories. The browser journeys below used the running API, PostgreSQL, worker, runner, and Forgejo without mocked publication responses. No full-suite completion is claimed; the user reserved that run for the parent after all issues.

## Retained browser journeys

Browser automation used `agent-browser`, with the existing product-contributor account. Credentials came from the private local credential file and were supplied through the browser auth vault.

### Direct publication

- Workspace: `d3a6e45b-6333-448f-801f-ff940b8fb73c`, the retained Concord demo.
- [Published story receipt](http://localhost:4180/workspaces/d3a6e45b-6333-448f-801f-ff940b8fb73c/drafts/5c41b21a-b2ec-429e-aeac-5e69c28ca10a).
- Story: `story-5fff9bb2-4b29-48ba-875a-39c4c7bc8734`.
- Accepted source and index revision: `84535dcf43988b05c56d49715d29d17e9a0ebc42`.
- Exact Markdown SHA-256: `12c96a031972b7b4f722af3ab06ca604cd503055834188cc4bba00e0f7f95150`.
- Product → New Story → fields → save → reload → preview → publish → reload → Product list passed. The story appears in the current indexed collection.
- The save/publication journey ran at 390 × 844. Desktop inspection used 1440 × 1000. No horizontal overflow was observed at 390 pixels.

### Forgejo review and optional feature

- [Review workspace Product page](http://localhost:4180/workspaces/22b0e68e-750e-4bc9-9916-363644da4ebc/modules/product).
- [Merged story receipt](http://localhost:4180/workspaces/22b0e68e-750e-4bc9-9916-363644da4ebc/drafts/88481ef1-44ad-4804-be0d-ba12e8f42bcb).
- Story: `story-fe505ead-6426-4d70-936e-601caa5edc17`; parent: `feature-story-authoring`; artifact status: `active`.
- Repository: `demo-provider/story-review-ea6d7a57`, PR #1.
- While PR #1 was open, the source/index remained at `19327ceea0d32dc36ede4ce61f3a6980d303e4a0` and the canonical story collection contained zero stories.
- The real Forgejo merge API merged PR #1. Browser reload displayed the merged receipt. After indexing, Product listed the accepted story at `6e38437b6e1d1a255b4fc27c84ff8a0a2941e212`.
- Exact Markdown SHA-256: `3a79cb808f9e68aa05f94ef0b55945a3d60c0b7a7fcf1ee4561d60053544f5d8`.
- A read-back attempt immediately after merge correctly found indexing pending. The subsequent current-index check passed.

Both final publication receipts were independently compared with Forgejo's file bytes at the recorded Git revision. The persisted rendered Markdown, published Markdown, and Git bytes matched exactly.

### Incomplete work, failure, and repair

- [Retained incomplete draft](http://localhost:4180/workspaces/d3a6e45b-6333-448f-801f-ff940b8fb73c/drafts/6e4534c9-59d2-4b13-a56e-8e6405f6a274).
- A deliberately aborted save displayed the request failure while retaining title, description, and two owners. Restoring network access and retrying saved the same draft. Reload restored the fields and Product listed the saved draft.
- Preview reported the missing acceptance criteria and kept Publish disabled.
- A local title change invalidated a successful preview and disabled Publish until save and preview ran again.
- Duplicate Description sections survived save and reload. The UI disabled section editing and offered full-Markdown repair. Explicit repair followed by a targeted description edit retained the preamble, Notes section, HTML comment, reference link, appendix, and both owners.
- A final no-op save/reload passed after the last backend rebuild.

The earlier diagnostic draft `04a051ef-c7c5-4123-9b97-dc21b538e8f7` is also retained. It was published to a draft branch before the direct-source gap was fixed and is correctly absent from the canonical collection. Its historical receipt was not rewritten.

## Local evidence and environment

Read-back scripts and sanitized result files are under `/tmp/concord/`:

- `story-01-readback.mjs`
- `story-01-5c41b21a-b2ec-429e-aeac-5e69c28ca10a-evidence.json`
- `story-01-88481ef1-44ad-4804-be0d-ba12e8f42bcb-evidence.json`
- `story-01-narrow.png`, `story-01-desktop.png`, `story-01-product-list.png`

Changed application services were rebuilt with `docker compose --env-file .env.local -p concord-demo build ...` and updated with `up -d --no-deps --wait ...`. The runner was rebuilt when its publication contract changed. Later rebuilds covered only affected services. All seven retained services were healthy at the final check. Volumes, original accounts, and original records were retained.

## Remaining scope

No unresolved ticket 01 acceptance item was identified. Parent review and commit are still required. Ticket 02 owns richer filters and revision/review refinements; ticket 03 owns the consolidated product-owner demonstration and usage documentation. Ticket 04 remains blocked on the real AI pipeline. No AI validation was simulated or claimed.
