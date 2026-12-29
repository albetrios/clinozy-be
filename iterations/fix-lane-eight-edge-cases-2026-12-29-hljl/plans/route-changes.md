# fix-lane-eight-edge-cases-2026-12-29-hljl — route changes

Iteration `fix-lane-eight-edge-cases-2026-12-29-hljl` · MODE initial (Baseline `none`, [LE1](decisions.md)) · Intake mode `brief` ·
Intake hash `80a755a61329` · 2026-12-29.

| Area | NEW | CHANGED | REMOVED |
| --- | --- | --- | --- |
| Clinic stock | 0 | 3 | 0 |
| Medical store | 0 | 7 | 0 |

| # | Change | Method | Path | Access | Operation | Source | Built |
| --- | --- | --- | --- | --- | --- | --- | --- |
| RC-1 | CHANGED — takes `measure_quantity` in place of `quantity`; amounts to nine decimals in the answer | POST | `/api/v1/app/stock-items/{stock_item_id}/movements` | stock · update | use, receive or adjust an item | `BRIEF.md:11` | as proposed ([AS-BUILT](../AS-BUILT.md)) |
| RC-2 | CHANGED — receives what the delete took | POST | `/api/v1/app/stock-purchases/{stock_purchase_id}/restore` | stock · delete | undo a delete | `BRIEF.md:10` | as proposed ([AS-BUILT](../AS-BUILT.md)) |
| RC-3 | CHANGED — the same new item twice at once is one | POST | `/api/v1/app/stock-purchases` | stock · create | record a purchase | `BRIEF.md:13` | as proposed ([AS-BUILT](../AS-BUILT.md)) |
| RC-4 | CHANGED — the same new medicine twice at once is one; a line over 9999 packs with its free ones is refused | POST | `/api/v1/app/medical-purchase-orders` | medicine · create | order from a supplier | `BRIEF.md:9, 13` | as proposed ([AS-BUILT](../AS-BUILT.md)) |
| RC-5 | CHANGED — as RC-4 | PATCH | `/api/v1/app/medical-purchase-orders/{medical_purchase_order_id}` | medicine · update | change an order | `BRIEF.md:9, 13` | as proposed ([AS-BUILT](../AS-BUILT.md)) |
| RC-6 | CHANGED — free packs alone are received; a batch takes 9999 packs | POST | `/api/v1/app/medical-purchase-orders/{medical_purchase_order_id}/receive` | medicine · update | receive goods | `BRIEF.md:8, 9` | as proposed ([AS-BUILT](../AS-BUILT.md)) |
| RC-7 | CHANGED — a batch takes 9999 packs' worth of units | POST | `/api/v1/app/medicines` | medicine · create | add a medicine | `BRIEF.md:9` | as proposed ([AS-BUILT](../AS-BUILT.md)) |
| RC-8 | CHANGED — as RC-7 | PATCH | `/api/v1/app/medicines/{medicine_id}` | medicine · update | change a medicine | `BRIEF.md:9` | as proposed ([AS-BUILT](../AS-BUILT.md)) |
| RC-9 | CHANGED — the running share; a return of ₹0 has no credit note | POST | `/api/v1/app/medical-sales/{medical_sale_id}/returns` | payment · delete | return from a patient | `BRIEF.md:7, 14` | as proposed ([AS-BUILT](../AS-BUILT.md)) |
| RC-10 | CHANGED — takes as many units as the batch holds | POST | `/api/v1/app/suppliers/{supplier_id}/credits` | medicine · update | return expiring stock | `BRIEF.md:9` | with the review fixes ([AS-BUILT](../AS-BUILT.md), LE20) |

## Before → after

| # | Route | What changes | Before | After | Why |
| --- | --- | --- | --- | --- | --- |
| RC-1 | stock movement | input, output | an amount in units with three decimals | that, or an amount in the measure; the answer to nine decimals | LE10, LE11 |
| RC-2 | purchase restore | behaviour | every line comes in again | what the delete took back | LE12 |
| RC-3 – RC-5 | purchase and order saves | behaviour | a server error for the second save of a new name | both saved, one record | LE13 |
| RC-4, RC-5 | order saves | behaviour | a line that no batch can hold is saved | refused on `free_quantity` | LE8 |
| RC-6 | receive goods | behaviour | free packs alone, and over 9999 units, are refused | received | LE6, LE7 |
| RC-7, RC-8 | medicine saves | input | a batch of at most 9999 units | 9999 packs' worth | LE7 |
| RC-9 | sale return | behaviour, output | each return rounded alone; ₹0 is refused | adds up to the line; ₹0 is taken, `invoice_credit_note_id` null | LE4, LE5 |
| RC-10 | supplier credit | input | at most 9999 units | what the batch holds | LE20 |
