# 39: Accept private abuse reports

**What to build:** Let users report accounts, projects and content. Restrict the queue to authorized moderators and record decisions and reasons.

**Blocked by:** 37: Publish and withdraw a Story

**Status:** ready-for-agent

Public collaboration | [Local acceptance](../spec.md#testing-decisions)

- [ ] Report an account, public workspace or public contribution. Keep the report and reporter private to authorized moderators.
- [ ] Require a reason and record actor, time, target and outcome of each action. Deny unrelated users access by direct request.
- [ ] Check temporary throttling does not cause automatic permanent suspension or deletion.
- [ ] Verify the affected workflow on premises without hosted credentials. Record regression coverage, upgrade impact and any migration or recovery steps. Stop on lost data, changed access or feature lockout.
