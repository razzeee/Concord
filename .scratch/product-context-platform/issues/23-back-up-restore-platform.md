# 23: Back up and restore the self-hosted platform

**What to build:** Give administrators documented, tested procedures to back up and restore every authoritative or operational state category needed to recover a Concord installation.

**Blocked by:** 21: Map Penpot designs into product workflows; 22: Operate failed jobs and interrupted sessions.

**Status:** ready-for-agent

**Reopened:** [Compose](../../../compose.yaml) stores local artifacts in `artifact-data`, but the [backup script](../../../scripts/reference-recovery.sh), [restore drill](../../../scripts/reference-recovery-test.sh) and [operator procedure](../../../docs/reference-recovery.md) still target `minio-data`. Update all three, then restore into empty volumes and verify that a retained Penpot snapshot and command worktree capture resolve from their original references with matching bytes. The November drill below qualifies the previous storage layout only.

- [ ] Backup procedures cover PostgreSQL, local artifact storage, Forgejo repositories and state, Penpot data, context repositories, and encrypted connector credentials.
- [ ] Each state category has a named owner, retention rule, consistency requirement, and integrity check.
- [x] Backups do not expose plaintext passwords, session tokens, provider credentials, or scoped secrets.
- [ ] A restore into an empty reference deployment recovers users, workspaces, repositories, artifacts, mappings, jobs, sessions, audit records, and evidence links.
- [x] Post-restore synchronization detects source changes and marks stale or unavailable data without silently replacing restored evidence.
- [x] Automated or scripted restore verification records recovery duration, integrity results, and any operator actions required.

## Acceptance

2026-11-29: `CONTAINER_ENGINE=podman RECOVERY_IMAGE=docker.io/library/postgres:17-alpine bash scripts/reference-recovery-test.sh` backed up all eight reference volumes and the deployment environment in 9 seconds and restored them under unused names in 5 seconds (data transfer times, excluding boot). Live PostgreSQL, MinIO, Forgejo and Penpot reads passed. The restored connector decrypted and authenticated to Penpot, read the same design data, and the retained mapping pointed at the original MinIO object. The restored Forgejo served the private context repository at its pinned commit. The Concord API reported the restored session stale after Git advanced, and retained its original evidence after the repository became unavailable. A running writer and damaged ciphertext were both rejected. See [reference recovery](../../../docs/reference-recovery.md) for the operator procedure, checks and storage boundaries.
