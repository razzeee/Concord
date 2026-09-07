# Runner host operations

Concord's isolated-command design uses a systemd-managed rootless Docker user service and a separate disk-backed workspace mount. The application services remain in Compose. The rootless service does not replace or share the rootful Docker socket used to start that stack.

## Current status

Command approval, signed requests, durable continuation, receipts, reviewer controls and signed source preparation are implemented. The remaining runtime software now includes an injected Docker CLI provider, durable quota-pool leases, a native supervisor/image build, protected collection, recovery/fencing, real readiness probes and an opt-in Compose override. These changes await parent review. They have not passed real rootless/XFS acceptance, and configuring keys alone still cannot enable execution.

The development host has no verified dedicated rootless service or XFS pool. No command sandbox or enforcement probe was run during implementation. Do not substitute the rootful daemon. The full repository suite and commit are reserved for the parent; issue 14 remains incomplete until real isolation and fresh-volume acceptance pass.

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

The workspace pool uses separate XFS project IDs with a hard 1 GiB allocated-block quota per slot. A named volume, arbitrary directory, or 1 GiB tmpfs is not equivalent. The administrator assigns quotas; the runner never sets them. A slot is unavailable until the native probe proves actual enforcement, then is leased durably to one operation. Unknown or failed cleanup keeps it quarantined.

The daemon listens only on its private Unix socket. `compose.runner-rootless.yaml` exposes it only to the runner and preserves daemon-side absolute paths for private runtime storage, source staging and workspace mounts. It requires Compose 2.24.4 or newer, explicit UID/GID configuration and pre-existing bind paths. The administrator must verify UID mapping and SELinux access without disabling SELinux. Command containers never receive daemon sockets or parent directories.

Persistent host services and bind-mounted runtime state survive application container replacement. They remain outside `docker compose down --volumes` and acceptance cleanup. Never delete the runtime journal, its identity file, or the stopped `concord-pool-<pool UUID>` daemon identity container to clear a pending operation. The identity container has no mounts and never runs a process; it prevents an empty replacement journal from claiming historical absence. Restore matching state and reconcile uncertain history instead of retrying under a new operation ID.

## Concrete runtime setup

Provisioning remains an administrator task. The wizard does not create the quota pool or install a command image. The reference account is `concord-runner`, the pool is `/srv/concord-workspaces`, and private runner storage is `/srv/concord-runner`. No code creates or formats these host locations automatically. Use local Linux storage with reliable SQLite WAL and `flock` semantics, not NFS. The CPU enforcement probe needs at least two runnable CPUs to demonstrate throttling at the one-CPU limit.

Create `/etc/concord/runner-pool.json` and its parent directories as root-owned, not group/world writable. The pool root must also be root-owned and not group/world writable. Use distinct inherited XFS project IDs and hard block quotas of exactly 1073741824 bytes. Slots are owned by the host mapping of container `1000:1000`, not by an assumed Compose `node` UID. With subordinate ranges starting at 100000, that mapping is `100999:100999`. The control client additionally uses container `1001:1001`; it needs no sudo rule, capability or writable control directory.

The reference preflight requires one contiguous subordinate UID range and one contiguous subordinate GID range, each at least 65536 IDs, starting at the inventory's declared values. It verifies service-user access to the inventory, writable private/source storage and search access to the pool parent. This avoids accepting root-readable paths that the dedicated service cannot use. `xfs_io` must be installed on the inspection host for read-only project/inheritance queries.

This one-slot example is illustrative. Replace its daemon ID, filesystem UUID and service/range identities with inspected values. The reference deployment normally provisions four slots, `slot-01` through `slot-04`, with projects 10001 through 10004. Inventories may explicitly contain 1-32 slots.

```json
{
  "version": "command-pool-v1",
  "poolId": "11111111-1111-4111-8111-111111111111",
  "daemonId": "REPLACE_WITH_ROOTLESS_DAEMON_ID",
  "serviceUid": 1234,
  "serviceGid": 1234,
  "subordinateUidStart": 100000,
  "subordinateGidStart": 100000,
  "socket": "/run/user/1234/docker.sock",
  "workspaceRoot": "/srv/concord-workspaces",
  "filesystemUuid": "22222222-2222-4222-8222-222222222222",
  "sourceRoot": "/srv/concord-runner/command-sources",
  "slots": [{
    "id": "slot-01",
    "path": "/srv/concord-workspaces/slot-01",
    "projectId": 10001,
    "uid": 100999,
    "gid": 100999,
    "bytes": 1073741824
  }]
}
```

