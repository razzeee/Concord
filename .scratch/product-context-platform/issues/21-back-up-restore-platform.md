# 21: Back up and restore the self-hosted platform

**What to build:** Give administrators documented, tested procedures to back up and restore every authoritative or operational state category needed to recover a Concord installation.

**Blocked by:** 19: Map Penpot designs into product workflows; 20: Operate failed jobs and interrupted sessions.

**Status:** ready-for-agent

- [ ] Backup procedures cover PostgreSQL, object storage, Forgejo repositories and state, Penpot data, context repositories, and encrypted connector credentials.
- [ ] Each state category has a named owner, retention rule, consistency requirement, and integrity check.
- [ ] Backups do not expose plaintext passwords, session tokens, provider credentials, or scoped secrets.
- [ ] A restore into an empty reference deployment recovers users, workspaces, repositories, artifacts, mappings, jobs, sessions, audit records, and evidence links.
- [ ] Post-restore synchronization detects source changes and marks stale or unavailable data without silently replacing restored evidence.
- [ ] Automated or scripted restore verification records recovery duration, integrity results, and any operator actions required.
