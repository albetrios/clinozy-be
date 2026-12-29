# fix-medicine-stock-returns-2026-12-29-kqul — database changes

Iteration `fix-medicine-stock-returns-2026-12-29-kqul` · MODE initial (Baseline `none`, [MS1](decisions.md)) · Intake mode `brief` ·
Intake hash `5c139cd64a4d` · 2026-12-29.

| NEW | CHANGED | REMOVED |
| --- | --- | --- |
| 0 | 1 | 0 |

| # | Table | Column | Before | After | Why |
| --- | --- | --- | --- | --- | --- |
| DB-1 | `app.supplier_credits` | `units_per_pack` | — | number, optional — the medicine's units per pack when the stock went back | [MS12](decisions.md) |

RLS: the table is already FORCE RLS with its organization policy; a new column changes nothing.

## Data repair

| What | Rule |
| --- | --- |
| Batch rates | the batch's last received line was "GST on top" and the batch still has that line's bare rate: the GST is added ([MS13](decisions.md)) |
| Supplier prices | the same, by the supplier's last received line of the medicine; a medicine typed on an order not yet received: by that order's line |
| Units of past credits | the medicine's units per pack; 1 where the credit's rate equals the whole pack's |
| Receipts the old release writes during the update | completed in the same way by a temporary trigger ([MS14](decisions.md)) |

## Overview

```mermaid
erDiagram
  medicine_batch["medicine_batch · EXISTING · app.medicine_batches"]
  medical_purchase_order["medical_purchase_order · EXISTING · app.medical_purchase_orders"]
  supplier_credit["supplier_credit · CHANGED · app.supplier_credits"]
  medical_purchase_order ||--o{ medicine_batch : "is received into"
  medicine_batch ||--o{ supplier_credit : "is returned through"
```

## Stage 1 — supplier_credit

**Holds** stock sent back to a supplier, owed back · **Table** `app.supplier_credits` · **Sources** `BRIEF.md:9` ·
**Added** `units_per_pack` · **Open** none.

```mermaid
erDiagram
  supplier_credit["supplier_credit · CHANGED · app.supplier_credits"] {
    id id PK
    id medicine_id FK
    number quantity
    number units_per_pack "ADDED"
  }
```
