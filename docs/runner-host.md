# Runner host operations

## Workbench Pi guests

On a dedicated Linux host, install Node, pnpm, Git and local rootless Podman
with delegated cgroup v2 controllers. Build the checkout and pin the guest
image by its local image ID:

```sh
pnpm install --frozen-lockfile
pnpm build
podman build --target workbench-guest -t localhost/concord-workbench .
export CONCORD_WORKBENCH_IMAGE="$(podman image inspect --format '{{.Id}}' localhost/concord-workbench)"
```

For a fresh deployment, migrate the disposable or newly provisioned database
with `pnpm db:migrate`. Stop the services before binding the runner's signed
operations store to that database. As the dedicated non-root service account:

```sh
install -d -m 0700 "$HOME/concord-data"
export RUNNER_CHECKOUT_ROOT="$HOME/concord-data/runner"
node scripts/install-pi-runner.mjs
```

Set the printed `RUNNER_PI_INSTALLATION_ID` in the runner environment along
with the checkout root and image ID. The installer refuses an existing
command history or replacement store. Restore the original database and
store together; the fresh installation procedure is not an upgrade.

Run the API and runner from the built checkout with access to local rootless
Podman and the pinned image. Both need the same private `CONCORD_ARTIFACT_DIR`;
the API also needs persistent `CONCORD_WORKTREE_ROOT`. Keep the usual worker
and runner signing key, verification token and internal URLs configured.
Do not pass a container-engine socket or service credentials into guests.
New threads on this API use an isolated editing guest; the runner launches
the approved argv in a separate guest from the retained capture. A missing
editing guest cannot be recovered from its database row or host checkout.

## Existing command executor

Concord's isolated-command runtime uses Podman 5.8.4 with crun 1.28, a dedicated rootless systemd user socket and a separate disk-backed XFS workspace mount. The application services remain in Docker Compose. The command service does not replace or share the rootful Docker socket used to start that stack. There is no Docker execution fallback.

## Current status

Command approval, signed requests, durable continuation, receipts, reviewer controls and signed source preparation are implemented. The Podman adaptation includes a bounded native Unix API client, explicit bootstrap and activation, durable execution eligibility, quota-pool leases, protected supervisor attestation/control, recovery/fencing, readiness probes and an opt-in Compose override. Software verification and independent review passed. Dedicated-host/XFS acceptance has not passed, and configuring keys alone cannot enable execution.

The development host has no verified dedicated service or XFS pool. Disposable native API probes have verified binary exec after stdin EOF, qualified image/container inspection and the image-owned Rust control client. They are not full supervisor or quota acceptance. Do not substitute a rootful sandbox. Issue 14 remains incomplete until real isolation, fresh-volume and browser acceptance pass.

