# 05: Create and publish context drafts

**What to build:** Let an authorized contributor create or edit a product-friendly draft from a pinned artifact revision, validate it, review the Markdown diff, and publish an auditable context-repository commit.

**Blocked by:** 04: Browse canonical context artifacts.

**Status:** ready-for-agent

- [ ] A contributor can start a new artifact draft or edit an existing artifact from a recorded base revision.
- [ ] The form supports canonical properties and relationships while preserving Markdown content the form does not own.
- [ ] Validation reports schema, path, ID, capability, and relationship errors before publication.
- [ ] The contributor can preview the exact Markdown and repository diff that publication will create.
- [ ] Publication passes policy checks and creates one branch and commit without duplicate effects after retry.
- [ ] Published content is read back from Git at the resulting revision, and the draft and audit history link to that revision.
