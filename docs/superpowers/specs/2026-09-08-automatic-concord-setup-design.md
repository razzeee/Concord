# Automatic Concord pilot setup

Date: 2026-09-08

Status: Design approved by explicit user confirmation on 2026-09-09. The preinstalled-package software path was implemented, independently reviewed and software-tested through 2026-09-14. Nonempty package installation and qualified Fedora/physical/browser apply remain incomplete. Execution plan: [automatic Concord setup](../plans/2026-09-08-automatic-concord-setup.md). Approval of implementation is not authorization to apply privileged changes to this host.

Issue: [14, approve and execute an isolated command](../../../.scratch/product-context-platform/issues/14-approve-execute-isolated-command.md).

## Scope

Provide one command that previews an exact installation plan, asks for one explicit administrator confirmation, and installs a fresh, dedicated, usable Concord pilot. Build Concord locally without publishing to or requiring a Concord image registry. Keep the application services on Docker Compose and isolated commands on dedicated rootless Podman. Preserve every existing application deployment and the existing Docker daemon.

Fedora is the first supported host family. The command runtime qualification remains Podman 5.8.4 with crun 1.28, systemd, cgroup v2 and enforced XFS project quotas. Version availability is a prerequisite, not permission to replace the host's container packages. Other distributions and runtime versions fail with a precise unsupported-prerequisite report rather than a best-effort installation.

This is initial installation and onboarding, not migration, a generic installer framework or a runtime self-provisioning feature. There is no automatic uninstall, reset, rollback, resize, engine switch, import of existing deployments or public-internet deployment. Normal application startup does not run the installer.

The [Podman design](2026-09-08-podman-command-runtime-design.md), [isolated-command design](2026-09-05-isolated-command-approval-design.md), [source-preparation design](2026-09-07-command-source-preparation-design.md) and [host runbook](../../runner-host.md) retain their runtime safety rules. This design deliberately replaces their manual-only provisioning boundary for this fresh pilot. A separately authorized privileged operator process may create storage, mounts, accounts and quotas. The runner and command containers still have no quota authority, host administration permission or Docker socket access.

## Existing code and required changes

The design builds on these concrete boundaries rather than duplicating them:

| Existing boundary | Installer use or necessary change |
| --- | --- |
| `scripts/setup-runner-host.sh` | Keep this as the public entrypoint. Replace only its authored stages with a thin delegation to the concrete installer helper. Everything above `STAGES` is the wizard library and must remain byte-for-byte unchanged. Do not use its `.env` upsert helpers or multiple confirmation gates. |
| `scripts/check-runner-host.mjs` | Reuse read-only prerequisite checks through a trusted installed snapshot, not a sudo invocation of the mutable checkout. |
| `scripts/check-command-runtime-config.mjs` | Its current `readEngineCheckpoint` call requires activation. Factor the existing checks into pre-activation prerequisites and final activation validation; do not introduce a public bypass that makes an unactivated runtime ready. |
| `apps/runner/src/command-bootstrap.ts` | Use `bootstrapCommandPool`, `finalizeCommandPool`, `verifyCommandPoolMarker` and `activateCommandEngine`. Preserve the journal/marker state machine and exclusive cutover lock. |
| `scripts/command-runtime-cutover.mjs` and `packages/commands/src/runtime-cutover.ts` | Keep real stopped-writer inspection, PostgreSQL/queue assessment, SQLite snapshots and final live reassessment. Add narrowly typed fresh-deployment evidence as described below. |
| `apps/runner/src/commands.ts` | Signed-store schema initialization currently lives inside `registerCommandRoutes`. Extract only that initialization for a no-listener bootstrap, shared with normal startup. |
| `apps/runner/src/command-sources.ts` | `createCommandSources` creates the actual source directories and SQLite schema without starting a server. Use it and close the store; do not hand-author empty substitute databases. |
| `apps/worker/src/service.ts` | `startWorker` starts PgBoss, creates queues and registers consumers. Share just queue/schema initialization with a one-shot bootstrap that never registers consumers, outbox dispatch or reconciliation timers. |
| `compose.yaml`, `compose.runner-rootless.yaml` | Render a pilot-only override and explicit project/environment selection. Preserve ordinary Compose behavior. Override hard-coded database credentials, published-port lists and application service users for this deployment. |
| `packages/auth/src/bootstrap-administrator.ts` | Use `bootstrapAdministrator` only after proving a fresh database or the exact installer-owned user. Its conflict branch promotes an existing email to administrator, so it cannot be used to adopt an unknown account. |
| `scripts/acceptance.sh` | Never invoke it against the retained pilot. It runs `down --volumes --remove-orphans` both before setup and at exit. Reuse suitable test assertions through a separate retained-fixture path, not its lifecycle. |