Private runner storage and `command-sources` must be owned by the service identity and inaccessible to unrelated users. Keep the same physical private storage and inventory for every runner instance using this pool. Source staging retains the existing layout and atomic-publication rules. Unknown nonempty unleased slots are refused, not treated as disposable host data.

Build and publish `apps/runner/supervisor/Dockerfile` through trusted CI or the dedicated rootless builder. Its Node and Rust bases are digest-pinned and Cargo dependencies are locked. Install the published `repository@sha256:<manifest digest>` reference in the dedicated daemon before enabling execution. A locally built image's config ID is not a substitute for its repository manifest digest. The provider uses `--pull never`; command launch cannot install tools or fetch images.

Configure the runner override with these values plus the existing independent signing/verification and S3 credentials:

```dotenv
RUNNER_SERVICE_UID=1234
RUNNER_SERVICE_GID=1234
RUNNER_ROOTLESS_SOCKET=/run/user/1234/docker.sock
RUNNER_POOL_CONFIG=/etc/concord/runner-pool.json
RUNNER_CHECKOUT_ROOT=/srv/concord-runner
RUNNER_SOURCE_ROOT=/srv/concord-runner/command-sources
RUNNER_WORKSPACE_ROOT=/srv/concord-workspaces
RUNNER_COMMAND_IMAGE=registry.example/concord-command@sha256:REPLACE_WITH_PUBLISHED_MANIFEST_DIGEST
```

Use `docker compose -f compose.yaml -f compose.runner-rootless.yaml ...` only after provisioning. The normal Compose stack can still serve repository operations without the override. Missing configuration reports `runtime_not_provisioned`; configured but probing, unhealthy, exhausted or quarantined capacity reports `runtime_unavailable`. `/health` remains independent.

Readiness verifies the daemon, image, inventory, paths, S3 write/readback and real resource enforcement. The native supervisor checks XFS filesystem UUID and inherited project identity through directory-fd ioctls before accessing workspace contents. No block device is exposed for UUID lookup. Probes exercise CPU throttling, memory OOM, PID denial, namespace restrictions and synchronized multi-file quota exhaustion beyond 512 MiB with bounded memory. Initial probing has a ten-minute budget; checks refresh every 30 seconds and expire after 60 seconds. Cleanup uses a 30-second scrub and a separate enforcement reprobe bounded to 180 seconds. Slot verification holds a slot lock, not the global pool lock for its duration.

### Recursive read-only fixture

Before enabling runtime or acceptance, an administrator must provide `RUNNER_SOURCE_ROOT/readiness-probe` with `top` and `nested/child` regular files containing exactly `concord-readonly-probe-v1` followed by a newline. Both files must have mode `0666`; both containing directories need public read/search permission such as `0755`. Keep the source-root parent private to the service identity. `nested` must be a real, originally writable mount, such as a dedicated bind mount with its own canary. A plain subdirectory is insufficient. Mount provisioning is an administrator action; Concord never creates this mount.

The runner mounts that fixture at both `/inputs/code` and `/inputs/context` using the exact recursive read-only policy used for commands. The native probe requires read-only nested mount records and `EROFS` from opening each canary for writing, without truncating or modifying it. This distinguishes actual enforcement from directory permissions or requested Docker flags. Missing fixtures, wrong permissions or absent nested mounts fail readiness.

The host must also permit unprivileged tracing of a process's own trusted Git children. The supervisor uses Linux `PTRACE_GET_SYSCALL_INFO` to obtain disk-error errno directly, including errors during clone, init and hashing. It does not grant `CAP_SYS_PTRACE`, trace workload commands, or classify text printed by Git as quota evidence. The startup Git smoke check fails if this observer is unavailable. Existing PID-1 dumpability and separate control UID protect the supervisor/client from workload tracing.

## Command service configuration

The worker's deterministic command adapter requests one fixed local Node write. A second workspace member with `reviews.manage` must review it. Approval can leave an execution queued while `/capabilities` reports `runtime_not_provisioned`; neither approval nor configuring keys enables a sandbox. Denial and expiry resume analysis without executing anything.

