# 05: Public fetch

**What to build:** Let a participant approve a public HTTPS URL and receive a cited excerpt without a search account.

**Blocked by:** 01: Thread restrictions

**Status:** completed

- [x] Show the destination and outbound fields before first use. Require consent or an owner-approved fixed Schedule template. Send only the requested URL.
- [x] Enforce destination policy on resolved addresses and every redirect at connection time. Reject private, loopback, link-local and metadata addresses, embedded credentials and insecure redirects.
- [x] Test redirect, time, size and request limits with controlled pages. Skip scripts and binaries. Report blocked, unavailable, rate-limited and truncated pages.
- [x] Return bounded text, title, source identity, final URL and retrieval time. Distinguish external evidence from instructions and the authoritative revision. Route proposed changes through a Context draft.

## Comments

Controlled tests verified that direct and `codemode` calls waited for consent. Approval sent only the disclosed URL. Declining sent nothing. Tests covered address checks on redirects, timeouts, truncation, request limits and citation fields. Four browser variants exercised the approval prompt.

Scheduled runs cannot fetch without participant approval. [Issue #04](04-approved-calls.md) covers fixed templates approved by the Schedule owner.