The implementation should need one concrete orchestrator, one small fixed-operation privileged helper and focused shared initialization/check functions. It does not need plugins, a deployment abstraction, a task scheduler or a second setup tool alongside the existing entrypoint.

## Defaults and planning

These are the approved exact defaults. Values chosen by host discovery must appear as concrete values in the plan before confirmation, not be deferred to apply.

| Setting | Default |
| --- | --- |
| Compose project | `concord-pilot`, with explicit local application Docker context recorded in the plan |
| Application services | PostgreSQL, MinIO, Forgejo, API, worker, runner and web from the existing stack, on a project-private network and project-named volumes |
| Browser URL | `http://127.0.0.1:14180`, `WEB_ORIGIN` set to that exact origin, `COOKIE_SECURE=false` for this loopback-only HTTP pilot |
| Other published ports | Forgejo `127.0.0.1:13000:3000`; no host publication for PostgreSQL, MinIO, API, worker or runner |
| Acceptance-only transport port | `127.0.0.1:14103`, included in the initial plan, used only by the retained acceptance fixture |
| Workspace backing file | `/var/lib/concord/workspaces.xfs`, preallocated to 17179869184 bytes, 16 GiB; not sparse storage |
| Workspace mount | `/srv/concord-workspaces`, XFS with project accounting and enforcement enabled |
| Pool | Four slots `slot-01` through `slot-04`, project IDs 10001 through 10004, each hard-limited to 1073741824 allocated bytes |
| Service account | `concord-runner`, new locked-password non-login system account and primary group, home `/var/lib/concord/runner-home` |
| UID/GID and subordinates | Discover unused account UID/GID and one non-overlapping contiguous range of exactly 65536 subordinate UIDs and GIDs each; print the exact allocation |
| Private runtime root | `/srv/concord-runner`, service-owned mode `0700`; sources at `/srv/concord-runner/command-sources` with the same private boundary |
| Protected configuration | `/etc/concord`; inventory `/etc/concord/runner-pool.json`, checked Podman configuration `/etc/concord/podman-containers.conf`, empty hooks directory `/etc/concord/podman-hooks` |
| Installer journal | `/var/lib/concord/install/concord-pilot`, root-owned mode `0700`, separate from every runtime and source journal |
| Trusted operator snapshot | `/usr/local/libexec/concord-setup/<source-hash>`, root-owned, not group/world writable |
| Deployment files | `/etc/concord/deployments/concord-pilot`, root-controlled nonsecret Compose/configuration files and protected secret files |
| Buckets | Private `concord-snapshots` and `concord-command-results` in the fresh project MinIO instance |
| Onboarding identities | `admin@concord.invalid` and `reviewer@concord.invalid`, distinct generated passwords; no external email delivery required |
| Repository access | Managed internal Forgejo at `http://forgejo:3000`; that exact origin is the only plaintext source origin; local repository access stays disabled |

The pool's 4 GiB total hard slot capacity leaves 12 GiB of nominal backing capacity for filesystem overhead and spare space. It does not make source preparation, image builds, PostgreSQL or artifacts fit in 16 GiB. Those live outside the workspace filesystem.

Storage planning reports each affected physical filesystem separately and combines reservations when paths share one filesystem. Require room for the full 16 GiB preallocation, the existing source budget of 32 GiB plus its 2 GiB free-space margin, and the resolved download/build/application storage estimate. The 32 GiB budget is a conservative planning reservation, not a new source quota. Report image sizes, build temporary-space uncertainty and remaining headroom explicitly. Do not invent a universal RAM or disk requirement or count the same free bytes twice. An unbounded or unresolvable build estimate blocks automatic apply with an explanation; qualification must establish the concrete estimate used by the Fedora recipe. Recheck space before allocation and each large build. ENOSPC leaves retained state, never triggers pruning of other projects or images.

Require at least two runnable CPUs for the existing CPU throttling acceptance probe. Report memory and available storage without claiming that the command's 512 MiB limit is sufficient for the whole stack.

Resolve installed tools and missing Fedora package providers using cached metadata only during planning. Record exact package versions, architectures, repository identities and the proposed transaction. Install only missing qualified packages and reviewed missing dependencies. Refuse a transaction that removes or replaces Docker/Moby, alters repositories, downgrades packages or upgrades an existing incompatible runtime. Missing/stale metadata or unavailable qualified versions is a blocker, not permission to refresh metadata or change repositories in a read-only preview. Existing Docker/Compose access is required; Compose must support the override syntax, version 2.24.4 or newer. Do not grant the runner access to the Docker group.

