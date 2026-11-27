# Isolated command approval and execution

**Date:** 2026-09-05
**Issue:** `.scratch/product-context-platform/issues/14-approve-execute-isolated-command.md`
**Status:** Approved in conversation

## Purpose

Issue 14 extends a durable analysis session with one policy-checked command cycle. A deterministic agent can request a command, pause without retaining process-local state, receive a human decision when required, and resume from the recorded result. The runner executes approved work in a disposable rootless Docker container and returns a complete, inspectable receipt.

This issue establishes the command trust boundary used by later Pi Durable work. The browser cannot submit runner parameters or grant authority. PostgreSQL records every command, policy decision, review, execution, transition, and audit event before the next effect occurs.

## Scope

Issue 14 includes:

- Strict argv-based command requests from the deterministic agent.
- Deterministic allow, deny, and approval-required policy decisions.
- Fifteen-minute reviews with separation of duties and one-time consumption.
- A durable two-phase agent continuation.
- Signed, replay-resistant worker-to-runner execution and cancellation requests.
- A dedicated systemd-managed rootless Docker service with no access to the host's rootful Docker socket.
- Pinned read-only inputs, an isolated writable application workspace, no network, no secrets, and fixed resource limits.
- Complete bounded stdout, stderr, and diff objects in MinIO with checksums and PostgreSQL metadata.
- Durable command output, changed files, terminal outcomes, cleanup state, session events, and audit history.
- API and web controls for review, cancellation, durable SSE replay, and result inspection.

The following remain out of scope:

- Positive network or secret grants, which belong to issue 15.
- Pi Durable, branches, commits, and pull requests, which belong to issue 16.
- Workspace-configurable command rules or limits.
- Arbitrary shell strings, interactive terminals, and concurrent commands in one session attempt.
- Unbounded output retention.
- General orphan and retention administration, beyond recovering or cleaning an issue 14 execution.

## Decisions

- Commands use a bare executable name, an argument vector, and a traversal-safe relative working directory. Shell command strings are not accepted.
- The agent cannot request environment variables, network, secrets, or resource limits in issue 14.
- Read-only Git commands may run automatically. Known local mutation tools require review. Shells, network clients, container tools, and unknown executables are denied.
- A requester cannot review their own command, even if their workspace role grants `reviews.manage`.
- Approval-required decisions expire after fifteen minutes.
- Source movement blocks commands that have not started. A running command may finish against its immutable pins and its receipt is marked stale.
- The deterministic agent resumes in a second worker job with a durable command outcome. No live iterator waits for a reviewer.
- Complete output is capped and stored in MinIO. PostgreSQL and SSE carry bounded previews, checksums, and object references.
- The reference runtime is a dedicated systemd user service running rootless Docker. The runner receives only that daemon's private Unix socket, never the host's rootful Docker socket. An administrator provisions a separate disk-backed workspace pool with hard per-directory quotas.
- The first fixed limit profile is one CPU, 512 MiB memory, 128 processes, 1 GiB writable workspace, five minutes wall time, 10 MiB each for stdout and stderr, a 20 MiB diff, and 10,000 changed-file records.
- API and SSE previews retain the first and last 32 KiB of each output stream and clearly mark omitted bytes. The MinIO object remains the complete retained output.

## Trust boundaries

The API authenticates users, checks workspace actions, records reviews and cancellation, and exposes receipts. It never invokes Docker or executes commands.

The worker owns durable orchestration. It reloads current workspace access, session state, source pins, command digest, policy decision, and review immediately before scheduling or invoking execution. It signs runner requests.

The runner verifies internal authentication, request signatures, freshness, replay identity, shared contracts, fixed policy fields, and operation idempotency. Before creating a sandbox, it asks a narrow authenticated API endpoint whether the decision ID, command digest, operation ID, pins, limits, and approval consumption match current PostgreSQL records. It cannot create policy decisions or approvals. It is the only application process that can reach the rootless Docker socket.

The execution container receives no platform credentials, runner token, signing key, object-storage credential, database URL, Docker socket, runner cache, repository mirror, or other workspace's files. It receives only explicit read-only source checkouts and its leased writable workspace. The runner cannot configure host quotas, mount filesystems, or use privileged host commands.

## Command identity

The command digest is SHA-256 over a versioned canonical JSON document containing:

- Workspace, analysis session, and attempt IDs.
- Command request ID and generation.
- Executable, ordered arguments, and relative working directory.
- Pinned context and code source kind, availability, connection ID, source generation, snapshot ID, and revision.
- Network mode `none` and an empty secret list.
- The fixed resource-limit profile identifier and values.
- Expected result contract version.

