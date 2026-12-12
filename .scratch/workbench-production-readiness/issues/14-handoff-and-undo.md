# 14: Verify handoff and undo under contention

**What to build:** An engineer can import exactly the changes reviewed between two Workbench threads and undo the import without losing another participant's edits.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] Change the source, target, repository generation, base revision or selected content after preview. Verify that applying a stale selection stops before writing.
- [ ] Exercise ignored files and synthetic credentials. Verify that rejected content cannot enter the handoff or its retained evidence.
- [ ] Import and undo a valid selection. Compare both worktrees and indexes, including unrelated changes. Refuse an undo that would overwrite a later edit.
- [ ] Interrupt audit recording and verify either complete rollback or a visible recovery action that identifies the affected handoff.
