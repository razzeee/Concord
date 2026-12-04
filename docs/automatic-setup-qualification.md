# Automatic setup qualification

The twelve-finding review supersedes the earlier completion claim. Eleven findings have software fixes and focused regression coverage. Finding 5 remains open: the immutable-base/private-execution-disk ownership algorithm is not qualified, and `launch-vm` now refuses with `qualification_private_execution_storage_unresolved` before confirmation or QEMU. The Python QEMU entrypoint refuses too. Preparation reports a non-executable staging result, not launch authority. See the [ownership research and concrete choices](research/2026-09-14-qualification-image-ownership.md).

No physical qualification has run. `qualified-fedora.json` remains empty. This is not completion of task 11 or of the host launch pipeline.

The user selected a dedicated non-root storage broker with retained failure disks, one live VM and QEMU sharing its trusted service identity. The [written broker design](superpowers/specs/2026-09-15-qualification-storage-broker-design.md) is awaiting final review. It addresses the proposed ownership and recovery boundaries, but has not been implemented or qualified; the launch guards remain in force.

Final software verification on 2026-09-14 passed 866 distinct tests, with nine optional integration skips. This count combines 37 host-script tests, 15 supervisor tests, 174 setup Node tests, 68 native setup tests across the default and guest-feature configurations, and 572 workspace tests. Qualification wrappers and nested Python/child-process tests are not counted twice. Typechecking, builds, formatting, both setup-helper Clippy configurations and whitespace checks passed. The first setup run exposed an existing crash-fixture timing race; the fixture now holds its child until recovery reaches the intended point, and all six affected cases passed after that correction. No production launch behavior was changed by the test fix.

Independent reviews closed the reported evidence-consistency, path-acquisition, bounded-output, measurement and guest-stop findings. Execution-disk ownership remains unresolved and launch remains refused. The sender-side startup receipt tests do not qualify the missing receiver-side launch handshake. No usable VM launch or qualified Fedora recipe is claimed by the passing software checks.

## Four-finding re-review

The later re-review added these corrections:

1. Native command observations now have a strict complete schema in Node and Rust: argv, exit code, signal, and both bounded stream identities. A passing observation requires exit code zero, null signal, valid lowercase SHA-256 values, integral byte limits, byte counts within those limits, and neither stream truncated. Unknown fields refuse. The native guest producer captures stderr instead of emitting a discarded-stream placeholder; the build observer's actual records are preserved.
2. Operator-work polling waits for both repositories to become current before requesting index status. Only HTTP 409 `application_not_indexed` from code and `context_not_indexed` from artifacts are treated as pending. Other conflicts, authorization failures and server errors remain failures. Local scripted HTTP regressions cover pending-to-current and immediate refusal.
3. Container stop identities are now durable before start, including early infrastructure and stopped one-shot clones. Daemon-operation intents cover create/load/pull/start/exec work, and native service starts use the same journal foundation. Stop control can be built from the early actor registry before `service-control.json` exists. Failure handling waits for the owned stop helper and its inspected result. Cancelled clients, pending daemon writes or unsettled runtime acceptance do not count as stopped: their acknowledgement has `boundedFailure=false` and names the unsettled operations. No unrelated daemon is killed to obtain an acknowledgement.
4. The guest-only `concord-qualification-boot-sampler.service` is an independent process ordered before Docker and the pilot. It is enabled before the first owned application container starts; the pilot requires/binds to it. Native start barriers check its bound, live, fresh process record before dispatch. It continues across the interval after apply returns and closes its first-boot record only after the owned-writer shutdown acknowledgement; a new instance records the next boot before application startup. The broker collects both records. Node/Rust validation requires their source/plan/input/host/boot bindings, writer barriers, overlapping handoff to post-boot sampling, and combined peak/margin bounds. Missing or invalid records produce `qualification_boot_measurement_missing` and block promotion rather than borrowing later samples.

These are software changes with local regression coverage, not an observed boot, cancellation or qualification run. A stop acknowledgement remains unverified when an opaque daemon operation cannot be proven finished. The independent systemd sampler has not been run in a VM.

