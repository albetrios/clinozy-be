# fix-medicine-stock-returns-2026-12-29-kqul — route changes

Iteration `fix-medicine-stock-returns-2026-12-29-kqul` · MODE initial (Baseline `none`, [MS1](decisions.md)) · Intake mode `brief` ·
Intake hash `5c139cd64a4d` · 2026-12-29.

| Area | NEW | CHANGED | REMOVED |
| --- | --- | --- | --- |
| Supplier credits | 0 | 5 | 0 |
| Purchase orders | 0 | 3 | 0 |

## Supplier credits

| # | Change | Method | Path | Access | Operation | Source | Built |
| --- | --- | --- | --- | --- | --- | --- | --- |
| RC-1 | CHANGED — priced by the supplier's price or an asked one; the amount shown is checked | POST | `/api/v1/app/suppliers/{supplier_id}/credits` | medicine · update | return stock | `BRIEF.md:5` | as proposed ([AS-BUILT](../AS-BUILT.md)) |
| RC-2 | CHANGED — answers the units per pack | GET | `/api/v1/app/suppliers/{supplier_id}/credits` | medicine · read | a supplier's credits | `BRIEF.md:9` | as proposed ([AS-BUILT](../AS-BUILT.md)) |
| RC-3 | CHANGED — answers the units per pack | GET | `/api/v1/app/supplier-credits` | medicine · read | all credits | `BRIEF.md:9` | as proposed ([AS-BUILT](../AS-BUILT.md)) |
| RC-4 | CHANGED — answers the units per pack | GET, POST | the credit's own read and its restore | as today | one credit | `BRIEF.md:9` | as proposed ([AS-BUILT](../AS-BUILT.md)) |

## Purchase orders

| # | Change | Method | Path | Access | Operation | Source | Built |
| --- | --- | --- | --- | --- | --- | --- | --- |
| RC-5 | CHANGED — refuses an order changed since; an extra item takes the order's GST; rates kept with GST | POST | `/api/v1/app/medical-purchase-orders/{medical_purchase_order_id}/receive` | medicine · update | receive goods | `BRIEF.md:6–8` | as proposed ([AS-BUILT](../AS-BUILT.md)) |
| RC-6 | CHANGED — a medicine typed on the order gets its price with GST | POST, PATCH | `/api/v1/app/medical-purchase-orders` and `…/{medical_purchase_order_id}` | as today | create, change an order | `BRIEF.md:6` | as proposed ([AS-BUILT](../AS-BUILT.md)) |

## Before → after

| # | Route | What changes | Before | After | Why |
| --- | --- | --- | --- | --- | --- |
| RC-1 | return stock | input, behaviour | no rate on the batch: ₹0 | the supplier's price; else `pack_rate`, else refused; `expected_amount` checked | MS8, MS9 |
| RC-2 – RC-4 | credits | output | a bare count | the count and `units_per_pack` | MS12 |
| RC-5 | receive | input, behaviour | a code for a changed order; extras inclusive; bare rates | `expected_updated_at`, refused as changed; the order's GST; rates with GST | MS7, MS10, MS11 |
| RC-6 | order | behaviour | a typed medicine's price without the GST on top | with it | MS7 |
