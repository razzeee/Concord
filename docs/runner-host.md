# Runner host operations

Concord's isolated-command design uses a systemd-managed rootless Docker user service and a separate disk-backed workspace mount. The application services remain in Compose. The rootless service does not replace or share the rootful Docker socket used to start that stack.

## Current status

The setup wizard and read-only prerequisite diagnostic exist. Command approval, signed runner requests, durable continuation, receipts, reviewer controls, and signed pin-to-checkout source preparation are implemented. The production runner still reports execution unavailable. The concrete rootless runtime, workspace-pool provisioning, supervisor, Compose mounts for the rootless service, and real enforcement tests remain pending. Do not expose a Docker socket to the existing runner in anticipation of those changes.

The intended deployment has a one-time host provisioning step followed by normal Compose startup. The current wizard is administrator-guided, not an unattended installer. It neither chooses storage nor resolves package conflicts automatically.

## Guided setup

Run from a trusted checkout on a Linux machine booted with systemd:

```sh
bash scripts/setup-runner-host.sh
```

Have an administrator terminal available. The wizard has five stages:

1. Install compatible rootless Docker launch tools and host utilities using the distribution's supported packages. Preserve the existing Docker daemon and Compose stack.
2. Choose a dedicated non-root service account with a home directory and non-overlapping subordinate UID/GID ranges of at least 65,536 IDs each. Do not use an everyday login or grant membership in the `docker` group.
3. Configure lingering and cgroup delegation for that account, then install and enable Docker as its systemd user service. The wizard prints commands with the chosen identity and asks for approval before presenting service changes.
4. Select an existing dedicated XFS mount with project-quota accounting and enforcement enabled. Provisioning that mount is an administrator action. The wizard never formats devices, allocates images, edits mount configuration, or changes filesystem ownership.
5. Review and approve the read-only diagnostic command. No `.env`, readiness marker, or Compose override is generated.

Values stay in memory and must be entered again on a later run. Declining a confirmation stops the wizard. It does not undo changes the administrator has already made in another terminal.

The current development host has Moby installed without rootless launch tooling. Do not blindly install a conflicting Docker CE package set or follow instructions that disable the rootful daemon. Select a compatible package source first.

## Diagnostics

The diagnostic needs root access to inspect another account's user service and XFS quota state. Review the script and use a trusted Node.js installation before elevating it. From a root shell in the checkout:

```sh
node scripts/check-runner-host.mjs \
  --user concord-runner \
  --workspace-root /srv/concord-workspaces
```

These are example values, not paths or accounts created by the wizard. The wizard invokes an absolute Node.js path through sudo if Node.js is installed through a user-level version manager.

The check verifies Linux/root access, required tools, account identity, subordinate ID ranges assigned to that account, lingering, delegated controllers, a persistently enabled and active user Docker service, rootless Docker with systemd/cgroup v2, and a canonical XFS mount with project-quota accounting and enforcement. It uses an explicit Unix socket rather than ambient Docker context settings. Commands have timeouts and bounded output; raw command errors are suppressed.

Exit status `0` means these prerequisites passed, `1` means an inspection failed, and `2` means invalid arguments. The diagnostic stops at the first failure. It does not create containers, write host configuration, invoke sudo, or alter quotas.

Passing does not prove per-workspace quotas, CPU or memory enforcement, socket isolation, SELinux mount access, pool cleanup, or safe command execution. Those require the real runtime tests described in the [command design](superpowers/specs/2026-09-05-isolated-command-approval-design.md).

Run the tooling tests without privilege:

```sh
pnpm test:runner-host
```

## Storage and deployment

Use a dedicated Linux server or VM where an administrator controls systemd, cgroups, and storage. Container-only hosting does not provide the required setup. macOS and Windows developers need a suitable Linux VM.

The workspace pool will use separate XFS project IDs with a hard 1 GiB allocated-block quota per slot. A plain named volume, a directory on an arbitrary filesystem, or a 1 GiB tmpfs is not equivalent. A mounted filesystem reporting project quotas enabled is only the starting point; the pool must assign, enforce, verify, and retain those limits for each lease.

The daemon listens only on its private Unix socket. Future Compose integration must expose it only to the runner, preserve daemon-side absolute paths for source staging and workspace mounts, and verify UID mapping and SELinux access without disabling SELinux. Command containers must never receive daemon sockets or pool-parent directories.

Once implemented and verified, persistent host services will survive application container replacement. Host provisioning and storage must remain outside `docker compose down --volumes` and application acceptance cleanup. Unattended cloud-init or image-based provisioning can reuse the same requirements, but is not provided yet.

## Command service configuration

