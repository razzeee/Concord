# 04: Validate stories with actual AI

**What to build:** A product contributor can request real evidence-backed story validation, follow the persisted session, inspect feasibility and acceptance-criteria findings, and promote accepted changes through normal draft review.

**Dependencies:** [01: Create and publish a Product story](01-create-publish-product-story.md) supplies saved stories. Share the report and session pipeline with [17: Validate a feature proposal](../../product-context-platform/issues/17-validate-feature-proposal.md); its command-capable execution path does not gate read-only review.

**Status:** completed

## Acceptance criteria

- [x] Product story detail or a saved story draft offers validation through the existing proposal-validation session pipeline. The input identifies the story, saved content hash/base revision where applicable, optional parent feature, and pinned available context/code sources. Unsaved browser values are not silently analyzed as saved content.
- [x] The configured Pi Durable adapter receives only authorized, revision-bound evidence. It exposes no shell, write, or general filesystem tools. Provider access uses the existing scoped credential and network policy. No parallel provider client or canned answer substitutes for this pipeline.
- [x] The report covers feasibility, affected code/symbols, acceptance-criteria gaps, requirement/design conflicts, risks, evidence coverage, and uncertainty. It exposes model, provider, adapter, session identity, input revisions/content identity, and timestamps with inspectable evidence references.
- [x] Missing optional design context and unavailable sources are explicit. Draft or repository movement marks results stale for the current proposal. Permission denial, unavailable runtime/provider, failure, cancellation, retry, durable progress, and reload are represented by real session state while manual authoring remains usable.
- [x] Human-confirmed and agent-discovered relationships remain distinguishable. Applying a finding creates or updates a normal draft for preview and policy-controlled publication/review; AI never makes its own findings authoritative.
- [x] Shared-contract and API/session tests cover story origins, input binding, permissions, stale evidence, malformed/unsupported claims, failure, and replay. Deterministic adapter tests are labeled as orchestration tests.
- [x] Run an actual configured Pi Durable/provider validation through the browser, reload its retained session, inspect report evidence against pinned sources, and record model/provider, session URL, revisions/content hash, commands, and results. Preserve evidence without exposing secrets. Mocked or deterministic execution cannot satisfy this criterion.
- [x] Update product-owner usage and acceptance documentation with the real result and remaining limitations. Complete this ticket only when the actual pipeline run has passed; otherwise retain explicit blocker notes and unchecked real-run acceptance.

## Dependency status

Read-only review was verified independently of command execution. This ticket does not qualify a reference runner host.

## Implementation decisions

Stories use the shared proposal-validation pipeline described in the [spec](../spec.md).

## Final verification

- **Provenance:** `pnpm exec playwright test story-review.spec.ts --project=desktop --grep 'human-confirmed object'` passed in 2.1 minutes. In `/workspaces/5b430a88-d6ce-4587-b639-5ac18e8bca3d/sessions/7786f5b3-978b-460c-8c9d-c99df66b2f7c`, Pi Durable used `local/gemma-4-e4b-it` with draft SHA-256 `a9a6e3e182d803155bf3437071304de53e82c9b49624d20a03cdb1bd1128a497` and context commit `9f8c1d8d3979646897bded7b39a36cc6805074c6`. The reloaded conflict identified the AI finding separately from the human-confirmed mapping. Its citation opened snapshot `c1207b7b-d0d3-41f7-bc05-a83b05d51362` after the design source advanced. The saved Markdown and relationships were unchanged. A separate seeded presentation test (`--grep 'origin of each finding'`) showed both relationship labels on desktop and mobile.
- **Publication:** the protected story publication run below records the independent approval and Git read-back. The model did not publish. This was a separate run from the design citation check.
- **Contracts and orchestration:** `packages/contracts/src/analysis-session-contracts.test.ts` rejects an attempt by model output to label a design mapping as human-confirmed. `apps/worker/src/service.test.ts` checks malformed findings and claims outside the pins. `apps/api/src/platform-extensions.test.ts` uses a scripted provider to test interruption, replay without a second model call, denial after revocation, and retry with the original inputs. These are orchestration checks; real-provider evidence is recorded separately below.
- **Usage and limits:** the [product-owner guide](../../../docs/product-owner-guide.md) covers authoring, denial, retry, provenance and protected publication. The real-provider runs used local llama.cpp and retained indexed evidence, including seeded Penpot metadata, not a live design inspection.

