# 01: Claim a permanent Handle

**What to build:** Let people choose a lasting address at registration and see it in settings, even when federation is off. Follow the [universal handles spec](../../universal-handles/spec.md).

**Blocked by:** None

**Qualification blocked by:** 04: Verify identity interoperability

**Classification:** local-acceptance

**Status:** ready-for-agent

- [ ] Suggest an available Handle on each supported registration path. Preview the full address and explain permanence and visibility in Git history before submission.
- [ ] Validate the existing name and length rules on the server. Reserve names across people, workspaces and retired identities. If concurrent claims collide, offer another choice without leaving a partial account.
- [ ] Show the full address in settings. Preserve it across email, display name and federation changes. Keep retired names reserved after deletion.
- [ ] Exercise registration and settings on desktop and narrow screens. Verify through the API that local claims require no federation setup and grant no publishing consent, public exposure or additional permissions.
