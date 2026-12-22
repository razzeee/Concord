# 05: Read delivery from Git

**What to build:** Show the authoritative Delivery status and Assignees in Story details after publication or a direct Git edit. Follow the [Story delivery spec](../spec.md).

**Blocked by:** 03: Edit owners by Handle

**Classification:** local-acceptance

**Status:** ready-for-agent

- [ ] Round-trip the optional delivery section with all four statuses and quoted personal Handles. Preserve unknown references, legacy Markdown and unrelated fields. Leave other artifact types unchanged.
- [ ] Default new Stories to Not started regardless of approval. For legacy Stories, use current linked work and verified evidence, preserving uncertainty. Archived status, old tracker text and past merge notes alone cannot establish Done.
- [ ] Show active assignments only for resolved current members. Keep Artifact status and Story owners separate. Reindex an external change and verify results in details and API reads.
- [ ] Restrict evidence to permitted readers. Keep delivery data off default public pages and public API responses. Verify agent reads follow permissions and expose no explicit delivery mutations.