`RUNNER_SIGNING_KEY` is an independent base64-encoded key of at least 32 bytes, shared only by worker and runner. `RUNNER_SIGNING_KEY_ID` identifies the current key. The runner can accept previous keys during rotation through `RUNNER_SIGNING_KEYS_JSON`, a JSON object mapping key IDs to base64 keys. Do not reuse `RUNNER_TOKEN`. Nonces and exact operation-body digests persist in the runner's private SQLite cache across restart. Reusing a nonce is rejected even for a completed operation; retries need fresh signatures and nonces while preserving the operation and body.

`RUNNER_VERIFICATION_TOKEN` is a separate bearer credential of at least 32 bytes shared only by runner and API. `INTERNAL_API_URL` tells the runner where to call the narrow policy verification endpoint. Browser sessions and requests with cookies or an Origin header cannot use that endpoint. It reconstructs the execution body from PostgreSQL and compares the complete digest before returning verification, without exposing repository access information.

`S3_COMMAND_BUCKET` names the private result bucket. Create it before enabling an actual runtime. The artifact adapter verifies upload checksums and bounds retained objects; authenticated downloads check object size and SHA-256 before returning bytes as attachments. Object-store credentials must never enter an execution container. They are not sufficient to enable execution.

### Runtime and source integration

The `CommandRuntime` interface separates `available`, `reconcile`, `execute`, `recover`, `fenceStart`, and `cancel`. Non-launching `reconcile(request)` returns `existing`, `safe_to_create`, or `unknown` under the same durable operation lock used by allocation. `safe_to_create` neither installs a permanent fence nor grants future launch authority. `recover` never creates a sandbox; a null result proves neither historical absence nor mount release. Both `fenceStart` and `cancel` return `{ state: "not_started" | "started" | "unknown" }`. Only authoritative `not_started` proves historical absence, no in-flight launch, and a permanent same-operation launch fence. `fenceStart` may receive a credential-free source-failure identity when the original execution delivery never reached the runner. It leaves existing execution history available for collection rather than inventing user cancellation.

Fresh `execute` receives the credential-free execution request, verification digest, private prepared-source handle and a `launch(create)` guard. The concrete provider rechecks durable history and allocates inside that guard; collection runs outside it. The guard still serializes against publication/failure/cancellation fences, validates the bases and re-verifies PostgreSQL authority. Server wiring shares one source store between routes and runtime. Sources are released only after the sandbox is confirmed gone, independently of workspace cleanup. An allocation intent with an uncertain Docker outcome remains pending rather than authorizing another container. Same-operation cancellation requires an explicit supervisor acknowledgement; revocation fencing never cancels existing work.

Pool ownership and creation intent commit together in `command-runtime/runtime.sqlite`. The runtime retains original verification, image, command/body/descriptor bindings, configuration digest, artifact metadata and cleanup retry state. A private identity file and a stopped daemon identity container detect lost or replacement journals. SQLite and `flock` protect multiple processes, while the sweep resumes due collection after restart. Quarantine is retained after five cleanup failures, with five-minute reclamation retries that cannot turn the sealed failure into success or rerun the command.

Definitive pre-allocation Docker rejection is recorded separately from transport uncertainty and reclaimed as a setup failure. Timeout, signal, EOF or an unrecognized failure cannot establish absence. Every attempted recovery advances its durable poll time, so uncertain creates cannot starve other operations. Artifact attempts are reserved separately before I/O, three per artifact with ten-second spacing; failed polling cannot consume those attempts or authorize acknowledgement/removal of an unread running sandbox.

After a crash before configuration delivery, `fence-unconfigured` atomically prevents a late delivery from launching the workload. It never initializes or runs the command. A configured sandbox instead follows ordinary cancellation or collection. This path preserves the distinction between an existing sandbox and an operation proven never to have allocated one.

Once cleanup is authorized, retries do not send ordinary cancellation again. This includes an unconfigured sandbox whose first removal failed and a runner restarted between authorization and removal. The cleanup budget and original receipt remain durable. A visible replacement socket is adopted only after its persistent daemon and journal identities are verified; readiness is invalidated and reprobed. Incorrect daemon/journal replacements remain unavailable. The reference Compose deployment binds the socket file, so an operator must follow the recreation procedure below to make a replaced inode visible.

