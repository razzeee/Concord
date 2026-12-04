# Rootless Podman feasibility for issue 14

Date: 2026-09-08. Scope: approved research spike, not approval to implement or provision.

Follow-up: the [native recursive-read-only probe](2026-09-08-podman-recursive-readonly-probe.md) subsequently validated the `type=none` API candidate on this installed stack, with a real writable nested mount and a sensitive plain-`ro` control. It also found that inspect reports `RW: true` for the effective recursive-read-only mount. The original assessment below records the earlier evidence boundary; the follow-up resolves that narrow feasibility question, not production qualification or disk provisioning.

## Conclusion

Rootless Podman is a credible replacement for the command engine, but replacing Docker does not solve the independent hard 1 GiB workspace requirement. Existing Fedora/Btrfs storage is not sufficient evidence of either runtime readiness or quota enforcement.

- CPU, memory and PID controls have documented rootless support. A local Podman 5.8.4 probe confirmed effective one-CPU, 512 MiB memory, zero swap and 128-task configuration, not stress enforcement. Concord's real enforcement probes remain necessary. [P1][K1]
- Recursive read-only inputs remain an unresolved adaptation and acceptance requirement. Podman 5.8.4 rejects the tested CLI options, and matching crun 1.28 source does not implicitly make `ro+rbind` recursive read-only. A native API mount with OCI `type=none` and explicit `rro` is a source-derived candidate, not an established solution. Rejected CLI flags do not prove that Podman cannot provide the boundary. [P8][P9][P10][C1][O1]
- `--storage-opt size` is not a generic workspace quota. Overlay size enforcement requires XFS project quotas. Btrfs driver size enforcement targets a container layer's subvolume, needs host privileges, and does not cover a separately bind-mounted workspace. [S1][S2][S3][K2]
- Administrator-provisioned Btrfs workspace subvolumes are a separate candidate, but a limit on each slot's level-0 qgroup is insufficient against new nested subvolumes. Simple quotas improve accounting cost, not automatically the security boundary. Current kernel inheritance has important exceptions described below. [B1][B2][K3]
- Automatic `/run/secrets` mounting was observed without an explicit host mount or secret request. Default subscription mounts must be suppressed for the dedicated service identity; FIPS-related mounts are a separate path, so inspect the resulting mount set. Read-only credentials would still violate the no-secrets boundary. [P11][P12][P13]
- The lowest-code-change disk option is to retain administrator-managed XFS project-quota slots, potentially inside an administrator-mounted loop-backed XFS filesystem on the existing Btrfs host. That avoids repartitioning, not provisioning or acceptance work. Ext4 project quotas are another candidate requiring filesystem-specific adaptation. Disk selection does not resolve recursive read-only acceptance. [K5][E1][U1]

Recommendation: Podman is feasible as an engine candidate, but cannot simply be aliased into the Docker provider. Evaluate the engine swap and workspace storage separately. A narrowly scoped native API recursive-read-only test can be approved next without assuming support or impossibility. Prefer the existing XFS quota model for the smallest disk adaptation; native Btrfs hard workspace isolation remains undemonstrated and needs subvolume-creation containment and quota-consistency validation.

## Scope and evidence

Evidence combines official documentation/source inspection with the local observations below. Local activity was limited to inspection, two rejected create requests and one disposable configuration probe. No implementation, image pull, service/quota/storage configuration, package installation or security-policy change was performed. Repository reading covered the issue, approved design, host operations and command engine/pool/runtime integration.

Official rolling documentation was read on the report date. Source citations pin the upstream revisions resolved during research:

| Project                                                  | Revision                                                                  |
| -------------------------------------------------------- | ------------------------------------------------------------------------- |
| Podman                                                   | `7d39ce8fe43f7d400dc3decc0c5961c18857ee55`                                |
| containers/container-libs, current storage/common source | `23a7a2a4a5034db45a3e6c11071701ef89e648eb`                                |
| Linux mainline                                           | `28924df2a08f440c73991b83028032c901de2ae4`                                |
| Version-matched Podman                                   | `v5.8.4`, including vendored common/subscription and OCI-generator source |
| Version-matched crun                                     | `1.28`                                                                    |
| Matching common documentation                            | `common/v0.67.1`, as required by Podman 5.8.4's `go.mod`                  |

These are research reference points, not recommended deployment versions. Mainline Btrfs behavior must not be assumed for the installed kernel 7.1.13. Release-tag source matches the reported Podman/crun versions; Fedora downstream patches and build options were not compared. The older `containers/storage` repository is still linked from Podman documentation; its driver was compared with current `container-libs/storage` rather than treated as the sole current implementation. [S2][S5][P15]

## Local observations

Inspection and probes on 2026-09-08 established:

