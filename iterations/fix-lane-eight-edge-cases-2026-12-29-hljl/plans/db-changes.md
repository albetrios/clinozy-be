# fix-lane-eight-edge-cases-2026-12-29-hljl — database changes

Iteration `fix-lane-eight-edge-cases-2026-12-29-hljl` · MODE initial (Baseline `none`, [LE1](decisions.md)) · Intake mode `brief` ·
Intake hash `80a755a61329` · 2026-12-29.

| NEW | CHANGED | REMOVED |
| --- | --- | --- |
| 0 | 4 | 0 |

| # | Table | Column | Before | After | Why |
| --- | --- | --- | --- | --- | --- |
| DB-1 | `app.stock_items` | `quantity` | three decimals | nine decimals | [LE10](decisions.md) |
| DB-2 | `app.stock_item_movements` | `quantity_change`, `quantity_after` | three decimals | nine decimals | [LE10](decisions.md) |
| DB-3 | `app.medicine_batches` | `quantity` | at most 9999 units | at most 9999 packs of the largest pack (9,999,000 units); the write checks its own medicine's pack | [LE7](decisions.md) |
| DB-4 | `app.medical_sale_returns` | `invoice_credit_note_id`, `amount` | always a credit note, above 0 | none exactly when the amount is 0 | [LE5](decisions.md) |

RLS: the four tables are already FORCE RLS with their organization policies; nothing changes.

## Data repair

| Migration | Does |
| --- | --- |
| `20261229053000_stock_exact_amounts_and_big_batches.sql` | DB-1 – DB-4 |
| `20261229053100_repair_stock_rests_and_double_receipts.sql` | bug 59: reverts a receipt an undo added twice · bug 60: gives rounded amounts since the last count their exact part back ([LE14](decisions.md)) |

## Overview

```mermaid
erDiagram
  stock_item["stock_item · CHANGED · app.stock_items"]
  stock_item_movement["stock_item_movement · CHANGED · app.stock_item_movements"]
  medicine["medicine · EXISTING · app.medicines"]
  medicine_batch["medicine_batch · CHANGED · app.medicine_batches"]
  medical_sale_return["medical_sale_return · CHANGED · app.medical_sale_returns"]
  medical_sale["medical_sale · EXISTING · app.medical_sales"]
  stock_item ||--o{ stock_item_movement : "is moved by"
  medicine ||--o{ medicine_batch : "is held in"
  medical_sale ||--o{ medical_sale_return : "is returned by"
```
