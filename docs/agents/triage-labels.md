# Triage labels

The skills use five canonical triage roles. For this local tracker, record the matching string in the issue file's `Status:` line.

| Label in mattpocock/skills | Status in this repo | Meaning                                        |
| -------------------------- | ------------------- | ---------------------------------------------- |
| `needs-triage`             | `needs-triage`      | A maintainer needs to evaluate the issue       |
| `needs-info`               | `needs-info`        | Waiting for more information from the reporter |
| `ready-for-agent`          | `ready-for-agent`   | Fully specified and ready for an AFK agent     |
| `ready-for-human`          | `ready-for-human`   | Requires human implementation                  |
| `wontfix`                  | `wontfix`           | Will not be actioned                           |

When a skill mentions a triage role, use the corresponding status string from this table.

After implementation, replace the triage role with `Status: completed` to remove the ticket from the ready queue.
