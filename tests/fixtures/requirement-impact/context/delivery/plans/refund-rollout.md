---
id: refund-rollout
type: plan
title: Roll out cumulative refunds
status: approved
owners: [Payments]
capabilities: [delivery]
relationships:
  - type: implements
    target: cumulative-limit
  - type: verified-by
    target: refund-receipt
---

Enable the cumulative limit after the acceptance check.
