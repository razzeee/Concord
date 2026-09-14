# Qualification image ownership

Finding 5 remains open. The current named writable `guest.raw` is not safe execution authority. Rehashing it after confirmation would still leave a write window. Launch now refuses with `qualification_private_execution_storage_unresolved`, including direct invocation of the Python QEMU entrypoint. No VM or filesystem enforcement probe ran.

Primary sources reviewed:

- [Linux fs-verity documentation](https://docs.kernel.org/filesystems/fsverity.html): verity files cannot be opened for writing or truncated even when mode bits permit it. Enabling verity requires no existing writable opens. Verity does not prevent renames or hardlinks, so consumers still need held-FD identity. It does not protect a writable overlay or execution copy.
- [QEMU 10.0.0 block.c](https://github.com/qemu/qemu/blob/v10.0.0/block.c): `create_tmp_file()` uses `g_mkstemp`, closes the FD and returns the filename. Its comment explicitly calls create-for-reopen inherently racy. Stock `-snapshot` therefore does not establish the requested private-write handoff.
- [QEMU block-device invocation documentation](https://www.qemu.org/docs/master/system/invocation.html): `-add-fd`/fd sets can hand over existing descriptors, and explicit `-blockdev` is the stable block interface. Advisory block locks and `read-only` flags do not make an operator-owned backing inode immutable against other writers.

The unresolved choice is execution-disk ownership and retention:

1. Keep the host unprivileged and use a kernel-enforced immutable base plus an anonymous execution disk. The writer descriptor must remain inaccessible through preparation and handoff, not merely have a random name. This needs an explicit retention/export policy; silently losing the disk when QEMU exits would violate retained-failure expectations. Support must be tested for the exact kernel/QEMU handoff, including procfs FD access and exec transitions.
2. Retain a named execution disk under a distinct storage-broker identity. That identity can deny the operator write/link authority while handing a bound FD to QEMU. Provisioning the identity/broker requires additional host authority, outside this task's constraints.

No filesystem flags, ownership, sudo policy, VM process or host service was changed to settle this choice. The other review fixes do not depend on it. The earlier claim that the complete host launch pipeline was ready is superseded by this blocker.
