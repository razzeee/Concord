# Concord V1 release notes

## What teams can do

- Write and search Markdown product specs. Preview the Git diff, resolve conflicts, and publish directly or through review on the workspace's Git host.
- Link stories to Penpot boards. Compare retained snapshots and trace the effect of a requirement change through related artifacts. Concord can provision Penpot accounts and invite workspace members to the team.
- Browse indexed application files and symbols. Use Workbench threads to edit an isolated Git worktree, inspect diffs, and switch models between messages.
- Group Forgejo pull requests by story. Resolve PR code-review findings and update the story status when merging.
- Control access with workspace roles and capabilities. Concord records audit events and supports password login with Argon2 hashes and HTTP-only session cookies. Users can change their avatar and color scheme.
- Connect tools through OpenAPI and the MCP server. Enable AgentsView to sync transcripts. See [Integrations](integrations.md) for setup.

## Reference deployment

The reference configuration runs on a single Linux host with Docker Compose 2.24.4 or newer. It includes the web app, API, worker, runner, PostgreSQL 19, and Forgejo. Penpot and AgentsView use optional Compose profiles. See [Run with Compose](../README.md#run-with-compose) for startup and [backup and recovery](reference-recovery.md) for the volumes and keys to keep.

| Resource | Minimum        | When running optional services                                          |
| -------- | -------------- | ----------------------------------------------------------------------- |
| CPU      | 4 virtual CPUs | Prefer 8 with Penpot and command sandboxes.                             |
| Memory   | 8 GB           | Prefer 16 GB with Penpot.                                               |
| Disk     | 40 GB SSD      | Allow space for pinned sources and up to three 1 GiB disks per command. |

## Execution limits

Live AI reviews require an enabled workspace or personal provider in **Agents & skills**. Concord encrypts provider keys with `REPOSITORY_ENCRYPTION_KEY`.

When a workspace has a context repository, **Agents & skills** saves shared skills there. **Sync lockfile** reads `skills-lock.json` from that repository first. In a workspace that requires review, merge the proposed change on the Git host to activate it. Runs read instructions from both the context repository and the repository they use. If both define a skill with the same ID, the run uses the latter repository's skill.

Workbench threads can use a pinned editing guest. With a base revision and local artifact storage, `request_command` freezes the worktree and submits the command for policy checks and approval. Later edits do not change the reviewed files.

Each approved command runs in a fresh QEMU/KVM guest on a [configured runner host](runner-host.md). Upgrades require a stopped, drained runner and its original journals. Historical receipts keep their original runtime identity. A network grant permits a bounded, one-use HTTPS `GET` to its approved destination. A secret grant supplies a sealed file for one command. Receipts and audit logs redact the secret.

V1 does not support horizontal worker scaling across hosts. Moving all Workbench file and process tools into Pi `RemoteExecutionEnv` guests remains open in [Issue #14](../.scratch/product-context-platform/issues/14-approve-execute-isolated-command.md). Reference-host qualification of network and secret enforcement and fresh-volume HTTPS soak tests also remain open.
