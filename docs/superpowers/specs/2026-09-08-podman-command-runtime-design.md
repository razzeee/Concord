# Podman-native command runtime

**Date:** 2026-09-08
**Issue:** `.scratch/product-context-platform/issues/14-approve-execute-isolated-command.md`
**Status:** Implemented and independently reviewed on 2026-09-08; final software verification passed. Implementation plan: [Podman command runtime](../plans/2026-09-08-podman-command-runtime.md). Host provisioning, live cutover and dedicated-host physical/browser acceptance remain outstanding.

## Purpose and scope

Replace the command engine's rootless Docker integration with a Podman-native Unix-socket client. Keep the application Docker Compose stack, command policy, signed execution requests, source preparation, the supervisor's protected control and collection semantics, durable recovery rules and XFS project-quota model.

This addendum changes the engine choice in the [isolated-command design](2026-09-05-isolated-command-approval-design.md) and its [runtime plan](../plans/2026-09-07-isolated-command-runtime.md). The [source-preparation design](2026-09-07-command-source-preparation-design.md) remains authoritative for source identity, credential delivery, publication and cleanup. Parent limits and safety requirements remain unchanged unless explicitly refined here.

Use one Podman execution backend. Do not add an engine selector, a generic multi-engine framework or automatic Docker fallback. Retaining historical Docker receipts does not require continuing Docker execution. Installing a dedicated service account, allocating an XFS image, mounting filesystems and applying quotas remain separately authorized provisioning work.

## Evidence and alternatives

The [feasibility report](../../research/2026-09-08-rootless-podman-feasibility.md) separates rootless engine support from hard disk limits. The [native mount probe](../../research/2026-09-08-podman-recursive-readonly-probe.md) measured Podman 5.8.4 with crun 1.28 on the current host:

- Native `type=none` with `rbind,rprivate,rro` preserved an originally writable nested bind and produced `EROFS` on nonmutating write-opens at both levels.
- The plain-`ro` control left the nested mount writable, demonstrating sensitivity to the missing recursive attribute.
- Inspect reported `RW: true` for the successfully enforced recursive-read-only mount. That field alone cannot validate this configuration.
- Effective cgroup values matched one CPU, 512 MiB memory, no additional swap, and 128 tasks. These were configuration observations, not stress tests.
- A transient, test-only service suppressed automatic subscription mounts and hooks. This is not a production service recipe or a complete secrets audit.

The design selects native Libpod requests because the tested CLI and normal `type=bind` parsing do not accept the needed recursive option. Docker compatibility is not the selected interface. Maintaining selectable Docker and Podman execution would require two security profiles, cutover rules and physical acceptance matrices without an agreed requirement.

The initial qualification target is Podman 5.8.4 and crun 1.28, with the native API version made explicit in requests. Future versions require deliberate compatibility review and the same effective-state tests; do not select an unversioned endpoint and infer compatibility from a successful connection. No production qualification is claimed by the existing Node 22 mount probe.

## Native adapter boundary

Replace `command-docker.ts` with `command-podman.ts`. Use Node HTTP over the configured Unix socket, with an injected transport for tests. Do not invoke local Podman inside the runner container, discover an ambient connection, access a TCP endpoint, follow redirects or invoke image pulling.

Keep the adapter small and concrete. Expose only identity/image/container inspection, pool-container listing, create/start/remove, and bounded supervisor control. Replace Docker-shaped untyped inspection values with validated records containing the fields the runtime actually uses. Do not preserve a generic raw-CLI escape hatch.