The worker's deterministic command adapter requests one fixed local Node write. A second workspace member with `reviews.manage` must review it. Approval can leave an execution queued while `/capabilities` reports `runtime_not_provisioned`; neither approval nor configuring keys enables a sandbox. Denial and expiry resume analysis without executing anything.

`RUNNER_SIGNING_KEY` is an independent base64-encoded key of at least 32 bytes, shared only by worker and runner. `RUNNER_SIGNING_KEY_ID` identifies the current key. The runner can accept previous keys during rotation through `RUNNER_SIGNING_KEYS_JSON`, a JSON object mapping key IDs to base64 keys. Do not reuse `RUNNER_TOKEN`. Nonces and exact operation-body digests persist in the runner's private SQLite cache across restart. Reusing a nonce is rejected even for a completed operation; retries need fresh signatures and nonces while preserving the operation and body.

`RUNNER_VERIFICATION_TOKEN` is a separate bearer credential of at least 32 bytes shared only by runner and API. `INTERNAL_API_URL` tells the runner where to call the narrow policy verification endpoint. Browser sessions and requests with cookies or an Origin header cannot use that endpoint. It reconstructs the execution body from PostgreSQL and compares the complete digest before returning verification, without exposing repository access information.

`S3_COMMAND_BUCKET` names the private result bucket. Create it before enabling an actual runtime. The artifact adapter verifies upload checksums and bounds retained objects; authenticated downloads check object size and SHA-256 before returning bytes as attachments. Object-store credentials must never enter an execution container. They are not sufficient to enable execution.

### Runtime and source integration

The `CommandRuntime` interface separates `available`, `reconcile`, `execute`, `recover`, `fenceStart`, and `cancel`. Non-launching `reconcile(request)` returns `existing`, `safe_to_create`, or `unknown` under the same durable operation lock used by allocation. `safe_to_create` neither installs a permanent fence nor grants future launch authority. `recover` never creates a sandbox; a null result proves neither historical absence nor mount release. Both `fenceStart` and `cancel` return `{ state: "not_started" | "started" | "unknown" }`. Only authoritative `not_started` proves historical absence, no in-flight launch, and a permanent same-operation launch fence. `fenceStart` may receive a credential-free source-failure identity when the original execution delivery never reached the runner. It leaves existing execution history available for collection rather than inventing user cancellation.

Fresh `execute` receives the credential-free execution request, verification digest, private prepared-source handle and a `launch(create)` guard. A runtime provider must run its own durable history recheck and allocation inside that guard, not result collection. The guard serializes against publication/failure/cancellation fences, validates the bases again and re-verifies PostgreSQL authority. Providers must share the injected source store and release mounted sources only after the sandbox is gone. Collection may update independent `sourceCleanup` after a workspace-cleanup failure without changing the original command outcome. No production runtime provider is wired; injected providers prove protocol and orchestration behavior only.

An explicit API denial can cache a verification-denied `command-not-started-v1` response after authoritative `safe_to_create` history and the journal's atomic no-grant check. Unknown history stays pending. After a saved grant, runtime `fenceStart` must establish no-start or identify existing history for collection. Readiness gates new allocations, not cached terminal responses, historical recovery, or failure reconciliation. Source failures have separate reason and source-cleanup fields and never manufacture runtime provenance, process output, or exit status.

Denied re-verification after a saved grant now persists a private revocation marker and invokes `fenceStart` without requiring user cancellation. Authoritative `not_started` proof records a terminal verification-denied response even though the grant digest was already saved. A `started` outcome takes only the existing receipt-collection path; it never invokes `execute` again. `unknown` or pending collection stays retryable behind the durable revocation marker. Restart or restored requester access cannot reopen that operation for allocation, and an existing execution's receipt retains its original verification attestation.

The runner now registers signed `/commands/executions/:executionOperationId/prepare` and `/prepare/fail` operations. PostgreSQL freezes historical credential-free descriptors at authoritative start and records delivery identities and body digests before transmission. `/api/internal/command-policy-decisions/:decisionId/verify-preparation` independently checks those records and current authority before repository access and again before publication. Its authentication is the same separate runner-verification credential, with cookie/Origin rejection. The existing execution request and execution-verification wire contracts remain unchanged.

The worker calls execution before selecting or decrypting repository credentials. Only a bound nonterminal `command-preparation-required-v1` response permits preparation. Transport retries replay the exact delivery body and identity with fresh signatures; a known retryable delivery failure permits a new bounded attempt. Changed credentials require a new delivery identity. No raw preparation body or repository credential is stored in the new PostgreSQL records, runner SQLite/WAL, outbox, audit, SSE or Git metadata. Failure commits its PostgreSQL fence and reconciliation outbox before the signed credential-free failure request. Prepared success rejects obsolete failures; a publication response arriving after committed target failure cannot reopen that target.

