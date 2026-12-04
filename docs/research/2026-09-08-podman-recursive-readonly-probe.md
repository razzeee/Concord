# Native Podman recursive read-only probe

Date: 2026-09-08. Supplemental evidence for [the rootless Podman feasibility note](2026-09-08-rootless-podman-feasibility.md). Scope: the explicitly approved disposable native API spike only. No production code/configuration changes. Commit status at the report-correction snapshot: uncommitted, awaiting parent review.

## Result

The native SpecGenerator candidate **worked on this host**. A mount with `type=none` and `options=["rbind","rprivate","rro"]` preserved a real, originally writable nested bind mount and denied `O_WRONLY` opens with `EROFS` at both levels. The otherwise equivalent `ro` control left the nested canary openable for writing. Neither test wrote or truncated a canary.

| Native mount options                   | `/input` mount | `/input/nested` mount | Top canary write-open | Nested canary write-open         |
| -------------------------------------- | -------------- | --------------------- | --------------------- | -------------------------------- |
| `rbind,rprivate,rro`, simple fixture   | `ro`           | Intentionally absent  | `EROFS`               | `ENOENT`, not recursive evidence |
| `rbind,rprivate,ro`, nested control    | `ro`           | `rw`                  | `EROFS`               | Success                          |
| `rbind,rprivate,rro`, nested candidate | `ro`           | `ro`                  | `EROFS`               | `EROFS`                          |

The nested control and candidate both read `top-canary\n` and `nested-canary\n`, observed mode `0666`, and recorded the same respective device/inode pairs: `53/299153` and `53/299155`. Cross-case device/inode equality is an observation from comparing the retained logs, not an assertion implemented by `rro-verify.mjs`. The child had a separate mount record whose parent was the `/input` mount. The sentinel hidden beneath the nested mount was absent. These observations exclude a missing mount, substituted ordinary subdirectory, and permission-denial false positive. The retained transcript also records that the source canaries remained writable and unchanged outside the container after all three runs.

One adaptation hazard was measured: native inspect reported `Type: "bind"`, `RW: true`, and `Options: ["rbind","rro"]` for the successful candidate. The control reported `RW: false`. **Inspect's `RW` field is not an effective recursive-read-only check.** Use effective mount records and the canary result, not that boolean alone.

This is narrow feasibility evidence, not full issue-14 acceptance, a production API stability guarantee, or authorization to provision/size an XFS backing file.

## Evidence provenance

Retained evidence under `/tmp/concord/rro-XwDyq8/` permits independent review of the native requests, inspect responses, workload logs and namespace-side transcript. `transcript.txt` starts inside the private namespace and ends with its subprocess status. It is not a transcript of the complete tool session.

Original tool-session observations include preliminary host commands, outer-harness output and the later verifier/checker output. Those outputs were visible during the original session but were not saved in the retained transcript. Retained script source documents intended checks, not proof that they ran or passed. The distinctions below prevent host observations and historical cleanup checks from being mistaken for independently retained evidence.

## Environment and isolation

| Item                            | Observed value                                                                                                                    | Evidence provenance                                                                                                                                |
| ------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| Kernel                          | `7.1.13-200.fc44.x86_64`                                                                                                          | Original tool-session `uname -r` output; not retained in transcript                                                                                |
| Podman                          | `5.8.4`, local `podman info` reported rootless `true`                                                                             | Original tool-session outputs; not retained in transcript                                                                                          |
| crun                            | `1.28`, commit `54f16ffbefcd022bf032af768b5c5ce075c18bfc`                                                                         | Original tool-session `crun --version` output; retained inspect identifies runtime `crun`, not its version                                         |
| Host identity                   | UID/GID `1000:1000`, current login account, not a dedicated runner account                                                        | Original tool-session `id` output; namespace UID/GID maps are retained separately                                                                  |
| SELinux                         | `Enforcing` before and after; workload process type `container_t` with generated MCS categories                                   | `getenforce` outputs are original tool-session observations, not retained; process labels are in retained logs/inspect                             |
| Image                           | Existing `docker.io/library/node:22`, ID `c5602f2ebc084a8e7e1fb08f993c842c4667f50fd93af7da35a40096f0c0ee11`; image volumes `null` | Retained requests/inspect identify the image; before/after image-inspect outputs, including volumes `null`, are original tool-session observations |
| Existing advertised socket      | `/run/user/1000/podman/podman.sock` was absent before and after, contrary to the handoff assumption                               | Original tool-session path checks; not retained in transcript                                                                                      |
| Host mount namespace            | `mnt:[4026531832]`                                                                                                                | Original outer-harness output; not retained in transcript                                                                                          |
| Fixture and API mount namespace | Both `mnt:[4026533996]`                                                                                                           | Retained transcript                                                                                                                                |
| Transient API PID               | `804820`, exited with status 0                                                                                                    | Retained transcript                                                                                                                                |

