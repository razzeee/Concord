# Podman native runtime probe results

Date: 2026-09-08. Implementation-stage qualification on the existing login user's rootless Podman 5.8.4/crun 1.28 store. These are disposable native API tests, not dedicated-host or XFS acceptance.

## Reproduction

Run only within the approved local-probe scope, with the existing Node 22 image and installed Rust/musl tooling:

```sh
cargo build --locked --release --target x86_64-unknown-linux-musl \
  --manifest-path apps/runner/supervisor/Cargo.toml
CONCORD_PODMAN_NATIVE_TEST=1 pnpm --filter @concord/runner exec vitest run \
  src/command-podman.native.test.ts --maxWorkers=1 --no-file-parallelism
```

The final three-case run passed. The tests use the actual `podmanRequest` transport and `createCommandPodman` client with an explicitly injected private socket, not CLI exec or Docker compatibility endpoints. The qualified prefix is `/v5.8.4/libpod`.

## Observations

| Case                                | Result                                                                                                                                                                                                                                                                   |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Non-TTY native exec as UID/GID 1001 | Stdin half-close reached EOF, exact bytes `00 ff 01 2a 0a` returned on stdout, stderr stayed separate, and native exec inspection reported stopped with exit code 17.                                                                                                    |
| Temporary image and strict client   | Built from existing image `c5602f2ebc084a8e7e1fb08f993c842c4667f50fd93af7da35a40096f0c0ee11` without pulling or installing packages. Verified repository digest, image capability labels, native create/inspect, and removal.                                            |
| Static mount policy                 | Created and inspected, but did not start, a container with a temporary workspace bind and recursive read-only input. The fake project/UUID arguments were never used to claim or bypass XFS enforcement.                                                                 |
| Image-owned Rust control client     | The unmodified musl control binary ran as UID/GID 1001 and relayed stdin after EOF through its abstract Unix control connection. A Node echo peer supplied the response; this does not test the real supervisor's attestation, authority or collection state machine.    |
| Plain `ro` nested control           | Top canary rejected write-open with `EROFS`; both originally writable nested canaries allowed nonmutating write-opens.                                                                                                                                                   |
| Native `rro` candidate              | Top and both nested canaries rejected write-open with `EROFS`. Device/inode identities matched the namespace-side sources, contents matched, and mount parentage linked both nested levels. Inspect still reported `RW: true` for the enforced recursive read-only bind. |

The recursive fixture and transient service ran together under `podman unshare` and a private mount namespace. Only disposable canary directories received `container_file_t:s0` labels. No SELinux/seccomp disabling option was used. The test-only empty default-mount override and private empty hooks directory were process-scoped, not installed as service configuration.

Two adaptation errors were found and corrected during the loop. Native `r_limits` expects `type: "core"`; using `RLIMIT_CORE` produced `RLIMIT_RLIMIT_CORE` in inspect. Native forced removal also needed explicit `timeout=0` rather than the default stop grace period to complete promptly within the client budget. Early cleanup timeouts left two owned probe containers, which were removed individually before rerunning. Final tests require successful targeted deletion and subsequent 404 checks.

## Cleanup and limits

Each successful full run owns six temporary containers, one temporary image, three transient API processes and one private two-level bind fixture. The tests remove their containers/image, await service exit, unmount both fixture binds and remove their temporary directories. Subsequent filtered Podman listings showed no remaining `concord-probe-*` containers or `localhost/concord-native-*` images. No existing image was pulled, pruned or removed; no shared store reset occurred.

The run created no account, persistent service, host-namespace mount, XFS image, quota configuration or rootful sandbox. It did not execute the production supervisor's XFS-backed `serve` path, stress CPU/memory/PID/disk enforcement, or run browser/fresh-volume acceptance. Preflight and the mandatory physical suite separately failed at missing dedicated-host configuration before any workload or volume reset. Issue 14 remains open.

Version references used by the client are Podman 5.8.4 [native exec registration](https://github.com/containers/podman/blob/v5.8.4/pkg/api/server/register_exec.go), [attach and CloseWrite bindings](https://github.com/containers/podman/blob/v5.8.4/pkg/bindings/containers/attach.go), [exec handlers](https://github.com/containers/podman/blob/v5.8.4/pkg/api/handlers/compat/exec.go), [native create handler](https://github.com/containers/podman/blob/v5.8.4/pkg/api/handlers/libpod/containers_create.go) and [SpecGenerator](https://github.com/containers/podman/blob/v5.8.4/pkg/specgen/specgen.go). Shared handler source under `compat` does not change the native URLs used in these tests. The client deliberately accepts no remote create-error rejection allowlist; unrecognized or incomplete responses remain uncertain.

## Review-fix qualification

The repeatable probe now checks the complete observed mount inventory against the runner-side source/workspace bind manifest, not just canary contents and flags. It captures exact directory and canary device/inode identities and verifies the managed runtime-file origin. Reading `/proc/self/mountinfo` required an EOF loop: a single bounded read can return a complete-looking prefix that omits later mounts.

The installed crun 1.28 profile uses its runroot `crun/.empty-directory` for directory masks. These are root-owned and non-writable by others, but are not necessarily mode-zero directories; SELinux can deny enumeration even when DAC bits permit it. The supervisor requires the qualified managed origin and either an empty listing or permission denial for these masks. This does not relax input canaries, which still require `EROFS`. `/proc/asound` is a restricted read-only proc bind. The profile also masks `/sys/fs/selinux` and `/proc/interrupts`, and can stack the identical powercap mask twice. The validators require these qualified restrictions and validate every allowed record; they do not allow arbitrary read-only input descendants or arbitrary files at `.containerenv`.

Native inspect returned `null` for both empty capability arrays. Podman 5.8.4's [inspection source](https://github.com/containers/podman/blob/v5.8.4/libpod/container_inspect.go) copies nullable OCI slices into those fields. Null alone is not accepted as proof: the complete qualified drop set and absence of disabling security options are required before start. The effective supervisor check still requires all capability sets to be zero.

The rebuilt test image now advertises `command-attestation-v2`, which includes gated clean/probe modes and complete bind identity checks. The Node echo peer remains only a control-transport fixture. Separate native unit tests exercise the production setup state machine with wrong tokens/challenges/digests/identities, attested fencing, changed effective observations and at-most-once launch. Neither those unit tests nor the Node probe establishes physical XFS-backed supervisor acceptance.
