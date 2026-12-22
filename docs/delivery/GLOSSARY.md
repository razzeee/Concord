# Delivery

In Delivery, teams track Story implementation and review proposed changes to the application or its canonical context.

## Language

**Delivery status**:
The shared implementation progress of a published [**Story**](../../packages/context/GLOSSARY.md#language). It applies only to Stories and is independent of **Artifact status** and **Story owner**.

**Not started**:
The initial **Delivery status** of a published **Story**, regardless of approval or assignment.
_Avoid_: Ready

**In progress**:
The **Delivery status** of a **Story** whose implementation has started or resumed. Work can take place inside or outside a **Workbench thread**.

**In review**:
The **Delivery status** of a **Story** whose implementation is ready for review or under review, with or without a pull request. A draft pull request alone does not establish readiness for review.
_Avoid_: Review of the Story's product intent

**Done**:
The **Delivery status** that records completed implementation of a specific published revision of a **Story**. Deployment, verification against **Acceptance criteria** and acceptance by the product owner are separate decisions.

**Reopen**:
Resume implementation of a **Story** previously marked **Done**. The **Story** returns to **In progress** and retains its Assignees and **Delivery history**.

**Assignee**:
A workspace member responsible for implementing a **Story**, identified by the ActivityPub [**Handle**](../workspace-access/GLOSSARY.md#language) of their **Personal identity**. A **Story** can have several Assignees, and assignment grants no additional permissions.

**Delivery history**:
The record of changes to a **Story**'s **Delivery status** and Assignees, including who made each change or which event triggered it.

**Story board**:
A Kanban view of the workspace's published Stories grouped by **Delivery status**.

**Priority**:
The relative order the team gives Stories with the same **Delivery status**. The **Story board** and the Stories list share this order.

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
