# Signed command source preparation

**Date:** 2026-09-07
**Issue:** `.scratch/product-context-platform/issues/14-approve-execute-isolated-command.md`
**Status:** Approved and implemented on 2026-09-07. Source-preparation tests and independent review passed. Concrete rootless runtime and real isolation acceptance remain outside this addendum's implementation.

## Purpose and scope

This addendum to the [isolated-command design](2026-09-05-isolated-command-approval-design.md) connects recorded command source pins to runner-owned, exact Git bases. The worker delivers repository access through a separate signed preparation operation. Execution requests remain credential-free, and preparation never grants sandbox-launch authority.

At design time, the implementation had signed execution and cancellation, durable reviews and continuation, and injected runtime interfaces, but no authenticated pin-to-checkout resolver or concrete rootless runtime. This document specifies the source-preparation boundary, not a claim that sandbox execution works.

Included work is descriptor persistence and independent verification, signed credential delivery, sanitized source materialization, publication and cleanup, and worker recovery integration. Rootless Docker implementation, quota leases, the supervisor image, host provisioning, network or secret grants to commands, and real isolation acceptance remain separate work under the parent design.

## Agreed decisions

- Freeze credential-free repository descriptors from PostgreSQL provenance at authoritative execution start.
- Independently verify descriptors before repository access. A worker signature alone cannot prove that a URL belongs to a source pin.
- Keep the existing execution-verification route and wire contract, and the execution request body, unchanged. Verification additionally rejects failed preparation targets.
- Sign the complete preparation request, including transient credentials, but never persist its raw body.
- Rotate credentials through a new persisted delivery identity for the same immutable preparation target. Changed-body retries remain conflicts.
- Preserve exact tracked content, executable bits, and symlinks; remove platform-generated credential and private-path metadata.
- Allow unavailable context with no context mount. Unavailable application code produces `source_unavailable`, never a fabricated empty repository.
- Recover existing sandboxes and receipts without requiring source preparation or repository credentials.
- Fence late publication on cancellation or revocation and record incomplete cleanup truthfully.
- Keep execution unavailable until the real runtime prerequisites pass.

The rejected alternative was storing repository access in an encrypted execution-body snapshot. It would simplify byte-identical retries but introduce another persisted secret snapshot and couple credential rotation to execution identity.

## Identity and provenance

One execution has one immutable source descriptor. The descriptor contains its version, workspace, session, attempt, command request and execution identities, and exactly the original `context` and `code` pins in that order. Available entries add a repository URL; unavailable entries add neither URL nor credential. It contains no browser-selected ref, path, mount destination, environment, or cache key.

The descriptor digest is SHA-256 over versioned canonical JSON with fixed object-key order, explicit availability branches, ordered sources, and UTF-8 scalar encoding. Unknown fields are rejected before hashing. URL identity is validated once before persistence, not renormalized on retries.

The authoritative-start transaction freezes the descriptor alongside the existing command and signed execution-body digests. It retains the existing session/repository lock ordering and source-staleness checks. It derives provenance itself rather than accepting a descriptor or digest supplied by the worker:

- Application code must match the completed `applicationIndexRuns` snapshot, including workspace, connection, revision, source generation, and historical URL.
- Context must match the completed `contextIndexRuns` snapshot and a `repositoryRevisions` record for the pinned connection, source generation, and exact revision. Missing or inconsistent historical provenance fails closed; never select an arbitrary revision row.
- Every descriptor entry must equal the command's recorded pin. Current branch heads, current replacement URLs, and pending connection values cannot substitute for historical provenance.

Source movement before authoritative start blocks execution. Movement afterward retains the frozen descriptor and follows the parent's stale-result rule. A published base can still serve that original execution. If it is not published and safe access to the original repository is no longer available, preparation fails rather than following the replacement repository.