**FD7 receiving handshake: UNQUALIFIED.** The sender-side receipt ordering and local fake-child tests do not qualify the complete handoff. `qualification-qemu.py` still refuses execution; its receiving/start-gate implementation must be supplied and verified with the protected execution-disk backend before launch is enabled. The image-ownership decision remains the outstanding design decision.

The final four-finding selection, `pnpm test:qualification`, passed 97 Node tests and 17 Rust tests. Ten unprivileged Python tests run inside the Node selection. `pnpm check`, formatting, default and guest-feature Clippy, and whitespace checks passed. These are software results only; no VM, boot sampler, host apply, package mutation, full suite or commit ran.

## Review findings

| Finding | Software change and regression boundary                                                                                                                                                                                                                                                                                                                                                                                                             |
| ------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1       | Evidence v4 retains broker invocations and native receipts. Both Node and Rust decode the captured result frames, require successful results, reconcile physical/browser receipts, and check source, plan, input, host, boot and invocation intervals. No generated `driver-checked` test names replace real receipts. `qualification.test.mjs` and native `qualification::tests` reject rehashed contradictory outputs and cross-source data.      |
| 2       | Application-data measurements are mandatory for apply, post-boot resume, operator work, interrupted maintenance and retained resume. Each sample interval belongs to the actual invocation and boot. Aggregation uses the highest baseline and lowest available-space observation. Node exporter tests and native semantic fixtures remove post-reboot intervals while keeping earlier measurements.                                                |
| 3       | The promoted recipe retains repomd/primary hashes, sizes and captured stat identities, RPMDB identity and signed-payload observations including actual RPM argv, exit code and signature output. Provenance enters the approved guest plan and every captured invocation's input hash. Both validators reject changed provenance.                                                                                                                   |
| 4       | The guest creates operator-owned work through normal authenticated workspace APIs, waits for managed repository/index readiness, and records its identity. A guest-only, invocation-bound interruption fires after publishing physical maintenance; the ordinary retained resume path recovers it. Operator work is read back afterward. `qualification-work.test.mjs` and Python driver-order tests cover this sequence without a live deployment. |
| 5       | **Open, launch blocked.** Another hash, readonly open, advisory lock or stock QEMU `-snapshot` is insufficient. Research records immutable-base and private writer/retention requirements. A real unprivileged hardlink test demonstrates that a readonly FD does not freeze image bytes.                                                                                                                                                           |
| 6       | Startup identity is persisted before releasing the child/waiting for the guest channel. Startup-only shutdown uses the recorded boot/start-time identity and pidfd signaling; QMP-ready shutdown also checks UUID. A live fake-child regression covers failure before QMP, with no QEMU invocation.                                                                                                                                                 |
| 7       | Trusted source/image/file and workdir walks use held directory FDs and no-follow opens for every component. Ancestor replacement tests prove the read remains on the pinned directory.                                                                                                                                                                                                                                                              |
| 8       | JSON and source reads use bounded positional FD reads with pre/post identity and size checks before parsing. Tests cover oversized input and growth during reading.                                                                                                                                                                                                                                                                                 |
| 9       | Sampling checks peak plus margin during execution. Overrun/read failure latches failure, cancels active command groups, invokes the existing owned fail-stop path and prevents subsequent writes/stage completion. Application-data baselines survive invocation/reboot boundaries. Native callback tests cover overrun and read errors. This is sampled cancellation, not a hard quota or a zero-overshoot promise.                                |
| 10      | Loss probes require inactive, non-failed units and matching actual Docker container IDs/images/configuration, with `Running=false` and `Pid=0`, before recovery. Failed unit state is retained as a diagnostic, never a passing stop assertion. Native tests reject still-running and substituted containers.                                                                                                                                       |
| 11      | Raw boot services/mount/container observations and readiness verification precede any resume/repair. The guest unit orders after the pilot startup job. Python order tests refuse a failed boot observation without repair.                                                                                                                                                                                                                         |
| 12      | The Python child runner streams capped stdout/stderr, kills its owned process group on overflow/timeout, reaps the child and records bounded diagnostics for timeout, spawn error and nonzero exit. Real unprivileged child tests cover these paths.                                                                                                                                                                                                |

