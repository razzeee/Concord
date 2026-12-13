# Agents and Workbench glossary

Agents and Workbench cover interactive and scheduled AI work inside a workspace, from unattended triggers to human-reviewed outcomes.

## Language

**Workbench thread**:
A collaborative agent session in a workspace with its own conversation history and isolated working copy.
_Avoid_: Chat, agent job, analysis session

**Structured question**:
A question an agent asks a participant to answer explicitly in a **Workbench thread**. The question and the participant’s submitted answer form one exchange; options offered but not selected are not part of the answer.

**Schedule**:
A workspace-scoped recurring or one-off timing definition that triggers AI work in a **Workbench thread**.
_Avoid_: Automation, cron job, scheduled task

**Run**:
A single triggered execution of a **Schedule**, linked to the **Workbench thread** it creates and runs.
_Avoid_: Job, execution, instance

**Runner**:
An execution resource that advertises the operations it can perform. Its owner manages availability and grants access.

**Personal runner**:
A **Runner** owned by an individual.

**Organization runner**:
A **Runner** owned by a Concord organization independently of the person who registered it.

**Instance runner**:
A **Runner** managed by the installation operator. Availability can cover the whole installation or selected participants.

**Runner pool**:
A group of **Runners** eligible for work with particular capability requirements.

## Workbench files

Workbench implementation files are outside any `workbench/` directory:

- `packages/agents/src/interactive.ts` contains the Pi Durable interactive runtime and view normalization.
- `apps/api/src/interactive-workbench.ts` contains session handle lifecycles, worktrees, and TTL eviction.
- `apps/api/src/platform-extensions.ts` defines the Workbench HTTP, SSE, fork, and permission routes.