## Comments

Actor-level AI validation: an owner turned off **AI validation** for a
Product contributor in **Members**. The contributor's open draft returned
403 (`ai_validation_disabled`) for **Review with AI**. Attempting to
self-grant returned 403. **Save draft** returned 200 and the updated
acceptance criteria survived reload while permission was still off. No
analysis session was created. The owner restored the permission in Members.

Earlier membership-only revocation test: a Product contributor saved a story
through the desktop editor. Removing Core while leaving Product on the
workspace was rejected by PostgreSQL (`23514`, `workspace_capabilities_valid`).
Membership assigns a role, not individual capability grants. A separate owner
therefore removed the contributor's membership while the editor was open.
**Review with AI**, **Save draft**, and reloading the draft each returned 404;
no analysis session was created. Restoring the contributor role revealed the
original criteria, and a new manual edit survived reload. The Playwright
regression `revoking workspace membership` passed in 5.6 seconds. Revocation
is enforced; the separate member setting above now controls AI validation.

Indexed repository movement: desktop Playwright (`story-review.spec.ts`,
`--grep 'reindexing after story review'`) passed in 1.3 minutes. After
session `a2c7fe71-8a0e-481d-aa47-f42e8e01944a` completed with
`local/gemma-4-e4b-it`, the fixture fast-forwarded the application branch
and a workspace owner requested synchronization. Code search returned the
replacement `updatedBalance` from the completed index at
`742caed1f852bd230fd0ecd442bd409e4790aae6`. Reloading the contributor's
draft showed the source-change warning, disabled all three previously
enabled finding actions and preserved the acceptance criteria. The retained
report was unchanged; following its `remainingBalance` citation opened the
original implementation at `src/refund.ts:2` in
`98e7fcdc570e58c0c8208342e5cb156c996586db`.

Active cancellation: desktop Playwright (`story-review.spec.ts`, `--grep
'cancelling an active story review'`) passed in 54.4 seconds. A loopback
listener buffered the real `local/gemma-4-e4b-it` response. After generation
started, a Product contributor cancelled the running review, reloaded the
draft and saved a manual edit. The test waited for the upstream stream to
finish before checking again. Session `92b0ff34-462a-470e-9fdf-4bde3648fc88`,
its attempt, and its Pi Durable checkpoint all remained cancelled, with
zero stored reports and the edited criteria intact. Before the fix the
session and attempt were cancelled but the checkpoint remained running.

Provider permissions: desktop Playwright (`story-review.spec.ts`, `--grep
'uses the scoped endpoint'`) passed in 1.7 minutes. Session
`815f1d85-cf76-4355-9d38-1466286ae2c6` ran `local/gemma-4-e4b-it` via Pi
Durable 1.6.1. A loopback listener at the profile's configured endpoint
checked the real request in memory and forwarded it to llama.cpp for
inference. The single `POST /v1/chat/completions` had no tools or functions,
one bearer credential matching the profile's random credential, and no
credential in the request body. An unrelated ambient OpenAI key was set.
The request contained the saved story and context commit
`ba18c41f3dfabb1a636b03d982df8a98429ba717`, but neither the excluded
application revision nor its indexed implementation. The reloaded report
matched draft SHA-256 `ffd0936540cab45626abf71bf875b81343b705c0c3f88199319c9fffcef902e8`.
The checkpoint recorded `deny` for every permission and pattern. Worker
TCP connection observations showed only PostgreSQL and the configured
provider listener. The receipt retains boolean checks, not raw requests
or credentials. This observed the configured local endpoint, not every
supported provider or deployment's network policy.

