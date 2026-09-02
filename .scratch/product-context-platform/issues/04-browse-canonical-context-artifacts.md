# 04: Browse canonical context artifacts

**What to build:** Let users browse canonical Markdown artifacts from a pinned context revision while preserving the structure and links that make the repository usable as an Obsidian vault.

**Blocked by:** 03: Register and pin Git repositories.

**Status:** ready-for-agent

- [ ] Concord recognizes canonical artifact paths and validates stable ID, type, title, status, ownership, links, and capability metadata.
- [ ] Standard Markdown links, Obsidian wikilinks, properties, and embeds resolve without rewriting unsupported Markdown.
- [ ] Artifact pages show rendered content, source path, pinned revision, properties, ownership, status, and outgoing typed relationships.
- [ ] Invalid canonical artifacts remain visible with actionable validation errors and are not presented as authoritative.
- [ ] Users without a product or design capability can still browse artifacts allowed by their workspace and role.
- [ ] Fixture tests cover all V1 artifact types, relationship types, capability combinations, malformed front matter, and duplicate IDs.
