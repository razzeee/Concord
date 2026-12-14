# 20: Verify the existing production upgrade

**What to build:** Rehearse on a protected copy, then authorize deployment and check the actual installation. Stop on lost access, data, duplicate effects or dependency on hosted services.

**Blocked by:** 17: Qualify the private candidate; 18: Verify mail and private Git live

**Classification:** human-decision

**Status:** ready-for-human

**External prerequisites:** Installation owner: confirm release evidence, baseline, deployment access and a current recovery point before approving the rollout.

Private pilot | [Human decision](../spec.md#human-decisions)

- [ ] Record the previous version, installed profiles and baseline privately. Rehearse on a copy with compatible settings and a verified recovery point for risky changes.
- [ ] The installation owner records authorization before touching production. After deployment verify actual sign-in, roles, publication, integrations, pending work and bundled execution.
- [ ] Record the outcome and stop on regression. Revert compatible changes or use verified data recovery as appropriate. Reconcile uncertain actions before resuming.
- [ ] Record the responsible person, date, candidate revision, evidence and decision. Leave unmet conditions open.
