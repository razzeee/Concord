# Runner host operations

This guide applies to the existing command executor. The [Pi migration](../.scratch/product-context-platform/issues/14-approve-execute-isolated-command.md#cutover) retains the product guarantees but does not require this host layout for the replacement backend.

Concord's isolated-command runtime uses Podman 5.8.4 with crun 1.28, a dedicated rootless systemd user socket and a separate disk-backed XFS workspace mount. The application services remain in Docker Compose. The command service does not replace or share the rootful Docker socket used to start that stack. There is no Docker execution fallback.

## Current status

Command approval, signed requests, durable continuation, receipts, reviewer controls and signed source preparation are implemented. The Podman adaptation includes a bounded native Unix API client, explicit bootstrap and activation, durable execution eligibility, quota-pool leases, protected supervisor attestation/control, recovery/fencing, readiness probes and an opt-in Compose override. Software verification and independent review passed. Dedicated-host/XFS acceptance has not passed, and configuring keys alone cannot enable execution.

The development host has no verified dedicated service or XFS pool. Disposable native API probes have verified binary exec after stdin EOF, qualified image/container inspection and the image-owned Rust control client. They are not full supervisor or quota acceptance. Do not substitute a rootful sandbox. Issue 14 remains incomplete until real isolation, fresh-volume and browser acceptance pass.

The intended deployment has a one-time host provisioning step followed by normal Compose startup. Automatic setup selects the approved dedicated-account, storage and port defaults, then requires an exact-plan confirmation.

The [automatic pilot setup design](superpowers/specs/2026-09-08-automatic-concord-setup-design.md) and [execution plan](superpowers/plans/2026-09-08-automatic-concord-setup.md) define the approved deployment. The preinstalled-package software path has passed independent review and final software tests. No end-to-end host apply is qualified yet, and package-changing transactions remain blocked on the package-installation decision.

### Automatic setup development

The [task-11 twelve-finding review](automatic-setup-qualification.md#review-findings) now has semantic evidence/provenance validation, invocation-scoped enforcement and recovery fixes. Finding 5 remains open: private execution-disk ownership is not qualified, so VM launch is explicitly blocked. The earlier host-pipeline completion claim is withdrawn. Candidate recording is neither execution evidence nor completion; production recipes remain empty.

The [four-finding re-review](automatic-setup-qualification.md#four-finding-re-review) adds complete native-observation validation, expected index-pending HTTP handling, early actor/daemon-operation stop authority, and the independent guest boot sampler/start barriers. Stop acknowledgement is not inferred from a cancelled client. Boot evidence cannot be inferred from later measurements. The sampler and FD7 receiving handoff remain physically unqualified; launch remains refused.

`node scripts/concord-setup.mjs plan --format text` or `--format json` performs unprivileged discovery and emits an exact prerequisite plan. It does not read checkout `.env`, generate secrets, build, install packages, activate an idle daemon or provision storage. Missing facts and qualification produce exit code 3 and a non-executable preview. The empty `scripts/concord-setup/qualified-fedora.json` deliberately contains no invented supported recipe.

The explicit `inspect` command uses the isolated Python bootstrap to copy a hash-bound native helper into a sealed anonymous executable FD. It requires a clean source record, a prepared helper and a terminal. It returns a rerendered plan containing bound filesystem, RPM and SELinux-recipe observations. Incomplete previews direct the operator to explicit inspection; the default flow never elevates implicitly. Apply binds the helper to the confirmed source root and digest; retained operations require the installed locator and root-owned snapshot.

Shared signed-store and PgBoss initializers bootstrap without listeners, including all three Penpot queues. Operator-side tools perform Docker, database and provider operations. Runtime tools use the dedicated UID and its Podman socket. Activation uses the runtime-finalized inventory digest and requests fresh observations while holding the cutover lock. Fresh evidence includes every normal writer and `command-transport`; populated history or started writers prevent fresh activation.

Maintenance closes ingress, captures and drains admitted work, then stops the recorded normal writers. The native publisher shares the runtime's state schema and checks generation, fixture scope, host PID/start time/PID namespace, UID/GID, groups, capabilities, seccomp and SELinux domain before releasing the physical driver. Physical execution preserves PID identity through `execve`. Cleanup and owner termination precede restoration; the runner must report real capabilities before normal ingress resumes. A live physical owner is never replaced by timeout.

Fixtures reserve operation and workspace identities before effects. Browser workspaces use normal transactional provisioning and audit/outbox records. Credentials are generated once into protected files, with an operator-readable vault under `credentials/`; checkout `.env` is not used. Physical Vitest and browser Playwright run in scoped non-root containers. Completed report identity, checksum and exit evidence support resume without rerunning tests. New acceptance invocations cannot reuse installation acceptance receipts.

An empty package transaction is executable when every qualified package is already installed. The native helper checks the live RPM prestate and required NEVRAs, records a no-op receipt and performs no package mutation or staging. A nonempty transaction reports `package_installation_decision_required` before staging. Stock DNF replay cannot satisfy the approved same-lock prestate/resolve/commit contract; using native librpm also changes DNF bookkeeping and requires a specific user decision. No native RPM installer has been enabled.

Boot services reopen the recorded backing inode and XFS UUID, recover loop bindings and attach mounts through descriptors. A native mount/socket-identity monitor gates the dedicated user manager and stops owned services when a binding changes. Service-control receipts are published before normal startup. Resume starts verified infrastructure before database inspection and restores the runner before application services. Docker project, volume and network ownership checks precede creation. A scoped SELinux controller policy provides socket access without disabling labeling; the dedicated socket uses mode `0600`. File publication records completed temporary identities before rename. Resume preserves inode birth/content checks while refreshing transient mount observations and charging only pending storage allocations.

Native artifact RPCs derive publications and retain their own image-build receipt. Native host checks cover account/subordinate ownership, SELinux enforcing, linger, cgroup delegation, XFS identity, project limits and slot ownership. Dropped-service-UID checks cover effective Podman configuration/process, enabled socket, qualified API/image, private storage access and recursive-readonly canaries before activation. Installed/start verification also checks pool, both activation checkpoints, PostgreSQL cluster/database/installation identity and required queue schema. No Node interpreter runs as root.

Final software verification passed 756 tests: 37 host-script, 15 supervisor, 81 setup Node, 51 native setup-helper and 572 workspace tests. Nine optional tests skipped: five live Forgejo, one live Penpot and three native Podman probes. PostgreSQL/bootstrap/maintenance/onboarding and real MinIO IAM tests ran. Their temporary test services and owned data were cleaned; existing containers were restored to their prior stopped state. The MinIO test build does not qualify the deployment image. Typechecking, builds, isolation/browser driver checks, both native formatting and Clippy checks, and whitespace checks passed. Formatting was corrected after the first final check, then the helper's 51 tests and Clippy passed again.

All reported independent-review findings have been rechecked and closed. Authorized Fedora qualification remains required. The tests do not establish an actual Docker deployment, enforced XFS/SELinux workload, systemd boot/restart, privileged coordinator crash cycle, OCI build or live browser pass. No host apply or privileged changes ran. Nonempty package installation still requires the recorded package-lock decision; `qualified-fedora.json` remains empty and plans therefore remain non-executable.

#### Latest five P1 findings

Native paths are under `tools/concord-setup-host/src/`; script paths are under `scripts/concord-setup/`.

| # | Implementation | Regression evidence |
|---|---|---|
| 1 | `trusted-inspection.mjs` requires the assessor healthcheck to be exactly disabled. Executable, missing and unknown healthcheck configurations cannot enter the nondispatch exception. | `project-census.test.mjs` covers CMD, CMD-SHELL, missing and extra-field healthchecks. |
| 2 | `deployment-stage.mjs::dockerFor` supplies the required reservation/completion callbacks to the actual outer Docker session. | `deployment-budget.test.mjs` uses the production constructor, reads a real archive, verifies reserve/load/complete ordering, and prevents dispatch on a deficit. |
| 3 | `installed.rs`, `lifecycle.rs`, `pilot-service.mjs` split cold startup into local/resource/image checks, owned infrastructure startup, live database validation, then writers. Public installed verification retains its database checks. | `cold-boot.test.mjs` exercises the production inspectors/service controller; native boot-sequence tests prevent writers after database failure. |
| 4 | `host_files.rs` records a checksum with the pending inode and can recover its original document from the exact recorded temporary or published inode. `host_driver.rs` revalidates that document before completing publication. | Native tests stop before the final file receipt, on both sides of rename, preserve original epoch/bytes, and reject identical bytes on an unrecorded inode. |
| 5 | `emergency.rs`, `replacement.rs`, lifecycle/service controllers and admission gates use durable stop generations independent of the transaction lock. Stop processes present verified actors individually and reports missing/changed actors. Replacement intent precedes creation; identity publication precedes starts; stop checks bracket starts and follow publication. | `emergency-race.test.mjs` uses a stale manifest, replacement barriers and real processes. Native tests prove transaction-lock independence and generation-bound clearing; admission and coordinator tests block normal reopening and stale approvals. |

Emergency state lives in the root-owned `maintenance/emergency/` directory. Creating a `stop-N` intent closes admission even if the writer is interrupted before returning. Clearing uses a separate atomic `clear-N` record under the emergency lock. Neither maintenance transitions nor service-control replacement clears this condition.

The stop path reads only protected installation identity before raising the gate, then reloads the transaction journal and enumerates actors from that fresh snapshot. The focused native barrier regression covers actor publication/start/postcheck between identity read and gate publication, and another publication between the gate and snapshot read. Both actors are enumerated, later startup is blocked, the transaction lock stays held by the coordinator, and the stop path leaves journal bytes unchanged. That regression, the existing lock-handoff and stop-generation tests, Clippy and whitespace checks passed in the final focused follow-up.

Recovery requires `resume --clear-stop N` and the confirmation phrase containing that same generation. Resume restores and revalidates owned resources, reconciles recorded replacements, starts only infrastructure for the matching recovery generation, checks the live database, then conditionally clears N. A newer stop invalidates the clear. Ordinary resume does not clear an emergency automatically. Actual systemd, Docker and mount-loss qualification remains pending.

<a id="latest-ten-finding-re-review"></a>

#### Previous ten-finding re-review

Native paths below are under `tools/concord-setup-host/src/`; script paths are under `scripts/concord-setup/` unless stated otherwise.

| # | Implementation | Targeted evidence |
|---|---|---|
| 1 | `artifacts.rs`, `host_driver.rs`, `trusted-inspection.mjs`: archive validated runtime requests; account for every Compose-project container; validate a nondispatch assessor's image, command, user, environment, mounts, security settings and declared launch name. Keep its full identity/configuration/state record separate from normal writers. Mutating resume can retire only bound, stopped assessors. | `project-census.test.mjs` rejects unknown services, hidden one-off API writers, extra mounts, altered commands/environment and concurrent or stale active assessors. Actual Docker deployment qualification remains pending. |
| 2 | `trusted-inspection.mjs`, `scripts/check-command-runtime-config.mjs`, `preflight.rs`: the installed inspector uses manifest-bound source scripts and Node built-ins. Application-only imports are lazy; runtime inspection no longer loads application `dist` or packages. Required source dependencies are checked by the native manifest validator. | `snapshot-inspection.test.mjs` executes the CLI outside the checkout without `dist` or `node_modules`. `trusted-inspection.test.mjs` loads that stripped code tree against real SQLite stores and checkpoints. |
| 3 | `lifecycle.rs`: the pre-manager fixtures action verifies only its local canary/bind identities. Full installed/service verification runs at the later guard/start gates. | Native unit/identity regressions pass. The actual systemd boot graph remains a host qualification check. |
| 4 | `artifacts.rs::read_revalidated`, `host_driver.rs`, `installed.rs`, `operator-effects.mjs`: revalidate retained observations independently while preserving original bytes, epoch, timestamp and PostgreSQL read metadata. A completed fresh stage can supersede its prior read-only attempts; unresolved write intents still block verification. | Native filesystem test preserves exact published bytes across advancing read metadata and rejects changed database authority. Superseded-read tests exclude activation, cleanup and write-budget intents. |
| 5 | `trusted-inspection.mjs`, `artifacts.rs`, `application-tool.mjs`, `operator-effects.mjs`: non-fresh inspection binds cluster ID, database OID/name and installation/plan/source identity. It checks required columns, pg-boss schema 39 and required queues without hashing user data. Resume's identity action now compares the retained identity. | `postgres-inspection.test.mjs` uses a fresh PostgreSQL database, verifies the real application identity action, accepts additional user work and rejects database/queue drift. |
| 6 | `space.rs`, `dialogue.rs`, `host_driver.rs`, `images.mjs`, `build-task.mjs`, `docker-session.mjs`: native per-write reservation checks precede builds, exports, retained copies, Docker imports and pulls. The builder has a bidirectional reservation channel; completed steps release their budget and retries reserve writes again. Actual physical-filesystem identities and shared capacity are checked. | Native budget arithmetic and a real subprocess denial-before-write test pass; Docker import/pull tests prove refusal before dispatch. Build journals retain exported-archive checkpoints. |
| 7 | `owned-launch.mjs`, `docker-launch.mjs`, `retained-acceptance.mjs`, `maintenance.rs`: persist physical launch intent, create a stopped container, bind full identity before start, and persist the waiting owner before PostgreSQL changes phase. Resume reconciles only that recorded actor and owner. | Six real child-process crash-point tests; `maintenance-split.test.mjs` commits a PostgreSQL physical owner, interrupts publication, rejects a different owner and releases only the same waiting process. |
| 8 | `lifecycle.rs::stop_recorded`, `pilot-service.mjs`: emergency stop reads the atomic retained snapshot without acquiring the transaction write lock. Extra containers cannot prevent stopping the verified recorded services; they are not included in the stop request. | Native test stops a real child while another transaction lock remains held. Service-control tests retain identity checks and prove unrelated IDs are not stopped. |
| 9 | `owned-launch.mjs`, `docker-launch.mjs`, `retained-acceptance.mjs`: browser launch identity precedes start and report validation. Resume waits for or inspects the same container and validates its report instead of refusing every existing report. Transport configuration is recreated only while drained, and changed service IDs are published before startup. | Real process crash-point tests plus retained report/publication regressions pass. Actual Playwright/container qualification remains pending. |
| 10 | `fixtures.rs`, `fixture-storage.mjs`, `operator-effects.mjs`, fixture contracts and the isolation driver: derive a separate fixture credential and create a dedicated MinIO IAM user with a named policy. Permit only Get/Put on the exact 64 predeclared workspace/session/command/execution prefixes and the exact shared readiness-probe key. Revoke the matching user and policy after owned cleanup. | Real MinIO tests cover lost create/revoke responses, unchanged credentials, all 64 paths, and denial of other data, bucket listing, object deletion, self-escalation and revoking another account. Unrelated data and a sentinel account remain usable. |

Qualification now requires `writeBudgets` entries for every key returned by `images.mjs::requiredWriteSteps`. Each entry declares a measured byte count and `build` or `application` storage role; role totals must equal `buildBytes` and `applicationBytes`. The helper charges all pending entries sharing a physical filesystem, preserves source/application headroom, and checks each write target's filesystem. No measurements have been invented for the empty recipe.

The storage IAM checks above describe the former object-store deployment. Physical acceptance now writes under its fixture's work directory. Its container does not receive the application's shared artifact directory or storage credentials.

#### Independent-review checklist

Native paths below are under `tools/concord-setup-host/src/`; setup script/test paths are under `scripts/concord-setup/` unless noted. "Native tests" means the matching Rust module's tests. The checklist records implementation and available evidence, not independent-review approval.

| # | Implementation | Evidence and remaining qualification boundary |
|---|---|---|
| 1 | `main.rs`, `bootstrap.mjs`, `elevation.mjs`, `coordinator.mjs`: elevation binds the complete request, including operation and verification level. | `bootstrap.test.mjs` runs the native binary with a substituted mutation request; coordinator/elevation tests pass. |
| 2 | `host_driver.rs`, `artifacts.rs`, `trusted-inspection.mjs`: generic publication fallback removed; derive pool, runtime request, control, assessment, activation and deployment text; inspect actual stores, daemon, images and volume bindings. PostgreSQL checks bind installation/plan/source and database identity. | Native substitution tests, actual SQLite/checkpoint tests, and `postgres-inspection.test.mjs` against fresh PostgreSQL pass. Actual Docker daemon deployment remains a host qualification check. |
| 3 | `accounts.rs`, `discover.mjs`, `plan.mjs`: reserve passwd primary GIDs, including orphan groups. | Native orphan-GID/bidirectional tests and `plan.test.mjs` pass. |
| 4 | `preflight.rs`: parse the qualification bytes captured during manifest verification; no second file reopen. | Code inspected; native source-byte substitution/identity tests pass. No privileged qualification-file race experiment claimed. |
| 5 | `scripts/concord-setup.mjs`: incomplete default preview directs the operator to explicit inspection. | Discovery/coordinator tests pass; no automatic privileged inspection is invoked. |
| 6 | `host_driver.rs::secret_reply`, `providers.mjs`: absence is a successful typed reply. | `dialogue.rs` runs a real subprocess exchange that reads an absent secret, makes a subsequent publication request and completes. |
| 7 | `runtime-tool.mjs`, `operator-effects.mjs`, `apps/runner/src/command-bootstrap.ts`: each intermediate stage verifies its own checkpoint; bootstrap also checks its identity file. | `trusted-inspection.test.mjs` verifies real marker-recorded SQLite state before finalization; operator-stage tests pass. |
| 8 | `artifacts.rs::prerequisites`, `driver.rs`, `host_driver.rs`, `trusted-inspection.mjs`: split native/service preflight, effective Podman service drop-in, pre-activation prerequisites and activation-aware pre-start checks. | `scripts/check-command-runtime-config.test.mjs` exercises effective service environment, process/PID drift and split checks. Actual Fedora account/quota/systemd integration remains unqualified. |
| 9 | `deployment-stage.mjs`, `operator-effects.mjs`: initial ready stage and its resume verify runner-only readiness. | `operator-effects.test.mjs` rejects application restoration during runner-only verification. |
| 10 | `lifecycle.rs`: guard requires, follows and binds to the socket gate. | Native unit/source binding tests pass; real boot ordering remains unqualified. |
| 11 | `installed.rs`, `artifacts.rs`, `trusted-inspection.mjs`, `runtime-tool.mjs`: live images/control, pool digest, runtime checkpoint and finalized signed checkpoint checks. | Real SQLite tests reject runtime/signed checkpoint changes and identity drift. Actual Docker deployment remains unqualified. |
| 12 | `retained-acceptance.mjs` and `tests/e2e/command-runtime.acceptance.ts`: internal Forgejo repository origin is separate from the browser URL. | Fixture/provider tests pass; live desktop/narrow acceptance remains unqualified. |
| 13 | `Dockerfile`, `apps/web/Dockerfile`: PNPM ARG declared inside each consuming build stage. | `build-arguments.test.mjs` evaluates argument scope in the actual Dockerfiles. No image build was run. |
| 14 | `transaction.rs::handoff`, `driver.rs`, `lifecycle.rs`: coordinator/lifecycle transaction locks, release around manager waits, reacquire and reload even after failure. | Native child-process test obtains the released lock, writes the real journal, and proves the resumed coordinator retains that write after an injected manager failure. |
| 15 | `apps/worker/src/service.ts`: draining queue/operation predicate precedes ordering and LIMIT. | `apps/worker/src/outbox-drain.test.ts` dispatches admitted work behind 25 unrelated rows in fresh PostgreSQL, then proves unrelated work stays undispatched. |
| 16 | `maintenance-controller.mjs`: close web ingress first; retain transport until admitted work settles. | `transport-drain.test.mjs` completes an actual in-flight HTTP request before transport shutdown. |
| 17 | `driver.rs::resume_physical_owner`: check boot/process lineage, republish the waiting owner's gate, release transaction lock while waiting, reload on return; no replacement-owner takeover. | Native live-process gate test rejects changed start time; `physical-handoff.test.mjs` resumes a waiting process from persisted identity and proves PID/start/namespace survive `execve`. Full privileged coordinator crash cycle remains unqualified. |
| 18 | `fixtures.rs`, `acceptance-fixture.mjs`, `retained-acceptance.mjs`, `physical-entrypoint.mjs`, `service-config.mjs`: protected minimal physical S3 role, readonly secret mount, project network and post-handshake credential load. | Physical subprocess and scoped MinIO tests pass. Actual Docker/workload network enforcement remains unqualified. |
| 19 | `service-entrypoint.mjs`, `tests/fixtures/command-runner-proxy.mjs`: explicitly start transport after ownership acquisition. | `service-entrypoint.test.mjs` starts a real subprocess listener, checks HTTP health, and verifies ownership release on close and startup refusal on ownership failure. |

The early six boundaries remain in place: approved helper digest/root binding; BTIME-backed durable identity; bidirectional host/subordinate allocation exclusion; effective NSS primary-only membership; rejection of numeric subordinate aliases; and independently verified empty RPM transactions with nonempty transactions blocked before staging. Their native/bootstrap regressions pass. This does not qualify the deferred nonempty package protocol.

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

The API, worker and runner share `CONCORD_ARTIFACT_DIR`. When the rootless runner uses a different UID, grant its UID and the application UID (1000) read/write access and directory traversal, including default ACLs for new children. Pilot planning checks `/var/lib/concord/app-data/artifacts` before deployment. If the plan reports `artifact_directory_acl_required` or `artifact_directory_unverified`, create that directory on the application data filesystem. `artifact_filesystem_unverified` means the planner could not confirm that this directory and the Docker data root share the filesystem reserved for application data. Use root or one of the two service UIDs as owner. Grant access and default `rwx` ACLs to UID 1000 and the runner UID in the plan, with `rwx` owner entries and masks. Set group and other entries to `---` on both ACLs and omit other named users and groups. The acceptance script initializes these ACLs on its own fresh volume. Do not mount the artifact directory inside command execution containers. Authenticated downloads check size and SHA-256 before returning bytes.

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