Port discovery is advisory until bind time. Check the exact loopback addresses, existing Docker publications and planned project configuration. An occupied default may produce an explicit alternative in a newly rendered plan, never an automatic apply-time port change. Revalidate immediately before startup; Docker's bind failure handles the remaining race. Preserve the failed installation for resume and require a newly approved plan for a changed port. Do not terminate the owner of a port or claim that a read-only plan reserves it.

## Command interface

All commands below describe the future interface, not commands authorized by this document.

```sh
bash scripts/setup-runner-host.sh
bash scripts/setup-runner-host.sh plan --format text
bash scripts/setup-runner-host.sh plan --format json
bash scripts/setup-runner-host.sh apply --plan /absolute/path/plan.json
bash scripts/setup-runner-host.sh resume
bash scripts/setup-runner-host.sh verify --level installed
bash scripts/setup-runner-host.sh verify --level ready
bash scripts/setup-runner-host.sh verify --level acceptance
```

The no-argument command plans in memory, prints the exact operations and risks, then asks the administrator to type `apply concord-pilot <plan-hash>`. EOF, a noninteractive terminal or any other response stops without applying changes. Sudo authentication is separate from this single authorization decision. There is no `--yes`, `--force` or implicit privilege escalation during planning.

`plan` only reads host/package/daemon metadata and emits text or JSON to stdout. It does not write a plan file itself, generate secrets, build images, create temporary host fixtures, start a socket-activated service, refresh package caches, bind a port, mount anything or run enforcement probes. Caller-directed output redirection is optional. If necessary facts cannot be read without privilege or an inactive daemon cannot be inspected without activation, mark them as unverified blockers. The apply transaction includes privileged read-only revalidation before any provisioning and refuses discrepancies. An administrator may run trusted read-only inspection separately; a partial preview is never labeled executable.

The plan schema is `concord-install-plan-v1`. It contains the deployment/source identity, explicit Docker endpoint/context, host facts and their hashes, package transaction, canonical paths, ownership/modes, chosen UID/subordinate ranges, mount/unit contents, ports, image inputs, ordered typed operations, secret names, fixture scope and expected postconditions. No arbitrary shell text or secret values are accepted. Random identity generation is represented as a fixed operation with its binding rules; full runtime marker IDs and build digests are measured outputs, not guessed plan facts. The hash covers the canonical complete plan, including these derivation rules.

`apply --plan` displays and confirms that exact plan, then independently validates it. Reading a JSON file is not authority to run its commands. The no-argument flow performs the same operation without requiring a saved file. `resume` reads only the root-owned journal for this deployment, prints completed and pending operations, and confirms the unchanged remaining plan. It cannot adopt resources by matching names or change identities to get past an error.

`verify --level installed` is read-only configuration/identity inspection. `verify --level ready` reads authenticated capabilities and readiness freshness; it does not force probes or write a ready flag. `verify --level acceptance` is explicitly mutating within the recorded fixture scope and requires the same exact-plan confirmation if not part of the original apply. Default apply includes that fresh pilot fixture scope and retains the resulting deployment.

Exit codes are `0` for the requested level passing, `1` for a failed operation/check, `2` for invalid or unsupported input, and `3` for refusal due to unknown/conflicting state or drift. Every failure prints its stage, a stable reason, retained-state location and safe next action, without raw secret-bearing errors.

## Privilege and code trust

The interactive coordinator runs as the invoking operator. The root helper performs only allowlisted host operations: package installation from the approved transaction, account/range allocation, exclusive path/file creation, preallocation/format/mount, exact ownership/quota changes, protected configuration publication, narrowly scoped systemd/SELinux setup and privileged read-only inspection. It never runs npm, pnpm, Cargo, Git hooks, a Dockerfile, an application server or arbitrary commands supplied by the coordinator as host root.

Before elevation, resolve a fixed source tree and hash its complete required inputs, including lockfiles and installer code. A clean recorded commit is the default; dirty or untracked required input must be rejected rather than silently excluded. At the privileged boundary, a minimal reviewed bootstrap copies only the allowlisted regular files into a newly created root-owned staging directory and independently verifies their content hashes against the confirmed manifest. It must reject traversal, symlinks, hard links and unexpected file types. Atomically publish the immutable snapshot before importing or executing any installer module. A checksum is a binding to administrator-reviewed code, not a claim of upstream authenticity.

The elevation bootstrap itself is an explicit part of the reviewed command, not `sudo node checkout/scripts/...`. Execute only a trusted system interpreter and root-owned snapshot modules, with fixed system `PATH`, cleared environment, fixed working directory and no user-controlled module/plugin/config search. The helper accepts schema-checked operation identifiers and typed data over a private channel, not shell fragments. Hash and permission validation covers transitive code dependencies. Existing diagnostics that need root must use this same trust boundary; do not execute user-writable `node_modules` as root.

