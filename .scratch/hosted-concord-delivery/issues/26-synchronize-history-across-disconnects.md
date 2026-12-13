# 26: Synchronize history across disconnects

**What to build:** Deliver sanitized events with durable acknowledgements. Recover pending questions from journals, keep history readable and reject duplicate or stale delivery.

**Blocked by:** 25: Run a Workbench turn on the Runner

**Status:** ready-for-agent

Runner pilot | [Local acceptance](../spec.md#testing-decisions)

- [ ] Disconnect before acknowledgement and deliver reordered or repeated events. Preserve one sanitized copy per event and keep acknowledged history readable.
- [ ] Resume a Structured question once from its matching journal. If the journal is missing, show history and explain why the thread cannot resume.
- [ ] Revoke access while disconnected. Refuse stale results after reconnect and identify unsynchronized work without exposing local paths or secrets.
- [ ] Verify the affected workflow on premises without hosted credentials. Record regression coverage, upgrade impact and any migration or recovery steps. Stop on lost data, changed access or feature lockout.
