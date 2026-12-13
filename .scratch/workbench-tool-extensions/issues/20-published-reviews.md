# 20: Published reviews

**What to build:** Let reviewers preview and separately confirm a reply, line review, resolution, reopening or review submission on the forge.

**Blocked by:** 19: Metadata changes

**Status:** ready-for-agent

- [ ] Bind each confirmation to the authorized actor, exact action, target, current head and relevant comment version. Reject changed heads and edited comments.
- [ ] Distinguish a published review from an internal PR code-review finding. Recording a finding never posts approval or merges a change.
- [ ] Test interrupted writes and replay against controlled forge adapters. Reconcile before retry and offer manual links when required checks are unsupported.