Provider outage and recovery: the desktop `story-review.spec.ts` case
“a provider outage survives reload and the contributor retries the original
saved story” stopped the dedicated llama.cpp container before requesting
review. Previously the failure persisted with `retryable: false`. After the
fix the contributor saw the provider failure after reload, saved new
acceptance criteria while the provider was offline, and reloaded those
edits. Once the provider was healthy, **Retry review** completed the same
session (`7b595e72-226f-4264-892d-f212eca1e048`) via `local/gemma-4-e4b-it`.
Attempt 1 retained `pi_durable_model_failed`; attempt 2 completed. The
report cited the original draft SHA-256
`8186b9e7e0282085739f269a28c3d07a123250c83f5143cc618c5a715aa5371e`
and showed the older-draft notice alongside the contributor's saved edit.
Playwright passed in 2.2 minutes.

Risk and uncertainty: desktop Playwright (`story-review.spec.ts`, `--grep
'unknown implementation safeguards'`) passed in 1.5 minutes with the
Product-only `local/gemma-4-e4b-it` profile via Pi Durable. Reloading
`/workspaces/0cc66e41-c164-4597-a471-fee5d05a7b47/sessions/e88de9be-1b89-458b-9bae-3c82a9733f2f`'s
report showed a potential duplicate refund, quoting the draft's instruction
to resubmit without checking the first result. In a separate section it
asked whether the refund API handles retries idempotently, citing the
profile's lack of application code access. The report contained no affected
files or code revision. Saved draft SHA-256:
`d396eab355677511233f741bdda39aada846e329f6cfcafe13f261a7cc70b72e`.

Protected story publication: desktop Playwright (`story-review.spec.ts`,
`--grep 'publishes only after protected review'`) passed in 1.4 minutes.
Session `4b60f9e4-aab5-4e55-90f0-baab5d21a550` used local `gemma-4-e4b-it`
via Pi Durable to identify the missing email receipt criterion. A Product
contributor reloaded the report, added that finding to the existing story,
saved, checked the Git diff and requested Forgejo review. The proposed head
matched the preview. Forgejo rejected the author's preapproval merge (405).
After a separate reviewer approved the exact head, `main` still held the
original story at `b7136688a99d0541ca809b489d9a603527b57ef3`. Only after
merge did the story match the preview at `a8f7508b1876d89ce4232b1b057e04df41227616`.

Affected symbol: the desktop `story-review.spec.ts` case “a reloaded story
review opens the affected symbol at its pinned implementation line” passed
in 1.8 minutes. Session `7cb9fd88-8fc9-45bb-be9a-9e310a5b2dc3` used
`local/gemma-4-e4b-it` via Pi Durable and cited `src/refund.ts:2` for the
requested change to `remainingBalance`. After reload, clicking the link
showed the original `return paid - refunded;` implementation at commit
`953214855dcb62cf77cfb06db2afb50982182de3`, although the fixture's later
Git commit replaced the function. The model selected the right function
but described zero as a “ceiling”; the story actually specifies a floor.

Design conflict: desktop Playwright (`story-review.spec.ts`, `--grep
'human-confirmed object'`) passed in 1.6 minutes against local
`gemma-4-e4b-it`. The contributor linked a board on the canonical story,
then the fixture advanced the source. The saved draft said never to ask
for confirmation. After reload, session `83be0b16-7cb0-40c5-90a6-a7c9ec2cfa09`
cited the accepted “Confirmation required before issuing a refund” board.
The contributor followed the citation to snapshot
`4503eda1-fef5-41cc-a421-f7b134737c9a`, object
`5871af66-f9fb-4a4f-b771-3a231c9fd623`; the finding retained the mapping's
Git revision `102bbc36beea5338d96ed39172282f1404ad24e2`. The source used
seeded snapshot metadata, not a live Penpot connection. The finding
concerned the board title; it did not establish how the screen behaves.

