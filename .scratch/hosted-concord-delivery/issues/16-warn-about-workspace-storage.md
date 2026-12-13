# 16: Warn about workspace storage

**What to build:** Show artifact use excluding Git. Warn around 1 GB without cutting off writes. Expose sanitized application health and usage signals to operator tools.

**Blocked by:** 04: Preserve personal ownership

**Status:** ready-for-agent

Private pilot | [Local acceptance](../spec.md#testing-decisions)

- [ ] Measure retained artifact usage per workspace without counting Git content. Show a warning as use approaches and exceeds 1 GB without rejecting uploads.
- [ ] Check reconciliation after retries and cleanup. Expose useful health, queue and usage signals without prompts, paths, credentials or other tenants' details.
- [ ] Keep hosted warning policy independent of self-hosted defaults. No external telemetry is enabled on upgrade.
- [ ] Verify the affected workflow on premises without hosted credentials. Record regression coverage, upgrade impact and any migration or recovery steps. Stop on lost data, changed access or feature lockout.