Persist one preparation target per execution, with descriptor JSON/digest, preparation state, deadline, attempt budget, and timestamps. Persist delivery rows with unique request operation IDs, execution identity, descriptor digest, exact signed-body digest, and outcome. Composite ownership constraints must prevent cross-workspace or cross-execution attachment. Neither record stores decrypted credentials or raw preparation bodies.

## Signed delivery and independent verification

Add `POST /commands/executions/:executionOperationId/prepare`. It requires the existing runner bearer token and signature protocol, including freshness, key ID, method, exact route, nonce, body digest, and request/execution/decision identities. Extend the explicit signed-route allowlist; do not relax it for arbitrary routes.

The strict `command-source-preparation-v1` request contains:

- A preparation delivery `requestOperationId`, distinct from execution and cancellation identities.
- `executionOperationId`, `policyDecisionId`, `commandDigest`, and `executionBodyDigest`.
- The credential-free descriptor and its `descriptorDigest`.
- Optional credentials keyed explicitly by source kind and connection identity, with at most one credential for each available source.

Credential fields use the existing repository credential contract. URLs reject embedded credentials, query/fragment credential channels, and unsupported transports. Production preparation uses the existing supported HTTP(S) repository transport rules, not arbitrary Git helpers or local paths. Local repositories are a test-only injected materializer capability, not permission to expose host files through the production request.

Repository fetches also require authenticated encrypted transport outside the trusted deployment boundary. Plain HTTP is limited to explicitly configured trusted internal repository origins, not arbitrary URLs accepted from a request. Scope fetch authorization to the approved repository destination; reject redirects for preparation fetches and never allow an HTTPS downgrade. Do not inherit the generic Git helper's unscoped authorization header or ambient proxy/configuration behavior.

Add `POST /api/internal/command-policy-decisions/:decisionId/verify-preparation`, protected by the existing separate runner-verification credential and its cookie/Origin rejection. It accepts the execution identity, delivery identity, command digest, execution-body digest, descriptor digest, and preparation signed-body digest. In a read-only transaction it checks those values against the independently derived descriptor and recorded delivery, current authority, cancellation state, and immutable execution binding. It returns only `{ verified: true, verificationDigest }` or non-describing denial. It never returns repository access information.

The runner validates and hashes the actual descriptor received before verification. It cannot validate a supplied hash while using different URL fields. Verification must succeed before any repository access, including reuse of a private mirror. Source preparation does not set the execution launch-grant field. Fresh sandbox creation still requires execution verification through its unchanged route and wire contract, including the new failed-preparation check, and runtime launch fencing.

## Credentials and rotation

The worker selects encrypted credentials only from a connection still associated with the frozen repository identity. Selection validates workspace, connection, and source generation/URL association under database locks. Decryption happens outside the transaction. Never send a replacement repository's credential to the historical URL, and never use a pending replacement credential.

For each delivery the worker constructs a deterministic body, persists its digest and request identity before sending, then signs those bytes. Transport retries with unchanged credentials reconstruct the same body and use the same request identity with fresh timestamps and nonces. Concurrent workers select the same recorded delivery for the same body under the execution lock. Changed credentials produce a new delivery identity, not a mutation of an existing request. All deliveries converge on one execution/descriptor target and share its retry budget and cancellation fences.

After a crash, if the old body cannot be reconstructed from safely associated current credentials, do not recreate old secrets or change its digest. Recover any existing execution/preparation first; if another credential delivery is needed, persist a new identity. Rotation never changes the execution request, consumes approval again, or restarts a command.

Credential rejection is a delivery failure eligible for bounded replacement, not an immediate terminal preparation-target failure. Serialize target transitions under the execution lock. A delayed failure from an obsolete delivery cannot overwrite a prepared target or a newer successful delivery. Cancellation, revocation, invalid immutable provenance, and an already committed target-terminal fence still prohibit publication or fresh launch. Rotations do not extend the shared deadline or retry budget.