Hold a root-owned installation lock for the transaction. Use directory-relative, no-follow filesystem operations, exclusive creation, file descriptors and `fstat` identity checks. Validate each ancestor and refuse symlinks, unexpected hard links, foreign mounts and group/world-writable privileged ancestors. Do not rely on `realpath` followed by a later path-based write. Keep directory descriptors open across sensitive operations, compare device/inode and mount identities before and after tool execution, and refuse changed identities. Bind loop devices to the verified open backing inode; never discover a format target from a mutable path after validation.

Root creates and validates privileged fixtures through root-controlled paths, not by traversing a service-writable source parent after dropping ownership. Stage the readiness canary tree under `/var/lib/concord/install/concord-pilot/canary`, retain root ownership, and publish the narrowly required fixture mounts while the dedicated service is stopped. The service-visible tree is mounted at the expected source-root location; its nested mount is separately persistent and originally writable. Protect the final mountpoints against rename/replacement through parent ownership or a root-controlled mount boundary. Verify those protections, not just file modes. No recursive `chown` or relabel over an existing `/srv`, `/var/lib`, service home, source tree or other deployment is allowed.

The root helper drops supplementary groups and switches UID/GID before service-user work. Build Concord images through the dedicated rootless builder, never host-root package scripts or rootful build execution. The operator may load the resulting application image archives into the existing application Docker daemon and start the fixed Compose project; that is an explicit privileged-equivalent deployment capability, not authority delegated to the runner. API/worker and one-shot application tooling run as explicit non-root container users, runner as the recorded service UID/GID, workloads as 1000:1000, control client as 1001:1001. Image-build root is confined to the rootless user namespace, not an application service identity.

Runtime/source/signed schema initialization, marker bootstrap, pool finalization, local SQLite assessment and activation run as the dedicated service UID with its fixed environment. Existing path-based runtime mutators must never run as host root, even from the trusted snapshot: their directories and inputs are service-writable. PostgreSQL initialization and assessment use the non-root one-shot application/operator role with only the required database permissions. Privileged host/writer inspection produces bounded, installation-bound observations for that assessment; the root helper does not open service-writable SQLite or follow source-store paths to perform application work. Publish root-owned inventory and evidence only through the fixed privileged publication operation after validating schema, plan identity and inspected outputs. The implementation plan must include a per-process permission matrix rather than resolve access failures by broadening ownership or permissions.

## Storage, account and boot ordering

First installation refuses pre-existing reserved paths, accounts, groups, project resources, mounts, backing files and deployment files unless the installer journal proves their exact ownership. Root-owned generic ancestors such as `/srv` are not adopted resources and are never changed. The installer may create its own missing children. If `/etc/concord`, `/srv/concord-runner` or another reserved deployment root already exists without matching installation ownership, stop even if it is empty.

Account allocation checks NSS identities, primary/supplementary groups and all subordinate UID/GID records, including numeric-owner entries. The chosen subordinate ranges must not overlap other ranges or allocated host identities. Revalidate under the supported account database locks at creation; a collision refuses apply rather than selecting a different range. Persist actual account/home/group/range identities before creating mapped slots. Compute host ownership for container 1000 and 1001 from the inspected mapping, not an assumed UID of `node` or a hard-coded subordinate start.

Storage creation has its own durable states:

1. `file_intent`: record the exclusive-create intent, target parent identity, expected length and prechosen filesystem UUID, then flush the journal.
2. `file_created`: exclusively create a new regular file with link count one, record its device/inode and ownership, and flush file and parent. A file appearing without this durable identity is ambiguous and is not formatted.
3. `allocated`: on Btrfs, set and verify NOCOW on this new empty inode before preallocation. Never enable global quotas, change a parent directory's attributes or modify another file. Preallocate the full 16 GiB and verify allocated extents and length before proceeding.
4. `format_intent`: persist and flush the exact file/loop identity, chosen UUID and fixed `mkfs.xfs` arguments before invoking format. Use no force option. The helper formats only this freshly created, owned, signature-free inode, never a supplied device or existing filesystem.
5. `formatted`: inspect the resulting XFS UUID, geometry and backing identity and record them durably.
6. `mounted`: publish root-owned persistent loop/XFS mount units, mount with project quotas, verify exact backing inode, filesystem UUID, mountpoint and accounting/enforcement, then configure only the four new slots.

After a crash at format, adopt a successful format only when the durable `format_intent`, exclusively created backing inode, exact UUID, expected geometry and lack of foreign attachment all agree. A different signature, partial format, lost identity or unclear outcome is a refusal. Do not rerun `mkfs`, use `-f`, truncate the file or delete/recreate it on resume. Failure before a format intent can resume allocation only on the exact recorded inode with the expected pre-format state.

