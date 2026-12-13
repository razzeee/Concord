# 08: What must survive a move between installations?

Type: grilling
Status: resolved
Blocked by: 06, 07, 12

## Question

How can operators preserve writes across intermediate migrations and verify recovery for destructive or irreversible changes without hosted infrastructure?

Define the export, restore and reauthorization boundary for Git revisions, drafts, attachments, skills, conversations, pending approvals and scheduled work. What proves an old Compose installation can upgrade and restore without a cloud account or new registration path?

Use [Which federation choices must the pilot preserve?](13-federation.md) to distinguish a restore on the same domain from a move to a new one. What happens to handles, permalinks, withdrawal records and remote threads if the original domain is unavailable?

## Answer

Defer workspace export, import and moves between installations. This scope decision leaves the migration questions open for future work. Existing Compose upgrades and installation recovery remain covered by the [rollout requirements](https://github.com/razzeee/Concord-context/blob/main/context/product/requirements/rollout-parity.md).
