---
id: refund-estimate
type: feature
title: Estimate a refund
status: approved
owners: [Payments]
capabilities: [product]
relationships:
  - type: implements
    target: refund-limit
---

The estimate shown before submission uses the [remaining balance](app:src/refund.ts#remainingBalance).