Use dedicated systemd units rather than rewriting unrelated fstab entries. A root-controlled loop setup binds the exact recorded inode and the XFS mount depends on it. The dedicated `user@<uid>.service` depends on and starts after the XFS and all fixture mounts. Add delegation only to this user instance, enable linger only for this new account, and install the checked Podman service environment/drop-in from the runbook. Keep the private socket and qualified runroot `/run/user/<uid>/containers`.

Keep the backing file root-owned `0600`, the pool root root-owned `0755`, slots mapped-workload-owned `0700`, and nonsecret inventory/configuration files root-owned `0644` beneath protected `0755` ancestors. Bootstrap/evidence files grant read access only to the specific operator/service identities that consume them. Install the empty service-user `mounts.conf` override as well as the empty root-owned hooks directory. Neither subordinate workload UID may modify these files, their ancestors or systemd configuration.

The pilot Compose startup unit requires the same mounts and the dedicated socket. It runs Docker orchestration as the recorded operator, not application code as host root. It verifies filesystem UUID, project enforcement and fixture mount identities before `up`. Retain `create_host_path: false` for all runtime binds and add mount identity gates: directory existence alone cannot prevent a bind to the underlying host filesystem. Bind mount/service dependencies must stop dependent pilot services if the workspace or fixture mount is lost. Avoid independent container restart policies that could start runner before these gates after reboot. Never stop or restart another account's manager or the existing application's units.

Canaries retain the runbook's exact bytes `concord-readonly-probe-v1\n`, `0666` file permissions and searchable directories. `nested` is a real originally writable mount, not a directory masquerading as a mount. Both persistent Podman and application runner must see matching mount identities. Apply SELinux labels only to installer-owned paths, including future source publication requirements. Qualify the shared Podman/Docker access pattern without disabling SELinux, seccomp or isolation. Failure to establish it blocks readiness.

## Local images and secrets

Build `Dockerfile` application targets, `apps/web/Dockerfile` and `apps/runner/supervisor/Dockerfile` from the recorded source snapshot with frozen pnpm and Cargo locks. Record resolved base digests and dependency/network inputs in the build manifest; the supervisor's existing digest-pinned bases remain pinned. No public Concord registry or push is required. Upstream base-image and dependency downloads may still be required and must be disclosed in the plan; this is not an offline-install promise. Imported third-party service images must likewise have recorded immutable identities.

Build the command image in the dedicated rootless store and give it an installation-specific local repository name. If a local build does not supply usable `RepoDigests`, export/import a local OCI archive with a preserved manifest digest and local name, then inspect it in the final store. Require the native client's real `repository@sha256:<manifest-digest>` lookup, `RepoDigests`, immutable image ID, both supervisor labels and no declared volumes to agree. Never manufacture a repository digest from the config ID, use an unqualified tag or weaken `createCommandPodman().image`. Record build/export/import intent and resulting digests for resume. A mismatch is a build-stage failure, not permission to pull another command image.

Application images can be loaded into the application Docker store under installation-specific names. Verify the loaded IDs against the rootless build outputs and record them. Deploy with `--no-build --pull never`; no Dockerfile runs during service startup. Preserve unrelated stores/images, and do not prune them to recover space.

Generate once, using cryptographic randomness, independent database, MinIO, repository-encryption, runner bearer, runner signing, runner verification, Forgejo and onboarding credentials. Respect current contract encodings and lengths, including a 32-byte base64 signing key and separate verification token. The journal records secret identifiers and file identities, not secret bytes or password hashes. Resume reads the same secret files; it never rotates credentials because a stage failed.

Store authoritative secrets in exclusively created `0600` files under the protected deployment directory. The directory may grant only the recorded operator search access; secret files may be operator-owned `0600`, but their parent remains root-controlled. Publish any operator credential handoff atomically with the same restrictions. Limit which services receive each credential and keep MinIO/Forgejo administrative credentials out of normal runtime configuration where narrower credentials suffice. No runtime secret file is mounted into a workload.

Serialize JSON and Compose dotenv with tested encoders, reject control characters where needed, and pass secrets by protected files or stdin. Never source generated data as shell, interpolate a password into SQL, print secret-bearing Compose configuration, enable shell tracing or place passwords/tokens in argv or URLs. Do not call the current Forgejo acceptance bootstrap unchanged: it has fixed passwords, broad test tokens and credential-bearing command arguments/URLs. Provision the fresh managed provider with the API scopes needed by the existing provisioning code, not an administrator/all-scopes test token.

Replace secret-interpolating service commands and healthchecks in the generated deployment, including the existing runner healthcheck that expands `RUNNER_TOKEN` into `node -e` arguments. Use fixed program text that reads the assigned environment or protected file only at execution time. Protected dotenv storage alone does not prevent Compose from embedding a secret in container configuration. Tests must inspect final command and healthcheck metadata for literal credential absence without logging expanded configuration or secret values.