A `container_t` process label alone does not prove SELinux enforcement. The enforcement claim relies on the original before/after `getenforce` observations, not on an independently retained enforcement-state record.

`podman unshare` provided the rootless UID/GID maps below. UID 0 here is namespace root, not host root. `unshare --mount --propagation private` then isolated the fixture mount from host propagation. The transient API process ran inside that same namespace using the existing user's default store. Neither graphroot nor runroot was overridden. Podman documents this user-namespace mapping mechanism and direct API-process invocation. [P1][P2]

```text
         0       1000          1
         1     524288      65536
```

The fixture root was `/tmp/concord/rro-XwDyq8`, mode `0700`. Its `simple`, `tree`, `tree/nested`, and `backing` directories were `0755`; canaries were explicitly chmodded to `0666` after creation. Only `simple`, `tree`, and `backing` were relabeled with `chcon -R -t container_file_t -l s0`. No home paths or existing data were relabeled. Shared `s0` fixture labels allowed the generated container labels to access these disposable canaries without disabling SELinux or relying on DAC ownership.

The only explicit workload mount source was the relevant fixture directory. The socket, evidence directory, backing directory as a separate path, home, and host root were not exposed to the workload. The nested bind made the contents of `backing` available only at `/input/nested`.

## Commands and fixture

The throwaway harness was authored with `apply_patch` at `/tmp/concord/rro-probe.mjs`. Parent existence was verified first with `ls -ld /tmp/concord`. The following invocations and preliminary results are original tool-session observations; their complete output was not retained in `transcript.txt`. The harness invocation retained only the namespace subprocess output and status:

```sh
timeout 10s unshare --user --map-root-user --mount --propagation private true
timeout 10s podman unshare unshare --mount --propagation private id
timeout 15s podman image inspect c5602f2ebc084a8e7e1fb08f993c842c4667f50fd93af7da35a40096f0c0ee11 --format '{{.Id}} {{json .Config.Volumes}}'
timeout --kill-after=10s 210s node /tmp/concord/rro-probe.mjs
```

The harness created its unique directory with `fs.mkdtempSync('/tmp/concord/rro-')` and these files before mounting:

```text
simple/top                 simple-canary\n
tree/top                   top-canary\n
tree/nested/missing-mount   not-a-mount\n
backing/child              nested-canary\n
```

The following are the concrete commands run by the harness, with its generated path resolved. The namespace command invoked the same script's inner branch with the host Node executable. The mount and API commands ran in that branch, not in the host mount namespace.

```sh
chcon -R -t container_file_t -l s0 /tmp/concord/rro-XwDyq8/simple /tmp/concord/rro-XwDyq8/tree /tmp/concord/rro-XwDyq8/backing
podman unshare unshare --mount --propagation private /home/razze/.fnm/node-versions/v22.17.1/installation/bin/node /tmp/concord/rro-probe.mjs inner /tmp/concord/rro-XwDyq8
mount --bind /tmp/concord/rro-XwDyq8/backing /tmp/concord/rro-XwDyq8/tree/nested
podman --default-mounts-file=/dev/null --hooks-dir=/tmp/concord/rro-XwDyq8/hooks --runtime=crun system service --time=30 unix:///tmp/concord/rro-XwDyq8/api.sock
```

The harness used `spawnSync`, not shell interpolation. API readiness was bounded to 10 seconds, HTTP requests to 15 seconds, subprocess operations to 20 seconds, and the namespace subprocess to 180 seconds. Each container requested a 20-second runtime timeout. All completed normally without reaching these limits.

The fixture mount record before container creation was:

```text
1077 1068 0:53 /pi-durable/rro-XwDyq8/backing /tmp/concord/rro-XwDyq8/tree/nested rw,nosuid,nodev - tmpfs tmpfs rw,seclabel,size=16057908k,nr_inodes=1048576,inode64,usrquota
```

This is a real bind mount over a directory on the host's existing `/tmp` tmpfs. No new filesystem, quota, or storage configuration was created. The inherited tmpfs `usrquota` option is not evidence of a workspace quota.

