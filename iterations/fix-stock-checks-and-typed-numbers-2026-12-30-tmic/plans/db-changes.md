# fix-stock-checks-and-typed-numbers-2026-12-30-tmic — database changes

Iteration `fix-stock-checks-and-typed-numbers-2026-12-30-tmic` · MODE initial (Baseline `none`, [SN1](decisions.md)) · Intake mode `brief` ·
Intake hash `4eca1f3fa7fe` · 2026-12-30.

| NEW | CHANGED | REMOVED |
| --- | --- | --- |
| 0 | 1 | 0 |

One field, added during the build ([SN13](decisions.md)), and the trigger `trg_stock_items_quantity_version` (function
`app.fn_count_stock_item_quantity_version`) that counts it up with every change of the balance ([SN17](decisions.md)).

## Overview

```mermaid
erDiagram
  stock_item["stock_item · CHANGED · app.stock_items"]
  stock_item_movement["stock_item_movement · EXISTING · app.stock_item_movements"]
  stock_count["stock_count · EXISTING · app.stock_counts"]
  stock_purchase["stock_purchase · EXISTING · app.stock_purchases"]
  stock_vendor["stock_vendor · EXISTING · app.stock_vendors"]
  stock_item ||--o{ stock_item_movement : "moves by"
  stock_count ||--o{ stock_item_movement : "adjusts by"
  stock_vendor ||--o{ stock_purchase : "bills"
```

## Before → after

| Table | What changes | Before | After | Why |
| --- | --- | --- | --- | --- |
| `app.stock_items` | field `quantity_version` | — | how many times the balance was moved | SN13 |

### stock_item

**Holds** what is left of one consumable · **Table** `app.stock_items` · **Sources** `BRIEF.md:7` · **Added** `quantity_version` · **Open** none.

```mermaid
erDiagram
  stock_item["stock_item · CHANGED · app.stock_items"] {
    id id PK
    number quantity
    number quantity_version "ADDED"
  }
```