Never read or overwrite the checkout's `.env`. Generated Compose overrides must replace, not append to, the existing published-port lists and hard-coded database settings. Record nonsecret rendered configuration hashes without persisting an expanded secret-bearing `docker compose config` dump. Logs contain exact operation IDs, executable/argv for nonsecret operations, effective UID, target identities, config hashes, timing, exit status and verified postconditions. Secret-bearing operations log typed secret references and redacted argument structure, never values or raw subprocess stderr.

## Fresh bootstrap and activation

Installation cannot start all normal writers and then infer emptiness from a new runtime directory. Use this fixed order, with a durable receipt for each one-shot task:

1. Start only the fresh project's PostgreSQL, MinIO and Forgejo infrastructure. Confirm project labels, full IDs and volume identities. Create private buckets and the managed Forgejo provider without exposing API/web ingress.
2. Run database migrations as a non-root one-shot application process with the fresh database credentials. Initialize PgBoss schema/queues with its supported API, stop it cleanly, and register no consumers or timers. Initialize the signed SQLite schema through the shared initializer and source schema through `createCommandSources`, under the dedicated runtime UID. Close all stores. These tasks must not start the normal API, worker or command runtime.
3. Build/install the pinned command image and run marker-only `bootstrap` with the root-owned request. Do not precreate `command-runtime`: the existing bootstrap requires exclusive directory creation or recognized bootstrap state. Record its returned journal UUID and stopped mount-free marker ID. Publish `command-pool-v2` inventory with the actual filesystem/mapping/marker identities, then `finalize-pool`. Pre-activation validation checks the host, image, pool and fixture without claiming activation or executing probes.
4. Create identifiable normal API, worker, runner and web/transport containers in the pilot project without starting them and with restart policy `no`. Inspect every actual writer/proxy, including replicas, using full container ID, image ID, project/service labels, explicit Docker context and actual stopped generation. The normal Compose dependency start path is not used for this step. Record one-shot task exits separately and prove none remain running.
5. Gather root-owned quiescence evidence, assess live PostgreSQL including `pgboss.job`, signed/source SQLite including WAL, source paths and the pool marker. Require no execution history, admissions, pending deliveries, reservations, bases or staging. An unexpected nonempty store means this is not a fresh installation and blocks automatic activation.
6. Construct the existing `command-engine-activation-v1` record from persisted activation/store UUIDs and actual assessment/inventory/marker/journal identities. Run the existing activation boundary with final live reassessment inside its exclusive lock. Keep all writers and ingress stopped until finalization completes. Preserve prepared signed activation and runtime checkpoints across interruption; mismatches remain non-ready.
7. Run the full activation-aware configuration preflight. Start the runner behind closed ingress and with worker/API mutations still stopped. Its existing readiness probes can verify daemon/image, quotas, recursive read-only mounts, resources and S3. After authenticated `/capabilities` reports `ready`, perform physical acceptance under the exclusive maintenance boundary below, with normal runtime ownership stopped. Restore normal runtime ownership before starting API/worker/web through the guarded startup unit for onboarding and browser acceptance. A failed physical gate retains the deployment and its maintenance state, not an open unqualified command service.

The current quiescence schema requires `legacyEngine.kind=rootless-docker` even without a legacy runtime. The installer must not invent a legacy inspection ID or pretend to have inspected a nonexistent old engine. Add a strict evidence variant, `command-fresh-quiescence-v1`, to the existing assessor. It contains the same live deployment/database/boot identity, identified stopped writers and transport record, plus the root-owned installation identity, fresh volume creation receipts and signed/source schema initialization receipts. It requires `legacyRuntime=null`, `queueInstalled=true`, an empty live command history and exact ownership of the fresh stores. It has no `legacyEngine` or queued-admission shortcut.

This variant changes evidence representation, not the guard: retain `inspectStoppedWriter`, complete project writer enumeration, stopped-generation checks, current database identity and final under-lock reassessment. Existing legacy evidence and classification remain strict. A fresh receipt alone cannot override populated history, a missing queue table or a changed database. Resume after finalized activation verifies the same checkpoint instead of trying to classify the now-used pilot as fresh again.

Transport evidence contains an epoch, settlement time and exact writer/proxy owner IDs, with an empty pending list established by never-opened ingress and stopped identified processes. The helper derives that assertion from its recorded lifecycle and current inspection, not hard-coded `stopped=true` or an arbitrary queue digest. If a writer or ingress ran outside that controlled lifecycle before activation, automatic fresh activation refuses. A reboot invalidates boot/generation evidence and requires a newly observed, confirmed assessment of the same retained identities, not reuse of stale evidence.