The empty `hooks` directory scoped hook selection to this disposable API process. The hidden `--default-mounts-file=/dev/null` flag likewise scoped default subscription-mount suppression to that process. Podman 5.8.4 registers this flag, and its vendored subscription source calls the override testing-only. No user's `mounts.conf`, systemd unit, or persistent service configuration was changed. FIPS mounts use a separate code path, so the resulting mount set was examined rather than assuming the override suppresses everything. [P3][P4]

## Exact native request

The client used Node's `http.request` with `socketPath=/tmp/concord/rro-XwDyq8/api.sock`, JSON content type and byte-length header. It did not use Docker compatibility, CLI mount parsing, or a pull endpoint.

`POST /v5.8.4/libpod/containers/create` received this candidate payload. Whitespace formatting below is compacted; field values and the command string are unchanged. These field names follow the version-matched SpecGenerator definition. [P5]

```json
{
  "name": "concord-rro-rro-XwDyq8-nested-rro",
  "image": "c5602f2ebc084a8e7e1fb08f993c842c4667f50fd93af7da35a40096f0c0ee11",
  "entrypoint": ["/usr/local/bin/node"],
  "command": [
    "-e",
    "const fs=require('fs');\nconst lines=fs.readFileSync('/proc/self/mountinfo','utf8').trim().split('\\n');\nconst mounts=lines.map(l=>{const f=l.split(' ');return {id:f[0],parent:f[1],root:f[3],path:f[4],options:f[5],detail:l.split(' - ')[1]}});\nconst result={uid:process.getuid(),gid:process.getgid(),mounts,status:fs.readFileSync('/proc/self/status','utf8').split('\\n').filter(l=>/^(Cap|NoNewPrivs|Seccomp)/.test(l)),label:fs.readFileSync('/proc/self/attr/current','utf8'),canaries:[],cgroup:{}};\nfor(const p of ['/input/top','/input/nested/child']){let x={path:p};try{x.content=fs.readFileSync(p,'utf8');const s=fs.statSync(p);x.mode=(s.mode&511).toString(8);x.dev=s.dev;x.ino=s.ino;}catch(e){x.readError=e.code}try{const fd=fs.openSync(p,fs.constants.O_WRONLY);fs.closeSync(fd);x.writeOpen='OK'}catch(e){x.writeOpen=e.code}result.canaries.push(x)}\nresult.missingMountMarker=fs.existsSync('/input/nested/missing-mount');\nfor(const p of ['cpu.max','memory.max','memory.swap.max','pids.max'])result.cgroup[p]=fs.readFileSync('/sys/fs/cgroup/'+p,'utf8').trim();\nconsole.log(JSON.stringify(result));"
  ],
  "user": "1000:1000",
  "cap_drop": ["ALL"],
  "no_new_privileges": true,
  "privileged": false,
  "read_only_filesystem": true,
  "read_write_tmpfs": false,
  "netns": { "nsmode": "none" },
  "ipcns": { "nsmode": "none" },
  "pidns": { "nsmode": "private" },
  "utsns": { "nsmode": "private" },
  "cgroupns": { "nsmode": "private" },
  "oci_runtime": "crun",
  "systemd": "false",
  "timeout": 20,
  "image_volume_mode": "ignore",
  "httpproxy": false,
  "env_host": false,
  "use_image_resolve_conf": true,
  "use_image_hosts": true,
  "use_image_hostname": true,
  "resource_limits": {
    "memory": { "limit": 536870912, "swap": 536870912 },
    "cpu": { "quota": 100000, "period": 100000 },
    "pids": { "limit": 128 }
  },
  "mounts": [
    {
      "type": "none",
      "source": "/tmp/concord/rro-XwDyq8/tree",
      "destination": "/input",
      "options": ["rbind", "rprivate", "rro"]
    }
  ],
  "log_configuration": { "driver": "k8s-file" }
}
```

The simple case changed only the name suffix to `simple-rro` and mount source to `/tmp/concord/rro-XwDyq8/simple`. The nested control changed only the name suffix to `nested-ro` and the last mount option from `rro` to `ro`.

Each case used this API sequence after create, where `{name}` was its exact unique container name:

```text
POST   /v5.8.4/libpod/containers/{name}/start
POST   /v5.8.4/libpod/containers/{name}/wait?condition=exited
GET    /v5.8.4/libpod/containers/{name}/json
GET    /v5.8.4/libpod/containers/{name}/logs?stdout=true&stderr=true
DELETE /v5.8.4/libpod/containers/{name}?force=true&v=true
```

All creates returned HTTP 201 with `Warnings: []`, starts 204, waits 200 with exit code `0`, logs 200, and deletes 200. The harness's final targeted deletion checks returned 404 for all three already-removed names.

