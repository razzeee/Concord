# Coding standards

These judgement rules guide `/code-review` on the Standards axis and feature-complete self-checks. Tooling and CI handle mechanical checks such as formatting, linting, and typechecking.

If a rule here conflicts with the task in front of you, state the conflict clearly and get maintainer sign-off before breaking it.

## Taste

- Keep complexity in adapter modules so `packages/policy` and orchestration stay readable and `apps/web` stays focused on presentation and interaction.
- When reviewing an integration, identify the existing provider interface. Keep host-specific behavior in adapters. Check each supported provider, including what the caller sees when a capability is unavailable.
- Review agent tool names, descriptions and defaults against the domain glossary. Check that "track this bug" defaults to a Concord Story and "report this upstream" selects a Forge issue.
- Narrow and type third-party SDK state directly at the adapter boundary using exported SDK types and runtime checks instead of casting through `unknown` or `Record<string, unknown>`. Loose casts hide field-name mismatches and shape errors, such as array versus record assumptions in `pi-durable`.
- Derive TypeScript types from Zod schemas and inference instead of duplicating types manually.
- Keep shadcn and UI SDK styling inside `apps/web/src/components/ui` instead of restyling components at call sites.
- Default to no comments. Write a 1 to 4 line comment only for a constraint, external quirk, or invariant the code cannot show.
- Use React effects only to synchronize with external systems. Derive state in render and act in event handlers.
- Use finite or transition-based animations instead of continuous repaint loops that spike GPU usage on high-refresh displays.

## Testing

- Use Vitest tables for small sets of decisions. Prefer TanStack Oracles when the order of actions can change the outcome. Compare observations after each action with an independent rule.
- Test transaction guarantees against disposable PostgreSQL. If a guarantee depends on a race that existing tests miss, add a test that pauses one operation while another reaches the competing step. Keep generated histories sequential for reliable replay.
- For each new oracle, temporarily introduce a relevant fault during development. Record the replay seed and shortest failing sequence, restore the original behavior, and verify the test passes. Report suite timings before and after adding the oracle.
- If an oracle finds a product bug, keep the shortest reproduction locally and report it separately. Agree on the expected behavior before changing production code.

## Check every area

Before calling a feature change done, verify every area that applies:

- Put shared wire schemas in `packages/contracts` instead of duplicating request or response shapes across apps.
- Reflect server-side `packages/policy` permissions and capability gates in the web UI.
- Check primary views, workspace and account settings, the `⌘K` command palette, and both desktop and narrow-screen layouts.
- Provide a reversible path and visible status for every state change, such as enabling and disabling a capability, linking and unlinking, archiving and restoring, or retrying failed provisioning and jobs.
- Make background `pg-boss` jobs in `apps/worker` fail visibly with a clear recovery or retry path instead of silently skipping work.
- Check whether the change makes existing documentation inaccurate, and follow [Documentation](#documentation).

## Documentation

Most code changes need no documentation update. Agents can read the code.

- Document architectural decisions, cross-component constraints, and non-obvious operational traps. Before adding a paragraph, ask what a maintainer would get wrong without it. If reading the source answers the question, leave it out.
- Leave fields, methods, constants, and file catalogs to types, schemas, and tests instead of listing them in prose where they will drift.
- Put local reasoning in a short nearby code comment. Put cross-boundary reasoning in a documentation file or ADR and link to the source instead of copying it.
- When a documented decision or constraint changes, rewrite or remove the affected text instead of appending a second account.