| Item                | Observed result                                                                                                                                                                                                       |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Host                | Fedora 44, kernel `7.1.13`                                                                                                                                                                                            |
| Engine/runtime      | Rootless Podman `5.8.4`, crun `1.28`                                                                                                                                                                                  |
| Cgroups             | v2, systemd manager; `cpu`, `io`, `memory`, `pids` controllers reported                                                                                                                                               |
| Storage             | Rootless `overlay` driver on Btrfs, not the native Btrfs graph driver                                                                                                                                                 |
| Identity            | Current login user, not a dedicated Concord service account; subordinate UID range starts at `524288`, size `65536`                                                                                                   |
| Probe image         | Existing local Node 22 full image, ID `c5602f2ebc084a8e7e1fb08f993c842c4667f50fd93af7da35a40096f0c0ee11`; no pulls                                                                                                    |
| CLI parsing         | Two create requests using that exact known image rejected `--mount` options `rro` and `bind-recursive=readonly` as invalid mount options. Neither parser-test container started.                                      |
| Btrfs quota queries | `btrfs qgroup show /home` failed with `Operation not permitted`. A subsequent unprivileged `btrfs quota status /home` reported `Enabled: no`; filesystem quotas are currently disabled. No quota setting was changed. |

One `--rm` configuration probe requested no host mounts and used `--cpus=1 --memory=512m --memory-swap=512m --pids-limit=128 --user=1000 --cap-drop=ALL --security-opt=no-new-privileges --network=none --ipc=none --read-only --read-only-tmpfs=false`. Reading its effective cgroup files returned:

| File              | Value           |
| ----------------- | --------------- |
| `cpu.max`         | `100000 100000` |
| `memory.max`      | `536870912`     |
| `memory.swap.max` | `0`             |
| `pids.max`        | `128`           |

Mountinfo showed read-only root, `/dev` and `/sys`, with no `/tmp` tmpfs. `/proc` and `/dev/pts` were writable pseudo-filesystems. An automatic `/run/secrets` mount was present; its contents were not read. No write tests were performed, including at `/tmp`. Mount attributes establish configuration, not successful write-denial tests or recursive input protection.

Cleanup targeted only the three unique probe names. The two pre-existing stopped containers remained unchanged. No CPU/memory/PID stress, disk-quota exhaustion, real Concord runtime, native API or recursive-read-only canary validation was performed.

## Concord's actual boundary