| Operation            | Native API family and rules                                                                                                                                                                                                    |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Identity             | Read `/libpod/info` and the established pool marker. Check rootless mode, systemd cgroup v2, qualified OCI runtime and service/store binding.                                                                                  |
| Image                | Inspect a local `repository@sha256:<digest>` reference. Require the expected supervisor protocol label, immutable image ID and no declared image volumes. No tag or pull fallback.                                             |
| Container inspection | Inspect the exact owned name or full ID. Normalize and verify returned identity, pool labels, image, lifecycle and configured mounts. A specifically recognized missing-container response means absent, not safe to allocate. |
| Pool listing         | List all states with the pool label filter, then validate every returned identity before interpreting ownership.                                                                                                               |
| Create               | Submit a strict server-generated SpecGenerator body, validate the returned full ID and inspect the created container before starting.                                                                                          |
| Start and removal    | Address only a verified owned container. Preserve start uncertainty. Verify absence after removal before releasing sources or a slot.                                                                                          |
| Control              | Native exec-create, exec-start/attach and exec-inspect, with fixed command and UID/GID, no TTY, bounded stdin/stdout and verified completion.                                                                                  |

Encode endpoint identifiers as path components; do not concatenate unvalidated names or image references into URLs. Bound JSON bodies, diagnostics and framed streams before parsing. Keep the parent's metadata, create/start/remove, artifact and control budgets. Raw API errors may contain paths or request data and must not reach audit, API receipts or logs.

The create error outcomes remain `not_dispatched`, `rejected` and `unknown`. Local validation or proven failure before transmission may establish `not_dispatched`. Only version-qualified responses that prove pre-allocation rejection may establish `rejected`; the implementation must cite and test each accepted response. Do not map an entire HTTP status class to rejection. Partial writes, timeout, EOF, malformed/truncated responses, unrecognized errors and post-create inspection failures remain `unknown`. A later 404 does not erase uncertain creation history or authorize a second execution.

## Fixed container policy

Submit explicit namespace, resource and security settings rather than rely on Podman defaults:

- Workload UID/GID `1000:1000`; no privileged mode; all capabilities dropped; no-new-privileges; core dumps disabled.
- Read-only root, `read_write_tmpfs=false`, no restart or auto-remove, and production logging disabled. The spike's diagnostic log configuration is not production policy.
- No network, no IPC shared-memory mount, private PID/UTS/cgroup namespaces, no added devices or host namespaces.
- One CPU, 536870912-byte memory limit, zero additional swap allowance and 128-task limit, checked against effective cgroup state.
- Exactly the leased slot at `/workspace` as a writable private bind, plus selected immutable code/context bases at their fixed read-only destinations.
- Explicit fixed environment; no host environment, HTTP proxy inheritance, image volume mounting, implicit workload secrets, config-injected volumes or executable hooks.

Use the measured native `type=none` request with explicit recursive binding, private propagation and recursive-read-only attributes for source bases. Keep source URLs, credentials, parent directories, runner state and sockets out of workload mounts. Normalize Podman inspect without treating `RW: true` as proof of writable access or accepting arbitrary unverified mounts.

Validation has two stages. Before start, verify static container identity, image, labels, resource/security configuration and explicit source/destination/options. Before accepting workload configuration, trusted supervisor code validates effective mount records and resource settings, including every mount under each input root. Unexpected host-data mounts, writable input submounts or unverified effective constraints reject setup without spawning the command. Record a bounded setup failure and perform normal cleanup rather than pretending allocation never occurred.

Add a required protected pre-configuration attestation exchange to the supervisor control protocol, identified by a pinned image capability. Through the UID-1001 control path, the runner supplies operation identity, intended configuration digest, expected input identities and a fresh challenge, binding the operation token without launching the workload. Image-owned supervisor code returns a bounded report of actual mount records, input identity, effective cgroups and security state, bound to that operation/digest/challenge. The runner validates the report against its own private intended configuration before sending `configure`. The supervisor requires that attested binding and rechecks effective state when accepting configuration; a changed or absent binding cannot spawn work. Neither workload output, logs nor files written in the workspace may supply this evidence.

The attestation state participates in existing unconfigured fencing. A missing, malformed or mismatched report produces setup failure and cleanup without executing the command. A crash after attestation but before configuration leaves a cancellable, unconfigured sandbox; attestation is not execution or permission to bypass a later fence. Exact report fields and frame bounds belong in the implementation plan, but the protected exchange and both validation responsibilities are required architecture.

