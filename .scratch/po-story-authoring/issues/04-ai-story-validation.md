# 04: Validate stories with actual AI

**What to build:** A product contributor can request real evidence-backed story validation, follow the persisted session, inspect feasibility and acceptance-criteria findings, and promote accepted changes through normal draft review.

**Blocked by:** [01: Create and publish a Product story](01-create-publish-product-story.md); parent [17: Validate a feature proposal](../../product-context-platform/issues/17-validate-feature-proposal.md).

**Status:** ready-for-agent

## Acceptance criteria

- [ ] Product story detail or a saved story draft offers validation through the existing proposal-validation session pipeline. The input identifies the story, saved content hash/base revision where applicable, optional parent feature, and pinned available context/code sources. Unsaved browser values are not silently analyzed as saved content.
- [ ] The actual configured Pi Durable adapter runs through established isolated execution and scoped network/secret policy. No parallel provider client, credential backdoor, policy bypass, or canned answer substitutes for this pipeline.
- [ ] The report covers feasibility, affected code/symbols, acceptance-criteria gaps, requirement/design conflicts, risks, evidence coverage, and uncertainty. It exposes model, provider, adapter, session identity, input revisions/content identity, and timestamps with inspectable evidence references.
- [ ] Missing optional design context and unavailable sources are explicit. Draft or repository movement marks results stale for the current proposal. Permission denial, unavailable runtime/provider, failure, cancellation, retry, durable progress, and reload are represented by real session state while manual authoring remains usable.
- [ ] Human-confirmed and agent-discovered relationships remain distinguishable. Applying a finding creates or updates a normal draft for preview and policy-controlled publication/review; AI never makes its own findings authoritative.
- [ ] Shared-contract and API/session tests cover story origins, input binding, permissions, stale evidence, malformed/unsupported claims, failure, and replay. Deterministic adapter tests are labeled as orchestration tests.
- [ ] Run an actual configured Pi Durable/provider validation through the browser, reload its retained session, inspect report evidence against pinned sources, and record model/provider, session URL, revisions/content hash, commands, and results. Preserve evidence without exposing secrets. Mocked or deterministic execution cannot satisfy this criterion.
- [ ] Update product-owner usage and acceptance documentation with the real result and remaining limitations. Complete this ticket only when the actual pipeline run has passed; otherwise retain explicit blocker notes and unchecked real-run acceptance.

## Dependency status

At specification time, parent [14: isolated commands](../../product-context-platform/issues/14-approve-execute-isolated-command.md) is partially implemented with runtime qualification outstanding. Parent [15: network/secrets](../../product-context-platform/issues/15-control-network-secret-access.md), [16: real Pi Durable](../../product-context-platform/issues/16-run-pi-durable-pinned-repositories.md), and [17: proposal validation](../../product-context-platform/issues/17-validate-feature-proposal.md) remain `ready-for-agent` with unchecked acceptance. Their blocking chain is 14 → 15 → 16 → 17 → this ticket. Parent 16's review dependency 08 is already completed.

Only parent 17 is a direct pipeline blocker here; 14–16 are transitive prerequisites, not independent story-authoring blockers. Tickets 02 and 03 do not gate this integration once 01 and the parent pipeline are complete. Independent research and contract refinement may proceed now and refine this ticket as the parent pipeline lands, without changing parent issues or claiming runtime readiness.

## Implementation decisions

Follow the [spec](../spec.md). Add story targeting to the existing future proposal-validation contracts rather than implement the parent pipeline inside this ticket. Triage readiness describes the approved work, not completion or current runtime availability.

## Comments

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