Canonical documents use fixed object keys, UTF-8, JSON scalar encoding, and no insignificant whitespace. Arrays retain order. Unknown fields are rejected before hashing. Any changed argument, directory, pin, limit, network value, secret request, contract version, or generation produces a different digest and invalidates an earlier decision or review.

The command's display string is derived from executable and arguments. It is never authoritative.

For the browser path, phase one deterministically requests `node` with one `-e` argument that uses `node:fs` to write `concord-analysis.txt` in the application workspace. The file content derives only from the task reference and fixed adapter version. This command always matches the approval-required `node` rule. Policy unit tests construct separate read-only Git and denied network-client requests to prove the other outcomes; browser input never selects a hidden policy fixture.

## Policy

`@concord/policy` adds a pure command decision function. It accepts only a validated normalized command and returns the existing three decision classes plus a stable policy version, rule ID, reason, and fixed limits.

Executable names match `^[a-z][a-z0-9._+-]{0,63}$` and contain no path separator. A request has at most 128 arguments, each at most 4,096 UTF-8 bytes and containing no NUL, with at most 32 KiB across executable and arguments. The working directory is `.` or a relative slash-separated path of at most 1,024 bytes whose segments are neither empty, `.` nor `..`.

Initial rules are evaluated in this order:

1. Deny malformed commands, absolute or traversing working directories, network or secret requests, non-fixed limits, executable paths, and arguments that violate contract bounds.
2. Deny shell interpreters, network clients, remote-login tools, container tools, privilege tools, and unknown executables. The initial denied set includes `sh`, `bash`, `dash`, `zsh`, `curl`, `wget`, `ssh`, `scp`, `docker`, `podman`, `sudo`, and `su`.
3. Allow only these read-only Git argv forms without review: `git status --short`; `git diff --no-ext-diff --no-textconv`; `git show --no-ext-diff --no-textconv --stat HEAD`; `git log --oneline -20`; `git grep <pattern>` where the pattern is one non-option argument of at most 256 bytes; and `git ls-files`. The runner fixes `GIT_PAGER=cat` and `GIT_CONFIG_NOSYSTEM=1`. Every other form is handled by the next rules.
4. Require review for `node`, `npm`, `pnpm`, and local Git operations that do not contain remote URLs, remote names, transport options, external-diff options, credential options, or subcommands `clone`, `fetch`, `pull`, `push`, `remote`, `submodule`, or `credential`.
5. Deny everything else.

Policy runs before an executable outbox entry exists. Every outcome is persisted. Denied commands never reach the runner. Issue 15 may later add positive network or secret decisions without changing issue 14 records.

## Persistence

### Command requests

`command_requests` stores workspace, session, attempt, request generation, agent event identity, normalized command, canonical digest, pinned-input digest, status, timestamps, and the requesting user inherited from the session. One attempt may have only one active command in issue 14.

Statuses are `policy_denied`, `waiting_for_approval`, `review_denied`, `review_expired`, `stale`, `execution_queued`, `running`, `completed`, `failed`, `timed_out`, and `cancelled`. Denial, expiry, and staleness are terminal for that command generation but can be consumed by phase two when the session itself remains current. Terminal timestamps and outcome fields use database checks. Composite foreign keys keep command, session, attempt, and workspace identities aligned.

### Policy decisions

`command_policy_decisions` stores the command ID and digest, policy version, rule ID, outcome, stable reason, fixed limits, creation time, and review expiry when the outcome requires approval. A command generation has one immutable decision.

### Reviews

`command_reviews` stores the command and policy-decision IDs, exact command digest, reviewer user ID, `approved` or `denied`, decision time, and optional consuming execution operation and consumption time. A unique command-generation key permits one terminal decision. Checks require consumption fields to be present together and only for an approval.

The approval transaction takes the analysis-session advisory lock and row locks for the command, decision, session, attempt, and reviewer membership. It rejects requester self-review, `now() >= expires_at`, session cancellation, source staleness, digest mismatch, generation mismatch, terminal or reused records, and lost `reviews.manage`. A valid approval creates and binds one execution plus one outbox operation before committing. A denial sets `review_denied` and queues only the second agent phase.

Creating an approval-required decision also writes a delayed `command-review-expire` outbox operation scheduled for `expires_at`. Its idempotent worker takes the same locks. If the command still waits and no review exists, it sets `review_expired`, records event and audit rows, and queues phase two. If approval, denial, cancellation, or staleness won first, the expiry job is inert.