Readiness retains the actual originally writable nested-mount canaries and requires `EROFS`, not `EACCES`. Confirm nested mount parentage and source identity. The persistent service must see the fixture in its own mount namespace. A fixture mounted only in a separate private test namespace is insufficient for deployment acceptance. Multiple nesting levels, filesystem backing, SELinux labels and service restarts need physical coverage beyond the initial spike.

## Protected control and collection

Keep the image-owned native supervisor as PID 1 with workload UID 1000. Run its fixed control client as UID/GID `1001:1001`, with no TTY. Preserve peer-credential checks, nondumpability, authentication and the configuration digest. The random token travels only through exec stdin, never arguments, environment, labels, URLs or diagnostics.

Native exec must correctly signal stdin EOF without discarding the response, because the control client reads input to EOF before contacting the supervisor. Decode multiplexed stdout/stderr with bounded frame headers and lengths, including fragmented headers/payloads. Verify exec exit status and supervisor acknowledgement; HTTP success alone is not acknowledgement. Keep the 256 KiB control-input bound, existing response/time limits, 64 KiB artifact chunks, exact lengths and checksums. Do not substitute container logs for the protected artifact protocol.

Preserve all existing cancellation and collection rules: unconfigured fencing, genuine stopped/continued process handling, descendant quiescence, first terminal winner, independent artifact retry budgets, collection before acknowledgement, no removal of unread running workloads due merely to control transport errors, and independently durable source/workspace cleanup. No engine adaptation may weaken supervisor or UID-1001 isolation to make exec work.

## Store and journal identity

A Podman API process can exit when idle and return through socket activation. Its PID, uptime or socket inode is not execution-store identity. Use three durable bindings:

1. Dedicated host service UID/GID and the restricted Unix socket.
2. An administrator-established stopped, mount-free pool identity container, pinned by full container ID in root-owned inventory.
3. The existing fsynced local journal identity and SQLite record, explicitly bound to `rootless-podman` and that marker.

Introduce `command-pool-v2` for the engine binding. Retain pool UUID, XFS UUID, source/workspace roots, subordinate mappings, slot IDs/project IDs and exact 1073741824-byte limits. Replace Docker daemon identity with explicit Podman engine kind, marker ID and expected journal identity. Use `/run/user/<serviceUid>/podman/podman.sock` as the reference restricted socket. Do not modify a persisted inventory digest in place to bypass its mismatch check.

Fresh bootstrap is an explicit operator action on a new runtime journal directory, never ordinary runner startup. It generates the journal identity, establishes the stopped identity container with matching pool/journal labels using the pinned image, and supplies its full ID for the administrator-owned inventory. Persist and flush bootstrap identity before creating the marker so interruption remains diagnosable. A partially completed bootstrap stays unavailable until the operator reconciles it; it cannot regenerate identities until something happens to match. Deployment acceptance must cover interruption at each bootstrap boundary.

Bootstrap has an explicit non-ready state bound to engine kind, service identity, pool UUID and journal UUID. It authorizes only inspecting/creating the named mount-free identity container, not quota probes, maintenance containers or command allocation. Finalization records the marker's full ID and administrator-approved inventory, validates their agreement, and enables normal startup checks. This is the sole exception to requiring a finalized marker before engine effects. Missing finalized state never invokes the old automatic `claimPool` behavior during runner startup.

Normal startup requires the expected full marker ID, stopped identity command, image/protocol, empty mounts and matching labels, alongside the journal identity. Missing/replaced markers, changed store binding, copied conflicting journals or unexpected inventory changes fail closed. Do not silently recreate an established marker, reset the Podman store, or treat loss of state as no previous execution. Restore of a whole store/journal remains an explicit operator recovery task; concurrent clones may not claim the same pool.

API-process restart with unchanged store and socket is recoverable. A replacement socket invalidates readiness; revalidate ownership and established store/journal identity before reprobes. The socket-file Compose bind still retains an old inode if the host replaces the socket, so retain the explicit runner-container recreation procedure without touching journals, leases or source storage. Do not mount the entire `/run/user/<uid>` directory as a workaround.

## Docker history and cutover

