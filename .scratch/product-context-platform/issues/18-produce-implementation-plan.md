# 18: Produce an implementation plan

**What to build:** Let users turn approved requirements and available designs into a reviewable implementation plan tied to affected code, tests, dependencies, acceptance evidence, and exact source revisions.

**Blocked by:** 17: Validate a feature proposal.

**Status:** completed

- [x] A user can start planning from approved canonical requirements and select the applicable design context.
- [x] The plan records affected files and symbols, dependencies, required tests, acceptance evidence, risks, gaps, and source revisions.
- [x] Missing or unavailable capabilities reduce stated evidence coverage instead of blocking code-only planning or implying completeness.
- [x] The generated plan remains a draft until a human reviews and publishes it to the context repository.
- [x] Workspace policy may create one linked Forgejo issue or pull request without duplicate effects after retry.
- [x] End-to-end tests cover approval state, changed inputs, stale plans, unavailable design context, publication, and Forgejo failure recovery.

## Verification

Shared implementation risk: desktop and narrow Playwright reloaded the
plan and followed its risk citations to the partial-refunds and
refund-estimate feature records at `4d6d7d9f47927107e2b6e46426e7c09f6d029cc2`.
Both records reference `remainingBalance`; the implementation link opened
`src/refund.ts:2` at `b486b99eac88537de869bd195f3ea2fd36c1ccf7`.
The plan called for checking both workflows before rollout. The same
plan retained the linked test, decision, acceptance evidence and unresolved
symbol. Before the change there was no risk finding for the shared symbol;
afterwards both browser cases passed in 19.2 seconds.

Stale plans: desktop and narrow Playwright independently previewed a plan,
changed the approved refund limit from $50 to $35 in Git, synchronized the
context repository and waited for the replacement index. Reload showed
the stale warning and no publication action. The preserved plan opened the
original $50 requirement, implementation symbol and test line. Submitting
the original preview hash returned `409 stale_base`; the replacement commit
remained `main` and contained no plan. Desktop passed in 11.0 seconds and
narrow in 10.8 seconds.

Design disabled: desktop and narrow Playwright created a plan from the
approved requirement in a Core, Product and Delivery workspace. Before
the fix the saved plan said only “No design selected.” After reload it
explicitly reported that Design was disabled. Both runs followed the
implementation and test citations to `src/refund.ts:2` and
`tests/refund.test.ts:1` at `7cef72b6b3214f5134c7d9ef594f14c5b6183543`
and checked the source lines. Both passed in 7.6 seconds.

Desktop and narrow Playwright (`implementation-plan.spec.ts`): from the
approved refund-limit requirement, the editor selected the canonical refund
confirmation screen and started a Delivery plan. Reload preserved both
source paths, Git revision, passages and relationships. The normal draft
editor produced a valid Git preview. A proposed requirement had no planning
action and the API refused it with `409 approved_requirement_required`.
This covers the planning entry point, not code analysis or publication.

Pinned implementation evidence: after reloading the editable plan, desktop
and narrow Playwright followed `remainingBalance` to `src/refund.ts:2` and
the cumulative-refund test to `tests/refund.test.ts:1`, both at application
commit `1c9c7e8fd02379e23e6ba03120ae0c68e138faba`. The test asserted the
actual source on each line. The plan also cited the related decision and
acceptance record at context commit `f15245f2a70582b64474dfaad6fca4e1613d2794`.
The missing `imaginarySymbol` was reported as unresolved, not work verified
by the index. The plan identifies tests to run, not passing test results.
Both browser cases passed in 13.6 seconds.

Protected publication: desktop and narrow Playwright (`implementation-plan.spec.ts`,
`--grep 'protected review and merge'`) passed in 47.7 seconds. An editor
added a rollout step and previewed the plan. The proposed file matched the
preview bytes, and Forgejo denied the author's preapproval merge (405).
After a separate reviewer approved the proposed commit, Concord showed
“Approved, waiting for merge”; both the `main` head and the absence of the
plan on `main` were unchanged. Only the merge published the previewed bytes.
Desktop verified base `52c4b9ca36aa641b250f1faf62f488a217c08e6e` through
merge `883c9386b79b847cae745917486479ca54ad24cb`. The narrow run published
a second plan at `9fb31f0b1a1737fa08e138826d810c28fa50b64a`. Neither run
injected a Forgejo failure or tested duplicate effects after retry.

Lost creation response: desktop Playwright (`implementation-plan.spec.ts`,
`--grep 'creation response is lost'`) passed in 11.9 seconds. A loopback
listener discarded Forgejo's successful creation response. With recovery
paused, Forgejo had exactly one pull request and Concord showed the plan
as reviewing but temporarily unavailable, with no recorded pull request.
After the listener resumed, the review-opening queue looked up the existing
request. Reloading plan `e74f9ef0-b8ef-453a-b3f7-b671d8a2ffe0` showed the
same Forgejo URL, number and ID. The repository contained exactly one pull
request across all states, at head `9bdb92bad9d52d40acb3940bd2d9e65221250d05`.