The runner stores delivery identities, hashes, verification metadata, descriptor, publication manifest, results, and fences. It must not use the current raw-body SQLite journal insertion for preparation. No decrypted credentials may enter SQLite or its WAL, outbox payloads, audit/SSE records, receipts, logs, Git metadata, staged bases, or result objects. Existing encrypted connection storage is unchanged. Bound and sanitize repository errors before persistence or display; never retain raw Git stderr in command audit records.

HMAC provides integrity, not confidentiality. Credential-bearing requests stay on the trusted internal deployment network; any hop outside that boundary requires authenticated encrypted transport. They must not be exposed through public proxies or request-body logging.

## Exact and sanitized materialization

Use a dedicated command-source mirror namespace with identity derived from workspace, connection, source generation, and URL. Do not treat the existing URL-shared generic mirror as a workspace boundary. Use cross-process locks for every writer of a given mirror and for execution-scoped publication. Process-local promise locks alone are insufficient. Materialize sources sequentially or acquire multiple locks in a deterministic order.

Build bases in unpublished operation-owned staging, outside private mirrors and runner state. Fetch and verify the exact recorded commit; branch movement cannot alter the selected revision. Support the accepted 40- and 64-character object ID formats using the matching Git object format, or return a stable unsupported-format failure without substituting a commit.

Each base is a self-contained Git repository, sufficient for the parent's allowed Git commands and cloning the application workspace. Preserve reachable commit history needed by Git operations rather than replacing the base with an indexer's filtered file snapshot. Do not initialize or fetch submodules, run Git LFS helpers, or execute repository-controlled filters during preparation. Gitlinks and committed pointer files remain as recorded.

Use an explicit Git environment and controlled empty templates/configuration. Disable ambient hooks, credential helpers, filters, external diff/text conversion, and inherited Git configuration. Transport credentials exist only for the required fetch process. The published repository must have no remote access configuration, credentials, private `FETCH_HEAD` paths, alternates, linked-worktree pointers, hooks from templates, or dependency on private mirror storage.

Preserve all tracked content and executable-file semantics. Preserve symlinks as links, including their recorded targets, but do not follow them during host-side checkout validation, publication, permissions changes, or cleanup. A checkout or cleanup that cannot enforce this containment fails. Read-only file modes supplement, not replace, the runtime's read-only mounts.

Verify HEAD, index/worktree correspondence, object self-containment, and metadata sanitization before publication. Flush completed files and a versioned manifest, then atomically publish under the execution lock and durably record publication. The manifest binds execution, descriptor, source kinds, revisions, and private source locations. Responses never expose those locations. Recovery reconciles directory publication and journal state rather than accepting directory existence as proof of readiness.

Sanitization excludes platform-injected secrets and host metadata. It does not remove arbitrary secrets committed by repository authors, which would contradict exact content and commit identity. Source content must never be copied into audit metadata.

## Receipts and execution integration

A strict `command-source-preparation-result-v1` receipt binds the delivery and execution identities, command digest, execution-body digest, descriptor digest, preparation body digest, verification digest, and prepared source kinds/revisions. `prepared` means every required base passed verification and was durably published. No URL, credential, host path, mount path, or mirror key is returned. Omitted context is explicit in the receipt.

Worker retries must not unconditionally prepare before calling the execution endpoint. Extend execution responses with a nonterminal `command-preparation-required-v1` response bound to execution, command digest, and signed execution-body digest. The runner returns it only after checking cached terminal responses, existing runtime history, and cancellation/revocation fences, and determining that fresh creation needs preparation. It neither launches a sandbox nor caches the response as a terminal result. Ambiguous runtime history remains retryable, not a preparation request or proof that nothing started.

This requires extending the runtime interface with authoritative, non-launching reconciliation that distinguishes existing execution history, safely creatable operations, and unknown history. Reconciliation uses the same durable operation records and lock as launch. A safely creatable outcome reports historical absence without setting a permanent launch fence; it is not permission to launch later without rechecking the lock, authority, and fences. Existing `recover() === null` cannot supply this proof, and `fenceStart()` cannot be repurposed because its no-start proof permanently prohibits launch. Concrete method and result names belong in the implementation plan.