Keep `command-result-v1` readable with the finite provenance kinds `rootless-docker` and `rootless-podman`. New executions must emit Podman provenance and the actual immutable image digest. Historical Docker result JSON in PostgreSQL, route caches or exported receipts remains unchanged. This compatibility is justified by persisted data, not a selectable execution backend.

Bind the runtime journal to Podman before any engine effect. Existing untagged journals are Docker-era journals, not empty Podman state. Reject them for Podman execution, inspection, cancellation and cleanup, even if no result exists yet. A missing result can still mean an allocated or ambiguous Docker operation.

Before cutover, inventory actual deployment state. This repo's tests and unprovisioned development status do not prove that every possible deployment has no Docker history. If Docker work, ambiguous intent, retained mounts or pending cleanup exists, use the old deployment to resolve it before switching. No database reset, blanket cancellation, inventory-hash replacement or journal deletion is part of migration.

Preserve signed-operation replay records, cancellation/failure fences and source-preparation identity at cutover. Add an operation-to-engine eligibility ledger to the existing signed-operation store, plus a finalized activation record binding that store to the new runtime journal, pool marker and engine kind. Every action naming an execution, including preparation, failure and cancellation, consults the same execution identity. New eligible identities are bound atomically with signed action admission before any side effect; conflicting bindings are rejected, not overwritten. The runtime checks the binding before reconciliation, no-start proof or allocation, and routes check it before engine-dependent source cleanup. Pure retrieval of a cached terminal receipt remains possible without engine access.

An explicit operator cutover assessment establishes the activation record while API mutations, worker dispatch and the old runner are quiesced. It reconciles PostgreSQL command/outbox state, signed-action records, runtime intent/leases and pending source cleanup. Their union, not absence from any one store, determines prior delivery/history. It records Docker bindings for historical execution identities without rewriting request bytes, responses or fences. Any unresolved delivery, ambiguous intent, retained mount or pending cleanup blocks activation and must be resolved using the old deployment. Only positively established never-dispatched queued work and newly admitted operations may receive Podman bindings. Missing or inconsistent evidence means unknown and blocks cutover. Old in-flight transports must be settled before resuming dispatch; the operator may not switch live writers between engines.

Normal runtime startup requires the finalized cross-store activation binding and refuses populated legacy stores without it. It does not perform migration implicitly. A fresh runtime directory alone cannot establish an activation record or make a historical identity eligible. Tests must exercise the guard with a fresh Podman journal and populated old route/PostgreSQL state, including late retries and cancellation/failure messages. Database assessment belongs to the operator tooling, not direct database access from the runner. Exact ledger schema and checkpoint mechanics belong in the plan; the authority, quiescence requirement and check locations are fixed here.

No current operator cutover or data migration is authorized by writing this design. Read-only cutover assessment and fail-closed refusal belong in the adapter work; repairing an actual deployment requires a separately reviewed operator procedure.

## Dedicated service and deployment

Keep the application stack on its existing Docker Compose deployment. Replace only the command service with a dedicated rootless Podman account and socket activation. The account must not belong to the rootful Docker group. Preserve explicit subordinate UID/GID mappings for workload UID 1000 and control UID 1001; do not substitute ownership-squashing or keep-id/auto mapping without a new design.

Use controlled server-side containers configuration, a documented empty service-user `mounts.conf` override and an explicitly empty trusted hooks directory. The chosen files and directory ancestry must resist workload modification. Disable configuration-provided volumes, devices, environment injection and proxy inheritance. The hidden test-only default-mount flag used in the spike is not the production recipe. FIPS mounting follows a separate path, so configuration inspection alone cannot prove that no implicit host-data mounts exist.

Inspect the resulting mount set and validate effective mounts before workload configuration. Reject unapproved secret/subscription/FIPS/host-data mounts rather than hiding their presence. Pseudo-filesystems and standard restricted devices need an explicit checked policy; their presence is not permission for arbitrary extra binds. Preserve SELinux/seccomp and validate labeling of freshly published bases. Do not disable labels, use unconfined seccomp, relabel unrelated paths, or expose the service home or Podman store to the runner/workload as a shortcut.