## Boundaries

The production helper is built without Cargo features. It still requires reviewed evidence in the verified source snapshot. It has no qualification environment override or guest RPC. A separately built `qualification-guest` helper can execute a candidate only inside the defined guest, with matching firmware, virtio root-disk serial, machine identity, source/helper hashes, input images/write limits, and a root-owned execution authorization. Its initial apply, retained requests and systemd entrypoints all check that authority. It uses the existing native driver, operation list, journal, local build callbacks and retained acceptance code.

There are three separate human decisions:

1. `launch concord-qualification <launch-hash>` approves the supplied image bytes, source, input limits and exact emulated resources.
2. `qualify concord-qualification <launch-hash> <guest-plan-hash>` approves the concrete plan discovered inside that guest. Launch alone cannot authorize apply.
3. `review concord-qualification <report-hash>` records review of completed, source-bound execution evidence. This writes a review artifact only. Updating the production recipe requires manual source review and promotion.

None of these commands run implicitly. There is no automatic deletion or destruction of a guest disk. Shutdown is a separate explicit command that checks the retained process generation and QMP UUID before quitting that VM.

## Supplied image contract

Supply a local, bootable BIOS Fedora 44 x86-64 **raw** image and its exact SHA-256. No cloud URL or image digest is selected by the tooling. The root filesystem must be on the sole virtio disk, `/dev/vda` or a numbered partition, with sufficient formatted space already available. The tool does not resize partitions or install missing packages.

The image must already contain:

