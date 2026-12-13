# How can runner history sync without duplicate execution or usage?

Type: research
Status: resolved
Blocked by: 07

## Question

Trace Pi Durable journals, command receipts and AgentsView exports. Which records must remain local, and how can sanitized conversation and usage events survive retries, disconnection and verified handover without replaying work or double-counting tokens and cost? Identify gaps in the current data.

## Answer

The [runner journal research](https://github.com/razzeee/Concord/blob/1f083a5a27c2d6ce42314b2658606cc4452c0df3/docs/research/2026-12-13-hosted-runner-journals.md) recommends keeping Pi Durable and both command journals on the runner. Verify recovery before handover. Retry delivery of sanitized events by stable ID until Concord durably acknowledges them. Never repeat execution to replace a lost acknowledgement.

Record each provider attempt before dispatch. Replace cumulative token and cost reports only with newer revisions for that attempt. Keep missing totals visibly incomplete. Build the workspace's AgentsView index from accepted events without adding checkpoints to pass totals. Current local exports do not prove hosted delivery. The research did not test live recovery or accounting.
