# Qualification storage broker

Date: 2026-09-15

Status: Historical proposal for the QEMU qualification path. The [Pi migration](../../../.scratch/product-context-platform/issues/14-approve-execute-isolated-command.md#cutover) does not require this broker. No implementation, installation or physical qualification is claimed by this document.

Issue: [14, approve and execute an isolated command](../../../.scratch/product-context-platform/issues/14-approve-execute-isolated-command.md).

Parent: [Automatic Concord pilot setup](2026-09-08-automatic-concord-setup-design.md). Its operator-automation exception permits a separately approved provisioning operation. This design extends that scope only to the fresh qualification broker. Provisioning approval grants neither VM launch nor guest plan execution authority.

## Decision and current evidence

Use one persistent non-root storage broker under a dedicated host identity. An administrator provisions it once from an exact reviewed plan. Subsequent operator requests use a protected Unix socket without sudo. The broker owns a private imported base and a separate, fully allocated raw execution copy, and launches one live QEMU at most under its own UID. All failures retain disks and evidence. Shutdown is explicit. The first API has no export, delete or prune operation.

This chooses the distinct-identity option in [image ownership research](../../research/2026-09-14-qualification-image-ownership.md). That research explains why rehashing an operator-writable inode, readonly opens, advisory locks and stock QEMU snapshot files do not establish private execution storage. This design does not claim filesystem immutability against the broker owner.

The starting implementation remains blocked:

- `scripts/concord-setup/qualification-launch.mjs::requireProtectedExecutionStorage` refuses with `qualification_private_execution_storage_unresolved`. `prepareVm` currently creates operator-owned `guest.raw` and returns non-executable staging. `trackStartup` persists identity before sending a sender-side grant, but does not establish a qualified receiver.
- `scripts/concord-setup/qualification-qemu.py` refuses both `main` and direct invocation. Its sealed firmware-copy primitive protects only copied readonly inputs.
- `qualification-launch.mjs::runGuestProtocol` requires a separate concrete guest-plan confirmation. `qualification-guest-init.py` accepts exactly `{type: 'execute', launchHash, planHash}` before publishing guest authority and applying. Its current bootstrap is not a reconnect-safe execution service.
- [Qualification evidence and review boundaries](../../automatic-setup-qualification.md) retain evidence v4, manual source review, an unqualified FD7 receiver and an empty `qualified-fedora.json`. Passing software tests have not established physical qualification.
- `scripts/concord-setup/bootstrap.mjs` binds a reviewed native helper to copied, sealed bytes through an isolated system interpreter. The parent's privilege/code-trust section requires protected transitive code dependencies. Reuse that trust model, not execution of checkout code as root.

Keep both launch guards until the protected storage backend, receiving gate and recovery behavior below are implemented and qualified. A signed import receipt alone cannot remove the guard.

## Identities and trust

The host administrator installs fixed code and configuration. The operator submits inputs and confirms actions. The broker owns disks, its operational journal, receipt signing key, QEMU and private control channels. The command runner remains a separate identity with no broker access. The guest's existing `concord-qualifier` account is also distinct from the proposed host `concord-qualification` account.

Create one locked-password, non-login system account and primary group named `concord-qualification` per node. Resolve and approve concrete unused UID/GID values before installation. Give it no Docker, Podman, KVM or wheel group, sudo rule, subordinate UID/GID allocation, user container daemon or per-run account. QEMU uses TCG only. An operator admitted to the socket must be a distinct non-root UID, not the broker or command-runner UID.

QEMU shares the broker UID. Trusted QEMU is an explicit assumption: a QEMU compromise could access broker storage, operational state and signing material. These receipts establish provenance within that trust boundary, not protection against a malicious broker, QEMU or administrator. Operator exclusion relies on distinct credentials, protected ancestors, private directories and verified procfs/ptrace restrictions. Qualification must prove the operator cannot obtain a disk writer through `/proc`, signals, ptrace, links or descriptor acquisition. Administrative use of root is outside that exclusion claim.

The broker accepts data, never operator-selected host programs. It has no generic command execution, QMP proxy, shell, environment override, host path opener, network service or storage-management framework.

## One-time provisioning and installed code

Installation is a new host scope. A future read-only planner must render exact account allocations, paths and ancestor identities, ownership/modes, operator UID allowlist, socket group membership, storage cap, resource profiles, service/socket unit text, confinement settings, code/dependency manifests and checksums. Missing required owner configuration produces a non-executable plan. There is no guessed storage allocation or implicit package installation.

An administrator separately approves that complete plan and the reviewed bootstrap checksum before any change. The fixed-operation native provisioning helper creates only the declared fresh resources. It records durable intent and identities, refuses collisions and never adopts an existing account, unit, reserved directory, image or journal by name or apparent emptiness. Existing generic root-owned ancestors may be validated and traversed without changing them. A reserved parent already owned by another Concord installation requires an explicit scoped integration design, not obscure adoption or recursive ownership changes.

Install the broker and gate under the proposed `/usr/local/libexec/concord-qualification/<manifest-hash>/`, with root-owned non-writable ancestors and code. Install root-owned configuration under the proposed `/etc/concord-qualification/`. These defaults require review in the actual provisioning plan. Neither root nor the broker imports Python, Node, native modules or configuration from the mutable checkout. The host broker and gate are native fixed-operation programs; any dynamic dependencies are root-controlled and manifest-bound. The guest bundle is data on the host and is never executed there.

The minimal reviewed bootstrap runs through a trusted system interpreter with isolated imports and a cleared environment. It copies allowlisted regular installer bytes into protected staging or sealed executable storage, verifies the approved digest, and only then executes them. The checksum binds administrator-reviewed bytes; it does not prove upstream authenticity. Root never opens the supplied guest image on the operator's behalf. Image import occurs later as the broker, from an FD that the operator has already opened with its own permissions. This prevents the service becoming a privileged path-opening deputy.

Provisioning metadata and operational state have different owners:

| Proposed path | Ownership and use |
| --- | --- |
| `/var/lib/concord/qualification` | Root-owned `0755` reserved parent. Broker cannot replace it or its children at this level. Validate all ancestors. |
| `/var/lib/concord/qualification/provision` | Root-owned `0700`; provisioning journal, installation identity and exact created-resource records. Broker never writes here. |
| `/var/lib/concord/qualification/state` | Broker-owned `0700`; imports, execution copies, operational journal, signing key and private run directories. Files `0600`, private directories `0700`. Root-owned parent prevents replacement of the state root. |
| `/run/concord-qualification` | Root-owned `0750`, searchable by the dedicated socket-access group; created by the installed root-controlled runtime-directory rule. |
| `/run/concord-qualification/broker.sock` | Root-owned socket, access-group-owned `0660`, created by a systemd socket unit and passed to the non-root service. Broker cannot replace its protected parent or publish a different public listener. |
| `/etc/concord-qualification` | Root-owned protected configuration, concrete operator UID allowlist and profile manifest. Public receipt verification key is root-published and installation-bound. No private signing key is published. |

Root provisions an initially empty state directory and drops ownership once. It does not later interpret or repair broker-writable journals as root authority. The broker generates its private signing key as its own UID; the provisioning publication step binds only the validated public key and installation identity. Key replacement requires a separately reviewed configuration change and cannot silently validate older records under a new identity.

## Bounded resources and retention

Root-owned owner configuration supplies a positive total storage cap in bytes, concrete allowed CPU/memory/disk profiles and a maximum imported-image size. No profile is executable until these values exist. Each profile stays within the existing launch bounds: 2 to 64 vCPUs, 2048 to 131072 MiB RAM, and 64 GiB to 2 TiB execution disk with disk bytes at least image bytes. These are validation bounds, not a default allocation or a claim that the minimum fits qualification. A profile selects exact values and the fixed machine/CPU/TCG configuration. The operator cannot raise them in a request.

Use these operational defaults, rendered in the provisioning plan:

| Limit | Value and failure behavior |
| --- | --- |
| Live VMs | 1, including starting, disconnected and recovery-unknown generations. |
| Concurrent imports | 1, allowed alongside the one live VM if quota and profile resources permit. No waiting allocation queue. |
| Retained objects | At most 16 imports and 16 runs, including incomplete/failed objects. Further creates refuse. |
| Client connections | 8 total, 2 per allowed UID; one outstanding request per connection. |
| Control message | 64 KiB UTF-8 JSON, depth at most 16; reject duplicate/unknown keys, malformed integers, oversized strings and unknown versions. |
| Incoming FDs | At most 2, only for import, with the exact role count required below. |
| Request assembly/idle connection | 10 seconds / 60 seconds; close the client, retain committed operation state. |
| Approval challenge | 256 random bits, 10-minute lifetime, at most 4 outstanding per UID and 32 total. |
| Import/full-copy work | 30 minutes each; stop owned copying and retain partial files on timeout. |
| Gate / QMP readiness | 10 seconds / 120 seconds; no late grant after expiry. Retain outcome and owned process identity. |
| Guest initial plan | 10 minutes; expiry prevents execution approval, retains the VM. |
| Guest execution observation | 2 hours per invocation, matching the current guest command bound; failure requests the existing bound guest stop path and records unsettled writes honestly. |
| QMP request / explicit shutdown | 5 seconds per reply; 30 seconds graceful quit, then 5 seconds TERM and 5 seconds KILL through verified pidfd if needed. |
| Source/helper payload | Bundle at most 128 MiB; embedded helper at most 32 MiB, with existing manifest checks. |
| Guest frames and reports | Existing 16 MiB frame cap, queue at most 32 frames; 256 MiB total evidence per run, including captured guest outputs and bounded broker/gate/control diagnostics. Raw QEMU stdout/stderr are disabled as described below. |
| Journal reserve | 64 MiB globally plus 4 MiB reserved per run for terminal state and shutdown records. Refuse new work before exhausting the reserve. |

The total storage cap accounts for imported bases, full execution copies, incomplete allocations, retained failures, bundles, evidence and journal reserves. Reserve the full logical image and disk allocation before creating files; no sparse/reflink discount and no overcommit based on expected cleanup. Serialize reservation updates in the durable journal and use full preallocation for bases and copies. Bound evidence writes at the writer; do not rely on occasional directory scans for quota enforcement. Keep at least 1 GiB filesystem free-space margin beyond committed reservations, and recheck before large allocations. External ENOSPC remains possible and is a retained failure.

Retention has no time-based expiry. Once count or byte caps are reached, refuse imports and run creation. Never automatically unlink a failed import, truncate old evidence, reclaim a stopped disk or delete before export. Future reclamation requires its own approved design. Structured broker/gate/control logs stop capturing at the limit, record truncation in the reserved terminal journal and prevent promotion; they do not grow through an uncapped system journal fallback. Raw QEMU diagnostics follow the explicit discard policy below instead of earlier raw-log capture proposals. The resident VM has no automatic lifetime shutdown timer. Its already-approved work is bounded by the guest protocol; a paused or completed VM remains owned until explicit shutdown.

## Broker protocol and authority

Use a versioned Linux Unix `SOCK_SEQPACKET` protocol, `concord-qualification-broker-v1`, with bounded `recvmsg` and `SCM_RIGHTS`. Reject `MSG_TRUNC`, `MSG_CTRUNC`, unexpected ancillary data, extra FDs and mismatched payload/FD roles. Acquire incoming FDs with close-on-exec, validate their type, access mode and size, and close all received FDs on every rejection. Import uses exactly two roles in fixed order: readonly raw image and readonly serialized source/helper bundle. Inputs and the selected profile ID are bounded message data. All other public operations carry zero FDs. Responses never hand disk, QMP or guest-channel FDs to the client.

Every message checks kernel credentials against the root-owned numeric UID allowlist and checks ownership of the referenced import/run. Enable per-message credentials and require them to agree with the admitted connection's `SO_PEERCRED`; do not trust a claimed UID in JSON or socket group membership alone. This also rejects descriptor delegation to a different UID. Handles are random opaque identifiers, not bearer authorization. Root, broker and runner peers are not admitted as operators.

The fixed dispatcher exposes only `import`, `status`, `read-evidence`, `challenge`, `approve-launch`, `approve-execution` and `shutdown`. Import also prepares its separate execution copy for the selected profile. Read-evidence uses fixed report IDs and bounded chunks, never supplied file paths. Challenges are typed for one permitted action. There is no arbitrary argv, path, environment, QMP command, guest message or exec forwarding field. Strict schemas reject extras rather than ignoring them.

Each mutating request has a random operation ID. The broker persists the canonical request digest, peer UID, object identity, intent and eventual result. Identical retries return the recorded status or receipt; reuse of an operation ID with different content refuses. Reserve an import operation before reading/copying bytes, so retransmission cannot allocate another copy. A failed import's ID remains consumed.

Receipts use Ed25519 over canonical, domain-separated, versioned records. Every receipt binds the installation/key ID, operation ID and digest, operator UID, relevant object handles, state transition and its semantic inputs. Clients verify against the root-published key, not a key supplied in the response. Sign only durable states. Signature validity does not authorize replay or establish successful guest work.

A challenge binds its random nonce, action, operator UID, run/import identity, launch hash, profile manifest hash, current state generation and expiry. An execution challenge additionally binds the actual guest-plan hash and guest boot identity. Persist issuance, consumption and action intent in the same journal transaction before side effects. An identical approved request returns its original result; a consumed challenge with a new request cannot produce another effect. Expired challenges cannot revive after restart or wall-clock rollback. Persist a time high-water mark and invalidate unconsumed challenges on service restart; durable consumed requests remain queryable. No client-supplied timestamp establishes freshness.

## Import and custody

An explicit operator import request authorizes bounded broker storage allocation before launch approval. It does not authorize starting a VM. A read-only preview does not issue this request. `prepare-vm` must display this allocation meaning and require the operator's explicit invocation with the supplied image digest, profile and inputs.

The client opens the image using its own permissions and held no-follow directory walks, then passes the FD. The broker verifies a regular bounded file and copies its declared length with positional reads into a newly created private base under a pinned state-directory FD. It rejects short reads, growth/identity changes and unsupported file types. It hashes the destination bytes, flushes the destination, rechecks its identity/size and verifies the supplied SHA-256. Hashing only source chunks while writing is insufficient. Operator modification during copying either yields the exact approved destination digest or refuses; the original FD need not be immutable.

Create a distinct, fully allocated raw execution inode. Copy the verified base bytes, zero the extension to the profile disk size, hash and verify the destination prefix and zero extension, then flush the file and containing directory. Do not use a backing file, overlay, hard link, reflink or operator-writable disk. Keep the base unchanged by broker policy and give QEMU only the execution inode. Record base and execution device/inode, mount identity, sizes, link counts, digest bindings and completed flush states.

The broker opens and validates the execution FD before publishing the signed import receipt and holds it across approval and launch. If the broker restarts, reacquire only from the broker-private namespace under held, identity-checked parent FDs, matching the durable object record. There is no operator path-reach interval. Private pathname retention permits recovery without returning pathname authority to the operator. A missing or substituted inode leaves an unknown retained object and blocks launch.

The private bundle is also destination-hash-verified and retained. Firmware launch definition and bundle copies passed to the gate are sealed readonly FDs. Source manifests still require a clean source capture and exact helper/source hashes. The import receipt binds the imported digest and byte length, execution-copy identity and size, zero-tail verification, bundle/source/helper hashes, operator, profile and quota reservation. It reports private broker custody, never kernel-enforced immutability against the broker UID.

Each execution copy is eligible for exactly one launch generation. Approval consumption durably consumes that copy before receiver spawn. No new challenge or operation ID may launch it again, including after shutdown, a positively established pre-grant failure or an ambiguous launch. Idempotent retries only retrieve or reconcile the original outcome; they do not retry spawn. A new run requires another explicit import/full-copy operation with fresh identities and fresh capacity reservation. This deliberately conservative rule avoids treating guest-mutated bytes as the originally verified base or zero extension.

Adapt `prepare-vm` after import completes: the client workdir contains the opaque broker handle, signed import receipt, broker launch envelope and evidence exports. It is not the disk owner. Preserve the strict existing guest-facing launch-v1 definition; place broker provenance in a separately versioned envelope that binds its hash, rather than inserting unknown fields into the guest definition. The broker issues that definition only after import/copy verification, closing the earlier preparation-to-launch ownership gap. A legacy workdir containing operator-owned `guest.raw` continues to refuse and is never adopted. A new explicit import from an operator-opened image FD is required.

## Launch approval and FD7 receiver

The operator sees the exact imported image identity, source/helper/input hashes, profile, resources, broker installation and QEMU manifest before typing the existing launch confirmation for the guest-facing launch hash. The broker challenge also binds the complete broker envelope, so a changed profile or import cannot reuse that approval. Launch approval authorizes only that one run and process generation.

Use a root-installed native receiver gate instead of the unsafe Python execution path. Remove or replace all alternate entrypoints with broker-client delegation or refusal. No mutable-checkout receiver, direct QEMU convenience command or environment bypass may reach the protected launch operation.

The receiver's fixed inherited descriptor roles are execution disk at FD3, sealed launch definition at FD4, sealed bundle at FD5, private run-directory FD at FD6 and start gate at FD7. The gate can use a private duplex socket at FD7 for bounded ready/grant messages. These are internal broker descriptors, unrelated to incoming import FD numbers. Reject missing/duplicate roles, unexpected access modes, wrong owners/inodes, absent seals, mismatched definition/profile/manifest, extra inherited FDs and invalid disk size. Validate everything before declaring ready or attempting exec.

Launch ordering is strict:

1. Under the singleton dispatcher lock, consume approval and persist launch intent plus the reserved run generation before spawning the receiver.
2. Spawn the installed gate with only the fixed FDs and cleared environment. Obtain a pidfd and record host boot ID, PID, start time, broker UID, measured gate executable identity, the exact permitted measured QEMU executable identity, run UUID and cgroup identity.
3. Receive the gate's bound ready report. Persist and fsync the complete starting record and parent directory before sending a grant.
4. Send exactly one bounded grant bound to that generation and launch envelope, then close the grant writer. The receiver requires the complete valid grant and EOF within 10 seconds. Missing grant, missing EOF, malformed/trailing bytes or disconnect before completion exits without exec. No other child inherits a writer that could keep the gate alive.
5. The gate closes FD7 and all non-profile FDs, clears close-on-exec only on FDs needed by QEMU, and execs the verified installed QEMU. Broker locks, listener, signing key and journal FDs remain close-on-exec. Verify the actual QEMU process and QMP UUID before publishing launched status.

A crash before the durable starting record cannot release the gate. A crash after a complete grant may leave QEMU running, but its durable generation already exists. Recovery recognizes only the recorded gate-to-QEMU executable transition for that same PID/start-time/boot/UID/cgroup generation. This includes a crash after exec but before the broker persisted its QEMU verification. Every other executable mismatch refuses; QMP-ready control additionally requires the matching UUID. A recorded intent without verified process identity never authorizes a later grant. Crash tests must cover grant writes, EOF, descriptor inheritance and exec transitions with real children; sender mocks do not qualify this receiver.

QEMU uses the fixed TCG `q35`/`max` profile, raw FD-backed disk, explicit virtio serial/root-disk identity, no default devices, display, host networking, host share, host credentials or foreign block devices. Use the exact FD-backed block configuration verified for the installed build. The root-owned profile records actual QEMU version output and binary hash, ELF loader and shared-library hashes, firmware/data files and dynamic module identities, fixed arguments, allowed environment and effective confinement. The QEMU 10.0.0 source cited in research is not evidence of the installed version. Unknown dependency discovery or changed executable/module/firmware identities blocks launch until a new profile is reviewed and qualified.

The service has no capabilities, uses `NoNewPrivileges`, a readonly host filesystem view with only its state writable, private temporary storage/devices and restricted Unix-only address families. Its exact systemd, SELinux and syscall restrictions belong to the rendered profile and physical tests. Do not record aspirational confinement as observed enforcement.

The initial profile deliberately sends raw QEMU stdout/stderr to verified `/dev/null` descriptors and disables QEMU debug/log-file options. Those descriptors do not depend on a broker reader or an accumulating file, so broker restart or diagnostic volume cannot block or terminate the retained VM or fill storage. The launch receipt states `qemuDiagnostics=discarded-by-profile`; this is an explicit diagnostic limitation, not evidence of captured output or truncation. Qualification outputs still travel through the separate, bounded guest protocol. Gate errors, QMP errors and broker operations retain bounded structured diagnostics; loss/truncation of required evidence prevents promotion. There is no pipe collector, system-journal fallback or implicit raw-log capture in this profile. Adding raw QEMU log retention later would require its own independently bounded, restart-safe sink design.

## Guest approval and reconnect behavior

The broker alone owns QMP and the host end of the guest authorization channel, in its `0700` per-run directory. Clients receive validated plans and evidence. They cannot connect to those channels or supply protocol bytes.

The broker validates the actual guest plan with the existing source/input/helper bindings and `planGuest` derivation checks, records it durably, then obtains a separate execution challenge. Only the operator's explicit `qualify concord-qualification <launch-hash> <guest-plan-hash>` approval can consume that challenge. Atomically persist approval consumption and exact execute-message intent before sending the existing three-field execute message. Launch approval, import, reconnect and service restart never imply execution approval.

Keep the current guest protocol strict. Broker challenge and receipt fields stay outside it. Any new guest status/reconnect wire operation requires an explicitly new protocol version with matching strict host and guest decoders; no extra unversioned message fields are permitted.

Operator disconnect while guest approval is pending pauses the control workflow. The broker keeps the private guest channel and never supplies a default answer. A challenge may expire; the same verified pending plan can receive a new challenge on reconnect. After execution approval has been durably consumed, client response loss returns the same operation status rather than sending a second execute message.

Broker crash after gate release is a different case. The existing guest bootstrap assumes a single connection and waits for one confirmation; simply restarting it or reopening the channel could reset that wait after guest mutations have already occurred. Implementation must adapt the existing guest channel lifecycle to consult its root-owned authority, `guest.json`, invocation journal and boot-bound execution state before any resumed control handling. A duplicate binding must return known status without repeating mutation; a changed binding refuses. An authorized planned reboot continues only through the existing retained invocation sequence and its recorded boot transition.

Recovery may observe the owned VM without resending execute. If the guest cannot report a matching durable status through a qualified versioned reconnect adapter, mark `execution-outcome-unknown`, retain the disk and allow explicit shutdown. Do not initiate fresh apply, issue a new execution approval, replay an ambiguous send or restart guest bootstrap to obtain a fresh plan. An explicit resume may reconnect to verified bound status; it does not clear unknown history. Guest-side receipt publication, atomic authority checks and duplicate handling must be tested at the apply boundary, not inferred from host request idempotency.

## Service restart and explicit shutdown

Choose a single systemd broker service with `KillMode=process`, not default control-group killing or `KillMode=mixed`. Normal service stop/restart targets the main broker process and leaves its QEMU child alive in the same unit cgroup. Use `Restart=on-failure` with a 5-second delay and systemd start-rate limiting of 3 starts per 60 seconds. Do not configure a runtime-directory cleanup that deletes private QMP endpoints on restart. Run directories are persistent private state, not the public `/run` listener directory.

Acquire an exclusive state lock before opening the dispatcher or recovering any run. Hold it only in the broker, with close-on-exec and no child inheritance. A second broker refuses to serve. Do not infer singleton ownership solely from systemd main PID or a stale PID file. A restarted broker reconciles old receiver/QEMU children before accepting new launch work. Surviving children in the unit cgroup do not authorize killing the whole group or launching a second VM.

Recovery uses the durable process generation and fresh pidfd acquisition with pre/post validation of UID, host boot ID, start time, recorded gate or its one permitted QEMU executable transition, and recorded cgroup. QMP `query-uuid` must also match for QMP-ready control. PID alone is never authority; PID reuse, mismatched boot, unknown child or missing identity blocks mutation. A host reboot leaves retained disks but does not auto-launch a replacement VM. An unreleased orphan gate times out and exits; the broker does not release it opportunistically on recovery.

Explicit shutdown requires an owned-run challenge and records its intent before action. Use private QMP capabilities, UUID query and quit only. If QMP is unavailable, including startup failure, signal only the positively identified pidfd generation within the bounded shutdown sequence. Revalidate identity before opening control. Unknown identity means refused shutdown, not killing a similarly named process. Return confirmed exit or an honest bounded failure. Never delete the disk or reports, and never stop unrelated QEMU, Docker, Podman, user managers or services.

Client timeout and broker restart do not shut down the VM. Execution failures use the existing guest owned-writer stop protocol and retain an unsettled outcome if that protocol cannot prove stop; they do not substitute broad host killing. Administrator machine shutdown remains external to this lifecycle. The `KillMode=process` orphan/restart behavior, unit cgroup membership and singleton exclusion require real systemd qualification before this profile can enable launch.

## Evidence and promotion

Preserve existing v4 guest evidence and its ordered invocations, bounded captured outputs, native receipts, source/plan/input/host/boot bindings, boot sampling, physical/browser results and unrelated-state preservation checks. A broker signature does not replace any semantic validator or manual review.

Introduce `concord-qualification-broker-provenance-v1` and a deliberate evidence-v5 envelope that includes the unchanged v4 guest evidence plus broker provenance. Update Node export/review and native production validation together; unknown or partially upgraded schema versions refuse. Do not append ignored fields to v4 or strip broker provenance when generating a promoted recipe.

The provenance schema defines and reconciles these facts:

- Installation identity, pinned verification key, installed broker/gate source and binary manifests, provision-plan hash and operator UID.
- Profile identity/hash, exact resource selection, real QEMU/firmware/loader/library/module measurements, environment and observed confinement.
- Import operation, image digest/length, private base and full-copy identities, disk size, verified zero extension, bundle/source/helper bindings and reservation receipt.
- Run UUID and launch definition/envelope hashes, separate launch and execution approval records, challenge consumption IDs and guest-plan binding.
- Host boot and process generation, receiver validation/start/grant chronology, QMP UUID observation, reconnect/unknown outcomes and explicit shutdown result.
- Evidence chunk identities and lengths, terminal truncation/failure flags, native invocation links and retained object state.

Validators require the same profile/import/run/process generation through import, approval, grant and execution; startup durability before grant; execution approval before the guest execute intent; and consistent guest plan/source/input/boot transitions. Cross-run signed receipts, reused consumption IDs, contradictory successful statuses, missing receiver evidence and unknown execution outcomes refuse promotion even when every signature verifies.

Client workdirs contain bounded nonsecret evidence copies and broker handles. No disk export is implied. Guest-generated credentials and tokens remain inside the guest; host reports and logs exclude them. The qualification-only native helper retains its feature gate and strict guest authority. Production builds gain no guest RPC, environment bypass or broker-signature shortcut to unqualified installation.

Review still writes a source-bound review artifact. Manual source review and explicit promotion remain required. The production Fedora recipe stays empty until a real authorized qualification run supplies the tested package/build-space, SELinux, boot, physical and browser evidence. The existing nonempty-package installation decision remains a separate blocker.

For review on another host, the operator obtains the installation identity and public-key fingerprint from the qualification host's independently authenticated administrator/provisioning record, not from the downloaded evidence. The review artifact binds the evidence-v5 digest, reviewed build/source identity, installation identity and that approved key fingerprint. Explicit promotion adds the approved installation/key binding to the source-controlled qualification trust manifest alongside the reviewed recipe. The public key may travel with the evidence, but both review and native production validation require it to match that independently approved binding. Native validation loads trust bindings from the verified source snapshot, never from a response-selected or evidence-selected trust store. Keep historical approved keys pinned by installation/key ID after replacement; a new key cannot reinterpret old evidence. Unknown keys, missing approval records, cross-installation signatures and mismatched evidence/review digests refuse. Changes to qualification metadata follow the existing source-hash exclusion rules so adding an approved trust binding does not silently change what build was tested.

## Acceptance and delivery boundary

Implementation acceptance must establish these concrete boundaries:

| Boundary | Required verification |
| --- | --- |
| Protocol | Strict version/schema/length handling, truncated ancillary data, missing/extra/wrong-role FDs, credential delegation, unauthorized UID and cross-run access, path/argv/QMP forwarding refusal, bounded connection/challenge counts. |
| Import and storage | Concurrent operator writes during copy, supplied digest mismatch, destination corruption, short/growing inputs, quota races and ENOSPC, full allocation and zero extension, retained partial failure, no second allocation on retry. |
| Separate UID custody | Operator attempts to open/write/link/rename the base or execution copy, traverse private parents, acquire `/proc` FDs, ptrace/signal the broker/QEMU or replace a socket. Include the actual host policy and exec transition. |
| Approvals and replay | Launch cannot apply; actual guest plan gets separate confirmation; wrong/expired/consumed challenges refuse; execution-copy consumption prevents another launch even after proven pre-grant failure or shutdown; lost responses return the original outcome. |
| Receiving gate | Invalid role/seal/profile, missing grant/EOF, extra bytes, deadline, crash before and after durable start, inherited writer leak, CLOEXEC and exec failures. Prove no unapproved exec and recovery across the one recorded gate-to-QEMU transition after exec but before publication. |
| Private controls | Operator cannot reach QMP/guest channels; QMP UUID/PID reuse mismatch refuses; bounded startup-only shutdown acts only on owned generation. |
| Restart and guest recovery | Real systemd main-only stop preserves the owned VM, old/new broker exclusion, unreleased gate exit, no automatic new VM, raw diagnostic output cannot grow files or lose a pipe reader, duplicate execute after applied/unknown state cannot repeat mutation, planned guest reboot preserves bindings. |
| Retention and scope | Decline, disconnect, timeout, broker crash, guest failure and shutdown retain all objects; caps refuse further work; no implicit export/delete/prune or unrelated service/data changes. |
| Evidence | Semantic cross-binding failures rejected despite valid signatures; all v4 measurements/receipts retained in v5; independently approved cross-host installation/key anchors; key replacement and review-digest mismatches; no secrets; unknown execution or truncated required reports prevent promotion. |

Use unprivileged tests for parsers, state transitions, FD transfer and real-child gate behavior. Separate-UID, protected filesystem, systemd, QEMU handoff and physical guest tests require a future explicitly authorized host plan and run. Record exact observed binaries and policy rather than treating mocks or research versions as physical proof. A real FD handoff followed by separate guest execution approval, retained failure/recovery, explicit shutdown and preserved unrelated state is mandatory before removing the launch guards.

No essential architecture choice remains open in this design. Concrete machine allocations and installed dependency identities are required inputs to a future exact provisioning plan, with refusal when absent. They are not permission to invent values or provision this host now. This document makes no implementation or qualification completion claim.