The deployment has a one-time administrator-guided host provisioning step followed by normal Compose startup. See [Guided setup](#guided-setup) for the current entry point.

## Guided setup

Run from a trusted checkout on a Linux machine booted with systemd:

```sh
bash scripts/setup-runner-host.sh
```

Have an administrator terminal available. The wizard has five stages:

1. Install qualified Podman 5.8.4, crun 1.28 and host utilities using the distribution's supported packages. Preserve the existing Docker daemon and Compose stack.
2. Choose a dedicated non-root service account with a home directory and non-overlapping subordinate UID/GID ranges of at least 65,536 IDs each. Do not use an everyday login or grant membership in the `docker` group.
3. Configure lingering and cgroup delegation for that account, controlled defaults and a restricted `podman.socket`. An idle API process is normal. The wizard prints commands with the chosen identity and asks for approval before presenting service changes.
4. Select an existing dedicated XFS mount with project-quota accounting and enforcement enabled. Provisioning that mount is an administrator action. The wizard never formats devices, allocates images, edits mount configuration, or changes filesystem ownership.
5. Review and approve the read-only diagnostic command. No `.env`, readiness marker, or Compose override is generated.

Values stay in memory and must be entered again on a later run. Declining a confirmation stops the wizard. It does not undo changes the administrator has already made in another terminal.

Do not replace Moby/Docker packages or disable the application daemon to enable command execution. The dedicated rootless Podman account is separate from the existing development login and its store.

## Diagnostics

The diagnostic needs root access to inspect another account's user service and XFS quota state. Review the script and use a trusted Node.js installation before elevating it. From a root shell in the checkout:

```sh
node scripts/check-runner-host.mjs \
  --user concord-runner \
  --workspace-root /srv/concord-workspaces
```

These are example values, not paths or accounts created by the wizard. The wizard invokes an absolute Node.js path through sudo if Node.js is installed through a user-level version manager.

The check verifies Linux/root access, required tools, account identity, subordinate ID ranges, lingering, delegated controllers, a persistently enabled and active Podman socket, rootless Podman 5.8.4/crun 1.28 with systemd/cgroup v2, and a canonical XFS mount with project-quota accounting and enforcement. It uses an explicit Unix socket rather than ambient connections. Commands have timeouts and bounded output; raw errors are suppressed.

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

This one-slot example is illustrative. Replace its marker ID and journal UUID with explicit bootstrap results, and its filesystem/service/range identities with inspected values. Never rewrite an existing inventory digest to accept a replacement store. The reference deployment normally provisions four slots, `slot-01` through `slot-04`, with projects 10001 through 10004. Inventories may explicitly contain 1-32 slots.

```json
{
  "version": "command-pool-v2",
  "poolId": "11111111-1111-4111-8111-111111111111",
  "engineKind": "rootless-podman",
  "markerId": "REPLACE_WITH_FULL_BOOTSTRAPPED_CONTAINER_ID",
  "journalId": "REPLACE_WITH_BOOTSTRAPPED_JOURNAL_UUID",
  "serviceUid": 1234,
  "serviceGid": 1234,
  "subordinateUidStart": 100000,
  "subordinateGidStart": 100000,
  "socket": "/run/user/1234/podman/podman.sock",
  "workspaceRoot": "/srv/concord-workspaces",
  "filesystemUuid": "22222222-2222-4222-8222-222222222222",
  "sourceRoot": "/srv/concord-runner/command-sources",
  "slots": [
    {
      "id": "slot-01",
      "path": "/srv/concord-workspaces/slot-01",
      "projectId": 10001,
      "uid": 100999,
      "gid": 100999,
      "bytes": 1073741824
    }
  ]
}
```

Private runner storage and `command-sources` must be owned by the service identity and inaccessible to unrelated users. Keep the same physical private storage and inventory for every runner instance using this pool. Source staging retains the existing layout and atomic-publication rules. Unknown nonempty unleased slots are refused, not treated as disposable host data.

Build and publish `apps/runner/supervisor/Dockerfile` through trusted CI or the dedicated rootless builder. Its Node and Rust bases are digest-pinned and Cargo dependencies are locked. Install `repository@sha256:<manifest digest>` in the dedicated store before enabling execution. A config ID is not a substitute for the repository manifest digest. Required image labels are `concord.supervisor=command-supervisor-v1` and `concord.attestation=command-attestation-v2`; declared volumes are forbidden. The v2 capability requires protected setup for clean/probe modes as well as workloads. Older images are rejected before allocation. The native client never calls a pull endpoint.

Configure the runner override with these values plus the existing independent signing and verification keys:

```dotenv
RUNNER_SERVICE_UID=1234
RUNNER_SERVICE_GID=1234
RUNNER_ROOTLESS_SOCKET=/run/user/1234/podman/podman.sock
RUNNER_POOL_CONFIG=/etc/concord/runner-pool.json
RUNNER_CHECKOUT_ROOT=/srv/concord-runner
RUNNER_SOURCE_ROOT=/srv/concord-runner/command-sources
RUNNER_WORKSPACE_ROOT=/srv/concord-workspaces
RUNNER_COMMAND_IMAGE=registry.example/concord-command@sha256:REPLACE_WITH_PUBLISHED_MANIFEST_DIGEST
```

Use `docker compose -f compose.yaml -f compose.runner-rootless.yaml ...` only after provisioning and explicit activation below. The normal Compose stack can still serve repository operations without the override. Missing configuration reports `runtime_not_provisioned`; configured but probing, unhealthy, exhausted or quarantined capacity reports `runtime_unavailable`. `/health` remains independent.

### Controlled Podman service

These are operator-authored configuration instructions, not changes applied by Concord. Install the exact checked template `scripts/runner-podman-containers.conf` at `/etc/concord/podman-containers.conf`. Create a root-owned, empty `/etc/concord/podman-hooks` directory and an empty dedicated-user `$HOME/.config/containers/mounts.conf`. Protect each file and its ancestors from subordinate workload UIDs and group/world writes. The empty mounts override suppresses subscription defaults; FIPS injection is separate and must still be rejected by effective mount validation. Do not use the probe's hidden `--default-mounts-file` flag in production.

The dedicated user's `podman.service` drop-in must select the checked configuration:

```ini
[Service]
Environment=
Environment=CONTAINERS_CONF=/etc/concord/podman-containers.conf
EnvironmentFile=
PassEnvironment=
PAMName=
UnsetEnvironment=
UnsetEnvironment=CONTAINERS_CONF_OVERRIDE CONTAINERS_CONF_MODULES CONTAINERS_STORAGE_CONF CONTAINERS_REGISTRIES_CONF CONTAINERS_REGISTRIES_CONF_DIR CONTAINERS_POLICY CONTAINERS_MOUNTS_CONF CONTAINERS_HELPER_BINARY_DIR CONTAINER_HOST CONTAINER_CONNECTION STORAGE_DRIVER STORAGE_OPTS XDG_CONFIG_HOME XDG_CONFIG_DIRS
ExecStart=
ExecStart=/usr/bin/podman system service
ExecStartPre=
ExecStartPost=
```

Use the explicit `/usr/bin/podman system service` command above with distribution socket activation. Preflight rejects alternate command flags and pre/post commands. Verify effective unit configuration, not merely the presence of the drop-in. `podman.socket` must listen only at `/run/user/<serviceUid>/podman/podman.sock` with restricted owner/group access. Do not add TCP listeners, default mounts, hooks, devices or environment injection. Preserve SELinux/seccomp and provide service-visible canaries with correct labels. Never relabel unrelated paths or disable labeling to make startup succeed.

Preflight checks `EnvironmentFiles`, `PassEnvironment`, `PAMName`, unconditional `UnsetEnvironment` entries, the user manager's environment, and the running API process environment when present. It rechecks after API activation and rejects removal of the required `CONTAINERS_CONF`. The actual `HOME` and `XDG_RUNTIME_DIR` must match the dedicated account. The qualified runroot is `/run/user/<serviceUid>/containers`; alternate runroots are not silently accepted. The template declares the qualified default capability set so native inspect can prove the complete drop set. Every sandbox still explicitly drops all capabilities. Null capability arrays are accepted only with that complete drop proof, matching Podman 5.8.4's nullable OCI slices. Disabling or additional security options fail before start.

For a running API, preflight also reads the bounded NUL-delimited `/proc/<pid>/cmdline`, verifies `/proc/<pid>/exe` against the installed `/usr/bin/podman` inode, and checks the exact `/usr/bin/podman system service` invocation. PID starttime, executable identity, arguments and `MainPID` must remain stable across the environment inspection. A corrected unit followed only by `daemon-reload` does not qualify an old process still running different flags; the operator must restart it before retrying preflight.

### Bootstrap and activation

Build packages before running `scripts/command-runtime-cutover.mjs`. None of these operator commands runs at normal startup. Bootstrap needs a new `command-runtime` directory under the retained private root, plus a root-owned JSON request containing `poolId`, `serviceUid`, `serviceGid` and the pinned `image`. Run it as the dedicated service identity with an explicit root:

```sh
node scripts/command-runtime-cutover.mjs bootstrap \
  --root /srv/concord-runner --request /etc/concord/bootstrap-request.json
```

Bootstrap persists and flushes the journal identity before creating only the stopped, mount-free pool marker. It does not start a container, probe quotas or enable work. Repeating it reconciles that exact marker after a lost response; ambiguous absence or conflicting identity stays unavailable. The administrator records the returned full marker ID and journal UUID in `command-pool-v2` inventory, then runs `finalize-pool --root /srv/concord-runner --inventory /etc/concord/runner-pool.json`. This still does not activate execution.

Before activation, stop API mutations and worker/outbox/source reconciliation dispatch, settle all transports, drain old command work using the old deployment, and stop the old runner. Keep them stopped through both assessments and finalization. Preserve signed state, nonces, fences and source storage. Keep the old runtime journal separately for assessment; never pass it as the new Podman runtime directory. Do not reset databases, cancel all jobs, delete old journals or change inventory hashes to manufacture an empty deployment.

The root-owned evidence file uses `version=command-cutover-quiescence-v2`. Bare stopped flags, arbitrary queue digests and a `neverDispatched` ID list are no longer accepted. Supply these identified records:

- `deployment`: `id`, canonical private `root`, `legacyRuntime` path or null, PostgreSQL `database`, `databaseOid`, `systemIdentifier`, and host `bootId`. The tool checks these against live PostgreSQL and the host boot ID. The operator database role needs read access to `pg_control_system()`.
- `writers`: every API, worker, runner and transport-proxy instance. Docker entries identify `kind=docker`, full container `id`, explicit application Docker `context`, Compose `project` and `service`, `role`, immutable `imageId` and `stoppedGeneration` equal to the inspected `FinishedAt`. The tool checks stopped state, no restart policy, labels and image, and lists project writer containers to detect omitted replicas. This Docker access is read-only inspection of the application stack, not a command execution backend.
- Systemd writer entries identify `kind=systemd`, service-unit `id`, `role`, `stoppedGeneration` from `InactiveEnterTimestampMonotonic`, `fragmentPath`, `workingDirectory`, and `execStartDigest` of the inspected `ExecStart` property using the assessor's canonical SHA-256 digest. The tool requires loaded, inactive, disabled units with no pending job or triggers, `MainPID=0`, control-group killing and an empty remaining cgroup. A masked unit whose original executable identity is unavailable is not treated as sufficient evidence.
- `transports`: a UUID `epoch`, `settledAt` timestamp, exact `ownerIds` matching all identified writers/proxies, and an empty `pending` list. This remains an administrator attestation of complete transport ownership and settlement; it is checked against the current stopped writer generations rather than accepted as a boolean.
- `legacyEngine`: `kind=rootless-docker`, an identified `inspectionId` and `inspectedAt`, `journalId`, `inventoryDigest`, and the inspected `containers` and `retainedMounts` arrays. Both arrays must be empty. The journal/inventory values must match the preserved old runtime when one exists. Obtain this evidence from the old deployment, not by adding a Docker backend to the new runner.
- `queuedAdmissions`: explicitly reviewed candidate records with `executionId`, `authorityDigest`, `outboxDigest` and `queueDigest`. The read-only assessment emits `queuedCandidates` for review. Each admission must match current authority, its exact undispatched execute outbox row, and the live queue snapshot; missing or inconsistent evidence blocks activation.

Every assessment reads the actual `pgboss.job` table, including pending, active and terminal command jobs. Outbox-only, queue-only and source-action identities are not ignored. Missing execution authority blocks cutover, except positively identified non-executable denial continuations, which are tracked separately. A null outbox timestamp or an empty queue alone is insufficient. Keep all writers stopped while reviewing and finalizing these records.

From the operator environment with `DATABASE_URL` selecting the existing deployment, run:

```sh
node scripts/command-runtime-cutover.mjs assess \
  --root /srv/concord-runner --legacy-runtime /srv/concord-legacy-runtime \
  --evidence /etc/concord/cutover-quiescence.json
```

Assessment uses read-only PostgreSQL and SQLite transactions, including committed WAL state. It emits hashes/classifications rather than tokens, credentials or command output. Missing/inconsistent stores, unresolved delivery/intent, retained leases/mounts and source cleanup block activation. Omit `--legacy-runtime` only for a positively established deployment without historical identities; populated history then fails closed. Existing signed/source stores must still be assessed. An empty runtime directory is never evidence that PostgreSQL or the signed store is empty.

The administrator reviews the exact emitted assessment and authors the root-owned activation JSON matching `engineActivationSchema`: activation/store UUIDs, journal/pool UUIDs, marker ID, service UID/GID, `engineKind=rootless-podman`, inventory digest and assessment digest, with `version=command-engine-activation-v1`. Finalization requires both approved files:

```sh
node scripts/command-runtime-cutover.mjs activate \
  --root /srv/concord-runner --legacy-runtime /srv/concord-legacy-runtime \
  --inventory /etc/concord/runner-pool.json \
  --evidence /etc/concord/cutover-quiescence.json \
  --assessment /etc/concord/cutover-assessment.json \
  --activation /etc/concord/command-activation.json
```

The final live database/queue/writer/transport and inventory/marker recheck runs inside the exclusive bootstrap/cutover lock, before any activation write. The tool then prepares signed-store ledger rows, publishes the matching runtime checkpoint and finalizes signed activation last. Interrupted/mismatched checkpoints remain non-ready. Resume only with the same identities and unchanged assessment, never by replacing state. New engine eligibility does not remove any existing cancellation/failure fence or replace PostgreSQL authority. Historical Docker receipts remain readable unchanged; old identities cannot execute, prepare, cancel or clean through Podman. Resume writers only after normal readiness succeeds. A live engine switch or automatic rollback is unsupported.

Adopting a trusted replacement socket still invalidates allocation readiness. The runtime revalidates socket/store identity and readiness under the pool lock before committing a lease or create intent, then checks readiness again after its last pre-create identity validation. Recovery remains permitted through a validated replacement while readiness is false. If readiness is lost after intent but before dispatch, the durable pre-dispatch failure is recovered without rerunning that operation.

Readiness verifies the daemon, image, inventory, paths, local artifact write/readback and real resource enforcement. The native supervisor checks XFS filesystem UUID and inherited project identity through directory-fd ioctls before accessing workspace contents. No block device is exposed for UUID lookup. Probes exercise CPU throttling, memory OOM, PID denial, namespace restrictions and synchronized multi-file quota exhaustion beyond 512 MiB with bounded memory. Initial probing has a ten-minute budget; checks refresh every 30 seconds and expire after 60 seconds. Cleanup uses a 30-second scrub and a separate enforcement reprobe bounded to 180 seconds. Slot verification holds a slot lock, not the global pool lock for its duration.

### Recursive read-only fixture

Before enabling runtime or acceptance, an administrator must provide `RUNNER_SOURCE_ROOT/readiness-probe` with `top` and `nested/child` regular files containing exactly `concord-readonly-probe-v1` followed by a newline. Both files must have mode `0666`; both containing directories need public read/search permission such as `0755`. Keep the source-root parent private to the service identity. `nested` must be a real, originally writable mount, such as a dedicated bind mount with its own canary. A plain subdirectory is insufficient. Mount provisioning is an administrator action; Concord never creates this mount.

The runner mounts that fixture at both `/inputs/code` and `/inputs/context` using native `type=none` with `rbind,rprivate,rro`. Inspect's `RW` boolean is not an effective permission check. The native probe requires read-only nested mount records and `EROFS` from opening each canary for writing, without truncating or modifying it. The persistent service must see the real nested fixture in its own mount namespace; a separate disposable test namespace is not deployment evidence. Missing fixtures, wrong permissions or absent nested mounts fail readiness.

The runner captures the exact leased directory and every input submount before create, including filesystem root, source, device, inode and parentage. Protected attestation compares that complete set, not merely read-only flags. Canary file identities are passed through the same protected exchange and checked before probing. Provision fixture mounts before starting both the service and runner; differing mount views fail closed. The qualified pseudo-filesystem policy requires restricted proc/sys mounts and the measured crun mask set. Its managed `.containerenv` and empty-directory masks are tied to the verified runroot filesystem, not arbitrary read-only files at those destinations. Missing masks or extra mounts reject setup. Clean/probe containers report protected terminal status and stay alive until verified removal; they no longer perform maintenance immediately on start.

The host must also permit unprivileged tracing of a process's own trusted Git children. The supervisor uses Linux `PTRACE_GET_SYSCALL_INFO` to obtain disk-error errno directly, including errors during clone, init and hashing. It does not grant `CAP_SYS_PTRACE`, trace workload commands, or classify text printed by Git as quota evidence. The startup Git smoke check fails if this observer is unavailable. Existing PID-1 dumpability and separate control UID protect the supervisor/client from workload tracing.

## Command service configuration

The worker's deterministic command adapter requests one fixed local Node write. A second workspace member with `reviews.manage` must review it. Approval can leave an execution queued while `/capabilities` reports `runtime_not_provisioned`; neither approval nor configuring keys enables a sandbox. Denial and expiry resume analysis without executing anything.

`RUNNER_SIGNING_KEY` is an independent base64-encoded key of at least 32 bytes, shared only by worker and runner. `RUNNER_SIGNING_KEY_ID` identifies the current key. The runner can accept previous keys during rotation through `RUNNER_SIGNING_KEYS_JSON`, a JSON object mapping key IDs to base64 keys. Do not reuse `RUNNER_TOKEN`. Nonces and exact operation-body digests persist in the runner's private SQLite cache across restart. Reusing a nonce is rejected even for a completed operation; retries need fresh signatures and nonces while preserving the operation and body.

`RUNNER_VERIFICATION_TOKEN` is a separate bearer credential of at least 32 bytes shared only by runner and API. `INTERNAL_API_URL` tells the runner where to call the narrow policy verification endpoint. Browser sessions and requests with cookies or an Origin header cannot use that endpoint. It reconstructs the execution body from PostgreSQL and compares the complete digest before returning verification, without exposing repository access information.

The API, worker and runner share `CONCORD_ARTIFACT_DIR`. When the rootless runner uses a different UID, grant its UID and the application UID (1000) read/write access and directory traversal, including default ACLs for new children. Pilot planning checks `/var/lib/concord/app-data/artifacts` before deployment. If the plan reports `artifact_directory_acl_required` or `artifact_directory_unverified`, ensure that directory exists on a writable mount of the application data filesystem. On Btrfs, its containing subvolume must also be writable. `artifact_filesystem_unverified` means the planner could not confirm that this directory and the Docker data root share the filesystem reserved for application data. Use root or one of the two service UIDs as owner. Grant access and default `rwx` ACLs to UID 1000 and the runner UID in the plan, with `rwx` owner entries and masks. Set group and other entries to `---` on both ACLs and omit other named users and groups. The acceptance script initializes these ACLs on its own fresh volume. Do not mount the artifact directory inside command execution containers. Authenticated downloads check size and SHA-256 before returning bytes.

### Runtime and source integration

The `CommandRuntime` interface separates `available`, `reconcile`, `execute`, `recover`, `fenceStart`, and `cancel`. Non-launching `reconcile(request)` returns `existing`, `safe_to_create`, or `unknown` under the same durable operation lock used by allocation. `safe_to_create` neither installs a permanent fence nor grants future launch authority. `recover` never creates a sandbox; a null result proves neither historical absence nor mount release. Both `fenceStart` and `cancel` return `{ state: "not_started" | "started" | "unknown" }`. Only authoritative `not_started` proves historical absence, no in-flight launch, and a permanent same-operation launch fence. `fenceStart` may receive a credential-free source-failure identity when the original execution delivery never reached the runner. It leaves existing execution history available for collection rather than inventing user cancellation.

Fresh `execute` receives the credential-free execution request, verification digest, private prepared-source handle and a `launch(create)` guard. The concrete provider rechecks durable history and allocates inside that guard; collection runs outside it. The guard still serializes against publication/failure/cancellation fences, validates the bases and re-verifies PostgreSQL authority. Server wiring shares one source store between routes and runtime. Sources are released only after the sandbox is confirmed gone, independently of workspace cleanup. An allocation intent with an uncertain Docker outcome remains pending rather than authorizing another container. Same-operation cancellation requires an explicit supervisor acknowledgement; revocation fencing never cancels existing work.

Pool ownership and creation intent commit together in `command-runtime/runtime.sqlite`. The runtime retains original verification, image, command/body/descriptor bindings, configuration digest, artifact metadata and cleanup retry state. A private identity file and a stopped daemon identity container detect lost or replacement journals. SQLite and `flock` protect multiple processes, while the sweep resumes due collection after restart. Quarantine is retained after five cleanup failures, with five-minute reclamation retries that cannot turn the sealed failure into success or rerun the command.

Proven pre-transmission rejection is recorded separately from transport uncertainty and reclaimed as a setup failure. The native adapter has no remote create-error rejection allowlist: even HTTP 500 can follow allocation. Timeout, EOF, malformed replies or unrecognized errors cannot establish absence. Every attempted recovery advances its durable poll time, so uncertain creates cannot starve other operations. Artifact attempts are reserved separately before I/O, three per artifact with ten-second spacing; failed polling cannot consume those attempts or authorize acknowledgement/removal of an unread running sandbox.

Before configure, the UID-1001 control path binds operation/token, fresh challenge, intended configuration digest and expected input/project identities. Image-owned code returns bounded actual mount/resource/security evidence. The runner checks it against its private intent; the supervisor rechecks effective state on configure. Missing, mismatched or changed evidence cannot launch work. Attestation is still unconfigured state. After a crash, `fence-unconfigured` prevents late configuration; a configured sandbox follows ordinary cancellation/collection. An existing unconfigured container is not a never-allocated operation.

Once cleanup is authorized, retries do not send ordinary cancellation again. This includes an unconfigured sandbox whose first removal failed and a runner restarted between authorization and removal. The cleanup budget and original receipt remain durable. A visible replacement socket is adopted only after its persistent daemon and journal identities are verified; readiness is invalidated and reprobed. Incorrect daemon/journal replacements remain unavailable. The reference Compose deployment binds the socket file, so an operator must follow the recreation procedure below to make a replaced inode visible.

Workload `waitpid` stop/continue notifications cannot become terminal receipts. Self-requested ptrace stops are detached/resumed and the actual process exit/signal is retained. This is separate from trusted Git tracing. Oversized file/diff metadata does not overwrite an earlier cancellation, timeout, output-limit or resource-failure reason; ordinary exits with failed collection still report `collection_failed`.

The supervisor recomputes the configuration digest, retains bounded output in protected memory, and serves immutable 64 KiB binary chunks with lengths and SHA-256 checksums. Control input is capped at 256 KiB so JSON escaping does not reject the legal 32 KiB argv budget. The control client has a separate unprivileged UID, verified with Unix peer credentials, and carries its operation token only on stdin. The runner verifies complete objects through local artifact readback before acknowledgement/removal. The native image disables checkout filters, copies exact tracked bytes and modes, preserves symlinks/gitlinks, and compares against the immutable base through a fresh index. Binary diffs, changed files and collection time remain bounded. None of the injected tests is evidence of physical isolation.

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

See the [approved addendum](superpowers/specs/2026-09-07-command-source-preparation-design.md), [source plan](superpowers/plans/2026-09-07-command-source-preparation.md) and [runtime plan](superpowers/plans/2026-09-07-isolated-command-runtime.md). Local tests use real temporary Git repositories, HTTP/HTTPS fixtures, PostgreSQL and local artifact directories, plus injected runtime history. They require Git, util-linux `flock` and OpenSSL; native supervisor tests additionally require Cargo and a C linker. They do not prove real read-only mounts, UID isolation, quotas, resource enforcement or Docker recovery. The administrator-provisioned host and real isolation acceptance remain outstanding.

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

Run `pnpm test:command-supervisor` for local native tests, and targeted runner tests for Podman/pool/runtime injection. `pnpm exec tsc -p tests/isolation/tsconfig.json` checks the real-test driver without executing it. For approved local transport qualification, build the musl supervisor with Cargo, then run `CONCORD_PODMAN_NATIVE_TEST=1 pnpm --filter @concord/runner exec vitest run src/command-podman.native.test.ts --maxWorkers=1 --no-file-parallelism`. That test requires the documented existing Node 22 image, starts only a transient API process, builds/removes its own temporary image without pulling, and is not the mandatory physical suite.

`pnpm test:isolation` is a separate fail-closed gate, not part of ordinary unit-test selection. It requires all runtime and artifact directory settings and `RUNNER_ISOLATION_POOL_ID` equal to the UUID of an administrator-designated test pool. It fails during setup when prerequisites are missing; there is no skip switch or fake runtime fallback. It creates only operation-owned fixtures and reclaims leases through runtime cleanup. Do not point it at a production pool.

`pnpm test:acceptance` first runs the read-only `scripts/check-command-runtime-config.mjs` preflight, requiring built runner modules and administrator inspection access. It calls the existing host diagnostic and checks the actual daemon/image, subordinate ranges, per-slot hard quotas/inheritance, private-path ownership and recursive fixture. It never invokes sudo or changes services/quotas. A failed check exits before registering application-volume cleanup. On a provisioned host it selects the rootless override, mounts the shared artifact volume, and runs isolation inside the runner service under the dedicated UID. Then `playwright.command-runtime.config.ts` runs mandatory desktop/narrow approval through managed Forgejo sources and the production signed runner path, before the other browser cases. The separate `COMMAND_UI_TEST` unavailable-runtime regressions retain their original expectations. Rootless daemon state, its identity marker, the XFS pool and private bind-mounted runtime storage are never teardown targets.

The native transport and temporary image/control probes do not exercise a real XFS-backed supervisor workload. Physical security/resource cases and the browser flow remain unverified until administrator provisioning is available. No XFS backing-file size or location is selected here. No full-suite or commit is claimed by this delegated task; both remain with the parent.

The acceptance script also selects `compose.command-acceptance.yaml`. Its transport-only fixture holds one selected signed execution delivery after PostgreSQL start, forwards real cancellation unchanged, and releases the original bytes after cancellation has won. It creates no fake runner result and changes no production adapter. `ACCEPTANCE_PROXY_TOKEN` is generated by the acceptance script, and the control port binds only to `127.0.0.1` at `COMMAND_PROXY_PORT`, default 4103. The browser test verifies the signed cancellation response and native SSE `Last-Event-ID` replay of missed durable events on desktop and narrow layouts. These no-sandbox cancellation semantics complement the separate physical running-process cancellation tests. The unavailable-runtime browser suite keeps its existing selection and assertions.

The physical retained-supervisor attack test uses an explicit workload barrier rather than a short-lived process. It closes the collector before releasing the workload, then attacks the retained terminal supervisor. A local Node fixture test exercises the same barrier without Docker. `pnpm test:runner-host` includes both transport and barrier fixture tests.

## References

- [Podman API service and socket activation](https://docs.podman.io/en/latest/markdown/podman-system-service.1.html)
- [Approved Podman design](superpowers/specs/2026-09-08-podman-command-runtime-design.md)
- [Implementation plan and version-qualified evidence](superpowers/plans/2026-09-08-podman-command-runtime.md)

## One-use HTTPS reads for approved commands

The command container keeps `network=none`. A separate review can authorize
one HTTPS GET to an exact workspace-allowlisted origin. Commands with that
grant receive `CONCORD_DESTINATION_ORIGIN` and `CONCORD_DESTINATION_SOCKET`.
To read a resource, connect to that Unix socket, write its absolute HTTPS URL
followed by a newline (maximum 4096 bytes including newline), then read the
JSON reply to EOF. `status` is the HTTP status, and `bytes` is an optional
array containing the response body (maximum 32 KiB). This interface does not
grant general connectivity to package managers or follow redirects.

The runner consumes the review before opening the TLS connection. A failed
or interrupted read still consumes it. Requests for a different origin
return 403 without consuming it. Expiry, cancellation and command exit
close access; replaying a job cannot replenish a spent review. Recovery
requires the original runner journal.

## One-use secret files for approved commands

Provision each secret as a regular file of 1 to 8192 bytes at
`/run/concord-command-secrets/<workspace UUID>/<approved name>` in the
**runner** namespace. Keep the directory read-only to the runner and
outside the command container. A policy entry approves a name; it does
not create the file or import a variable from the service environment.

After attestation, the runner spends the review in its SQLite journal and
sends the bytes over supervisor control stdin. The command reads the file
at `$CONCORD_SECRET_FILE`, a sealed, anonymous file exposed through procfs.
The sandbox has no external network access. The supervisor discards stdout
and stderr and skips diff and filename collection for the entire command;
the receipt retains its exit status and marks output as withheld. All
descriptors close with the command tree and supervisor cleanup. The
operator's source file remains available for separately approved commands.
