# 05: Create and publish context drafts

**What to build:** Let an authorized contributor create or edit a product-friendly draft from a pinned artifact revision, validate it, review the Markdown diff, and publish an auditable context-repository commit.

**Blocked by:** 04: Browse canonical context artifacts.

**Status:** ready-for-agent

- [x] A contributor can start a new artifact draft or edit an existing artifact from a recorded base revision.
- [x] The form supports canonical properties and relationships while preserving Markdown content the form does not own.
- [x] Validation reports schema, path, ID, capability, and relationship errors before publication.
- [x] The contributor can preview the exact Markdown and repository diff that publication will create.
- [x] Publication passes policy checks and creates one branch and commit without duplicate effects after retry.
- [x] Published content is read back from Git at the resulting revision, and the draft and audit history link to that revision.

## Comments

Implemented lossless draft editing, full-snapshot validation, content-bound Markdown and Git diff previews, durable policy-rechecked publication, deterministic retry-safe branches and commits, and exact Git read-back linked to draft, revision, event, and audit records. Verified with `pnpm check`, focused context, contracts, runner, API, and worker tests, `pnpm test`, `pnpm build`, and the fresh-volume `pnpm test:acceptance` gate on 2026-09-03. The two-axis code review found no remaining ticket-05 correctness or standards issues; stale conflict resolution remains ticket 06.
