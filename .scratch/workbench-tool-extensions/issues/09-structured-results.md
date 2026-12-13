# 09: Structured results

**What to build:** Let a caller request a bounded JSON result for a child or Run and see the accepted result.

**Blocked by:** 07: Revocation check

**Status:** ready-for-agent

- [ ] Reject remote references, unsupported features and excessive schemas before launch. Preserve text results without a schema.
- [ ] Validate against the original schema. Return field errors without completing the task and accept a corrected submission.
- [ ] Test concurrent submissions and restart recovery. Accept one final result per invocation and return the same outcome on identical retries.
