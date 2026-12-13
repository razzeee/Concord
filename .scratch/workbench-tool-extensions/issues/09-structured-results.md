# 09: Structured results

**What to build:** Let a caller request a bounded JSON result for a child or Run and see the accepted result.

**Blocked by:** 07: Revocation check

**Status:** completed

- [x] Reject remote references, unsupported features and excessive schemas before launch. Preserve text results without a schema.
- [x] Validate against the original schema. Return field errors without completing the task and accept a corrected submission.
- [x] Test concurrent submissions and restart recovery. Accept one final result per invocation and return the same outcome on identical retries.

## Comments

At `b98728dc`, 21 targeted API tests passed and 63 were skipped. Controlled child and manual Schedule Run launches rejected remote references, unsupported keywords and oversized schemas. Invalid fields left the task open. One concurrent correction won, and an identical retry returned that result after the session reopened. A child without a schema returned text.
