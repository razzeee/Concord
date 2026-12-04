---
id: cumulative-limit
type: decision
title: Enforce a cumulative limit
status: approved
owners: [Payments]
capabilities: [product]
relationships:
  - type: depends-on
    target: partial-refunds
  - type: depends-on
    target: refund-rollout
---

Use the remaining payment balance when checking a refund.