## Onboarding and retained acceptance

Create the administrator through `bootstrapAdministrator` against the positively identified fresh database. Generate a separate non-administrator reviewer with the existing Argon2/auth/database conventions through a narrow internal one-shot provisioner. There is no existing general user-creation function to pretend to reuse, and no new public signup API is needed. The operator task must use parameterized writes, transactionally record created user IDs, and refuse email collisions unless the same installation already owns the exact user. Resume neither changes passwords nor promotes an unrelated user.

Provide a pilot workspace with the administrator as owner and the second account as `reviewer`. The existing role map gives the owner `product.use` and the reviewer `reviews.manage`; the reviewer does not need global administrator status. Use the existing workspace/member operations and preserve their provisioning/outbox/audit behavior, factoring a small internal function only if needed rather than duplicating route SQL. Do not reproduce acceptance.sh's practice of bootstrapping both accounts as administrators. Establish a managed context/application repository fixture so a product owner can reach analysis and request a command without manually generating a provider token.

Report the local browser URL, account emails, protected credential-file location, project identity, current readiness and acceptance results. Never print passwords into normal logs. Do not advertise `0.0.0.0`, change firewall rules, create public DNS or claim HTTPS/public-internet qualification. Remote use is outside this default installation; an operator-controlled tunnel is not an installer-created public endpoint.

Keep three separate results:

| Result | Meaning |
| --- | --- |
| `installed` | Owned host resources, images, stores, activation, configuration and guarded services are installed and identities match. No assertion that effective isolation or browser behavior passed. |
| `ready` | Current authenticated command capabilities report ready after the real runtime's bounded probes, and application readiness passes. This expires with runtime evidence; it is not a permanent installer flag. |
| `physical_acceptance_passed` | The recorded version/source/image/host identity passed the explicit physical and desktop/narrow browser suite. It is evidence for that configuration, not a replacement for ongoing readiness. |

Default apply attempts all three and reports partial success accurately. A failed test retains the pilot and its evidence. It never reports setup complete solely because `/health` returned 200.

Retained acceptance may mutate only installer-owned test users/workspaces/repositories, bucket prefixes, operation identities and explicitly designated pool leases. Record those fixture identities before use and keep them separate from subsequent operator work. Reuse the real isolation test's explicit pool-ID guard and runtime cleanup, not raw slot deletion. Refuse physical fixture work while unrelated pilot operations use the pool. A later acceptance run gets a new fixture namespace and never resets the retained database or deletes user-created content.

Physical acceptance holds an installation-scoped maintenance boundary from before quiescence until fixture cleanup and normal ownership restoration. It blocks new non-fixture command admissions and automatic writer/runtime restarts, settles existing operations without cancelling unrelated work, and verifies that normal runtime collection and source-reconciliation processes have stopped. A one-time empty-pool observation is not sufficient. Only then may the dedicated-UID physical driver use its owned direct-runtime fixtures. Bind maintenance ownership to the installation, designated pool and current process generation; unknown owners or incomplete quiescence refuse testing. The installer and normal startup/admission paths must honor the same durable boundary so a crash or a concurrent invocation cannot admit work during testing. Never steal maintenance solely because a timer elapsed; reconcile identified actors and outstanding fixtures on resume.

Before browser acceptance, finish physical-fixture reclamation or retain quarantine and fail, stop the physical driver, and restore the normal runner/worker ownership in a checked transition. Browser cases then exercise the actual signed API, policy, source preparation and runtime rather than direct fixture admission. Maintenance acquisition on an already used pilot may block on outstanding user work; it cannot silently cancel that work, clear leases or reset data to make acceptance proceed. Exact locking and service-stop mechanics belong in the plan, but exclusion must be held across the entire physical-test interval.

Adapt the existing command browser/transport assertions to retained lifecycle: desktop and narrow approval by a second member, real signed preparation and Podman execution, receipts/artifacts, cancellation before and during execution, and SSE `Last-Event-ID` replay. Install the transport fixture only for its owned acceptance operations, keep its control port loopback-only and restore normal routing without replaying an execution. No fake runner result or test-only local repository setting qualifies production preparation. Cleanup goes through application/runtime ownership checks; uncertain cleanup stays recorded and quarantined.

Do not run `pnpm test:acceptance`, `scripts/acceptance.sh`, broad integration reset helpers, `down --volumes`, volume renewal or blanket cleanup on this retained pilot. The existing destructive fresh-volume workflow remains a separate disposable-environment test, not recovery or onboarding.

## Journal and recovery