### Executions and artifacts

`command_executions` stores workspace, session, attempt, command, policy decision, optional review, stable operation ID, command and signed-body digests, state, applied limits, runner/runtime provenance, timestamps, exit code or signal, terminal reason, stale flag, bounded stdout and stderr previews, truncation flags, output and diff object references, changed-file metadata, cleanup state, and sanitized errors. Execution states are `queued`, `running`, `completed`, `failed`, `timed_out`, and `cancelled`; cleanup states are `pending`, `completed`, and `failed`.

A zero or nonzero process exit with successfully collected artifacts and cleanup is `completed`; the exit code remains visible. Timeout and cancellation use their matching states. Sandbox, resource, output, collection, upload, changed-file, diff, and cleanup-limit failures use `failed` with a stable terminal reason. If command execution succeeds but cleanup exhausts its same-operation retries, execution and command end as `failed` with reason `cleanup_failed`, while preserving exit code and collected artifacts.

Object references include bucket, key, byte count, media type, and SHA-256 checksum. Object keys derive from workspace, session, command, and execution IDs, not user input. The runner writes objects before returning a terminal result; the worker verifies response contracts and records references. Retries use the same operation identity.

## Session lifecycle

The analysis session and attempt lifecycles add `waiting_for_approval`. The command flow is:

1. Phase one emits a command-request event.
2. The worker validates and persists the request and policy decision.
3. A denied decision records a denial and queues phase two.
4. An allowed decision atomically creates an execution and outbox job.
5. An approval-required decision moves the command, attempt, and session to `waiting_for_approval` and ends the worker job.
6. Reviewer denial records the decision and queues phase two.
7. Reviewer approval consumes the exact authority, creates one execution, returns the attempt and session to `queued`, and writes one outbox job.
8. The execution worker locks the session and both pinned repository connections, rechecks access, policy, review, and current source identity, then commits command, execution, attempt, and session state as `running`. This commit is the authoritative execution start. Source updates serialize after the locked check and therefore count as movement after start. The worker then invokes the runner.
9. A second agent-phase job receives the immutable command outcome and emits final conversation, finding, and lifecycle events.

Every transition writes ordered analysis events and audit records in the same transaction as domain state and outbox changes. Duplicate API calls, outbox dispatch, jobs, runner requests, callbacks, and second-phase delivery create one logical transition.

After the runner reaches a terminal outcome and cleanup finishes or exhausts same-operation retries, one worker transaction stores the receipt, mirrors the execution state to the command, returns the attempt and session to `queued`, and writes the phase-two outbox job. This applies to successful and nonzero exits, timeouts, resource or output limits, sandbox and collection failures, and cleanup failure. The deterministic phase-two adapter emits a final explanation based on that recorded outcome and completes the attempt and session through the existing lifecycle. Policy denial, reviewer denial, and review expiry take the same phase-two path without an execution. Session cancellation instead sets command, attempt, and session to `cancelled` and queues no phase two. Post-start source staleness follows the failure path below.

Cancellation while waiting makes the review unusable and queues no execution. Cancellation while queued prevents runner invocation. Cancellation while running sends a signed cancellation request, preserves available partial output, records one terminal winner against natural exit, and still performs cleanup.

If sources move after the durable `running` transition, the sandbox may finish against its immutable mounts and the result records `stale: true`. The worker does not queue phase two. It marks the analysis session failed with `analysis_sources_stale`, keeps the complete command receipt visible, and requires an explicit new or rebased session. This preserves the parent design's rule that stale analysis cannot continue silently.

## API

Session detail responses add command requests, decisions, reviews, executions, artifacts, changed files, and a command audit timeline. Sensitive internal signatures, object-store credentials, internal endpoints, host paths, and raw runtime errors never appear.

Reviewer endpoints are:

- `POST /api/workspaces/:workspaceId/analysis-sessions/:sessionId/commands/:commandId/approve`
- `POST /api/workspaces/:workspaceId/analysis-sessions/:sessionId/commands/:commandId/deny`

Both require `reviews.manage`, a valid anti-CSRF origin, and an optional review note of at most 1,000 characters. Wrong-workspace and nonmember access remains non-disclosing. Conflicts use stable codes for self-review, expiry, staleness, cancellation, prior decision, digest mismatch, and changed state.

The existing session cancellation endpoint handles waiting, queued, and running commands. Evidence and event streams retain their current workspace-scoped authorization and replay behavior.

## Web application