Delivery errors, including verification denial, do not independently fence a target on the runner. The worker rechecks recorded target state, execution identity and active-delivery ownership under PostgreSQL locks before committing a target failure. Only the resulting signed failure action, cancellation, or execution revocation installs the target fence against publication. Reserving the third attempt is not exhaustion while its 250-second reservation remains active. Credential changes detected between selection and recording trigger bounded reselection without spending an attempt; transient database errors remain retryable rather than becoming credential-unavailable failures.

### Preparation storage and scheduling

`RUNNER_CHECKOUT_ROOT/command-sources` contains separate private mirrors, staging, published bases and source state. These are separate from generic repository helpers and from the runtime workspace pool. The runner image installs Git and util-linux `flock`. Every writer inherits its cross-process locks, including through a runner crash. Staging and publication must share a filesystem for atomic rename. Recovery validates the manifest, exact commit, index/worktree contents, object self-containment and sanitized metadata rather than accepting directory existence.

Production repository URLs are credential-free HTTP(S). HTTPS uses verified certificates. Plain HTTP requires an exact origin in the comma-separated `RUNNER_TRUSTED_REPOSITORY_HTTP_ORIGINS` setting. An empty setting permits no plaintext repository origin. Redirects and HTTPS downgrade are rejected, authorization is repository-scoped, and Git does not inherit ambient configuration, proxies, hooks, credential helpers or filters. `RUNNER_ALLOW_LOCAL_REPOSITORIES` does not enable local paths for signed preparation; local-repository and certificate-authority capabilities are injected by tests, not request fields. Credential-bearing worker/runner traffic must remain inside the trusted deployment network or use authenticated encrypted transport. Do not put these routes behind body-logging proxies.

The fixed defaults are a persisted 15-minute deadline and three shared attempts; a 240-second preparation pass; 90-second fetches; 30-second other Git/cleanup work; 10-second verification/lock waits; and 64 KiB preparation requests, responses and retained Git diagnostics. Preparation HTTP calls time out after 250 seconds. Failure acknowledgements are bounded separately and can report pending while reconciliation continues. At most two preparation passes run per source root, one per workspace/execution. Admission reserves storage and checks free space on affected filesystems. Limits are 4 GiB per mirror, 8 GiB per target and 32 GiB total, with 2 GiB free beyond reservations. These are admission/abort thresholds that can overshoot between samples, not filesystem quotas or the runtime's hard 1 GiB workspace limit.

`command-source-reconcile` remains dispatchable while execution is unavailable. A startup/10-second sweep claims up to 100 due targets with seven-minute leases and durable outbox generations. Exhausted or lost jobs are replaced after lease expiry without changing signed action identity. Pending work retries after 30 seconds, slowing to five minutes after repeated uncertainty or five cleanup failures. Source cleanup can remain pending/failed after command terminalization; affected paths stay fenced and quarantined until verified cleanup. No timer converts uncertain runtime history into a no-start claim. API receipts and ordered events expose the preparation failure and independent cleanup state; valid never-started source failures resume analysis once, while cancellation and post-start staleness retain the parent rules.

One `CommandSourceDeadline` begins at preparation HTTP handling and is passed through verifier calls, locks, both recovery checks, Git work and publication. Verification receives its abort signal, and each lock wait uses only the remaining budget. Expiration leaves unfinished staging for durable cleanup rather than starting a new cleanup budget in the expired pass. Cleanup flushes both surviving parent directories before recording `completed`, including retries where deletion already happened. Capacity admission reclaims stale reservations only while holding each corresponding slot lock; surviving Git subprocesses retain their reservation through inherited locks.

See the [approved addendum](superpowers/specs/2026-09-07-command-source-preparation-design.md) and [implementation plan](superpowers/plans/2026-09-07-command-source-preparation.md). Local tests use real temporary SHA-1/SHA-256 Git repositories, HTTP/HTTPS fixtures, PostgreSQL and MinIO, plus injected runtime history. The Git transport tests require Git, util-linux `flock`, and OpenSSL. These tests do not prove real read-only mounts, UID isolation, quotas, resource enforcement or Docker recovery. The administrator-owned quota pool, concrete rootless runtime and real isolation acceptance remain separate prerequisites.

## References

- [Docker rootless installation](https://docs.docker.com/engine/security/rootless/)
- [Systemd user services and rootless resource limits](https://docs.docker.com/engine/security/rootless/tips/)
- [Daemon-side bind-mount paths](https://docs.docker.com/engine/storage/bind-mounts/#considerations-and-constraints)
