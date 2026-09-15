# 04: Validate stories with actual AI

**What to build:** A product contributor can request real evidence-backed story validation, follow the persisted session, inspect feasibility and acceptance-criteria findings, and promote accepted changes through normal draft review.

**Blocked by:** [01: Create and publish a Product story](01-create-publish-product-story.md); parent [17: Validate a feature proposal](../../product-context-platform/issues/17-validate-feature-proposal.md).

**Status:** ready-for-agent

## Acceptance criteria

- [ ] Product story detail or a saved story draft offers validation through the existing proposal-validation session pipeline. The input identifies the story, saved content hash/base revision where applicable, optional parent feature, and pinned available context/code sources. Unsaved browser values are not silently analyzed as saved content.
- [ ] The actual configured OpenCode adapter runs through established isolated execution and scoped network/secret policy. No parallel provider client, credential backdoor, policy bypass, or canned answer substitutes for this pipeline.
- [ ] The report covers feasibility, affected code/symbols, acceptance-criteria gaps, requirement/design conflicts, risks, evidence coverage, and uncertainty. It exposes model, provider, adapter, session identity, input revisions/content identity, and timestamps with inspectable evidence references.
- [ ] Missing optional design context and unavailable sources are explicit. Draft or repository movement marks results stale for the current proposal. Permission denial, unavailable runtime/provider, failure, cancellation, retry, durable progress, and reload are represented by real session state while manual authoring remains usable.
- [ ] Human-confirmed and agent-discovered relationships remain distinguishable. Applying a finding creates or updates a normal draft for preview and policy-controlled publication/review; AI never makes its own findings authoritative.
- [ ] Shared-contract and API/session tests cover story origins, input binding, permissions, stale evidence, malformed/unsupported claims, failure, and replay. Deterministic adapter tests are labeled as orchestration tests.
- [ ] Run an actual configured OpenCode/provider validation through the browser, reload its retained session, inspect report evidence against pinned sources, and record model/provider, session URL, revisions/content hash, commands, and results. Preserve evidence without exposing secrets. Mocked or deterministic execution cannot satisfy this criterion.
- [ ] Update product-owner usage and acceptance documentation with the real result and remaining limitations. Complete this ticket only when the actual pipeline run has passed; otherwise retain explicit blocker notes and unchecked real-run acceptance.

## Dependency status

At specification time, parent [14: isolated commands](../../product-context-platform/issues/14-approve-execute-isolated-command.md) is partially implemented with runtime qualification outstanding. Parent [15: network/secrets](../../product-context-platform/issues/15-control-network-secret-access.md), [16: real OpenCode](../../product-context-platform/issues/16-run-opencode-pinned-repositories.md), and [17: proposal validation](../../product-context-platform/issues/17-validate-feature-proposal.md) remain `ready-for-agent` with unchecked acceptance. Their blocking chain is 14 → 15 → 16 → 17 → this ticket. Parent 16's review dependency 08 is already completed.

Only parent 17 is a direct pipeline blocker here; 14–16 are transitive prerequisites, not independent story-authoring blockers. Tickets 02 and 03 do not gate this integration once 01 and the parent pipeline are complete. Independent research and contract refinement may proceed now and refine this ticket as the parent pipeline lands, without changing parent issues or claiming runtime readiness.

## Implementation decisions

Follow the [spec](../spec.md). Add story targeting to the existing future proposal-validation contracts rather than implement the parent pipeline inside this ticket. Triage readiness describes the approved work, not completion or current runtime availability.
