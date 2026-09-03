# 04: Browse canonical context artifacts

**What to build:** Let users browse canonical Markdown artifacts from a pinned context revision while preserving the structure and links that make the repository usable as an Obsidian vault.

**Blocked by:** 03: Register and pin Git repositories.

**Status:** ready-for-agent

- [x] Concord recognizes canonical artifact paths and validates stable ID, type, title, status, ownership, links, and capability metadata.
- [x] Standard Markdown links, Obsidian wikilinks, properties, and embeds resolve without rewriting unsupported Markdown.
- [x] Artifact pages show rendered content, source path, pinned revision, properties, ownership, status, and outgoing typed relationships.
- [x] Invalid canonical artifacts remain visible with actionable validation errors and are not presented as authoritative.
- [x] Users without a product or design capability can still browse artifacts allowed by their workspace and role.
- [x] Fixture tests cover all V1 artifact types, relationship types, capability combinations, malformed front matter, and duplicate IDs.

## Comments

Implemented canonical snapshot parsing, exact-revision runner reads, authorized artifact APIs, and responsive artifact list/detail pages. Markdown and Obsidian artifact links resolve without modifying unsupported syntax; invalid artifacts remain browsable with validation details. Migrated the web app to Tailwind CSS v4 and shadcn Base UI Nova components. Verified with `pnpm check`, `pnpm test`, `pnpm --filter @concord/web build`, and the fresh-volume `pnpm test:acceptance` gate on 2026-09-03. Two-axis code review findings covering parser safety, front matter, Markdown structure, links, fragments, images, capability combinations, and presentation were addressed before completion.
