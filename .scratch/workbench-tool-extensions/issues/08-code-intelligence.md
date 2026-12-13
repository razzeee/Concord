# 08: Code intelligence

**What to build:** Let an agent request definitions, references and diagnostics for the selected repository and revision through an approved read-only service.

**Blocked by:** 07: Revocation check

**Status:** completed

- [x] Show the repository and revision with each result. Reject mismatched indexes and report stale or unavailable data.
- [x] Test a matching revision, a stale index and denied access. Clearly label existing code search as a fallback. Never launch a language server on the application host.

## Comments

At `3b4f43e3`, the controlled read-only MCP service received five calls. Definitions, references and diagnostics matched the Workbench thread's repository and revision. Concord withheld results for a stale revision and a different repository and labelled `search_code` as a file path fallback. Denial and disablement sent no requests.

Local checks passed 63 tests and skipped 3 guest tests. The focused integration check also passed after the merge.
