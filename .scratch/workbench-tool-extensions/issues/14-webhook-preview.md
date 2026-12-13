# 14: Webhook preview

**What to build:** Let a Schedule owner test a signed sample, preview the selected fields and rotate the signing key while delivery remains disabled.

**Blocked by:** 13: Shared tasks

**Status:** completed

- [x] Scope each key to one workspace and Schedule. Never show an old key or reuse Penpot callbacks. Verify rotation and revocation.
- [x] At the HTTP boundary verify the signed timestamp, delivery ID and body. Reject oversized, expired, malformed and incorrectly signed samples before enqueueing.
- [x] Show a redacted sample and bounded input. Test that sender fields cannot override the prompt, profile, repository or tool restrictions. Preview creates no Run.

## Comments

At `051686e3`, 15 API and OpenAPI tests and 12 desktop and narrow browser tests passed. Signed HTTP requests against PostgreSQL 19 rejected invalid samples and keys after rotation or revocation. The preview redacted private fields, limited the title to 256 characters and excluded Schedule overrides. It created no Run. Browser tests used mocked responses.
