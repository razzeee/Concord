# Ticket 01 independent-review fixes

Verified on 2026-09-15. Final retained-service health check: 20:22:41 UTC. No repository commit or full-suite run was made.

## Findings and fixes

| Finding                                                           | Location                                                       | Fix and verification                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ----------------------------------------------------------------- | -------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. Consecutive textarea changes duplicate unowned sections        | `packages/context/src/story.ts`, `apps/web/src/story-form.tsx` | Ordinary field projection rejects level-one/two section boundaries before changing the source. The latest input remains editable; save and preview are blocked. Explicit full-Markdown repair places that buffer once. Changing another field cannot clear the guard. The original browser reproduction generated ten copies; the fixed consecutive-event flow retained one copy with the final appended text. A contract regression repeats the event sequence and verifies explicit repair.                                                                                           |
| 2. Incomplete stale stories cannot recover                        | `apps/api/src/app.ts`, rebase endpoint                         | Story rebase validates the draft's structural contract and preserves conflict handling while allowing incomplete publication fields. Preview/publish still enforce full canonical validation. The API regression observes stale → rebase → incomplete publication denied → finish → publication queued. The browser completed this flow through real Git publication.                                                                                                                                                                                                                   |
| 3. An unavailable retained feature appears Unlinked               | `apps/web/src/story-form.tsx`                                  | The fallback checks the actual valid, pinned options that will render. A retained target absent from those options gets an explicit retained-target option. Browser checks covered both non-authoritative and revision-mismatched feature responses.                                                                                                                                                                                                                                                                                                                                    |
| 4. Policy/source mutations race the authoritative Git write       | `apps/worker/src/service.ts`, publication transaction          | The worker reacquires current workspace/membership/source/provider rows, rechecks mode, capabilities, generation, credentials, source identity, and draft operation, and retains row locks through publication and receipt persistence. External source advancement uses a pinned-base Git compare-and-swap. Mode/source changes during snapshot validation went red before the fix. Four mutation cases now deny before the publisher is called. Tests also attempt concurrent policy, membership, and source updates during the publisher call and verify PostgreSQL lock contention. |
| 5. Recovered branches can contain unvalidated changes             | `apps/runner/src/app.ts`, `publishedBranch`                    | Recovery requires exactly one parent equal to the pinned base, the exact operation trailer, the expected file bytes/mode, and a full-tree delta containing only the proposed path. Real Git tests for an extra file, a second parent, and changed mode all went from accepted to rejected.                                                                                                                                                                                                                                                                                              |
| 6. A failed attempt permanently occupies the draft branch         | `apps/runner/src/app.ts`, publication branch identity          | Branches now include both draft and operation IDs. Retries of one operation reuse its branch; a rebased publication uses a new deterministic branch without changing old history. A real Git test creates the old branch, advances the source before completion, observes CAS failure, then publishes a new operation from the new base and verifies retry identity, upstream bytes, and the unchanged old branch.                                                                                                                                                                      |
| 7. Explicit authorization denial leaves the cached editor visible | `apps/web/src/main.tsx`, `DraftPage`                           | Explicit 401/403/404 responses gate rendering immediately, clear the preview, remove draft/feature/discovery query caches, and unmount the sensitive editor. Reload is required after access is restored. Real Product-role revocation reproduced the cached editor before the fix; afterward neither the editor, draft title, nor Publish was rendered. The account's original role was restored. Ordinary request failures still retain unsaved input.                                                                                                                                |
| 8. Stale stories omit Abandon                                     | `apps/web/src/main.tsx`, stale story view                      | Stale stories offer the existing abandon operation alongside rebase. The browser reproduced the missing action, then abandoned a review-test draft after deployment and confirmed the persisted abandoned state after reload.                                                                                                                                                                                                                                                                                                                                                           |

The Git source update uses an exact expected-old-revision lease. Recovery has already verified that the proposed commit has the pinned base as its sole parent and no other tree changes. This is a compare-and-swap for that validated successor, not permission to replace arbitrary source history.

## Automated checks

All of these selected checks passed after the fixes:

- `pnpm check`
- `pnpm --filter @concord/context test`: 36 passed.
- `node /tmp/concord/story-01-tests.mjs --filter @concord/api exec vitest run src/app.test.ts -t 'incomplete story can rebase|Product story|clean rebase|conflicting rebase'`: 4 passed, 56 unselected.
- `node /tmp/concord/story-01-tests.mjs --filter @concord/worker exec vitest run src/service.test.ts -t 'publication reloads authorization|draft publication records|story publication derives|Forgejo review publication|merged Forgejo review'`: 10 passed, 110 unselected.
- `pnpm --filter @concord/runner exec vitest run src/app.test.ts -t 'recovered publication branch|source CAS failure|direct story publication|previews the exact'`: 6 passed, 9 unselected.
- Targeted Docker builds and `git diff --check` passed.

