# 05: Public fetch

**What to build:** Let a participant approve a public HTTPS URL and receive a cited excerpt without a search account.

**Blocked by:** 01: Thread restrictions

**Status:** ready-for-agent

- [ ] Show the destination and outbound fields before first use. Require consent or an owner-approved fixed Schedule template. Send only the requested URL.
- [ ] Enforce destination policy on resolved addresses and every redirect at connection time. Reject private, loopback, link-local and metadata addresses, embedded credentials and insecure redirects.
- [ ] Test redirect, time, size and request limits with controlled pages. Skip scripts and binaries. Report blocked, unavailable, rate-limited and truncated pages.
- [ ] Return bounded text, title, source identity, final URL and retrieval time. Distinguish external evidence from instructions and the authoritative revision. Route proposed changes through a Context draft.
