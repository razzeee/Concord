# 40: Moderate a workspace or organization

**What to build:** Suspend and restore the affected scope without erasing work or affecting unrelated teams. Keep suspended attribution intact.

**Blocked by:** 39: Accept private abuse reports; 14: Suspend an abusive account

**Status:** ready-for-agent

Public collaboration | [Local acceptance](../spec.md#testing-decisions)

- [ ] Allow an administrator to restrict one workspace or organization with an audited reason. Stop affected writes and work without deleting content.
- [ ] Verify an unrelated organization and unaffected accounts retain normal access. Preserve suspended authors' names.
- [ ] Restore the affected scope under current grants without reactivating removed access or withdrawn content.
- [ ] Verify the affected workflow on premises without hosted credentials. Record regression coverage, upgrade impact and any migration or recovery steps. Stop on lost data, changed access or feature lockout.