| Case                | Created container ID                                               |
| ------------------- | ------------------------------------------------------------------ |
| Simple `rro`        | `b79add7ff91608b8260291a8b65efef388b83d88cddf9f5cff5724483eed750a` |
| Nested `ro` control | `f50b106eddce21070fd1dea702f359b780d1e6a5a1f2477b536e19e1428becc2` |
| Nested `rro`        | `6fdd4124114da3702717554c5e884ec7d96348e8fa5f55c6f5d33339f949fe10` |

The workload printed observations rather than asserting success itself. The original tool session ran `timeout 15s node /tmp/concord/rro-verify.mjs` and observed PASS; that output was not retained in the transcript. The retained verifier source decodes the eight-byte log framing and asserts the table's results, distinct input/child mount IDs within each nested case, child parentage/source root, canary contents/modes, process security fields and cgroup values. It does not assert cross-case device/inode equality or SELinux enforcement. Container exit code 0 alone was not treated as test success. The verifier also performs fixture cleanup, so it was not rerun during this report-only correction.

## Effective state

The decisive mountinfo fields were:

```text
# Nested ro control: mount-id parent-id root destination VFS-options
1775 1778 /pi-durable/rro-XwDyq8/tree    /input        ro,nosuid,nodev
1776 1775 /pi-durable/rro-XwDyq8/backing /input/nested rw,nosuid,nodev

# Nested rro candidate
1775 1785 /pi-durable/rro-XwDyq8/tree    /input        ro,nosuid,nodev
1776 1775 /pi-durable/rro-XwDyq8/backing /input/nested ro,nosuid,nodev
```

The underlying tmpfs superblock still reported `rw` in both cases. The per-mount VFS options and actual opens establish the boundary, not the superblock option. OCI distinguishes recursive binding, propagation and recursive read-only attributes, and explicitly permits dummy bind type `none`. [O1]

All three workloads measured UID/GID `1000:1000`, zero effective/permitted/inheritable/bounding/ambient capabilities, `NoNewPrivs: 1`, `Seccomp: 2`, and one seccomp filter. Inspect reported crun, network mode `none`, IPC mode `none`, and a read-only root. No SELinux, seccomp or other security-policy disabling option was supplied.

| Effective cgroup file | All three results |
| --------------------- | ----------------- |
| `cpu.max`             | `100000 100000`   |
| `memory.max`          | `536870912`       |
| `memory.swap.max`     | `0`               |
| `pids.max`            | `128`             |

These are configuration measurements, not resource stress/enforcement acceptance.

The complete mount observations contained the input mount and its child where applicable, overlay root, read-only `/run/.containerenv`, `/proc`, `/dev`, `/sys`, `/dev/pts`, `/dev/mqueue`, `/sys/fs/cgroup`, standard device-file binds and masked/read-only proc/sys paths. No `/run/secrets`, `/tmp` tmpfs, `/dev/shm`, API socket, or unrelated host-data mount appeared. Image hosts/hostname/resolver options avoided host-derived mounts at those destinations. No secret contents were read.

Writable pseudo-filesystems/device mounts remained: `/proc`, `/dev/pts`, `/dev/mqueue` and the standard device-file binds. `/dev` itself, `/sys`, the root and cgroup mount were read-only. This spike does not claim that all writable kernel interfaces are safe or that mount enumeration is a complete secrets audit of arbitrary images/configurations.

## Cleanup and retained evidence

The retained transcript records HTTP 200 deletions followed by 404 checks for all three unique container names, API `serviceExit: 0`, successful `umount /tmp/concord/rro-XwDyq8/tree/nested`, and namespace subprocess `status=0`. The retained harness source sends SIGTERM before waiting for the API process to exit.

Historical checks that the host mount table contained no fixture paths and `/proc/804820` and the private socket were absent are original tool-session observations, not retained transcript evidence. The same applies to the verifier's PASS output for its post-unmount source/sentinel checks and deletion of only this run's `simple`, `tree`, `backing`, and `hooks` directories. A read-only directory listing during this correction independently confirms that those directories and `api.sock` are currently absent. Current absence does not reconstruct historical host PID or mount-table state.

Original tool-session before/after listings showed the two pre-existing stopped containers with the same IDs, names and exit statuses. Those command outputs were not retained in the transcript:

```text
8b54a81f167afd7b374c7fce964b0e52e53340087881602af493beda6db2098e heuristic_keldysh Exited (0)
437c730185971d6207cfa4a9eb52469b4b85170cd4bb178673ce101881d550a6 gnome-shell-devel Exited (143)
```

