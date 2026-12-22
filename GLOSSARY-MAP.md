# Glossary map

## Contexts

- [Canonical context](packages/context/GLOSSARY.md): shared language for product knowledge, its relationships, and its authoring lifecycle.
- [Agents and Workbench](packages/agents/GLOSSARY.md): shared language for interactive and scheduled AI work in a workspace.
- [Delivery](docs/delivery/GLOSSARY.md): shared language for Story implementation, pull request review and merge decisions.
- [Workspace access](docs/workspace-access/GLOSSARY.md): ownership, membership and administrative authority.

## Relationships

- Product authoring uses canonical context to describe user outcomes. Draft publication and review determine which revision is authoritative.
- Analysis consumes pinned canonical context and returns findings for review. Findings do not become authoritative product knowledge merely because an agent produced them.
- **Schedule** runs execute inside **Workbench threads** and produce reviewable artifacts (thread summaries, context drafts, or git branches) rather than silent authoritative mutations.

Other application and package contexts will be added when their terms are resolved.
