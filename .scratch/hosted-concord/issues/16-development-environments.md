# Which Dev Container settings can a runner honor?

Type: research
Status: resolved
Blocked by: 07

## Question

Which Dev Container settings can describe a reproducible guest without executing repository instructions on the host? Identify what needs explicit review or rejection, including setup commands, mounts, secrets, network access and cache reuse across tenants.

## Answer

The [Dev Container research](https://github.com/razzeee/Concord/blob/21de782fb9f60f4228a8d7ed1ddfe3037ba35b31/docs/research/2026-12-13-hosted-development-environments.md) recommends using a limited set of metadata to select an operator-approved, pinned guest profile. Verify the KVM image separately from the container digest. Reject unsupported fields, host hooks, arbitrary mounts and privilege overrides before provisioning.

Review guest setup, secrets and network access separately. Share only immutable public toolchains published by the operator across tenants. The report covers specifications and source code. Live isolation and cache separation remain unverified.
