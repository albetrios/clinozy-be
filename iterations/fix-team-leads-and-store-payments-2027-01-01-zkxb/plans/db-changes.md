# fix-team-leads-and-store-payments-2027-01-01-zkxb — database changes

Iteration `fix-team-leads-and-store-payments-2027-01-01-zkxb` · MODE initial (Baseline `none`, [TL1](decisions.md)) · Intake mode `brief` ·
Intake hash `bb0506cfcb89` · 2027-01-01.

| NEW | CHANGED | REMOVED |
| --- | --- | --- |
| 0 | 0 | 0 |

None. Bug 192 reads existing links ([TL3](decisions.md)): a payment's pending credit, the credit's invoice, the invoice's type —
by the key of `pending_credits` and `idx_pending_credits_invoice_id`. No backfill; old payments appear as they are.

## Overview

```mermaid
erDiagram
  payment["payment · EXISTING · app.payments"]
  pending_credit["pending_credit · EXISTING · app.pending_credits"]
  invoice["invoice · EXISTING · app.invoices"]
  pending_credit ||--o{ payment : "is settled by"
  invoice ||--o{ pending_credit : "leaves"
```
