# How can contributors propose document and design changes without Git access?

Type: research
Status: resolved
Blocked by: 05, 06

## Question

What can Concord's current draft and publication workflows and Penpot 2.19.5 support for a contributor with no Git account? Trace a public Story edit and a design suggestion through isolated changes, visual comparison, review, conflict handling and attributed publication by an authorized maintainer. Identify where copies, snapshots or annotations are possible without granting access to the private source or changing the original.

## Answer

The [source review](https://github.com/razzeee/Concord/blob/8e9b0fecb7e64d99d4c23d0d48271208037d5b01/docs/research/2026-12-13-hosted-proposal-support.md) found that a Product editor can already draft a Story for another editor to publish. Nonmembers need a separate proposal against the public revision. Check that base against current content before creating a maintainer draft. Link the exact proposal version and contributor to the review decision and publication result.

A reviewed image can support annotations. Editable proposals need a separate sanitized file with isolated permissions. Duplicating a Penpot file in place does not isolate it. Concord compares metadata rather than rendered changes. Penpot's internal update API cannot guarantee stale edit rejection. These findings come from source inspection, not a live trial.
