# Runner host operations

Use this guide to enable sandboxed commands on a dedicated Linux host. The application services stay in Docker Compose. The command executor uses Podman 5.8.4, crun 1.28, a private rootless socket, and a disk-backed XFS mount. It has no Docker fallback. The proposed replacement in [Issue #14](../.scratch/product-context-platform/issues/14-approve-execute-isolated-command.md#cutover) has separate host requirements.

## Current status

The runner uses the Podman Unix API. Pool finalization binds the signed operation store to the pool journal. The runner allocates a workspace only after its readiness probes pass.

Dedicated-host acceptance is still pending. The development host has no verified rootless Podman service or XFS pool for the isolation and signed-command acceptance suites.

## Workbench editing guests

To enable editing guests, set both variables on every API instance and restart them together.

| Variable                         | Value                                                                                                                |
| -------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `CONCORD_WORKBENCH_GUEST_DIR`    | Directory with a trusted Linux `kernel` and a `boot.cpio` that starts Pi over virtio serial.                         |
| `CONCORD_WORKBENCH_GUEST_SHA256` | Lowercase SHA-256 digest of `kernel` followed by the lowercase digest of `boot.cpio`, with no spaces or line breaks. |

Supply the digests separately from the image. Concord verifies private copies before boot. Opening a session, listing skills or pushing a branch enrolls the thread. After enrollment, removing the settings blocks those operations.

Run the API as a non-root user on x86-64 Linux with KVM, QEMU, Git, util-linux and e2fsprogs. Reserve 2 GiB per active guest plus staging space under `CONCORD_WORKTREE_ROOT`. Keep the journal and Git worktree on the same filesystem. Preserve the journal's `editing-guest` marker when restoring a journal.

Use one API process or route all requests for a thread to the same process, regardless of which collaborator sends them. All processes must share the worktree filesystem and its `flock` locks. Only the process that [holds the lock on `editing-guest`](../packages/agents/src/workbench-guest.ts) can serve the guest. Close its session before moving a thread to another process. A request to a second process fails while the first owns the guest.

Before enrollment, move ignored files such as local credentials out of the thread's worktree. Concord refuses to start a guest if it finds ignored files or populated submodules. Pi cannot write new ignored files. Concord marks existing drafts and new files with Git's `--intent-to-add` so later ignore rules cannot hide them.

Pi writes files in the guest. Concord replaces the matching file in the thread's Git worktree before it confirms the write. If the file changed since Pi read it, Pi must read it again before writing. Diff, command review and publication use the Git copy. Reopening a thread restores those files alongside the original read-only revision. Commands still require the existing runner. If two people steer the same turn, Concord blocks edits and commands until it can identify one requester.

To run reviewed Workbench commands in fresh guests, set the same two image variables on the runner. Configure [signing, verification and shared artifact storage](#command-service-configuration). The runner needs the same host tools as the API, plus GNU tar on both hosts. The guest needs Git, Bash, a writable `/tmp`, the executables you approve and the [command launcher](../tests/guest/command) at `/bin/concord-command`. Rebuild older images with the [separate Pi and command cgroups](../tests/guest/init) before enabling commands. The production runner still requires a ready Podman pool and its bound journal before it can claim a guest launch.

Allow 4 GiB free under `RUNNER_CHECKOUT_ROOT`. One reviewed command at a time holds the slot. The runner checks both 1 GiB disk reservations before boot. Each image file can use up to 256 MiB. Each compressed capture archive can use up to 20 MiB and expand to 128 MiB. The shared artifact directory admits up to 8 GiB of captures across workspaces. When it fills, archive or remove only captures whose reviews and executions no longer need them.

Keep `command-state` and its locks together across restarts. The runner retries slot cleanup at startup and before dispatch. Failed cleanup blocks reuse and publication of the pending receipt. If the runner lost the claim response or stopped after verification without saving a receipt, `workbench_dispatch_unconfirmed` means the outcome remains unknown. Preserve the journal and the original operation ID. A new request could run the command twice.

The runner checks the restored files against the review diff before claiming the command. The receipt diff compares the final files with the pinned base, so it includes the reviewed edits. Commands run in a disposable copy. Their writes never update the thread.

After `pnpm build`, run `pnpm test:guest` on a [compatible development host](research/2026-12-12-workbench-sandboxes.md#run-the-probe). The basic Pi transport check always builds a local fixture. Set both guest image variables to run the isolation and Workbench checks against the deployed kernel and initramfs. Otherwise they use the local fixture too. The [command probe](../tests/guest/isolation.mjs) needs Node.js, sleep and a guest libc compatible with the host compiler. Set `TEST_DATABASE_URL` to a disposable PostgreSQL database to include collaborator reload, publication and [command review](../tests/guest/review.sh). The review test needs `curl`, `jq` and `uuidgen`. It substitutes test admission for the production pool checks and runs the command in KVM.

To build a development initramfs, run [build.sh](../tests/guest/build.sh) in an empty directory. Pass the path to the pinned `pi-env` daemon followed by `--image-only`. The test image uses the local kernel and tools. It has not passed production isolation acceptance.

### Qualify command guests

After `pnpm build`, set `TEST_DATABASE_URL` to a disposable PostgreSQL database and run `pnpm test:guest:integrations`. The approval tests reset the test database. This suite runs the isolation and review checks above, signed commands with one-use grants, and browser checks with authorized screenshot retrieval. The test runner substitutes pool admission and prepared sources. It verifies both grant and browser decisions against PostgreSQL. It needs no XFS pool.

With neither guest variable set, the suite builds a local image with the [pinned browser driver](../apps/runner/browser-qa/package-lock.json). The builder needs npm, `ip`, `fc-match`, a sans font and the libraries for Chromium headless shell. Grant tests need OpenSSL. To keep the image for repeat runs, use `--image-only --browser` with the builder. Pin the kernel and compressed `boot.cpio` as described above. The guest needs 1344 MiB of RAM to unpack Chromium and run Pi. The command still has a 512 MiB limit.

With both guest variables set, the suite checks that image against the supplied digests. It needs the [sealed file launcher](../tests/guest/secret.c), [HTTPS relay](../tests/guest/destination.mjs), and browser runtime. The [guest init](../tests/guest/init) enables loopback for the disposable preview and mounts the pinned base at `/inputs/code`. QEMU has no external network interface.

| Operator task                           | Start here                                                                                                                     |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| Set up a host for the first time        | Run [guided setup](#guided-setup), then [configure the runtime and pool](#concrete-runtime-setup).                             |
| Connect the application runner          | Set the [command service configuration](#command-service-configuration) and run [runtime verification](#runtime-verification). |
| Recover after the Podman socket changes | Follow [daemon socket replacement](#daemon-socket-replacement) with the original project and volumes.                          |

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

Install a trusted supervisor image by repository manifest digest in the dedicated store before enabling execution. A config ID is not a substitute for the manifest digest. Required image labels are `concord.supervisor=command-supervisor-v1` and `concord.attestation=command-attestation-v2`; declared volumes are forbidden. The v2 capability requires protected setup for clean/probe modes as well as workloads. Older images are rejected before allocation. The native client never calls a pull endpoint.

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

Use `docker compose -f compose.yaml -f compose.runner-rootless.yaml ...` only after pool provisioning and finalization below. The normal Compose stack can still serve repository operations without the override. Missing configuration reports `runtime_not_provisioned`; configured but probing, unhealthy, exhausted or quarantined capacity reports `runtime_unavailable`. `/health` remains independent.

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

### Initialize a new pool

Build packages with `pnpm build`. Create a root-owned JSON request containing `poolId` (a new UUID), `serviceUid`, `serviceGid` and the pinned `image`. As the dedicated runner user, run:

```sh
node scripts/command-runtime-setup.mjs bootstrap \
  --root /srv/concord-runner --request /etc/concord/bootstrap-request.json
```

Bootstrap saves the journal identity before it creates the stopped pool marker with no mounts. If a response is lost, retry with the same root. Bootstrap accepts a matching marker and leaves the pool unavailable if it cannot establish a match. Record the returned `markerId` and `journalId` in the root-owned pool inventory, then run as the same user:

```sh
node scripts/command-runtime-setup.mjs finalize-pool \
  --root /srv/concord-runner --inventory /etc/concord/runner-pool.json
```

Finalization binds the signed operation store to the pool journal. Keep both private stores together across restarts and restores. Start the Compose stack after finalization; the runner still needs to pass its readiness probes before allocating a workspace.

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

The API, worker and runner share `CONCORD_ARTIFACT_DIR`. When the rootless runner uses a different UID, grant its UID and the application UID (1000) read/write access and directory traversal, including default ACLs for new children. The acceptance script initializes these ACLs on its own fresh volume. Do not mount the artifact directory inside command execution containers. Authenticated downloads check size and SHA-256 before returning bytes.

### Runtime and source integration

After a crash, preserve `command-runtime/runtime.sqlite`, its private identity file, the stopped daemon identity container, and prepared sources. The runner compares those records before it allocates another workspace. It checks PostgreSQL authority before repository access, before publishing a prepared source, and before starting the command.

| What the runner reports           | What it means for recovery                                                                                                                   |
| --------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| Unknown start state               | A timeout or HTTP 500 can follow container creation. Keep the operation pending. Do not retry under a new ID.                                |
| Verification denied after a grant | The runner blocks a new start. If execution already began, it collects the original receipt. Restoring access does not rerun it.             |
| Source preparation failed         | Check the preparation reason and the separate source cleanup state. A preparation failure alone supplies no process output or exit status.   |
| Workspace quarantined             | After five cleanup failures, the runner retries reclamation every five minutes. Reclamation does not rerun the command or change its result. |

The runner releases prepared sources only after it confirms the sandbox is gone. It reads collected artifacts back and checks their SHA-256 checksums before acknowledging removal. If the socket changed during recovery, follow [daemon socket replacement](#daemon-socket-replacement).

### Preparation storage and scheduling

`RUNNER_CHECKOUT_ROOT/command-sources` contains separate private mirrors, staging, published bases and source state. These are separate from generic repository helpers and from the runtime workspace pool. The runner image installs Git and util-linux `flock`. Every writer inherits its cross-process locks, including through a runner crash. Staging and publication must share a filesystem for atomic rename. Recovery validates the manifest, exact commit, index/worktree contents, object self-containment and sanitized metadata rather than accepting directory existence.

Production repository URLs are credential-free HTTP(S). HTTPS uses verified certificates. Plain HTTP requires an exact origin in the comma-separated `RUNNER_TRUSTED_REPOSITORY_HTTP_ORIGINS` setting. An empty setting permits no plaintext repository origin. Redirects and HTTPS downgrade are rejected, authorization is repository-scoped, and Git does not inherit ambient configuration, proxies, hooks, credential helpers or filters. `RUNNER_ALLOW_LOCAL_REPOSITORIES` does not enable local paths for signed preparation; local-repository and certificate-authority capabilities are injected by tests, not request fields. Credential-bearing worker/runner traffic must remain inside the trusted deployment network or use authenticated encrypted transport. Do not put these routes behind body-logging proxies.

The fixed defaults are a persisted 15-minute deadline and three shared attempts; a 240-second preparation pass; 90-second fetches; 30-second other Git/cleanup work; 10-second verification/lock waits; and 64 KiB preparation requests, responses and retained Git diagnostics. Preparation HTTP calls time out after 250 seconds. Failure acknowledgements are bounded separately and can report pending while reconciliation continues. At most two preparation passes run per source root, one per workspace/execution. Admission reserves storage and checks free space on affected filesystems. Limits are 4 GiB per mirror, 8 GiB per target and 32 GiB total, with 2 GiB free beyond reservations. These are admission/abort thresholds that can overshoot between samples, not filesystem quotas or the runtime's hard 1 GiB workspace limit.

`command-source-reconcile` remains dispatchable while execution is unavailable. A startup/10-second sweep claims up to 100 due targets with seven-minute leases and durable outbox generations. Exhausted or lost jobs are replaced after lease expiry without changing signed action identity. Pending work retries after 30 seconds, slowing to five minutes after repeated uncertainty or five cleanup failures. Source cleanup can remain pending/failed after command terminalization; affected paths stay fenced and quarantined until verified cleanup. No timer converts uncertain runtime history into a no-start claim. API receipts and ordered events expose the preparation failure and independent cleanup state; valid never-started source failures resume analysis once, while cancellation and post-start staleness retain the parent rules.

One `CommandSourceDeadline` begins at preparation HTTP handling and is passed through verifier calls, locks, both recovery checks, Git work and publication. Verification receives its abort signal, and each lock wait uses only the remaining budget. Expiration leaves unfinished staging for durable cleanup rather than starting a new cleanup budget in the expired pass. Cleanup flushes both surviving parent directories before recording `completed`, including retries where deletion already happened. Capacity admission reclaims stale reservations only while holding each corresponding slot lock; surviving Git subprocesses retain their reservation through inherited locks.

See the [approved addendum](superpowers/specs/2026-09-07-command-source-preparation-design.md), [source plan](superpowers/plans/2026-09-07-command-source-preparation.md) and [runtime plan](superpowers/plans/2026-09-07-isolated-command-runtime.md). Local tests use real temporary Git repositories, HTTP/HTTPS fixtures, PostgreSQL and local artifact directories, plus injected runtime history. They require Git, util-linux `flock` and OpenSSL; native supervisor tests also need Cargo and a C linker. Real read-only mounts, UID isolation, quotas, resource enforcement and Podman recovery require isolation acceptance on the administrator-provisioned host.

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

Run targeted runner tests for Podman/pool/runtime injection. `pnpm exec tsc -p tests/isolation/tsconfig.json` checks the real-test driver without executing it. For approved local transport qualification, build the musl supervisor with Cargo, then run `CONCORD_PODMAN_NATIVE_TEST=1 pnpm --filter @concord/runner exec vitest run src/command-podman.native.test.ts --maxWorkers=1 --no-file-parallelism`. That test requires the documented existing Node 22 image, starts only a transient API process, builds/removes its own temporary image without pulling, and is not the mandatory physical suite.

`pnpm test:isolation` is a separate fail-closed gate, not part of ordinary unit-test selection. It requires all runtime and artifact directory settings and `RUNNER_ISOLATION_POOL_ID` equal to the UUID of an administrator-designated test pool. It fails during setup when prerequisites are missing; there is no skip switch or fake runtime fallback. It creates only operation-owned fixtures and reclaims leases through runtime cleanup. Do not point it at a production pool.

Build the [browser command image](../apps/runner/browser-qa/Containerfile) on the trusted builder. Set `SUPERVISOR_IMAGE` to the digest-pinned supervisor image with Node, npm, and a Playwright-supported Debian or Ubuntu base. Set `BROWSER_IMAGE` to the repository and tag you will publish.

```sh
podman build --build-arg SUPERVISOR_IMAGE="$SUPERVISOR_IMAGE" \
  -t "$BROWSER_IMAGE" apps/runner/browser-qa
podman push "$BROWSER_IMAGE"
```

Install the published digest in the runner's store and set `RUNNER_COMMAND_IMAGE` to that digest. The image contains the check driver, Chromium headless shell, and its libraries. Qualify the image with `pnpm test:isolation` and `pnpm test:acceptance` on the designated disposable test pool before production use.

To enable a repository, commit [concord-draft-preview.json](../tests/isolation/concord-draft-preview.json) and a disposable [preview server](../tests/isolation/draft-preview.mjs) at its root. The example server serves this [draft page](../tests/isolation/draft-preview.html). The driver starts the server in a separate Node process with permission to read the application source. The command sandbox provides loopback without external network access. The server does not inherit the driver's environment or output streams. Concord reads the manifest from the exact application revision in the confirmed proposal. New commits inherit the setting without an API restart. Removing the manifest prevents execution after the next synchronization. Contributors can still confirm a check. If the manifest is missing or invalid, Concord records the attempt as blocked.

The driver can submit a named draft and reload the page to check whether the draft remains listed or the list is empty. It can also follow confirmed steps before it captures the viewport. Rebuild and deploy the browser command image before you enable these steps. The worker blocks a capture if the driver does not report the expected number of completed steps. It stores the PNG under the confirming attempt.

`pnpm test:acceptance` first runs the read-only `scripts/check-command-runtime-config.mjs` preflight, requiring built runner modules and administrator inspection access. It calls the existing host diagnostic and checks the actual daemon/image, subordinate ranges, per-slot hard quotas/inheritance, private-path ownership and recursive fixture. It never invokes sudo or changes services/quotas. A failed check exits before registering application-volume cleanup. On a provisioned host it selects the rootless override, mounts the shared artifact volume, and runs isolation inside the runner service under the dedicated UID. Then `playwright.command-runtime.config.ts` runs desktop/narrow Workbench approval dock coverage and separate authenticated API approval through managed Forgejo sources and the production signed runner path, before the other browser cases. The separate `COMMAND_UI_TEST` unavailable-runtime regressions retain their original expectations. Rootless daemon state, its identity marker, the XFS pool and private bind-mounted runtime storage are never teardown targets.

The acceptance script selects `compose.command-acceptance.yaml`. For Workbench approval, a test model asks for `node --version` and a second workspace member reviews the parked command. For signed execution, the transport fixture holds one delivery after PostgreSQL records the start, forwards cancellation, and releases the original bytes. The browser test checks the signed cancellation response and the durable receipt on desktop and narrow layouts. The script generates `ACCEPTANCE_PROXY_TOKEN` and binds the control port to `127.0.0.1` at `COMMAND_PROXY_PORT`, default 4103.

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
