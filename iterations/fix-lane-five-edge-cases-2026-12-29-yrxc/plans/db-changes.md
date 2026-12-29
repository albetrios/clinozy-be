# fix-lane-five-edge-cases-2026-12-29-yrxc — database changes

Iteration `fix-lane-five-edge-cases-2026-12-29-yrxc` · MODE initial (Baseline `none`, [LF1](decisions.md)) · Intake mode `brief` ·
Intake hash `dd8ce4b3d9cf` · 2026-12-29.

| NEW | CHANGED | REMOVED |
| --- | --- | --- |
| 0 | 0 | 0 |

No table, column, index or policy changes.

## Data repair

One migration ([LF15](decisions.md)), between `NO FORCE` and `FORCE ROW LEVEL SECURITY` in one transaction:

| Migration | Repairs |
| --- | --- |
| `20261229065300_repair_stock_in_deleted_medicines.sql` | bug 55: goods received for a deleted medicine sold loose, counted as packs · a deleted medicine that holds stock comes back to the list |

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