Story report evidence: the desktop `story-review.spec.ts` case “reload a
story review with a cited acceptance gap and requirement conflict” passed in
1.3 minutes using `local/gemma-4-e4b-it` and Pi Durable. After reload,
session `59506452-1011-4a61-9a29-78263359ac2a` identified the missing
criterion for sending a receipt and the contradiction between mandatory
$100 approval and the $50 cumulative limit. Both findings quoted the
saved draft (`309f5a900cd5bce8398f6188f99bc67cae7276b4c92aaa0b1121d272105b1af1`).
The conflict also quoted `context/product/requirements/refunds.md` at
`387cae060a129f932dd942d50181af44c3c17cca`. This case verifies those
two findings only, not design conflicts or affected symbols.

Product-only review: `pnpm exec playwright test story-review.spec.ts
--project=desktop --grep 'Product-only profile' --retries=0` passed in 4.4
minutes against the real local llama.cpp provider (`gemma-4-e4b-it`) via Pi
Durable 1.6.1. Session `4b18360e-d257-4a87-b682-853fd3321b17` retained
context `9d04a85b11425f6a8e4ca9bf64346d0eed3d4c14` and draft SHA-256
`eab4236ca55fef14346f48525f4f73b9854e8eee4b646356f084775fca0741aa`.
The application index contained `src/refund.ts`; the retained model input
contained neither its path, its implementation nor its commit. The report
had zero code excerpts, no affected files and an explicit profile-scope
note. Reload did not falsely flag the excluded code index as changed. The
contributor edited the acceptance criteria, saved and reloaded the change,
and saw the older-draft notice on the retained review.

Linked-story acceptance: `pnpm exec playwright test story-review.spec.ts
--project=desktop --retries=0` passed in 3.2 minutes. A Product contributor
used **New story** on the workspace overview, selected `partial-refunds` and
saved. An unsaved description disabled **Review with AI**. Reload restored
the saved description. The normal worker completed a real `local/gemma-4-e4b-it`
turn through `pi-durable-1.6.1`; no scripted provider was used. After reload,
**Review inputs** showed the parent ID, path, pinned context revision and
the reviewed parent excerpt. The retained instruction excluded the unsaved
alternative. This run checked input binding; it did not publish the story.

- Draft: `/workspaces/ff64a197-808b-4615-b356-7f4376b708bc/drafts/9116318e-8301-49d6-b428-c87eba11da65`
- Session: `/workspaces/ff64a197-808b-4615-b356-7f4376b708bc/sessions/b51b8454-02a6-44d0-a15a-4568e3c5830c`
- Draft SHA-256: `03387567ea026d247cde2f047847942df851ac8c84fad83ba25bc0d98ecc5703`
- Base and context commit: `b3102c90c620e5f314eb59ce37707c71f06f786b`
- Application commit: `9ae7569f0b115f92af454fba8e3ae233bdb1ecdd`

2026-11-29: Saved-story validation now queues an analysis session under
`product.use`. PostgreSQL retains the prompt, scoped evidence, attempt, events
and Pi Durable checkpoint. The API integration test exits a worker process after
the model turn but before report commit. A fresh process finishes the queued
operation; the scripted provider sees exactly one call. The same test covers a
Product contributor cancelling a queued review and retrying invalid citations.

