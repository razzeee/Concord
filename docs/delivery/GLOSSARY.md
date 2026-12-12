# Delivery

In Delivery, reviewers inspect proposed changes to the application or its canonical context.

## Language

**Forge issue**:
An item in an external repository's issue tracker. Link it to a [Story](../../packages/context/GLOSSARY.md) for external collaboration. The Story owns the user outcome and acceptance criteria.
_Avoid_: Story, internal backlog item

**PR code-review finding**:
A concern about a change in a pull request. Resolving a finding does not merge the change or publish canonical context.
_Avoid_: Story review finding, fix request

**Recheck**:
A review of an earlier **PR code-review finding** at a later commit. The reviewer reads the verdict and reason and decides whether to close the finding.
_Avoid_: Closure, merge approval

## Code navigation

For repository operations, start at the [Git forge provider registry](../../packages/git/src/index.ts). It selects the provider, repository operations and webhook adapter for each host.