The worker then delivers preparation, validates its receipt, and retries the unchanged execution request with a fresh signature. If preparation already exists, it is reconciled rather than fetched again. Before fresh allocation the runner requires the exact prepared descriptor, rechecks execution authority, and enters the existing runtime launch lock. An existing sandbox or terminal receipt bypasses preparation even if credentials are gone or execution readiness is false.

The wire response additions require shared contract and consumer updates together; they do not change the credential-free execution request or its digest. Preparation failure must not manufacture a `command-result-v1` runtime provenance, exit code, stdout, or sandbox cleanup claim.

## Failure, cancellation, and cleanup

Missing application code produces `source_unavailable`; unavailable context produces no mount and is not an error. Invalid provenance, permanent verification denial, unsafe materialization, and exhausted retries produce distinct stable, sanitized failure reasons. Transient verification/transport failures remain retryable within the preparation budget. The implementation plan must preserve bounded retries already selected for command jobs and add a persisted preparation deadline, so process restarts and credential rotation cannot reset the budget. Exact operational timeout/capacity defaults must be stated in that plan before implementation, not inherited accidentally from an unbounded Git process.

Permanent preparation failure or retry exhaustion first durably fences further preparation and future launch, then reconciles execution history. Only authoritative runtime `not_started` proof permits terminalizing a never-started command. `recover() === null`, absent output, a missing manifest, or a saved verification digest is not such proof. Existing sandbox history instead follows result collection with its original attestation; uncertain history stays visibly pending reconciliation.

Worker-detected failures, including credential unavailability before delivery, have a credential-free signed reconciliation path: `POST /commands/executions/:executionOperationId/prepare/fail`. Its separately persisted request identity binds the execution, policy decision, command and execution-body digests, descriptor digest, and stable failure reason. The worker first commits the preparation-target failure and reconciliation outbox entry. Both preparation and fresh-execution verification then deny that target; their existing response shapes remain unchanged. Under the execution lock the runner persists the preparation failure fence, calls runtime `fenceStart`, and either establishes no-start, collects existing history, or returns a pending reconciliation outcome. This action is not user cancellation and must not suppress an otherwise valid failure continuation. Its signatures, nonce rejection, retries, identity conflicts, and sanitized outcome contracts follow the same rules as other signed actions.

If the runner is unreachable, PostgreSQL retains an explicit preparation failure with pending reconciliation and cleanup, and durable reconciliation continues independently of the exhausted preparation job. No timeout alone authorizes a no-start claim. A cached grant cannot override the runner's failure fence, and any fresh allocation must reverify against the failed target. The execution only becomes terminal after authoritative reconciliation; the API must expose the pending failure rather than present it as unexplained running work. A delayed delivery failure cannot schedule this target-failure action after prepared success; competing success and target failure serialize in PostgreSQL.

Extend the never-started outcome/receipt contracts to carry preparation failure reasons and separate source-cleanup state without asserting sandbox activity. Worker terminalization writes command/execution state, ordered events, audit, and the continuation outbox atomically. Cancellation queues no continuation. Post-start staleness follows the parent's failed-session rule. Retry exhaustion cannot leave a command silently `running` after the queue has stopped retrying; durable reconciliation must still own ambiguous outcomes and cleanup.

Cancellation and revocation share an execution-scoped durable fence with publication and launch. Check it before fetching and again while holding the publication lock. A fetch already in flight may finish, but it cannot publish after the fence. New credential deliveries cannot bypass it. The materializer cleans partial staging without following symlinks.