The session page renders command cards in durable event order. A card shows normalized argv, working directory, policy outcome and rule, digest, fixed limits, pins, expiry, reviewer decision, execution state, bounded output, exit information, changed files, diff and output checksums, stale state, and cleanup result.

Approve and deny controls appear only for `reviews.manage`, never for the requester, and remain server-authoritative. Expired, stale, cancelled, or decided commands have no active controls. Conflict responses refresh the receipt rather than applying optimistic state.

The session status visibly enters `Waiting for approval`. Reload and SSE reconnect reconstruct the same command and event order. Desktop and narrow layouts keep argv, hashes, output, and paths wrap-safe.

## Signed runner protocol

Command execution and cancellation require the existing internal bearer authentication plus these headers:

- Signature version and key ID.
- Unix timestamp.
- Unique nonce.
- Body SHA-256.
- HMAC-SHA-256 signature.

The signature covers version, key ID, method, route, timestamp, nonce, body hash, request operation ID, execution operation ID, and policy-decision ID with unambiguous newline-separated fields. A dedicated `RUNNER_SIGNING_KEY` is separate from `RUNNER_TOKEN` and supports configured key IDs for rotation.

The runner rejects bad authentication, signatures, body hashes, methods, routes, timestamps outside 60 seconds, unknown versions or keys, and every reused nonce. It persists nonce, request operation ID, execution operation ID, action, and request digest records in its private cache. An identical action retry uses a fresh timestamp and nonce, then resumes or returns the existing result. Reusing a request operation ID with a different action or digest returns conflict.

The internal routes are `POST /commands/executions` and `POST /commands/executions/:executionOperationId/cancel`. Both require the signed protocol. An execution request uses its execution operation ID as both identities. A cancellation uses a separately persisted stable cancellation operation ID as its request identity and names the target execution operation ID in the route and body. Retries preserve the action's identity and digest. Runner dependencies expose injectable command-runtime and object-store interfaces so unit tests do not require Docker or MinIO; Compose acceptance uses the real implementations.

Before sandbox creation, the runner calls `POST /api/internal/command-policy-decisions/:decisionId/verify` with the operation ID and complete signed-body digest. This route has a runner-only credential distinct from browser sessions and worker signing material. In one read-only transaction it verifies the command digest, source pins, fixed limits, allow outcome or consumed approval, nonterminal cancellation state, and execution operation. It returns only `{ verified: true, verificationDigest }` or a non-describing denial. The runner includes the verification digest in its result. A worker with a bug or altered payload cannot make the runner execute fields that differ from PostgreSQL.

The signed body carries the immutable command, pins, recorded policy attestation, fixed limits, expected output contract, and object key prefix. The runner verifies that the attestation permits execution and that all issue 14 network and secret fields remain fixed. The runner does not query PostgreSQL or trust browser-provided decisions.

## Rootless execution

The reference deployment uses a dedicated host service account and a systemd-managed rootless Docker user service, not a privileged Docker-in-Docker sidecar. The account has non-overlapping subordinate UID/GID ranges, lingering enabled, and delegated cgroup v2 CPU, memory, and PID controllers. It is not a member of the host's rootful Docker group. The daemon listens only on its private Unix socket, with no TCP listener. Only the runner among Concord's application services receives that socket. The command image is digest-pinned and installed before execution is enabled.

An administrator provisions a dedicated XFS filesystem mounted with project-quota enforcement and a fixed pool of workspace directories. Each directory has its own project ID, inherited project membership, and a hard limit of 1,073,741,824 bytes of allocated filesystem blocks. The limit covers the checkout, Git data, tool caches, temporary files, and all command-created files together. It is not a guarantee of 1 GiB of usable file contents. Quota configuration and pool metadata are administrator-owned; neither the runner nor the execution UID can change them. The reference deployment does not enable quotas on the developer's existing home filesystem or format an existing device automatically.

The runner leases one pool directory per execution using a durable operation-to-slot record and an exclusive lock. Retries recover that same lease. Pool exhaustion leaves the execution queued; it never falls back to an unbounded directory. A slot is not reused until its container is gone, artifacts have been collected or their failure recorded, and cleanup has verified the directory is empty. Cleanup failure quarantines the slot. Administrator provisioning is separate from normal execution; the runner receives no sudo rules, mount capabilities, or quota-management helper.

