# fix-stock-checks-and-typed-numbers-2026-12-30-tmic — database changes

Iteration `fix-stock-checks-and-typed-numbers-2026-12-30-tmic` · MODE initial (Baseline `none`, [SN1](decisions.md)) · Intake mode `brief` ·
Intake hash `4eca1f3fa7fe` · 2026-12-30.

| NEW | CHANGED | REMOVED |
| --- | --- | --- |
| 0 | 0 | 0 |

No table or field changes.

## Overview

```mermaid
erDiagram
  stock_item["stock_item · EXISTING · app.stock_items"]
  stock_item_movement["stock_item_movement · EXISTING · app.stock_item_movements"]
  stock_count["stock_count · EXISTING · app.stock_counts"]
  stock_purchase["stock_purchase · EXISTING · app.stock_purchases"]
  stock_vendor["stock_vendor · EXISTING · app.stock_vendors"]
  stock_item ||--o{ stock_item_movement : "moves by"
  stock_count ||--o{ stock_item_movement : "adjusts by"
  stock_vendor ||--o{ stock_purchase : "bills"
```