The browser also exercised the normal worker with the local llama.cpp
`gemma-4-e4b-it` model, Pi Durable 1.6.1, and seeded repository inputs. Draft
`/workspaces/b5795e25-3ae9-4562-a355-00e00fdc5a72/drafts/7c192776-cb53-4a3f-89aa-87b835b6c58f`
returned session `ecbaf1a8-7050-4b22-9067-29239e83f154` and input SHA-256
`11ae72fac98a14de95c7286ea14aaf02f0bf90720dbb441800c7482c3ee2e37f`.
Code revision was `bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb`, draft base
`aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa`; no context index was available.
Desktop/light and narrow/dark reloads retained the report. The reviewer opened
the `src/refund.ts` excerpt, added a recommendation, undid it, added it again
and saved. Reload showed the edited draft and stale-review notice. Publication
of this first AI-assisted draft was not exercised.

In a second run, session `19bba170-a6a5-443d-aad0-e8de7c894167` reviewed
the same content hash and model against a real disposable Git context base
`d9a23c29af241368dbe2f5a783f7ec6c946993bf`. The Product contributor
applied a recommendation through the editor. **Check changes** initially
rejected the draft because its owner and description were missing. After a
human supplied those fields and saved, the preview had zero errors. **Publish
story** returned 202, the worker published through the runner, and the browser
showed **Changes published**. Reading `context/product/stories/refund.md` from
Git revision `04fbdd65ef5d9ab0563a65bb79ac0aebcde36326` matched the preview
byte-for-byte and included the accepted recommendation.

### 2026-09-18: AI readiness assessment

Real AI story validation is blocked. The request to finish the workflow "ideally with AI workflow too" cannot be delivered now through the approved pipeline by documentation alone. This assessment is complete; ticket 04 is not. Its status remains `ready-for-agent` to describe specified work, with every acceptance checkbox unchecked.

Inputs were current repository code, tickets, the story spec, recorded demo evidence, and read-only Git history at `d3d9c5d`. Story authoring 01 and discovery/revision 02 are committed as `2ee286a` and `d3d9c5d`. Retained human-workflow verification and the visible product-owner guide remain ongoing under [03](03-verify-retained-po-workflow.md), handled separately. They do not require AI readiness.

Source findings:

- [`apps/worker/src/worker.ts`](../../../apps/worker/src/worker.ts), lines 3 and 24, imports and unconditionally selects `createDeterministicCommandAnalysisAdapter()`. The worker manifest has no Pi Durable/model SDK dependency; the application TypeScript and package manifests contain no Pi Durable/provider integration or model-credential configuration. Existing signing and repository credentials do not provide a model adapter. Adding a credential cannot turn this deterministic worker into real AI.
- [`docs/local-demo.md`](../../../docs/local-demo.md), lines 65–69, records that the demo has no isolated command runtime and offers no live model analysis. Its retained denial/continuation example at lines 85–90 completed deterministic analysis without executing a command. This is recorded deployment evidence, not a fresh runtime probe in this assessment.
- [`apps/runner/src/command-host-runtime.ts`](../../../apps/runner/src/command-host-runtime.ts), lines 60–73, requires `RUNNER_ROOTLESS_SOCKET`, `RUNNER_POOL_CONFIG`, `RUNNER_WORKSPACE_ROOT`, `RUNNER_SOURCE_ROOT`, `RUNNER_COMMAND_IMAGE`, result storage, matching inventory, and engine activation. Missing settings cannot qualify execution. Current wiring uses Podman; the historical Docker wording in parent 14 does not establish present runtime qualification.

The actual dependency chain remains parent [14](../../product-context-platform/issues/14-approve-execute-isolated-command.md) → [15](../../product-context-platform/issues/15-control-network-secret-access.md) → [16](../../product-context-platform/issues/16-run-pi-durable-pinned-repositories.md) → [17](../../product-context-platform/issues/17-validate-feature-proposal.md) → story 04. Parent 14 has substantial runtime software but outstanding physical qualification. Its latest 2026-09-15 comment records an approved storage-broker direction with implementation and physical qualification still pending. Parents 15, 16, and 17 retain wholly unchecked acceptance and no implemented scoped network/secret access, real Pi Durable integration, or Product proposal-validation workflow. Parent 16 also depends on parent [08](../../product-context-platform/issues/08-publish-forgejo-context-review.md), which is completed. Story 01 is satisfied; parent 17 is the remaining direct pipeline blocker. Parents 14–16 are transitive prerequisites. Story 02 and 03 do not gate 04.

