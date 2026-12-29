# fix-lane-five-edge-cases-2026-12-29-yrxc — database changes

Iteration `fix-lane-five-edge-cases-2026-12-29-yrxc` · MODE initial (Baseline `none`, [LF1](decisions.md)) · Intake mode `brief` ·
Intake hash `dd8ce4b3d9cf` · 2026-12-29.

| NEW | CHANGED | REMOVED |
| --- | --- | --- |
| 0 | 0 | 1 |

| # | Table | Index | Before | After | Why |
| --- | --- | --- | --- | --- | --- |
| DB-1 | `app.medicines` | `idx_medicines_organization_low` | partial on `quantity <= min_stock` | dropped (`20261229091530_drop_medicines_low_stock_index.sql`) | [LF20](decisions.md) |

No table, column or policy changes.

## Data repair

One migration ([LF15](decisions.md)), between `NO FORCE` and `FORCE ROW LEVEL SECURITY` in one transaction:

| Migration | Repairs |
| --- | --- |
| `20261229091500_repair_stock_in_deleted_medicines.sql` | bug 55: goods received for a deleted medicine sold loose, counted as packs · a deleted medicine that holds stock comes back to the list · reports a delivery it cannot count ([LF21](decisions.md)) |

## Overview

```mermaid
erDiagram
  medicine["medicine · EXISTING · app.medicines"]
  medicine_batch["medicine_batch · EXISTING · app.medicine_batches"]
  manufacturer["manufacturer · EXISTING · app.manufacturers"]
  supplier["supplier · EXISTING · app.suppliers"]
  medicine ||--o{ medicine_batch : "holds"
  manufacturer |o--o{ medicine : "makes"
  supplier |o--o{ medicine_batch : "sold"
```