The [approved design](../superpowers/specs/2026-09-05-isolated-command-approval-design.md#decisions) fixes one CPU, 512 MiB memory, 128 processes and a 1 GiB writable workspace. Its trust boundary forbids the runner from configuring host quotas or mounting filesystems. [Host operations](../runner-host.md#storage-and-deployment) makes the current disk interpretation explicit: a hard 1,073,741,824-byte allocated-block quota per slot, independently enforced from memory, not an arbitrary directory or tmpfs.

The integration points that matter are:

| Repository reference                                 | Current assumption                                                                                                                        | High-level adaptation only                                                                                                                                                   |
| ---------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `apps/runner/src/command-docker.ts:31-55`            | Absolute Docker executable, scrubbed environment, explicit `/run/user/<uid>/docker.sock`, Docker `info` identity/schema                   | Choose a Podman-native remote client or explicitly verified compatibility API; normalize engine identity and rootless/cgroup evidence. Do not merely alias the binary.       |
| `command-docker.ts:63-101`                           | Docker name filters/inspect fields, fixed security flags, writable `/workspace` bind, recursively read-only inputs, separate control UID  | Translate and verify mount/resource semantics and inspect results; preserve bounded stdin/stdout and conservative unknown-create handling.                                   |
| `apps/runner/src/command-pool.ts:10-28,44-68,73-101` | Root-owned inventory, exact socket/UID mapping, filesystem UUID, per-slot project ID and 1 GiB limit, leases/quarantine                   | Preserve durable leasing and quarantine. Change filesystem identity/probe data only if the storage backend changes.                                                          |
| `apps/runner/src/command-runtime.ts:19-44,79-94,273` | Persistent journal and engine identity, Docker-shaped inspection, `rootless-docker` receipt provenance, project identity passed at create | Preserve allocation/fencing/recovery semantics; make provenance truthful and engine identity durable across API-service restarts.                                            |
| `docs/runner-host.md:120-128,217-225`                | Native XFS UUID/project checks, real recursive mount canary, resource probes, host preflight and physical acceptance                      | An engine swap still requires equivalent probes. A filesystem swap additionally requires native identity/enforcement/cleanup verification, not merely a new inventory label. |

Podman's API service offers Docker v1.40 compatibility and a native Libpod API. Compatibility is not a promise that Concord's newer Docker flags, inspect comparisons or daemon identity semantics match. Its rootless socket defaults to `$XDG_RUNTIME_DIR/podman/podman.sock`; the API service may exit when idle and be socket-activated again. A service PID or socket inode is therefore not a durable engine-store identity. [P2]

Keep the existing application Compose stack separate. A host Podman user service plus an explicit remote connection is closer to the current runner deployment than running local Podman inside the application container. Local Podman would introduce nested-container and host-path/storage access requirements beyond a CLI substitution. Podman's documented remote mode uses server-side paths/configuration, and its API grants arbitrary execution as the service user. Keep that socket restricted to the runner and absent from workloads. [P2][P5]

## Rootless runtime constraints

| Requirement       | Evidence and constraint                                                                                                                                                                                                                                                                                    |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| One CPU           | `--cpus=1` expresses a CPU quota/period ratio, not CPU affinity or a reservation. Rootless cgroup v1 is unsupported. Verify delegated `cpu`, effective `cpu.max`, and throttling with the existing multi-CPU probe. [P1][K1]                                                                               |
| 512 MiB memory    | `--memory=536870912` requests the limit. Verify effective `memory.max=536870912` and OOM behavior; ancestors can impose tighter limits. The kernel documents circumstances where usage temporarily exceeds `memory.max`, so do not describe it as an instantaneous byte-perfect ceiling. [P1][K1]          |
| No swap extension | `--memory-swap` means memory plus swap, not swap alone. Although the rolling man page says the combined value must be larger, local Podman 5.8.4 accepted equal `512m` values and exposed `memory.swap.max=0`. This resolves the configuration question on this stack, not OOM/stress acceptance. [P1][K1] |
| 128 processes     | Use the cgroup PID controller, not a host-user-wide `RLIMIT_NPROC` substitute. Kernel `pids.max` counts tasks, including threads, and constrains fork/clone hierarchically. Verify `pids.max=128` and actual denial. [P1][K1]                                                                              |
| Rootless identity | Retain a dedicated account and explicit subordinate UID/GID mappings. Podman rootless support does not justify collapsing image ownership with `ignore_chown_errors`, which removes UID separation. Verify workload `1000` and control `1001` mappings and host bind ownership. [P5][S1]                   |
| Read-only root    | Podman defaults to adding writable tmpfs mounts for read-only containers. `--read-only-tmpfs=false` is relevant to Concord's single writable-workspace policy. Inspect the actual mount set rather than assuming Docker defaults. [P1]                                                                     |
| SELinux           | Storage and bind labels need to permit the dedicated service/workload access. `:U` changes source ownership recursively; `:z`/`:Z` relabel source content. They are host mutations, not harmless compatibility switches. This spike performs neither and does not recommend disabling SELinux. [P1][S1]    |

The 1 GiB disk requirement cannot be met by a 1 GiB tmpfs under the independent 512 MiB/no-swap memory policy. Tmpfs/shmem consumes memory-controller-accounted storage. A successful memory-limit failure before reaching the disk limit would not prove disk enforcement. Disk tests must stream and synchronize more than 512 MiB with bounded memory, then prove the independent quota failure. Disk-backed writes also use page cache; independence does not mean zero interaction with memory accounting. [K1]

### Recursive read-only inputs

Distinguish three operations:

1. `rbind` includes existing submounts.
2. `rprivate` controls mount propagation.
3. `rro` requests read-only attributes recursively.

Neither of the first two makes a writable nested mount read-only. OCI lists `rro` as a SHOULD-supported Linux mount option using `AT_RECURSIVE`, requiring kernel 5.12 or later. Util-linux likewise distinguishes recursive binds from recursive attribute changes. [O1][U1]

Podman's current `--mount` documentation lists `ro`, recursive binding by default, and propagation options, but not `rro`. More decisively, `parseMountOptions` rejects unknown keys, including `rro` and `bind-recursive`; `ValidateVolumeOpts` accepts `ro`/`rw`, not `rro`, and rejects unknown volume options. Thus neither replacing Docker's option with `rro` in `--mount` nor using `-v ...:rro` is a supported translation in the inspected sources. [P3][P4]

Matching Podman 5.8.4 `processOptionsInternal` preserves `ro` and adds `rbind` by default; it does not promote `ro` to `rro`. crun 1.28's flag table marks only `rro` with `OPTION_RECURSIVE`. Its user-namespace bind preparation calls `get_bind_mount(..., recursive, false, ...)`, where `false` is the read-only argument. Ordinary read-only finalization uses `do_mount_setattr(false, ...)` or a nonrecursive remount. The separate recursive attribute operation runs when explicit recursive flags populate `rec_set` or `rec_clear`. Therefore ordinary `ro,rbind,rprivate` does not itself make originally writable nested mounts read-only. Existing read-only submounts are a different case. crun's special OCI read-only-path handling is not the ordinary bind path. [P8][C1][C2]

The native create endpoint accepts a SpecGenerator, not an unrestricted OCI `config.json`. Supplying `rro` in a normal `type=bind` API mount still reaches `MakeContainer` -> `SpecGenToOCI` -> `InitFSMounts` -> `ProcessOptions`, which rejects it. Bypassing the CLI parser alone is insufficient. [P8][P9][P10]

A concrete source-derived candidate is an OCI-style mount record with `type=none`, absolute source/destination paths, and `options=["rbind","rprivate","rro"]`. SpecGenerator accepts `[]spec.Mount`; `finalizeMounts` checks destinations without a mount-type whitelist, and `InitFSMounts` only processes `bind` and selected `tmpfs` types. Startup `generateSpec` preserves ordinary options. crun recognizes bind semantics from `rbind` and processes `rro`; OCI permits a dummy bind type such as `none`. This candidate avoids normal bind-option defaulting, so flags and inspection/identity handling must be explicit. It is not a documented Podman CLI feature or a locally established safe path. [P9][P10][P11][C1][O1]

Another unproven option is administrator-prepared recursively read-only source mounts whose attributes survive the rootless bind. Do not assume Docker compatibility forwards recursive-read-only fields correctly. Any approved follow-up must retain Concord's real originally writable nested-mount canary, read-only nested records and `EROFS` from both canaries. Plain directories, permission failures and requested flags are not substitutes.

### Automatic mounts and secrets

Podman 5.8.4 `makeBindMounts` invokes subscription/default mounting independently of explicit secrets. Only its later explicit-secret branch checks `len(c.Secrets()) > 0`. The matching common manual documents `/usr/share/secrets:/run/secrets` as a default-mount example and requires copying content rather than exposing the original host paths directly. This explains how the observed automatic mount can arise, not which local entry or content caused it. No local secret contents were inspected. [P11][P12][P13]

For rootless operation, `MountsWithUIDGID` chooses the first existing file in this order: `$HOME/.config/containers/mounts.conf`, `/etc/containers/mounts.conf`, `/usr/share/containers/mounts.conf`. The documented production option is a dedicated service user's empty `$HOME/.config/containers/mounts.conf`; the source stops at that existing empty override instead of falling through to distribution entries. Creating that override requires separate authorization and was not done. [P12][P13]

The implemented global flag is `--default-mounts-file`, not `--mounts-file`. `--default-mounts-file=/dev/null` selects an empty source, but Podman hides this flag and the subscription source describes it as testing-only. Treat it as a future diagnostic option rather than a documented production interface. Empty `containers.conf` mount/volume arrays control a separate source of mounts and do not suppress `mounts.conf` subscriptions. [P12][P14][P16]

FIPS mounts are added separately after mounts-file processing, with Podman passing `disableFips=false`. An empty mounts file is not a universal disable-all-automatic-mounts switch. Remote deployments must control the host API service's configuration and identity, not only the client environment. Inspect the resulting mount set and separately control configuration-provided mounts, image volumes and hooks. Making automatically supplied credentials read-only does not meet Concord's no-secrets boundary. [P11][P12][P16]

Writable `/proc` and `/dev/pts` match the vendored OCI generator's defaults. With a read-only filesystem and writable-tmpfs disabled, Podman's `setDevOptsReadOnly` marks `/dev` itself read-only, not every pseudo-filesystem beneath it. These pseudo-filesystem attributes neither demonstrate an arbitrary writable disk workspace nor prove all namespace restrictions safe. [P10][P17]

## What storage size actually limits

Podman's `--storage-opt` is documented as a global storage-driver configuration option. It is not a portable per-bind-mount size declaration. Current `DefineCreateFlags` has no separate container-create `storage-opt` registration; driver defaults and the storage library's per-layer `CreateOpts.StorageOpt` are distinct interfaces. Remote clients do not apply arbitrary local global storage options to the server. Version-specific syntax must be checked before proposing a command. [P5][P6]

| Storage choice                    | Size semantics                                                                                                                                                                                                                   | Relevance to this host                                                                                                                                        |
| --------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Overlay, native or fuse-overlayfs | Current driver rejects configured size/inode quotas unless backing filesystem is XFS and project-quota control initializes. Per-layer quota targets the writable layer directory, not lower image layers or external binds. [S3] | Btrfs backing does not acquire an overlay size quota just because Podman is rootless-capable.                                                                 |
| Native Btrfs driver               | Creates a subvolume or snapshot of the parent; `subvolLimitQgroup` sets `BTRFS_QGROUP_LIMIT_MAX_RFER`. Current driver default `size` applies to writable-layer creation, with per-layer options able to supply a size. [S2]      | Driver support and quota-management privileges are separate. See below.                                                                                       |
| VFS                               | Listed as rootless-capable, but no VFS size option is documented in the current storage man page. [S1]                                                                                                                           | No evidence here for using VFS to satisfy the hard limit.                                                                                                     |
| ZFS                               | Has a documented size option but is not in the documented rootless-driver list. [S1]                                                                                                                                             | Not an existing Fedora/Btrfs solution.                                                                                                                        |
| Bind-mounted workspace            | A bind exposes the backing filesystem's objects. Container-layer quotas do not assign or limit the bound directory. [P1][S2][U1]                                                                                                 | Concord needs an independently provisioned quota on the slot's filesystem.                                                                                    |
| Ordinary named volume             | Local driver defaults to a directory. Built-in disk size/inode quota support uses XFS project quotas; `o=size` is documented for tmpfs and XFS, not Btrfs. Local-driver options beyond UID/GID require root privileges. [P7]     | A Btrfs graphroot or a volume name is not a Btrfs quota provisioner. An externally quota-limited backing directory remains an external provisioning solution. |

### Btrfs driver size and inherited image content

With full qgroups, the Btrfs driver limits the referenced bytes of the container's snapshot subvolume. This includes extents still referenced from the inherited image content, not just newly written unique bytes. It is not the sum of all historical image layers: historical extents no longer referenced by that snapshot are not part of its referenced count. Shared extents can count toward several containers' individual referenced limits without being physically duplicated. [S2][B1][K3]

Consequently, a 1 GiB referenced limit is not a guaranteed additional 1 GiB writable allowance above the image. With simple quotas, extents are instead charged to their first allocator; inherited shared image extents stay charged to the original subvolume, while new allocations are charged to the container subvolume. That accounting resembles incremental allocation but still is not a quota on Concord's external `/workspace` bind. Switching quota modes changes the accounting contract; it is not just a performance setting. [B1][K3]

The rootless blocker is explicit. Current driver `setStorageSize` calls `enableQuota` and `subvolLimitQgroup`; `Get` reapplies stored limits. `qgroupStatus` uses privileged tree search. Kernel `btrfs_ioctl_tree_search`, `btrfs_ioctl_quota_ctl` and `btrfs_ioctl_qgroup_limit` check `capable(CAP_SYS_ADMIN)`, which targets the initial user namespace. Root inside `podman unshare` does not satisfy it. Pre-enabling quotas does not give the rootless driver permission to set or reapply limits. This code path cannot be advertised as rootless per-container size enforcement on an ordinary host-mounted Btrfs filesystem. [S2][K2][K4]

The older storage driver also supports per-layer `size` and uses the same privileged quota path, but its global `parseOptions` differs from current storage. Do not infer installed-release behavior from a configuration example copied between these versions. [S5][S2]

## Native Btrfs workspace quotas

### Provisioning and accounting

An administrator can enable full quotas with `btrfs quota enable`, or simple quotas with its `--simple` option, and set qgroup limits. These commands are described here, not proposed for execution. Quota mode affects the filesystem, not just the chosen directory. Enable/disable, qgroup create/destroy, relationship changes and limit changes require host `CAP_SYS_ADMIN` in the inspected kernel. Squotas appeared in kernel 6.7; this is a feature floor, not a maturity guarantee. [B1][B4][K2]

A normal directory has no independent Btrfs level-0 qgroup. Each slot would need its own subvolume or an explicitly designed higher-level grouping. Accounted data includes subvolume filesystem-tree metadata but excludes checksum and extent-allocation metadata. Compression, sharing, reservations and global free space complicate any equation between a 1 GiB qgroup limit and total physical device consumption. The quota is a cap, not reserved capacity against other host users. [B1][B2][B3]

Squotas charge first allocation and do not retroactively account pre-enable extents. Current `btrfs_quota_enable` records an enable generation and skips a rescan in simple mode. Use newly created, empty slots after enablement if this candidate proceeds. Shared extents can keep accounting attached to an emptied or deleted originating subvolume, so cleanup must verify quota/accounting state rather than directory emptiness alone. [B1][K3]

Full qgroups have a stronger operational warning than generic overhead: current official documentation says they are not recommended for daily use involving subvolume/snapshot creation/deletion and describes inconsistency, broken limits and rescans. The qgroup manual explicitly says limits do not work while qgroups are inconsistent. Enabling full qgroups on a shared host Btrfs filesystem can therefore couple Concord's disk boundary to unrelated snapshot activity. A startup probe alone is not evidence of continuous enforcement. [B1][B2]

### Nested subvolumes and user namespaces

Dropping `CAP_SYS_ADMIN` does not prevent Btrfs subvolume creation. The kernel's ordinary creation path checks writable mount/directory access and ID mapping; the source comment says, "Subvolume creation is not restricted, but snapshots are limited to own subvolumes only". A mapped unprivileged workload that can write the slot can therefore reach a subvolume-creation path unless another security policy blocks it. This is filesystem ioctl behavior, not permission to mount a block device. Actual seccomp/SELinux restrictions remain host-specific and untested here. [K2]

For full qgroups, new empty nested subvolumes get separate level-0 qgroups and do not automatically join the directory parent's quota hierarchy. Setting only `0/<slot-id>` to 1 GiB does not bound writes into those new subvolumes. Giving each child an independent 1 GiB limit would also fail the aggregate per-slot requirement. Higher-level membership must cover every descendant before it can write, not be added later by a polling process. [B1][B2][K3]

Current simple-quota behavior deserves a narrower statement than "nested subvolumes always bypass". `qgroup_auto_inherit` copies the containing subvolume's higher-level qgroup memberships when no explicit inheritance structure is supplied. It does not copy that subvolume's own level-0 limit. Thus a bare per-slot level-0 limit still does not constrain a new nested subvolume. [K3]

Even a higher-level slot group is not proven non-bypassable. In the inspected source, automatic inheritance runs only when `!inherit`. The v2 creation ioctl accepts an explicit inheritance structure, and `btrfs_qgroup_check_inherit` permits a correctly sized structure with zero qgroups. Following those branches indicates an explicit empty inheritance structure can suppress automatic membership. This is a source-derived bypass concern, not a locally reproduced exploit or a claim about every Fedora kernel. It must be resolved before relying on simple-quota auto-inheritance against hostile code. [K2][K3]

Deletion is a separate permission question. The subvolume deletion ioctl requires host admin privilege or `user_subvol_rm_allowed` plus the relevant access/deletion checks. However, empty subvolumes can be removed through `rmdir` without that mount option; the current kernel's `btrfs_rmdir` handles that case. Disabling `user_subvol_rm_allowed` neither prevents creation nor makes a user-owned subvolume undeletable after emptying. Keep slot parents inaccessible and administrator-owned, bind only the slot, and distinguish slot-root replacement from nested-subvolume deletion. [B3][K2][K6]

A possible future design is fixed administrator-created slots plus a verified workload policy denying subvolume/snapshot creation ioctls, with safe cleanup and fail-closed quota-state handling. That is additional security implementation and acceptance work. No default Podman seccomp guarantee, complete ioctl filter, or safe full-qgroup consistency policy was established by this spike.

## Options and tradeoffs

| Option                                                              | Benefit                                                                                      | Cost / decision                                                                                                                                                                                                           |
| ------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Podman on Btrfs, ordinary workspace binds                           | Avoids replacing the host's existing Docker packages for command execution                   | Does not meet hard per-slot disk isolation. Reject as issue-14 completion.                                                                                                                                                |
| Podman with Btrfs driver size                                       | Built-in snapshot-layer quota mechanism                                                      | Wrong quota target for current workspace binds; host privilege barrier; accounting differs by quota mode. Reject as the proposed shortcut.                                                                                |
| Podman with administrator-created Btrfs quota slots                 | Uses existing filesystem without repartitioning                                              | New native quota/identity/cleanup backend, subvolume-creation containment, quota-mode and consistency decisions, shared-host effects. Conditional research candidate only.                                                |
| Podman with administrator-mounted XFS loop pool on Btrfs            | Keeps existing XFS project IDs, slot layout and native checks while avoiding a new partition | Administrator creates/formats/mounts a backing image and sets persistent quotas. Mount ordering, backing-file ownership, free space, crash recovery and SELinux need acceptance. Closest disk adaptation to current code. |
| Podman with ext4 project-quota pool, separate device or loop-backed | Kernel/filesystem supports inherited project accounting                                      | Requires `project` feature, `prjquota`, administrator quota setup and ext4-specific native verification. Not Podman's built-in overlay/volume size mechanism. More code adaptation than keeping XFS. [E1][E2][S3]         |
| Separate fixed-size ext4/XFS filesystem per slot                    | Filesystem capacity provides a separate disk-backed boundary                                 | More mounts/devices and lifecycle work. A 1 GiB image has less than 1 GiB usable file space after filesystem overhead; it is not the current exact 1 GiB project-quota contract.                                          |
| Rootless Docker with existing XFS model                             | Leaves engine/provider assumptions unchanged                                                 | Still needs compatible tooling and administrator storage provisioning. No evidence here that Podman is required for the disk solution.                                                                                    |

A loop device maps a regular file as a block device; the inner XFS/ext4 quota operates independently of the outer filesystem's quota implementation. This is a design inference from loop mounts and filesystem quota support, not measured Concord acceptance. Prefer a pool sized for all admitted slots plus filesystem overhead/headroom and use exact project quotas inside it, rather than equating image length with usable workspace bytes. Sparse backing files do not reserve their apparent capacity. Btrfs COW/snapshots can retain old backing-file extents; no claim is made that an inner quota caps all outer physical growth. Keep image files and loop devices outside both runner authority and workload mounts. [U1][B3][E1][K5]

## What remains unproven

Local configuration observations above do not establish dedicated-service readiness. Remaining host questions include exact packaged storage-library/downstream changes, kernel configuration, dedicated-account controller delegation and UID/GID mappings, and SELinux/socket access. Native Btrfs quotas are currently disabled; selecting and enabling a quota mode would be an additional administrator-approved filesystem change. Do not substitute upstream mainline behavior or current-login-user probes for those checks.

Any subsequently approved acceptance spike must establish:

1. An end-to-end recursive-read-only request path on the selected Podman release, potentially the native `type=none` candidate, including the existing writable nested-mount canary and fail-closed handling of unsupported behavior.
2. Actual one-CPU throttling, 512 MiB OOM/no additional swap, PID denial and descendant containment. Verify writable paths and the complete mount set, distinguishing required pseudo-filesystems from unintended mounts, and prove that automatic credentials are not exposed.
3. An independent synchronized disk failure after writing beyond 512 MiB with bounded memory, across multiple files and concurrent writers. Exhausting one slot must not consume another slot's quota identity; available capacity is a separate host admission concern.
4. For Btrfs, direct creation/snapshot ioctls including explicit v2 inheritance, nested nesting, empty-subvolume deletion/recreation, quota-mode/accounting behavior, compression/sharing cases and cleanup after failures. A successful ordinary fill test is insufficient.
5. Native filesystem/slot identity verification, inability to change quota identity or limits, open-deleted-file cleanup, and durable quarantine/reprobe behavior.
6. Engine inspection/error normalization, persistent pool identity, uncertain create recovery, socket-service restart and fresh application-volume replacement without rerunning an operation.

No item above passed locally as part of this report. The spike establishes feasibility constraints and candidate designs, not issue-14 completion.

## Primary sources

- [P1] [Podman run manual](https://docs.podman.io/en/latest/markdown/podman-run.1.html), sections `--cpus`, `--memory`, `--memory-swap`, `--pids-limit`, `--read-only-tmpfs`, `--mount`, `--volume`, and rootless containers.
- [P2] [Podman system service manual](https://docs.podman.io/en/latest/markdown/podman-system-service.1.html), DESCRIPTION, systemd socket activation, rootless endpoint and Security.
- [P3] [Podman mount option documentation](https://github.com/containers/podman/blob/7d39ce8fe43f7d400dc3decc0c5961c18857ee55/docs/source/markdown/options/mount.md) and [mount parser](https://github.com/containers/podman/blob/7d39ce8fe43f7d400dc3decc0c5961c18857ee55/pkg/specgenutil/volumes.go), `parseMountOptions` and `getBindMount`.
- [P4] [containers/common volume validation](https://github.com/containers/container-libs/blob/23a7a2a4a5034db45a3e6c11071701ef89e648eb/common/pkg/parse/parse.go), `ValidateVolumeOpts`.
- [P5] [Podman manual](https://docs.podman.io/en/latest/markdown/podman.1.html), `--storage-opt`, `--url`, Remote Access, configuration files and Rootless mode.
- [P6] [Podman create flag registration](https://github.com/containers/podman/blob/7d39ce8fe43f7d400dc3decc0c5961c18857ee55/cmd/podman/common/create.go), `DefineCreateFlags`.
- [P7] [Podman volume create manual](https://docs.podman.io/en/latest/markdown/podman-volume-create.1.html#opt-o-option), `--opt` and QUOTAS.
- [P8] [Podman 5.8.4 mount processing](https://github.com/containers/podman/blob/v5.8.4/pkg/util/mount_opts.go), `ProcessOptions` and `processOptionsInternal`, `ro` preservation, default `rbind`, unknown-option rejection.
- [P9] [Podman 5.8.4 native create handler](https://github.com/containers/podman/blob/v5.8.4/pkg/api/handlers/libpod/containers_create.go), `CreateContainer`; [creation pipeline](https://github.com/containers/podman/blob/v5.8.4/pkg/specgen/generate/container_create.go), `MakeContainer`; [SpecGenerator](https://github.com/containers/podman/blob/v5.8.4/pkg/specgen/specgen.go), `Mounts []spec.Mount`; [validation](https://github.com/containers/podman/blob/v5.8.4/pkg/specgen/container_validate.go), `Validate`.
- [P10] [Podman 5.8.4 storage generation](https://github.com/containers/podman/blob/v5.8.4/pkg/specgen/generate/storage.go), `finalizeMounts` and `InitFSMounts`; [OCI generation](https://github.com/containers/podman/blob/v5.8.4/pkg/specgen/generate/oci_linux.go), `SpecGenToOCI` and `setDevOptsReadOnly`.
- [P11] [Podman 5.8.4 startup specification](https://github.com/containers/podman/blob/v5.8.4/libpod/container_internal_common.go), `generateSpec` option preservation and read-only internal binds; [subscription and explicit-secret branches, lines 2124-2155](https://github.com/containers/podman/blob/v5.8.4/libpod/container_internal_common.go#L2124-L2155).
- [P12] [Podman 5.8.4 vendored subscriptions](https://github.com/containers/podman/blob/v5.8.4/vendor/go.podman.io/common/pkg/subscriptions/subscriptions.go), `MountsWithUIDGID`, first-existing mounts-file selection, testing-only flag comment, `addSubscriptionsFromMountsFile`, `shouldAddFIPSMounts` and `addFIPSMounts`.
- [P13] [Common 0.67.1 mounts.conf manual](https://github.com/containers/container-libs/blob/common/v0.67.1/common/docs/containers-mounts.conf.5.md), default credentials/subscription mounts, copying and rootless override location.
- [P14] [Podman 5.8.4 global flags](https://github.com/containers/podman/blob/v5.8.4/cmd/podman/root.go), `rootFlags`, registration and hiding of `default-mounts-file` for local execution.
- [P15] [Podman 5.8.4 dependencies](https://github.com/containers/podman/blob/v5.8.4/go.mod), `go.podman.io/common v0.67.1` and `go.podman.io/storage v1.62.0`; dependency declarations, not independent verification of Fedora's packaged library versions.
- [P16] [Common 0.67.1 containers.conf manual](https://github.com/containers/container-libs/blob/common/v0.67.1/common/docs/containers.conf.5.md), `mounts`, `volumes`, `hooks_dir`, configuration loading and overrides.
- [P17] [Podman 5.8.4 vendored OCI generator](https://github.com/containers/podman/blob/v5.8.4/vendor/github.com/opencontainers/runtime-tools/generate/generate.go), `New`, Linux default `/proc`, `/dev/pts` and other mounts.
- [C1] [crun 1.28 mount implementation](https://github.com/containers/crun/blob/1.28/src/libcrun/linux.c), `get_mount_flags`, `do_mount`, `finalize_mounts`, `do_masked_or_readonly_path`; [recursive attribute application, lines 2434-2445](https://github.com/containers/crun/blob/1.28/src/libcrun/linux.c#L2434-L2445); [user-namespace bind preparation, lines 4564-4622](https://github.com/containers/crun/blob/1.28/src/libcrun/linux.c#L4564-L4622).
- [C2] [crun 1.28 mount flags, lines 37-70](https://github.com/containers/crun/blob/1.28/src/libcrun/mount_flags.perf#L37-L70), `ro`, `rbind`, `rprivate`, and explicit `rro` with `OPTION_RECURSIVE`.
- [S1] [Current containers-storage.conf manual](https://github.com/containers/container-libs/blob/23a7a2a4a5034db45a3e6c11071701ef89e648eb/storage/docs/containers-storage.conf.5.md), driver list, driver-specific size options, SELinux and QUOTAS.
- [S2] [Current Btrfs storage driver](https://github.com/containers/container-libs/blob/23a7a2a4a5034db45a3e6c11071701ef89e648eb/storage/drivers/btrfs/btrfs.go), `parseOptions`, `create`, `parseStorageOpt`, `setStorageSize`, `subvolLimitQgroup`, `enableQuota`, `qgroupStatus`, `Get` and `Remove`.
- [S3] [Current overlay storage driver](https://github.com/containers/container-libs/blob/23a7a2a4a5034db45a3e6c11071701ef89e648eb/storage/drivers/overlay/overlay.go), `Init`, `CreateReadWrite`, `create` and `parseStorageOpt`.
- [S4] [Storage project-quota implementation](https://github.com/containers/container-libs/blob/23a7a2a4a5034db45a3e6c11071701ef89e648eb/storage/drivers/quota/projectquota_supported.go), `NewControl`, `SetQuota`, `setProjectQuota` and `makeBackingFsDev`. It creates a backing block-device node and uses XFS quota control, not a rootless Btrfs volume provisioner.
- [S5] [Older containers/storage Btrfs driver](https://github.com/containers/storage/blob/main/drivers/btrfs/btrfs.go), comparison source, `parseOptions` and `Create`; rolling older-repository reference.
- [B1] [Btrfs quota manual](https://btrfs.readthedocs.io/en/latest/btrfs-quota.html), Stability and performance implications, Subvolume quota groups, Inheritance, Simple quotas and enable options.
- [B2] [Btrfs qgroup manual](https://btrfs.readthedocs.io/en/latest/btrfs-qgroup.html), QGROUP consistency warning, hierarchy and limit semantics, Special paths.
- [B3] [Btrfs subvolume manual](https://btrfs.readthedocs.io/en/latest/btrfs-subvolume.html), DESCRIPTION, Nested subvolumes, Performance and delete options.
- [B4] [Btrfs feature-by-version documentation](https://btrfs.readthedocs.io/en/latest/Feature-by-version.html), kernel 6.7 simplified quota accounting and kernel 4.17 empty-subvolume `rmdir`; feature introduction is explicitly not a production-maturity statement.
- [K1] [Linux cgroup v2 documentation](https://docs.kernel.org/admin-guide/cgroup-v2.html), Delegation, CPU interface files, memory interface files/statistics and PID controller.
- [K2] [Linux Btrfs ioctls](https://github.com/torvalds/linux/blob/28924df2a08f440c73991b83028032c901de2ae4/fs/btrfs/ioctl.c), `__btrfs_ioctl_snap_create`, `btrfs_mksubvol`, `btrfs_ioctl_snap_create_v2`, `btrfs_ioctl_snap_destroy`, `btrfs_ioctl_tree_search`, and quota/qgroup ioctl functions.
- [K3] [Linux Btrfs qgroups](https://github.com/torvalds/linux/blob/28924df2a08f440c73991b83028032c901de2ae4/fs/btrfs/qgroup.c), `btrfs_quota_enable`, `btrfs_qgroup_check_inherit`, `qgroup_auto_inherit`, `btrfs_qgroup_inherit`; especially the `BTRFS_QGROUP_MODE_SIMPLE && !inherit` branch and full-mode snapshot referenced-count inheritance.
- [K4] [Linux capability implementation](https://github.com/torvalds/linux/blob/28924df2a08f440c73991b83028032c901de2ae4/kernel/capability.c), `capable` calls `ns_capable(&init_user_ns, cap)`.
- [K5] [Linux XFS documentation](https://docs.kernel.org/admin-guide/xfs.html#mount-options), `pquota/prjquota/pqnoenforce` and accounting versus enforcement.
- [K6] [Linux Btrfs inode operations](https://github.com/torvalds/linux/blob/28924df2a08f440c73991b83028032c901de2ae4/fs/btrfs/inode.c), `btrfs_rmdir` and `btrfs_delete_subvolume`.
- [O1] [OCI runtime specification, Linux mount options](https://github.com/opencontainers/runtime-spec/blob/main/config.md#linux-mount-options), `rro`, `rbind`, `rprivate` and footnote 3.
- [E1] [e2fsprogs ext4 manual source](https://github.com/tytso/e2fsprogs/blob/master/misc/ext4.5.in), `project` filesystem feature, `prjquota` mount option and filesystem overhead/reserved blocks.
- [E2] [e2fsprogs chattr manual source](https://github.com/tytso/e2fsprogs/blob/master/misc/chattr.1.in), `-p` and `P` project hierarchy/inheritance, rename and hard-link restrictions.
- [U1] [util-linux mount manual source](https://github.com/util-linux/util-linux/blob/master/sys-utils/mount.8.adoc), Non-superuser mounts, Bind mount operation, recursive VFS attributes and LOOP-DEVICE SUPPORT.
