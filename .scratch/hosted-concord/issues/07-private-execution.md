# 07: What stays on a personal runner?

Type: grilling
Status: resolved
Blocked by: 01

## Question

Which operations work without a personal runner, and which require one in private execution mode? Trace source, diffs, prompts, tool output, credentials and journals across the machine, hosted service and model provider. Decide how to preserve KVM isolation and what stops on disconnection or revocation.

## Answer

Use [standard execution](https://github.com/razzeee/Concord-context/blob/main/context/product/decisions/runner-execution.md) for the pilot. Defer private execution. Runners retain working copies, local credentials and execution journals. Concord retains authorized collaboration history and indexes. Runners call model providers directly and synchronize sanitized events for AgentsView.

Personal, organization and instance runners share one execution protocol. Existing configured runners remain usable without pairing again. Keep platform operations independent of optional compute allowances. Stop new work on revocation and reconcile uncertain launches on the original runner before any handover.
