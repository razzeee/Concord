# 52: Qualify grants and browser checks in command guests

**What to build:** Preserve reviewed access and browser evidence on the replacement runner.

**Blocked by:** [Issue #51](51-recover-guest-execution.md).

**Status:** ready-for-agent

- [ ] Run [Issue #15](15-control-network-secret-access.md) through the guest boundary. Verify one-use HTTPS and sealed secrets, denial, redaction and cleanup after cancellation or failure.
- [ ] Run [Issue #1](../../story-browser-checks/issues/01-qualify-a-disposable-preview.md) against the pinned browser image. Record passed, failed and blocked results with authorized evidence.
- [ ] Run isolation and signed-command acceptance on a disposable deployment. Record the revision, image identity and results.
