# Agents and Workbench glossary

Agents and Workbench cover interactive and scheduled AI work inside a workspace, from unattended triggers to human-reviewed outcomes.

## Language

**Workbench thread**:
A collaborative agent session in a workspace with its own conversation history and isolated working copy.
_Avoid_: Chat, agent job, analysis session

**Schedule**:
A workspace-scoped recurring or one-off timing definition that triggers AI work in a **Workbench thread**.
_Avoid_: Automation, cron job, scheduled task

**Run**:
A single triggered execution of a **Schedule**, linked to the **Workbench thread** it creates and runs.
_Avoid_: Job, execution, instance
