# 03: Register and pin Git repositories

**What to build:** Let a workspace owner register one context repository and one primary application repository, verify access, and pin each source to a recorded revision that users and later jobs can inspect.

**Blocked by:** 02: Enforce workspace roles and capabilities.

**Status:** ready-for-agent

- [ ] An owner can register, update, and remove the context and primary application repository connections allowed by V1.
- [ ] Concord verifies repository access before accepting a connection and never exposes stored credentials in responses or audit metadata.
- [ ] Each successful synchronization records the exact repository revision and source timestamp.
- [ ] Repository-dependent operations can request an immutable checkout of a recorded revision through the runner boundary.
- [ ] The UI distinguishes current, stale, unavailable, and never-synchronized sources.
- [ ] Tests use local Git fixtures to cover valid access, invalid access, missing revisions, and source changes during an operation.