- The approved Podman 5.8.4/crun 1.28 stack, Node 24, Python 3, existing Docker/Compose, systemd, enforcing SELinux and required host tools.
- A non-root `concord-qualifier` operator with access to that guest's existing Docker endpoint. Its UID/GID/groups are discovered and bound in the execution plan.
- Readable cached repomd/primary metadata and signed RPM payloads for the installed provider/dependency closure, including the running kernel. Unknown providers, unreadable caches, invalid signatures, changed metadata or missing exact payloads refuse qualification.
- An empty, writable `/var/lib/concord/app-data/artifacts` on the Docker data filesystem, with the [pilot artifact directory ACLs](runner-host.md#command-service-configuration).
- The immutable application/base images selected by the input file in the existing local Docker store.
- This source's `scripts/concord-setup/qualification-guest-init.py`, installed as the root-owned `/usr/local/libexec/concord-qualification/guest-init.py`, and `concord-qualification-guest.service` installed and enabled. These files form the image's fixed bootstrap. They are supplied in the repository; preparing the image is not performed on the development host by a qualification command.

The image must have no existing Concord pilot or qualification state. The host launcher gives it no network device, host directory share, host socket, host credentials or foreign block device. Builds must obtain their inputs from guest-contained caches or guest-private mirrors. A missing dependency or attempted unavailable download fails and retains the actual failure; it cannot produce a qualified recipe. The cold **builder** store and its pulls/builds are measured by the normal build code, even when a mirror inside the guest serves the inputs. This does not measure public-network throughput.

## Prepare source and input bounds

Build the guest helper unprivileged in a separate Cargo target directory, preserving the ordinary production artifact:

```sh
cargo build --locked --release \
  --manifest-path tools/concord-setup-host/Cargo.toml \
  --features qualification-guest \
  --target-dir tools/concord-setup-host/target/qualification-guest
```

The source must be clean. Preparation verifies every source file against the recorded manifest and captures the helper's exact bytes. Source edits, including this uncommitted continuation, require a new clean source capture before execution.

The strict input JSON has these fields:

| Field          | Required value                                                                                                                                                                    |
| -------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `version`      | `concord-qualification-inputs-v1`                                                                                                                                                 |
| `images`       | Exact local `repository@sha256:...` references for `postgres`, `forgejo`, `node`, `nginx`, `rust`, `playwright`. Tags refuse.                                                     |
| `repositories` | Nonempty array of `{id, repomd, primary, payloads}`. Paths are absolute **guest** paths. `payloads` lists existing RPM files. No directories or paths become execution authority. |
| `writeBudgets` | Every key from `images.mjs::requiredWriteSteps(images)`, with its existing `build` or `application` role and an explicit positive `bytes` ceiling.                                |
| `marginBytes`  | An explicit positive uncertainty margin, smaller than every step ceiling.                                                                                                         |

These initial ceilings authorize bounded exploration. They are not represented as prior measurements. The driver rejects missing scopes and any measured peak plus margin exceeding its ceiling. The existing planner still reserves the full workspace/source allocations and aggregates write reservations by physical filesystem.

## Commands

All commands below run from the repository root. Each new-workdir command refuses an existing directory. Reports are private operator-owned files.

```sh
node scripts/concord-qualify.mjs record-candidate --workdir /absolute/new-observation
node scripts/concord-qualify.mjs resolve-candidate \
  --inputs /absolute/inputs-for-this-host.json --workdir /absolute/new-resolution
```

Recording runs read-only system/RPM queries. Resolution reads supplied existing cached metadata through held descriptors, verifies primary metadata against repomd, verifies signed RPM payload identities against primary records and installed providers, resolves installed dependency capabilities through RPM queries, and inspects existing immutable Docker images. It never calls DNF, refreshes, installs or pulls. Permission/read failures produce an unknown, non-executable candidate. The recorder's original development-host report at `/tmp/concord/concord-qualification-20260914/candidate.json` remains observation only.

```sh
node scripts/concord-qualify.mjs prepare-vm \
  --workdir /absolute/new-vm-workdir \
  --image /absolute/supplied-fedora44.raw --image-sha256 ACTUAL_SHA256 \
  --guest-helper /absolute/concord-setup-host/target/qualification-guest/release/concord-setup-host \
  --inputs /absolute/guest-inputs.json \
  --cpus CHOSEN_CPUS --memory-mib CHOSEN_MIB --disk-bytes CHOSEN_BYTES
node scripts/concord-qualify.mjs launch-vm --workdir /absolute/new-vm-workdir
```

Preparation writes only its fresh workdir. It verifies and copies the supplied raw image, preallocates the owned disk to the chosen ceiling, and writes the bound source/helper bundle and launch definition. The host needs an installed `/usr/bin/qemu-system-x86_64`. No virtualization tool is installed or started during discovery. QEMU receives inherited descriptors for the owned disk and read-only firmware inputs, uses TCG with an explicit emulated CPU, and receives no arbitrary user arguments or backing-file paths. Guest channel and QMP sockets live inside the private workdir.

The intended image bootstrap validates firmware and root disk, copies checked source bytes while destination parents remain root-controlled, and runs discovery/resolution as the non-root operator. The native helper runs from sealed copied bytes. The bootstrap alone owns the virtio authorization channel. It obtains privileged read-only observations, reports the exact guest plan, and waits for separate execution confirmation before creating root-owned authority or applying the plan. Host launch remains blocked on finding 5; these guest interfaces have not run physically.

The authorized sequence is:

1. Seed a separate, owned unrelated Compose sentinel and record its container/configuration/data identity.
2. Run normal native `apply`, including real builds, fresh activation, physical tests and desktop/narrow browser acceptance.
3. Persist reboot intent and reboot the guest. Capture raw boot mount/service/container observations and readiness before any repair, then run `resume` as a separate recorded invocation.
4. Stop the owned workspace mount and then the owned user Podman socket/service. For each probe, observe actual cross-manager consumer stops and restore through the existing resume path, including the exact observed emergency generation when present.
5. Create operator-owned workspace/repository work through normal APIs and wait for readiness. Interrupt an acceptance invocation after its physical-maintenance publication, then run the existing retained resume path. Verify operator work and unrelated sentinel identities afterward.
6. Return `executed-awaiting-review`, or a bound failure with captured observations. No result is automatically marked qualified.

```sh
node scripts/concord-qualify.mjs review-evidence --workdir /absolute/new-vm-workdir
node scripts/concord-qualify.mjs shutdown-vm --workdir /absolute/new-vm-workdir
```

Launch errors and declined execution leave the owned state available for inspection and explicit shutdown. The shutdown command requires the original live QEMU process generation, operator ownership, bound launch hash and matching QMP UUID. It does not remove the disk, source bundle, logs or reports.

## Evidence and promotion

Initial-boot shutdown chronology requires `stopReceipt.atNs >= firstWriterStartNs`, `stopReceipt.atNs >= apply.endedNs`, and `stopReceipt.atNs <= bootMeasurement.endedNs`. Node compares the strict decimal strings with `BigInt`; Rust uses bounded `u128` parsing. Both validators use the same chronology regression cases, including values beyond JavaScript's safe-integer range.

The sealed firmware-copy primitive is tested, but it does not protect a writable execution disk. The unsafe execution path has been disabled. Application-data sampling spans running application and acceptance work, including operator work, interrupted maintenance and retained resume, rather than ending at initial database setup.

Native guest events bind launch, plan, source and boot identities to actual stage results. Build observations record invoked argv, exit/signal status and bounded output digests. Broker invocations retain exact bounded output bytes as base64. Secrets are not passed to the host authorization channel; normal installer secret generation and handoff stay inside the guest.

Each normal write-budget callback controls a guest-only filesystem sampler. Records include storage role/filesystem, baseline/minimum available space, sample count, 50 ms interval, sampled peak, invocation ID and monotonic start/end times. Budget plus margin is checked while work runs, and failures cancel current writers and latch refusal of further work. This remains sampled cancellation: writes between observations can overshoot. Missing per-invocation samples, changed allocation domains or exceeded ceilings also prevent promotion.

`reviewRecipe` requires the complete ordered wire trace, native apply and retained stage receipts, successful bound helper invocations, a different observed reboot ID, loss/recovery results, successful physical restoration, both browser cases, unrelated-state verification, and every write measurement. It rejects replayed, failed, skipped, cross-source/host and incomplete results. Interactive review writes `reviewed-recipe.json`; it never edits `qualified-fedora.json`.

The recipe evidence version is `concord-qualification-evidence-v4`. The schema stores actual `runs`, native `events`, per-invocation measurement intervals and preservation observations. Node and native production preflight decode captured outputs and reconcile them with real retained-test receipts and source/plan/host bindings. Signed RPM/repository provenance is retained in the recipe and bound to the approved invocation inputs. The older digest/status-alias formats refuse. Validators establish consistency, not authenticity of arbitrary user-authored JSON; manual review of retained source/image/execution provenance remains required. Synthetic test fixtures are never promotion inputs.

## Verification boundary

`pnpm test:qualification` exercises pure resolution, actual unprivileged descriptor/XML parsing, real failing child-process output, protocol ordering/approval/failure retention, review rejection, and both production evidence and guest-authority checks. The guest bootstrap's Python tests run unprivileged inside the Node selection. The normal setup test command also includes the guest-authority tests.

No VM, guest provisioning, sudo, host apply, package mutation, reboot, loss probe, image build or physical/browser acceptance was executed for this continuation. Software review and the final suite are complete with the open launch limitation above. Actual Fedora qualification and reviewed recipe promotion are still required before any production plan can be executable. Nonempty package installation retains its existing native-RPM/DNF-bookkeeping decision blocker.

The twelve-finding review selections passed 86 Node tests and 23 Rust tests. Ten unprivileged Python tests ran inside the Node selection. `pnpm check`, Rust formatting, default and guest-feature Clippy with warnings denied, and whitespace checks passed. No preparation or launch command was executed. These results do not resolve finding 5 or constitute physical qualification.
