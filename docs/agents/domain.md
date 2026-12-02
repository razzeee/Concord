# Domain docs

This file tells engineering skills how to read Concord's domain documentation before exploring the codebase.

## Before exploring

- Read [GLOSSARY-MAP.md](../../GLOSSARY-MAP.md) at the repository root. It points to the `GLOSSARY.md` files for each context.
- Read every glossary relevant to the task.
- Check `docs/adr/` for system-wide decisions.
- Check `<context>/docs/adr/` for decisions scoped to an app or package.

If these files do not exist, proceed silently. Do not flag their absence or propose creating them before work starts. The `/domain-modeling` skill, including its use through `/grill-with-docs` and `/improve-codebase-architecture`, creates them when the project resolves terms or decisions.

## File structure

Concord uses a multi-context layout:

```
/
├── GLOSSARY-MAP.md
├── docs/adr/                  # System-wide decisions
├── apps/
│   └── <app>/
│       ├── GLOSSARY.md
│       └── docs/adr/          # App-specific decisions
└── packages/
    └── <package>/
        ├── GLOSSARY.md
        └── docs/adr/          # Package-specific decisions
```

## Use glossary terms

When output names a domain concept in an issue title, proposal, hypothesis, or test, use the term defined in the relevant `GLOSSARY.md`. Do not replace it with a synonym that the glossary rejects.

If the glossary does not define the concept, reconsider whether the term belongs to the project. If it exposes a real gap, record it for `/domain-modeling`.

## Flag ADR conflicts

If proposed work contradicts an ADR, state the conflict rather than silently overriding it:

> Contradicts ADR-0007 (event-sourced orders), but may be worth reopening because...
