# 20: Published reviews

**What to build:** Let reviewers preview and separately confirm a reply, line review, resolution, reopening or review submission on the forge.

**Blocked by:** 19: Metadata changes

**Status:** completed

- [x] Bind each confirmation to the authorized actor, exact action, target, current head and relevant comment version. Reject changed heads and edited comments.
- [x] Distinguish a published review from an internal PR code-review finding. Recording a finding never posts approval or merges a change.
- [x] Test interrupted writes and replay against controlled forge adapters. Reconcile before retry and offer manual links when required checks are unsupported.

## Comments

Six controlled API tests verified that a changed head, edited or deleted comment and conflicting update caused no writes. Concurrent submissions and a reply with a lost response each produced one write. The API rejected a different actor, an altered action and a confirmation sent with a finding. Forgejo and GitLab tests verified manual links when the host cannot check the write preconditions.
