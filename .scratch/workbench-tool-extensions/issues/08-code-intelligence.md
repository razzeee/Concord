# 08: Code intelligence

**What to build:** Let an agent request definitions, references and diagnostics for the selected repository and revision through an approved read-only service.

**Blocked by:** 07: Revocation check

**Status:** ready-for-agent

- [ ] Show the repository and revision with each result. Reject mismatched indexes and report stale or unavailable data.
- [ ] Test a matching revision, a stale index and denied access. Clearly label existing code search as a fallback. Never launch a language server on the application host.
