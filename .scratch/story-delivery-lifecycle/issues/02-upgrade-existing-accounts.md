# 02: Upgrade existing accounts

**What to build:** Give existing users missing Handles a permanent address in a one-time upgrade without interrupting sign-in. Follow the [universal handles spec](../../universal-handles/spec.md).

**Blocked by:** 01: Claim a permanent Handle

**Qualification blocked by:** 04: Verify identity interoperability

**Classification:** local-acceptance

**Status:** ready-for-agent

- [ ] Explain before rollout that Git readers can see part of an email address and correlate contributions across projects. Keep full emails out of generated references and diagnostics.
- [ ] Normalize the email local part, use a valid fallback for an empty result and leave room for numeric suffixes. Resolve conflicts in stable order, including workspace and retired names.
- [ ] Preserve claimed Handles, disabled identities, federation settings and workspace consent. Trigger no federation activity.
- [ ] Upgrade a disposable pre-change database containing duplicate, long, punctuated and non-ASCII names. Repeat after interruption and after email changes. Verify stable mappings, successful sign-in and the assigned Handle in settings.
