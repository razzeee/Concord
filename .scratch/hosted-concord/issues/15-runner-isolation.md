# Which platforms can preserve runner isolation?

Type: research
Status: resolved
Blocked by: 07

## Question

Compare the current Linux KVM guarantees with available macOS and Windows guest mechanisms. Identify which capabilities must stay disabled without equivalent isolation, and how to verify guest identity, cleanup and tenant separation. Keep Linux KVM as the supported baseline.

## Answer

The [platform comparison](https://github.com/razzeee/Concord/blob/3412e564ee7f2f4ec276875e0528b8560966589d/docs/research/2026-12-13-hosted-runner-isolation.md) recommends x86-64 Linux with QEMU/KVM for the pilot. Participants on macOS and Windows can use a qualified Linux runner. If none is available, keep collaboration and imports available without falling back to host execution.

Disable commands, guest editing, previews and sensitive grants wherever their isolation requirements are unmet. Neither macOS nor Windows has demonstrated equivalent guest identity, cleanup and tenant separation. This was a source review. Earlier Linux tests did not establish isolation between hostile tenants.
