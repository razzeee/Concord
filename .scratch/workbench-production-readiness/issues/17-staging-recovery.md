# 17: Rehearse upgrade, restore and rollback

**What to build:** An operator can upgrade a representative staging workspace, recover an interrupted deployment and roll back without losing conversations or repeating external actions.

**Blocked by:** None (can start immediately)

**Status:** completed

**External prerequisites:** Confirm operator access to a disposable staging workspace, worker controls and backups of all four stores before rehearsing recovery.

- [x] Seed existing threads, parked calls, Schedules, pending forge writes and artifacts. Record their identities and remote counts before upgrading.
- [x] Rehearse pausing workers and restoring PostgreSQL, execution journals, Git revisions and artifact storage to a consistent recovery point.
- [x] Reconcile outstanding writes before resuming workers. Verify one outcome per parked call and scheduled occurrence, accessible artifacts and no duplicate remote actions.
- [x] Rehearse rollback and document the commands, decision points, observed results and recovery steps for operators.

## Comments

The [disposable rehearsal](../../../docs/reference-recovery.md#disposable-rehearsal) passed with pg-boss and Forgejo. Release qualification still needs a restore on staging with the candidate images and traffic controls.
