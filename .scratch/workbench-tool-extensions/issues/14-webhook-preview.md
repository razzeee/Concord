# 14: Webhook preview

**What to build:** Let a Schedule owner test a signed sample, preview the selected fields and rotate the signing key while delivery remains disabled.

**Blocked by:** 13: Shared tasks

**Status:** ready-for-agent

- [ ] Scope each key to one workspace and Schedule. Never show an old key or reuse Penpot callbacks. Verify rotation and revocation.
- [ ] At the HTTP boundary verify the signed timestamp, delivery ID and body. Reject oversized, expired, malformed and incorrectly signed samples before enqueueing.
- [ ] Show a redacted sample and bounded input. Test that sender fields cannot override the prompt, profile, repository or tool restrictions. Preview creates no Run.