Workload `waitpid` stop/continue notifications cannot become terminal receipts. Self-requested ptrace stops are detached/resumed and the actual process exit/signal is retained. This is separate from trusted Git tracing. Oversized file/diff metadata does not overwrite an earlier cancellation, timeout, output-limit or resource-failure reason; ordinary exits with failed collection still report `collection_failed`.

The supervisor recomputes the configuration digest, retains bounded output in protected memory, and serves immutable 64 KiB binary chunks with lengths and SHA-256 checksums. Control input is capped at 256 KiB so JSON escaping does not reject the legal 32 KiB argv budget. The control client has a separate unprivileged UID, verified with Unix peer credentials, and carries its operation token only on stdin. The runner verifies complete objects through MinIO readback before acknowledgement/removal. The native image disables checkout filters, copies exact tracked bytes and modes, preserves symlinks/gitlinks, and compares against the immutable base through a fresh index. Binary diffs, changed files and collection time remain bounded. None of the injected tests is evidence of physical isolation.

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

See the [approved addendum](superpowers/specs/2026-09-07-command-source-preparation-design.md), [source plan](superpowers/plans/2026-09-07-command-source-preparation.md) and [runtime plan](superpowers/plans/2026-09-07-isolated-command-runtime.md). Local tests use real temporary Git repositories, HTTP/HTTPS fixtures, PostgreSQL and MinIO, plus injected runtime history. They require Git, util-linux `flock` and OpenSSL; native supervisor tests additionally require Cargo and a C linker. They do not prove real read-only mounts, UID isolation, quotas, resource enforcement or Docker recovery. The administrator-provisioned host and real isolation acceptance remain outstanding.

## Daemon socket replacement

Daemon restart recovery is not fully automatic with the reference socket-file bind. If the rootless daemon replaces its Unix socket, the existing runner container retains the old socket inode. A process restart or `docker compose restart runner` does not replace that bind. Do not mount the whole `/run/user/<uid>` directory as a workaround; it may expose D-Bus, agents and unrelated user services.

After the administrator has restored the same dedicated rootless daemon and its socket, recreate only the **application runner container**. Run the following from the Concord checkout using the application stack's Docker context, not the command daemon's rootless socket. Set `APP_DOCKER_CONTEXT` to the existing application context, `DEPLOY_ENV_FILE` to the original deployment environment file, and `COMPOSE_PROJECT_NAME` to the existing project name. These operator variables select the existing deployment; they must not select a new project or new storage.

Reuse the original exported environment as well. In particular, keep `RUNNER_ROOTLESS_SOCKET`, `RUNNER_SERVICE_UID`, `RUNNER_SERVICE_GID`, `RUNNER_CHECKOUT_ROOT`, `RUNNER_SOURCE_ROOT`, `RUNNER_WORKSPACE_ROOT`, `RUNNER_POOL_CONFIG`, the image digest and all service credentials unchanged. If the original deployment used only exported variables, use `/dev/null` for `DEPLOY_ENV_FILE` and retain those exports. Do not regenerate credentials during recovery.

For the normal rootless-enabled application deployment:

```sh
docker --context "$APP_DOCKER_CONTEXT" compose \
  --env-file "$DEPLOY_ENV_FILE" \
  --project-name "$COMPOSE_PROJECT_NAME" \
  -f compose.yaml -f compose.runner-rootless.yaml \
  up -d --no-deps --no-build --pull never --force-recreate runner
```

For an existing acceptance deployment, include its transport override and retain the environment exported by `scripts/acceptance.sh`, including `ACCEPTANCE_PROXY_TOKEN`, signing/verification credentials and any port overrides. The default acceptance project is `concord-acceptance`; use its actual existing name, not the normal application's project:

```sh
docker --context "$APP_DOCKER_CONTEXT" compose \
  --env-file "$DEPLOY_ENV_FILE" \
  --project-name "$COMPOSE_PROJECT_NAME" \
  -f compose.yaml -f compose.runner-rootless.yaml \
  -f compose.command-acceptance.yaml \
  up -d --no-deps --no-build --pull never --force-recreate runner
```