The permission gap needs deliberate implementation in the future validation action. The requester has `product.use`, not engineering session-mutation authority. [`apps/api/src/app.ts`](../../../apps/api/src/app.ts), lines 1717–1749, currently authorizes session creation and queued work with `engineering.use`; [`docs/local-demo.md`](../../../docs/local-demo.md), lines 83–84, records the Product contributor's session-access denial. Product validation must explicitly authorize the requester, bind the saved story input and source pins, and carry controlled authority through session execution and retry. Granting broad engineering permissions or reusing the engineering route without that policy work would not satisfy this ticket.

AI implementation and real acceptance can proceed after the parent dependencies land and the runtime is qualified. Completion then requires an actual configured Pi Durable/provider browser run, retained session reload, evidence inspection, model/provider identity, source revisions and saved-content identity, followed by normal draft review for accepted findings. A parallel provider client, credential bypass, disabled button, canned answer, or deterministic session cannot count as completion. Prioritize finishing the human-visible guide under 03 while this blocker remains explicit.

This assessment used no secret values, personal Pi Durable configuration, harness keys, deployed environment inspection, localhost requests, or provider contact. No tests, runtime changes, or commits were made. Only this ticket comment was added; parent issues were read as evidence.

2026-09-18 UTC: Tickets 01–03 now have committed implementation or final verified follow-up, including real PO browser authoring and both publication policies. Human story authoring is usable independently of this ticket. Parent 17 remains the direct blocker, with 14–16 upstream; no real model adapter, scoped provider access or qualified execution was added by the authoring work. All AI acceptance checkboxes remain open. This recorded blocker is the stopping point for the user's optional AI request under the approved pipeline, not a claim that deterministic validation is AI.

2026-11-29: The existing saved-draft review ran through the production browser and Pi Durable 1.6.1 against a local llama.cpp provider (`gemma-4-e4b-it`). On the disposable acceptance deployment, the draft URL was `/workspaces/290b7a2a-17c0-4bdd-9fbe-3c609c4d71d5/drafts/65497fa8-d84b-456b-8c7b-5162cc0ed944`. Session `66eb8178-ea05-4b18-8b8d-dc9789b2ec6e` reviewed content SHA-256 `11ae72fac98a14de95c7286ea14aaf02f0bf90720dbb441800c7482c3ee2e37f` against fixture base `aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa` and code revision `bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb`. The only indexed excerpt, `src/refund.ts`, accepted a payment ID and amount. The report cited that file and asked how to handle a refund that exceeds the original payment. PostgreSQL retained the report; desktop/light and narrow/dark browser reloads showed the same summary and session ID.

The acceptance used a real model and seeded repository evidence. `pnpm check`, `pnpm build`, and the PostgreSQL-backed API suite passed (89 tests; one physical-pilot test skipped). The report is retained after completion, but execution still uses a request-local journal. Shared proposal session handling, interruption, cancellation and publication acceptance remain open.

On a subsequent browser run, Pi Durable 1.6.1 and local `gemma-4-e4b-it` reviewed the same fixture inputs in session `e17d49e1-cd75-4ce4-bad0-b3207d05bd8e` on `/workspaces/2c67fb03-b5ee-432b-9d59-da4670e89e13/drafts/6eea19e6-9463-4b53-930e-79dacb4d88ae`. Desktop/light and narrow/dark reloads retained the result. The reviewer opened the exact supplied `src/refund.ts` excerpt, inserted a recommendation, removed it, inserted it again, and saved through the normal draft editor. Reload retained the change and marked the report stale. No publication was attempted.