Prepared bases remain retained while an execution may need them. Runtime collection owns release after a started sandbox is gone; preparation cleanup must not delete a mounted source. After authoritative no-start fencing, preparation cleanup owns both partial staging and published-but-never-mounted bases, including cancellation after publication and restart reconciliation. Record source cleanup as pending, completed, or failed, and retry it under the same execution identity. Failed cleanup quarantines the affected source path, preventing reuse. It must remain visible even when command failure is already terminal.

Private mirror and staging disk consumption is separate from the 1 GiB execution workspace quota. Preparation requires bounded Git commands, capacity checks, and operation cleanup. It cannot claim that the runtime workspace quota bounds the runner's fetch or staging storage.

## Approved test seams

Use red-green cycles at these agreed public boundaries:

| Seam                                              | Required cases                                                                                                                                                                                                                                                                                                                           |
| ------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Shared contracts and signatures                   | Strict descriptors/receipts; pin equality; unavailable sources; URL and authority-field rejection; credential/body mutation; exact route/identity binding; freshness, key rotation, and replay rejection                                                                                                                                 |
| PostgreSQL authority and API verification         | Snapshot-to-generation/URL provenance; wrong-workspace rejection; descriptor immutability; movement around authoritative start; cancellation and lost access; delivery persistence and rotation; non-describing denials                                                                                                                  |
| Worker orchestration with injected runner         | Preparation only before fresh launch; denied/waiting commands inert; duplicate and lost responses; rotation and obsolete delivery failure; bounded exhaustion; pre-delivery failures and unreachable-runner reconciliation; terminal events/outbox; sandbox and receipt recovery without credentials                                     |
| Runner HTTP and durable state                     | Restart and multiple instances; changed-body conflicts; authoritative fresh-launch reconciliation; atomic publication recovery; cancellation/revocation before and during fetch; late-publication fencing; signed failure fencing; no inferred no-start state; permanent versus transient denial; published-but-unused cleanup ownership |
| Materializer with real temporary Git repositories | Exact commits despite moved branches; object formats; history; executable bits and symlinks; no host traversal; clean Git metadata; self-contained bases; mirror isolation/locking; partial failure cleanup                                                                                                                              |

Secret-exclusion assertions cover SQLite including WAL, generated Git metadata, responses, captured logs/errors, outbox, audit, SSE, and receipts. Repository-authored content is distinguished from injected test credentials. Repository transport tests reject redirects, HTTPS downgrade, unapproved plaintext origins, and credentials sent to another destination. Use barrier-controlled fakes for races rather than sleep-based assertions. Existing browser approval/replay tests remain regression coverage; no new browser authority fields are introduced.

Run typechecking and individual test files during implementation. Run the full suite at the end with PostgreSQL and object storage enabled, then review against this addendum and the parent design. Real rootless tests must separately prove exact read-only mounts, no private-parent or credential access, cancellation, restart recovery, and cleanup. Local Git and injected-runtime tests cannot satisfy that isolation gate.

## Implementation references and review gate

- `packages/commands/src/execution.ts`: authoritative start and verification.
- `packages/commands/src/protocol.ts`: strict route-bound signing.
- `packages/contracts/src/command-execution.ts`: execution/receipt contract additions.
- `apps/api/src/command-verification.ts`: runner-only verification authentication.
- `apps/worker/src/commands.ts`: recovery-first execution orchestration.
- `apps/runner/src/commands.ts`: private journal, recovery, revocation, and launch fencing.
- `apps/runner/src/app.ts`: existing Git helpers; extraction must not weaken repository operations.
- `packages/database/src/schema.ts`: descriptor/delivery persistence and provenance constraints.

The user approved this written addendum for implementation on 2026-09-07 and requested the [implementation plan](../plans/2026-09-07-command-source-preparation.md) before parent delegation. That plan defines bounded preparation defaults, failure/reconciliation scheduling, interface transitions, publication races, and file ownership. Implementation can proceed at the approved seams after the parent assigns the work. Nothing in this document authorizes host storage formatting, rootful Docker substitution, or bypassing unavailable execution capabilities.