Original tool-session image inspection also showed the supplied image still present with the same ID and no image volumes; that output was not retained in the transcript. The original session performed no image pull, removal, prune, rootful operation, service activation, quota/storage setting, XFS sizing, or package installation. The retained harness contains none of those operations, but it is not a complete audit log of host activity. Ordinary Podman create/remove activity used its existing store and may leave normal engine event history; that history was not purged.

Retained disposable review artifacts, not running resources:

- `/tmp/concord/rro-probe.mjs`, `/tmp/concord/rro-verify.mjs`, and `/tmp/concord/rro-report-check.mjs`. The last script checks that this report's JSON payload equals the executed request.
- `/tmp/concord/rro-XwDyq8/`, mode `0700` as observed in the original tool session, holding each case's exact `*-request.json`, `*-inspect.json`, framed `*-logs.bin`, the namespace subprocess `transcript.txt`, and empty `service.log`.

Cleanup snapshot at the end of the original spike: retained transcript evidence supports removal of the probe containers and successful service/namespace exit and fixture unmount. Original tool-session observations additionally reported no remaining host-visible probe process or mounts. The correction-time directory listing confirms no fixture directories or private socket remain. Only this report was changed during the correction; no containers, host settings or cleanup operations were rerun. Commit status is the review snapshot stated at the top, not a claim about subsequent parent actions.

## Interpretation and next decision

Measured evidence now replaces the previous note's source-only uncertainty for this exact native request on this installed stack. The earlier source explanation of the `type=none` path remains an implementation inference, not a syscall trace or a documented Podman CLI interface. Version-matched source shows the normal bind-option processing distinction; OCI documents the intended `rro` semantics. [P5][P6][O1]

Limits of the result:

- One real nested bind level on the existing `/tmp` tmpfs was tested. Arbitrary nesting, other backing filesystems, mount races and future Podman/crun releases were not tested.
- The namespace was deliberately constructed for the spike. A normal persistent service does not automatically see mounts created in another private namespace. Production fixture placement and a dedicated service account still need design and approval.
- The test-only default-mount override and temporary fixture labels are not a production deployment recipe. Dedicated-account default-mount suppression, SELinux labeling, hooks and resulting mount inventory still need acceptance.
- No Concord provider/runtime code, fail-closed unsupported-option handling, engine identity/restart recovery, UID-1001 control isolation, CPU/OOM/PID stress or disk-quota acceptance was exercised.
- The writable control used a nonmutating `O_WRONLY` open, not a write. The candidate denied that open with `EROFS`, not `EACCES`; no existing file was truncated or modified by a probe.

Next action is parent review of this report and the retained evidence, then a separate decision on a Podman-native adapter and dedicated-host acceptance work. Any adapter must account for inspect's misleading `RW` value and preserve a real nested-mount canary. Disk provisioning remains independent. No XFS backing-file size or provisioning action is selected or authorized here.

## Primary sources

- [P1] [Podman unshare manual](https://docs.podman.io/en/latest/markdown/podman-unshare.1.html), rootless user-namespace mappings and environment. Retrieved 2026-09-08.
- [P2] [Podman system service manual](https://docs.podman.io/en/latest/markdown/podman-system-service.1.html), direct transient process, explicit Unix endpoint, native API and socket security. Retrieved 2026-09-08.
- [P3] [Podman 5.8.4 global flags](https://github.com/containers/podman/blob/v5.8.4/cmd/podman/root.go), registration/hiding of `default-mounts-file` and process-local hook-directory selection. Re-read for this spike.
- [P4] [Podman 5.8.4 vendored subscriptions](https://github.com/containers/podman/blob/v5.8.4/vendor/go.podman.io/common/pkg/subscriptions/subscriptions.go), testing-only mounts-file override and separate FIPS path. Source analysis carried forward from the linked feasibility note.
- [P5] [Podman 5.8.4 SpecGenerator](https://github.com/containers/podman/blob/v5.8.4/pkg/specgen/specgen.go), `Mounts []spec.Mount` and native JSON fields. Re-read for this spike.
- [P6] [Podman 5.8.4 storage generation](https://github.com/containers/podman/blob/v5.8.4/pkg/specgen/generate/storage.go) and [mount option processing](https://github.com/containers/podman/blob/v5.8.4/pkg/util/mount_opts.go), source-derived explanation carried forward from the earlier note. The local result does not depend on treating these branches as a stable public interface.
- [O1] [OCI runtime specification](https://github.com/opencontainers/runtime-spec/blob/main/config.md#linux-mount-options), `rro`, `rbind`, `rprivate`, kernel floor and dummy bind mount type `none`. Rolling source retrieved 2026-09-08.
