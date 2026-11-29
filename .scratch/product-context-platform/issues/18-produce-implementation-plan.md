# 18: Produce an implementation plan

**What to build:** Let users turn approved requirements and available designs into a reviewable implementation plan tied to affected code, tests, dependencies, acceptance evidence, and exact source revisions.

**Blocked by:** 17: Validate a feature proposal.

**Status:** ready-for-agent

- [x] A user can start planning from approved canonical requirements and select the applicable design context.
- [ ] The plan records affected files and symbols, dependencies, required tests, acceptance evidence, risks, gaps, and source revisions.
- [ ] Missing or unavailable capabilities reduce stated evidence coverage instead of blocking code-only planning or implying completeness.
- [ ] The generated plan remains a draft until a human reviews and publishes it to the context repository.
- [ ] Workspace policy may create one linked Forgejo issue or pull request without duplicate effects after retry.
- [ ] End-to-end tests cover approval state, changed inputs, stale plans, unavailable design context, publication, and Forgejo failure recovery.

## Verification

Desktop and narrow Playwright (`implementation-plan.spec.ts`): from the
approved refund-limit requirement, the editor selected the canonical refund
confirmation screen and started a Delivery plan. Reload preserved both
source paths, Git revision, passages and relationships. The normal draft
editor produced a valid Git preview. A proposed requirement had no planning
action and the API refused it with `409 approved_requirement_required`.
This covers the planning entry point, not code analysis or publication.