The runner and daemon must see the same absolute paths for the workspace pool and sanitized source staging. Compose mounts only those dedicated paths into the runner, not a developer home directory or the daemon's data directory. Bind-mount sources resolve in the daemon's host filesystem namespace. Execution containers receive only the selected slot and selected read-only inputs, never the pool or staging parent. Provisioning verifies subordinate UID/GID ownership and SELinux labels for these paths without disabling SELinux. Mirrors, credentials, and runner state stay outside sanitized staging.

Runner startup verifies the rootless daemon identity, systemd cgroup driver, delegated controllers, workspace pool configuration, and availability of the pinned image. A disposable probe must demonstrate actual resource and disk enforcement before command execution becomes available. `/health` remains usable for existing repository operations; `/capabilities` reports execution unavailable with a sanitized reason when a prerequisite is missing. Workers do not dispatch commands while execution is unavailable. No fallback to the rootful daemon, tmpfs, or container-layer quota is allowed.

For each operation, the runner:

1. Materializes exact context and application revisions in runner-private directories using existing repository locks and credentials.
2. Publishes credential-free base checkouts in sanitized staging, makes them read-only, and verifies their commit IDs. Leases a verified quota-limited workspace slot for this operation.
3. Creates a labeled rootless execution container with no network, non-root UID/GID, read-only root filesystem, dropped capabilities, `no-new-privileges`, one CPU, 512 MiB memory with swap disabled, and 128 PIDs.
4. Mounts context and application bases read-only and the leased directory at `/workspace` read-write. It does not mount mirrors, runner cache, credentials, signing material, object-store configuration, or Docker sockets.
5. Clones the local read-only application base into the leased workspace at the exact commit. Context remains separately readable and immutable. The host filesystem enforces the workspace quota independently from the process-memory cgroup and Docker storage driver.
6. Runs a small supervisor with an explicit environment containing only fixed `PATH`, `HOME`, `TMPDIR`, locale, `CI`, command identifiers, and the Git settings specified by policy. Home, temporary files, and tool caches resolve inside the quota-limited workspace. No writable root layer or unbounded temporary mount is provided.
7. Enforces a five-minute command deadline and 10 MiB per stdout/stderr stream. Crossing an output limit terminates the process group and records an explicit terminal reason; output already captured remains complete up to the enforced maximum.
8. Computes at most 10,000 porcelain changed-file records and a binary-safe diff capped at 20 MiB against the pinned application base. Crossing either bound yields `failed` with reason `changed_file_limit` or `diff_limit`, rather than returning a partial successful receipt.
9. Uploads stdout, stderr, and diff to MinIO with checksums, removes the execution container and temporary checkouts, cleans and releases the leased workspace slot, then returns the strict result with cleanup status. Failed slot cleanup leaves the lease quarantined.

The supervisor remains available for result collection after the command exits so a restarted runner can find the operation by labels and recover its result before cleanup. On cancellation it terminates the complete process group, finalizes partial output and file metadata, and waits for collection. A runner retry reconciles labeled running or completed containers before creating anything new.

The 1 GiB project quota on the separately mounted workspace is the writable disk limit. A command cannot write into read-only mounts or the read-only root filesystem. Disk and memory limits are independent and report distinct stable terminal reasons when the runtime identifies them. Docker daemon storage, source staging, and retained runner output are outside this quota and require separate deployment capacity monitoring and cleanup; they are not writable mounts inside command containers.

### Provisioning gate

Read-only inspection on 2026-09-05 found cgroup v2 with CPU, memory, and PID delegation and a working systemd user manager on the development host. Rootless Docker launch tooling and a rootless daemon service were absent. No separate XFS workspace mount or verified project quota was available. The existing rootful daemon uses overlay2 on Btrfs; this is not evidence of workspace quota enforcement. No host configuration was changed during inspection.

Before runtime acceptance, an administrator must install compatible rootless launch tools, provision the dedicated service identity and persistent daemon, and provide the separate quota-backed workspace pool. Storage selection remains an operator decision: no spare block device was observed, and allocating or formatting storage requires explicit approval. Unit tests may use injected runtime dependencies in the meantime, but cannot satisfy the isolation acceptance criteria.