These commands recreate only `runner`, reuse its existing application image, and rebind the current socket. They do not restart dependencies or the rootless daemon. Do not run acceptance from the beginning as a recovery shortcut: that resets application volumes. Do not use `down --volumes`, renew volumes, delete runtime state, erase source staging or clear pool slots manually.

Keep the bind-mounted command journal, identity file, sanitized sources and quota leases, plus the daemon's stopped pool-identity container and all operation-owned containers. On startup the runner validates the same daemon/journal identity, reconciles existing operations and reprobes readiness. `/health` alone is not execution readiness; wait for authenticated `/capabilities` to report `ready` and check outstanding receipts and cleanup state. Lost supervisor buffers or ambiguous history remain visible failures/pending reconciliation, never permission to rerun a command under a new identity.

This is an operator-run recovery prerequisite, not an automatic remount feature. The commands have not been executed or physically validated on the unprovisioned development host.

## Runtime verification

Run `pnpm test:command-supervisor` for local native tests, and the runner package tests for Docker/pool/runtime injection. `pnpm exec tsc -p tests/isolation/tsconfig.json` checks the real-test driver without executing it. These gates do not need privileged operations.

`pnpm test:isolation` is a separate fail-closed gate, not part of ordinary unit-test selection. It requires all runtime/S3 settings and `RUNNER_ISOLATION_POOL_ID` equal to the UUID of an administrator-designated test pool. It fails during setup when prerequisites are missing; there is no skip switch or fake runtime fallback. It creates only operation-owned fixtures and reclaims leases through runtime cleanup. Do not point it at a production pool.

`pnpm test:acceptance` first runs the read-only `scripts/check-command-runtime-config.mjs` preflight, requiring built runner modules and administrator inspection access. It calls the existing host diagnostic and checks the actual daemon/image, subordinate ranges, per-slot hard quotas/inheritance, private-path ownership and recursive fixture. It never invokes sudo or changes services/quotas. A failed check exits before registering application-volume cleanup. On a provisioned host it selects the rootless override, creates the private result bucket, and runs isolation inside the runner service under the dedicated UID. Then `playwright.command-runtime.config.ts` runs mandatory desktop/narrow approval through managed Forgejo sources and the production signed runner path, before the other browser cases. The separate `COMMAND_UI_TEST` unavailable-runtime regressions retain their original expectations. Rootless daemon state, its identity marker, the XFS pool and private bind-mounted runtime storage are never teardown targets.

The current implementation was checked with injected runtime tests, real local supervisor processes and targeted PostgreSQL/MinIO/API/worker regressions. Independent review exposed lifecycle, readiness and acceptance gaps, with subsequent regressions recorded in issue 14 and the runtime plan. The supervisor cross-builds for musl. Its OCI image has not been built or launched in a rootless daemon here. Physical security/resource cases and the new real browser flow are implemented but remain unverified until administrator provisioning is available. No full-suite or commit is claimed by this delegated task; both remain with the parent.

The acceptance script also selects `compose.command-acceptance.yaml`. Its transport-only fixture holds one selected signed execution delivery after PostgreSQL start, forwards real cancellation unchanged, and releases the original bytes after cancellation has won. It creates no fake runner result and changes no production adapter. `ACCEPTANCE_PROXY_TOKEN` is generated by the acceptance script, and the control port binds only to `127.0.0.1` at `COMMAND_PROXY_PORT`, default 4103. The browser test verifies the signed cancellation response and native SSE `Last-Event-ID` replay of missed durable events on desktop and narrow layouts. These no-sandbox cancellation semantics complement the separate physical running-process cancellation tests. The unavailable-runtime browser suite keeps its existing selection and assertions.

The physical retained-supervisor attack test uses an explicit workload barrier rather than a short-lived process. It closes the collector before releasing the workload, then attacks the retained terminal supervisor. A local Node fixture test exercises the same barrier without Docker. `pnpm test:runner-host` includes both transport and barrier fixture tests.

## References

- [Docker rootless installation](https://docs.docker.com/engine/security/rootless/)
- [Systemd user services and rootless resource limits](https://docs.docker.com/engine/security/rootless/tips/)
- [Daemon-side bind-mount paths](https://docs.docker.com/engine/storage/bind-mounts/#considerations-and-constraints)
