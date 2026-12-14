# Local ticket completion

Record the full integration commit at assignment. Pass it to the agent as `integration_base`. The agent ends its final message with one JSON object. Use the ticket number as written in the filename and full commit hashes.

```json
{
  "feature": "example",
  "ticket": "03",
  "status": "completed",
  "commit": "<worktree HEAD>",
  "integration_base": "<assigned SHA>",
  "migrations": ["0003_example.sql"],
  "checks": { "passed": ["pnpm test"], "skipped": [] },
  "evidence": ["The second submission returned 409 and left one row."],
  "remaining_blockers": [],
  "working_tree": "clean"
}
```

List changed SQL filenames in Git diff order against the assigned base. Use `[]` for none. Name skipped checks and their reasons. Include observations or artifact paths for each criterion. Commit the completed checklist and status on the implementation branch for the merger to verify. For partial work keep `ready-for-agent` in the tracker and report, and list the remaining blockers.

Save the JSON outside the checkout. Run this in the reporting worktree with the feature, ticket and base from the assignment:

```sh
pnpm tickets:report <feature> <ticket> <base-sha> [implementation-sha] < "$report"
```

For a merger, supply the verified implementation SHA as the last argument. If validation fails or the report is missing, obtain a corrected report before accepting the result. Inspect the evidence yourself. The validator checks the checkout and ticket, not whether a claimed test actually ran.
