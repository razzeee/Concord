# 17: Rehearse upgrade, restore and rollback

**What to build:** An operator can upgrade a representative staging workspace, recover an interrupted deployment and roll back without losing conversations or repeating external actions.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

**External prerequisites:** Confirm operator access to a disposable staging workspace, worker controls and backups of all four stores before rehearsing recovery.

- [ ] Seed existing threads, parked calls, Schedules, pending forge writes and artifacts. Record their identities and remote counts before upgrading.
- [ ] Rehearse pausing workers and restoring PostgreSQL, execution journals, Git revisions and artifact storage to a consistent recovery point.
- [ ] Reconcile outstanding writes before resuming workers. Verify one outcome per parked call and scheduled occurrence, accessible artifacts and no duplicate remote actions.
- [ ] Rehearse rollback and document the commands, decision points, observed results and recovery steps for operators.