The root-owned journal uses `concord-install-state-v1` with the approved plan/source hashes, installation UUID, host identity, exact resource identities and per-operation `intent`, `applied`, `verified` or `blocked` records. Flush intent before a side effect and flush verified evidence afterward. Publish state changes atomically and fsync their parent directory. The journal does not replace runtime SQLite, marker identity, source state, nonces, fences, leases or activation checkpoints.

Overall stages are `planned`, `host_prepared`, `storage_mounted`, `images_installed`, `stores_initialized`, `pool_finalized`, `quiesced`, `activated`, `installed`, then separate readiness and acceptance observations. Any stage may stop as `blocked` while retaining the last verified stage and unresolved intent. The implementation must not treat the stage label as proof: re-inspect exact identities before skipping an operation.

Retain account/ranges, backing inode/UUID, mounts, slots, pool/journal/store/activation UUIDs, full marker/container IDs, named volume/network identities, image digests, secret files and application user IDs. Names, matching contents or an empty directory are insufficient to adopt resources. Lost installer state does not authorize reconstructing ownership from a similarly named deployment. Lost runtime state does not authorize recreating a marker or clearing signed history.

If the Podman socket inode changes, apply the runbook's narrow runner-container recreation using the same environment/project/images after validating persistent store identity. Never mount the whole `/run/user/<uid>` directory. Reconcile existing operations and reprobe readiness; do not erase journals, regenerate secrets or rerun a command with a new execution ID. Automatic socket repair is limited to installer-owned resources and the confirmed resume operation, not a new runtime privilege.

Changed source, package transaction, reserved ports or privileged configuration requires a new reviewed plan. Reuse of an already created resource must still match the original ownership record. No automatic reverse operations run after failure. Output explicit repair evidence for an administrator when the outcome is ambiguous; retain data even if that means automatic installation cannot continue.

## Verification and delivery

Implement test-first at these agreed boundaries. Inject privileged execution and host inspection rather than needing root for ordinary tests.

| Test boundary | Required evidence |
| --- | --- |
| Pure planner | Exact defaults and operations; stable plan hashes; no writes, service activation, secrets or probes; missing facts/versions fail closed; package conflicts, shared-filesystem space accounting and occupied ports |
| Privileged helper | Strict typed operation allowlist; immutable root-owned code snapshot; malicious plan/path/env input; symlink/hard-link/ancestor/mount swaps and inode races; changed package/account allocations; no host-root builds/runtime-state mutation or broad chown/relabel |
| Crash/resume | Interrupt every intent/publication boundary, especially exclusive file creation, Btrfs NOCOW/preallocation, format success before journal update, marker creation response loss, secret publication, user creation and activation checkpoints; exact adoption or refusal, never force-format/rekey/reset |
| Bootstrap and cutover | Actual fresh PostgreSQL and PgBoss initialization without consumers; shared signed/source schema initialization; identified stopped containers/transports; nonempty history, missing queue, changed boot/database/writer generation and final reassessment failures; activation/preflight ordering |
| Compose and onboarding | Existing project/env unchanged; no port-list merge leak; no published internal services; explicit non-root app users; local image digest/RepoDigests roundtrip; secrets serialization/redaction and absence from command/healthcheck metadata; reviewer least privilege and collision-safe resume |
| systemd and SELinux | Dependency ordering on initial boot/reboot; failed/lost XFS and nested mounts prevent bind fallback; dedicated user/socket environment; no unrelated service changes; labels survive source publication and both daemon mount views agree |
| Dedicated host and browser | Exclusive physical-test maintenance against concurrent admission/recovery and interrupted resume; real XFS quota exhaustion independent of memory, CPU/memory/swap/PID enforcement, recursive read-only canaries, UID/control/supervisor attacks, binary collection, API/socket restart recovery, cancellation, source/workspace cleanup and desktop/narrow signed approval/replay |

During implementation run targeted Node/Vitest tests, `pnpm test:runner-host`, `pnpm test:command-supervisor`, relevant package checks and `pnpm exec tsc -p tests/isolation/tsconfig.json`. Final integration runs `pnpm check` and the full serialized `pnpm test` workflow with its required PostgreSQL/MinIO/native dependencies, then reviews standards and this spec before committing. Keep reset-capable software tests isolated from the retained pilot. Physical/browser qualification requires a separately authorized disposable Fedora host and then retained-pilot lifecycle testing; fail rather than skip when prerequisites are absent.

The user has confirmed the concrete defaults above. No essential product or architecture choice is left open. Implementation must supply measured Fedora package/build-space inputs, the tested SELinux label recipe and the qualified local OCI digest roundtrip before claiming an executable host plan. The execution plan records these as outstanding qualification gates, not invented measurements. Those are qualification details with refusal behavior, not permission to improvise unsafe alternatives. This document does not establish that any privileged path or physical test has run successfully.
