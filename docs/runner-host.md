# Runner host operations

Concord's isolated-command design uses a systemd-managed rootless Docker user service and a separate disk-backed workspace mount. The application services remain in Compose. The rootless service does not replace or share the rootful Docker socket used to start that stack.

## Current status

The setup wizard and read-only prerequisite diagnostic exist. Command approval, signed runner requests, durable continuation, receipts, and reviewer controls are implemented, but the production runner still reports execution unavailable. The concrete rootless runtime, pin-to-checkout source materialization, workspace-pool provisioning, Compose mounts for the rootless service, and real enforcement tests remain pending. Do not expose a Docker socket to the existing runner in anticipation of those changes.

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

### Runtime integration decision

The `CommandRuntime` interface separates `available`, `execute`, `recover`, `fenceStart`, and `cancel`. `recover` must never create a new sandbox, and a null recovery result is ambiguous rather than proof that execution never started. Both `fenceStart` and `cancel` return `{ state: "not_started" | "started" | "unknown" }`. `not_started` must authoritatively establish that no sandbox was ever created, no launch is in flight, and a durable fence prevents any later same-operation launch. `started` refers to runtime history, not merely a saved verification digest; `unknown` remains retryable. `fenceStart` reconciles under the runtime's launch lock and bars future creation without cancelling an existing sandbox that still needs collection. It is idempotent by execution operation identity. No production implementation is wired; injected test implementations prove protocol/orchestration behavior only.

An explicit API verification denial before any runner grant produces a cached `command-not-started-v1` response bound to the operation, command digest and exact signed-body digest. The worker records a terminal failed or cancelled outcome without claiming process output or cleanup occurred. Transient verification errors remain retryable. Once a grant exists, neither a denial nor a null recovery result is enough to claim that no sandbox existed; authoritative runtime reconciliation is required. Readiness gates new allocations, not retrieval of cached terminal responses, recovery, or cancellation fencing. The runner atomically excludes late grants after a permanent rejection or cancellation fence.

Denied re-verification after a saved grant now persists a private revocation marker and invokes `fenceStart` without requiring user cancellation. Authoritative `not_started` proof records a terminal verification-denied response even though the grant digest was already saved. A `started` outcome takes only the existing receipt-collection path; it never invokes `execute` again. `unknown` or pending collection stays retryable behind the durable revocation marker. Restart or restored requester access cannot reopen that operation for allocation, and an existing execution's receipt retains its original verification attestation.

Source preparation needs a concrete contract before wiring that implementation. Signed execution bodies currently carry source pin IDs, while existing runner mirrors are keyed by URL and application isolation key. The approved policy verification endpoint deliberately returns only a verification digest. There is no existing authenticated pin-to-checkout resolver to connect those boundaries.

The conversation selected a separate signed source-preparation operation with independently verified, credential-free descriptors and transient credential delivery. Credential rotation uses a new delivery identity for the same immutable execution target. The [source-preparation addendum](superpowers/specs/2026-09-07-command-source-preparation-design.md) records the approved boundaries and test seams; its written design awaits final review. This extension has not been implemented, and repository credentials are not passed through an unverified side channel. The administrator-owned quota pool and real rootless acceptance remain separate prerequisites.

## References

- [Docker rootless installation](https://docs.docker.com/engine/security/rootless/)
- [Systemd user services and rootless resource limits](https://docs.docker.com/engine/security/rootless/tips/)
- [Daemon-side bind-mount paths](https://docs.docker.com/engine/storage/bind-mounts/#considerations-and-constraints)