Total: 56 passing tests in the selected runs. Database tests used fresh UUID-named databases and dropped only their own databases. Branch corruption and CAS tests modified only newly created local Git fixtures.

## Browser and retained evidence

The real browser ran against the rebuilt retained demo using `agent-browser`. Feature-option fallback tests used controlled read responses for non-authoritative and stale options; publication responses were never mocked. Permission tests changed the actual Product role in the dedicated review workspace and restored it afterward.

- Previously incomplete draft `6e4534c9-59d2-4b13-a56e-8e6405f6a274` became stale after another real publication, rebased successfully while still incomplete, then accepted its remaining criteria and published.
- Its accepted source/index revision is now `b818f40a4e47ab9fbdd0d79efdd82cf5291c2116`.
- Exact Git read-back SHA-256 is `c60d858b4e9374d08264029d85d4d1bcbe7d20f675d7d6dcf064df6f087d84cc`. Persisted Markdown, published Markdown, and Forgejo file bytes match.
- [Recovered and published story](http://localhost:4180/workspaces/d3a6e45b-6333-448f-801f-ff940b8fb73c/drafts/6e4534c9-59d2-4b13-a56e-8e6405f6a274).
- [Retained review regression draft](http://localhost:4180/workspaces/22b0e68e-750e-4bc9-9916-363644da4ebc/drafts/fac235a1-e9e6-42a4-943f-2a5b95391d69).
- Review-test draft `b0c347b1-13e1-41a5-a0c7-d8e0dc89d7ed` was explicitly abandoned through the UI; its history is retained.
- The final textarea check also changed an unrelated title while the unsafe body buffer was present. Save remained blocked, and explicit raw repair retained the latest body exactly once.

Local browser-fixture and role-restoration helpers are under `/tmp/concord/story-review-*.mjs`. The new sanitized read-back result is `/tmp/concord/story-01-6e4534c9-59d2-4b13-a56e-8e6405f6a274-evidence.json`.

The API, worker, runner, and web were rebuilt for their changes. The last UI-only follow-up rebuilt only web. All seven services remain healthy; volumes and original data were retained. No new HTTP routes, infrastructure changes, AI-policy changes, or parent-ticket edits were introduced by these fixes.

All eight review findings are addressed. Ticket 01 is completed pending parent review/commit. The full suite remains reserved for the parent end-of-effort run.

## Second spec rereview

Both additional P2 findings were fixed and verified on 2026-09-15, with the final service check at 20:33:20 UTC.

1. **Provider/repository lock order.** Publication now locks the Forgejo provider before its repository and draft. Review-opening finalization uses provider → repository → review → draft, matching webhook finalization. Final policy, membership, source identity, validation, and CAS guards remain intact. A concurrent PostgreSQL regression holds the provider as a webhook transaction, waits until the publication worker is blocked on that provider, then tries to lock the repository. Before the fix it failed with `55P03`; afterward both transactions completed and publication produced one review receipt.
2. **Draft-scoped denial state.** The draft route now renders `DraftPage` with a key containing both workspace ID and draft ID. The current denied page retains its blocked state, while navigation to another draft creates fresh page state. The real browser loaded authorized draft B, navigated within the SPA to draft A, revoked Product access to A's workspace, observed immediate denial, then used native Back to B. Before the fix B incorrectly displayed A's denial; afterward B displayed its publication receipt. A JavaScript marker survived the transition, confirming there was no document reload. The actual test account's Product role was restored afterward.

Changed files: `apps/worker/src/service.ts`, `apps/worker/src/service.test.ts`, and `apps/web/src/main.tsx`.

Verification:

- `pnpm check`: passed.
- `node /tmp/concord/story-01-tests.mjs --filter @concord/worker exec vitest run src/service.test.ts -t 'publication waiting|publication reloads authorization|draft publication records|story publication derives|Forgejo review publication|merged Forgejo review|Forgejo push resolves'`: 12 passed, 109 unselected, on a new owned database that was dropped afterward.
- `git diff --check`: passed.
- Rebuilt and deployed only worker and web. All seven retained services remain healthy.

Ticket 01 remains completed pending parent review/commit. No full suite, repository commit, or ticket 02 work was performed.