The deployment follows Docker's [rootless resource-limit requirements](https://docs.docker.com/engine/security/rootless/tips/#limiting-resources), [read-only filesystem semantics](https://docs.docker.com/reference/cli/docker/container/run/#read-only), and [daemon-side bind-mount resolution](https://docs.docker.com/engine/storage/bind-mounts/#considerations-and-constraints). Docker's [container storage options](https://docs.docker.com/reference/cli/docker/container/run/#storage-opt) do not enforce quotas on separate workspace mounts. A [tmpfs](https://docs.docker.com/engine/storage/tmpfs/) shares memory accounting and does not meet the independent disk requirement.

## Output and audit behavior

Inline stdout and stderr previews are separately bounded for API and SSE payloads. Their complete retained objects are never silently replaced by previews. If an artifact cannot be uploaded or verified, execution does not report a successful complete result.

Changed files identify additions, modifications, deletions, renames, and mode changes using traversal-safe paths. On `changed_file_limit`, the first 10,000 deterministic path-ordered records remain visible with `complete: false`; no successful changed-file claim is made. On `diff_limit`, no partial diff object is published, and metadata records its measured lower-bound size and reason. Complete stdout and stderr objects and any other artifacts already verified remain attached to both failures. Cleanup still runs and its state remains visible.

Audit records cover command request, policy outcome, review grant or denial, rejected review, execution queue, start, terminal result, cancellation, timeout, and cleanup. Metadata contains stable IDs, hashes, policy rule, limits, revisions, reviewer or actor IDs, terminal reason, and checksums. It excludes command output, secrets, signatures, tokens, credentials, internal URLs, and host paths.

## Failure semantics

- Policy denial and reviewer denial are durable command outcomes consumed by phase two. They are not runner failures.
- Expired, stale, cancelled, self-reviewed, mismatched, and reused approvals create no execution authority.
- Nonzero command exit is a completed execution result with its exit code, not an orchestration failure.
- Timeout, cancellation, OOM, PID exhaustion, disk exhaustion, output limit, sandbox setup, result collection, object upload, and cleanup have distinct stable terminal reasons.
- A cleanup failure remains visible even when command execution succeeded. The worker does not retry the command under a new operation ID.
- Runner and worker errors are sanitized before persistence or display. Partial output survives cancellation and failure when collection is possible.
- Source movement before the locked durable `running` transition makes the command stale and blocks execution. Movement after that authoritative start does not change mounted revisions; the result is persisted with `stale: true` even if runner invocation has not yet begun.

## Verification

Contract tests cover strict command, decision, review, job, signature, result, artifact, changed-file, and event schemas; canonical digest stability; mutation sensitivity; path safety; fixed limits; and rejection of browser-controlled authority fields.

Policy tests cover every initial executable and Git subcommand class, all three outcomes, stable rule IDs and reasons, deny-by-default behavior, and unconditional denial of network and secret requests.

PostgreSQL tests cover fresh migration, composite workspace/session/attempt integrity, terminal-state checks, concurrent approve versus deny, one-time approval consumption, one execution per operation, transactional outbox/event/audit writes, expiry, staleness, cancellation, and cross-workspace foreign-key rejection.

API tests cover requester and reviewer role combinations, separation of duties, direct unauthorized requests, non-disclosing cross-workspace access, approval and denial, duplicate and stale transitions, lost reviewer authority, SSE replay, cancellation, audit visibility, and response secret exclusion.

Worker tests use a runner fake to prove policy precedes invocation, denied and waiting commands do not execute, current access and pins are rechecked, duplicate delivery is inert, identical operations recover, changed digests fail, cancellation races have one winner, partial output persists, and phase two resumes from the recorded outcome.

Runner unit tests cover canonical signatures, timestamp and nonce rejection, operation replay, changed-body conflict, strict contracts, bounded collection, sanitized errors, and cleanup reconciliation.

Real rootless-container tests prove no public or Compose network, DNS, metadata endpoint, Docker socket, platform credential, developer workspace, runner cache, or cross-workspace file is accessible. They also prove exact pins, read-only bases, writable workspace changes, CPU, memory, PID, project quota, wall-time and output limits, process-tree cancellation, result recovery, and cleanup after success, nonzero exit, timeout, cancellation, setup failure, and collection failure. Disk tests write and synchronize more than 512 MiB with bounded process memory, verify aggregate quota exhaustion across multiple files, and verify that a container cannot escape or change its project quota. Pool tests prove exclusive leases, restart recovery, no reuse before cleanup, quarantine on cleanup failure, and no unbounded fallback. Missing runtime prerequisites fail the isolation gate rather than silently skipping it.

Playwright covers the deterministic request, waiting state, second-user approval, execution result, changed files, output and audit receipt, reload and SSE replay, denial, cancellation, stale review rejection, hidden controls, cross-workspace URLs, and desktop and narrow layouts.

The final gate is `pnpm check`, `pnpm test`, `pnpm build`, and a fresh-volume `pnpm test:acceptance` run that includes the rootless isolation suite.