Update the rootless Compose override, host wizard, diagnostics and acceptance preflight for Podman socket activation, marker identity, qualified image and effective service configuration. An idle API process is normal when its socket is active. Retain exact daemon-visible paths, XFS project/inheritance verification, cgroup delegation, result-store checks and fail-before-volume-reset acceptance behavior. Remove `docker-cli` from the runner image when no command-engine code uses it; the application's Compose tooling remains unchanged.

No disk-image size/location is selected here. XFS loop-backed storage on the existing Btrfs host remains a provisioning option, not a quota bypass. Rootless Podman does not assign a quota to the external workspace bind. Keep administrator-owned project settings and the independent 512 MiB memory versus 1 GiB disk enforcement test.

## Approved test seams

Use red-green cycles at the following public boundaries, preserving the existing contract, PostgreSQL, worker, source-store and native tests:

| Seam                                                     | Required coverage                                                                                                                                                                                                                                                                                     |
| -------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Native API client with injected transport                | Exact qualified request bodies/paths; no pull/redirect/ambient socket; JSON and frame bounds; fragmentation; stdin half-close; exec status; error classification and interrupted requests                                                                                                             |
| Runtime and pool with durable local state                | Store/journal bootstrap, identity loss, API restart, socket replacement, interrupted create/start, no rerun or Docker fallback, cancellation/fencing, artifact recovery, fair polling, quarantine and cleanup                                                                                         |
| Contracts and persisted receipts                         | New Podman provenance; unchanged historical Docker JSON; rejection of foreign/untagged journals; quiesced cross-store activation and operation eligibility; replay and fences retained across cutover; no old-engine operation allocated or cleaned through Podman                                    |
| Host readiness and supervisor effective-state validation | Controlled defaults/hooks/environment, forbidden implicit mounts, truthful native inspect normalization, protected operation-bound attestation before configuration, crash/cancel during attestation, effective resource/mount rechecks before command spawn, failed probes and idle-service behavior |
| Real dedicated-host acceptance                           | Recursive read-only canaries, XFS limits, CPU throttling, memory/swap/PID enforcement, UID-1001 control and supervisor attacks, binary collection, daemon/API restart, cancellation, source/workspace cleanup and browser approval/replay                                                             |

Promote the disposable mount experiment into repeatable, version-qualified tests without retaining its hidden-service-flag recipe as production setup. Exercise real native exec and supervisor control as a separate early tracer bullet; mount feasibility does not prove attach-stream behavior. Temporary probes and local tests must clean only their own resources and preserve existing stores/images.

Run typechecking and single test files regularly, then the full serialized software suite with PostgreSQL/MinIO and native tests. Review both documented standards and this spec before committing implementation. The physical suite must fail rather than skip when its designated dedicated-host prerequisites are absent. Issue 14 remains open until real isolation, fresh-volume and browser acceptance pass under Podman.

## Implementation map

- `apps/runner/src/command-podman.ts`: new native client replacing `command-docker.ts`.
- `command-runtime.ts`, `command-pool.ts`, `command-host-runtime.ts`: normalized records, explicit engine/store binding, recovery and readiness integration.
- `apps/runner/src/commands.ts`: signed-operation eligibility ledger, finalized activation checks and historical cached-result handling.
- `apps/runner/supervisor/`: effective-state validation where needed; preserve protected control and XFS logic.
- `packages/contracts/src/command-execution.ts`: truthful current/historical provenance and corresponding consumer checks.
- `scripts/check-runner-host.mjs`, `scripts/check-command-runtime-config.mjs`, `scripts/setup-runner-host.sh`: Podman-aware read-only checks and guided setup, without automatic privileged provisioning.
- `Dockerfile`, `compose.runner-rootless.yaml`, host runbook and physical/browser fixtures: scoped deployment and acceptance changes.

The user approved this written design for implementation. The linked plan specifies the cross-store cutover guard, bootstrap interruption states, protected attestation, native exec framing and response classification. This documentation change does not implement application code, provision the host or perform cutover. The parent session delegates and integrates implementation; no commit is requested here.
