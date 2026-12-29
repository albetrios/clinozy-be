# Clinozy API — final routes, sub-domain by sub-domain (fix-lane-eight-edge-cases-2026-12-29-hljl)

**Route review final — 2026-12-29.** Every sub-domain is confirmed ([LE16](decisions.md)); the frontend may kick off on these routes.

Started from `main` at `b22efe0` on branch `fix/lane-eight-edge-cases`. Shaped by
[`routes-final-template.md`](../../../docs/design-workflow/process/routes-final-template.md). Paths are under `/api/v1/app`.

## Sub-domains (in build order)

| # | Sub-domain | Folder (`src/domains/app/sub-domains/…`) | Routes | Builds on | Status |
| --- | --- | --- | --- | --- | --- |
| 1 | Medical store — orders, medicines, sales | `medical/` | 0 new, 7 changed | credit notes | **final (rev 1, confirmed 2026-12-29)** |
| 2 | Clinic stock — movements, purchases | `stock/` | 0 new, 3 changed | — | **final (rev 1, confirmed 2026-12-29)** |

App total: **0 routes added, 0 removed**; one optional request field, one answer field that may now be null; no permission changes.

---

## 1. Medical store — final (rev 1, confirmed 2026-12-29)

### 1.1 Decisions

LE4–LE9, LE13, LE18–LE21, LE23 in [decisions.md](decisions.md).

### 1.2 Open questions

None blocking; AMBER defaults LE8, LE9.

### 1.3 Tables and relations

DB-3, DB-4 in [db-changes.md](db-changes.md).

### 1.4 Permissions

Unchanged.

### 1.5 Common to every route

As today: Bearer, `200` with `{ data, meta }`, `204` on delete.

### 1.6 Objects returned

A sale's `returns[].invoice_credit_note_id` is null when that return gave nothing back.

### 1.7 Routes

| # | Method | Path | Purpose | Gate | Idem |
| --- | --- | --- | --- | --- | --- |
| 1 | POST | `/medical-purchase-orders` | Order **(changed: new names, the line's packs)** | `medicine:create` | as today |
| 2 | PATCH | `/medical-purchase-orders/{medical_purchase_order_id}` | Change an order **(changed: as 1)** | `medicine:update` | as today |
| 3 | POST | `/medical-purchase-orders/{medical_purchase_order_id}/receive` | Receive goods **(changed: free packs alone, the batch's limit)** | `medicine:update` | as today |
| 4 | POST | `/medicines` | Add a medicine **(changed: the batch's limit)** | `medicine:create` | as today |
| 5 | PATCH | `/medicines/{medicine_id}` | Change a medicine **(changed: as 4)** | `medicine:update` | as today |
| 6 | POST | `/medical-sales/{medical_sale_id}/returns` | Return from a patient **(changed: the refund, ₹0)** | `payment:delete` | as today |
| 7 | POST | `/suppliers/{supplier_id}/credits` | Return expiring stock **(changed: up to what the batch holds)** | `medicine:update` | as today |

### 1.8 Request details

A batch's `quantity` is in units, 0 to 9999 × the medicine's `units_per_pack`.

### 1.9 Errors

| Route | Status | When |
| --- | --- | --- |
| 1, 2, 3 | 400 `items` | a line's packs and free packs — on 1 and 2 a medicine's over all its lines — come to more than 9999 |
| 3 | 400 `items` | nothing came: every line unticked, or 0 and 0 |
| 5 | 409 `record_already_exists` | a batch's new number is taken, one a delivery adds at this moment included |
| 3, 4, 5 | 409 `batch_full` | the batch would hold more than 9999 packs |

### 1.10 Rules worth knowing

- What came is counted in packs, never in money.
- The returns of a sale's lines add up to exactly their amounts.
- A name typed as new is the live medicine of that name, one saved at this moment included; so is a batch number.

### 1.11 Code changes

| # | Change |
| --- | --- |
| BC1 | `base-record.repository.ts`: `findOrInsert`, the row a save names by its text |
| BC2 | `medical-purchase-orders.rules.ts`, `.dto.ts`: received lines counted, new names, the line's packs |
| BC3 | `medicines.repository.ts`, `.constants.ts`, `.dto.ts`, `.schema.ts`: the batch's limit in packs; a batch number taken meanwhile |
| BC4 | `medical-sales.rules.ts`, `.repository.ts`, `.schema.ts`: the running share; a return without a credit note |

### 1.12 Nested sub-domains

None.

---

## 2. Clinic stock — final (rev 1, confirmed 2026-12-29)

### 2.1 Decisions

LE10–LE14, LE22, LE24.

### 2.2 Open questions

None blocking; AMBER default LE11.

### 2.3 Tables and relations

DB-1, DB-2 in [db-changes.md](db-changes.md).

### 2.4 Permissions · 2.5 Common

Unchanged.

### 2.6 Objects returned

An item's `quantity` and a movement's `quantity_change` and `quantity_after` carry up to nine decimals.

### 2.7 Routes

| # | Method | Path | Purpose | Gate | Idem |
| --- | --- | --- | --- | --- | --- |
| 1 | POST | `/stock-items/{stock_item_id}/movements` | Move stock **(changed: `measure_quantity`)** | `stock_item:update` | as today |
| 2 | POST | `/stock-purchases` | Record a purchase **(changed: new names)** | `stock_item:create` | as today |
| 3 | POST | `/stock-purchases/{stock_purchase_id}/restore` | Undo a delete **(changed: what the delete took)** | `stock_item:delete` | as today |

### 2.8 Request details

| Route | Field | Type | Notes |
| --- | --- | --- | --- |
| 1 | `measure_quantity` | number, up to three decimals | in the item's measure; exactly one of it and `quantity`; every type, `adjust` included |

### 2.9 Errors

| Route | Status | When |
| --- | --- | --- |
| 1 | 400 `measure_quantity` | both amounts, or an item without `size_per_unit` |
| 3 | 409 `record_restore_conflict` | a stock item it would receive was deleted |
| 1 | 409 `not_enough_stock` | below zero; names what is left in the measure when the amount was in it |

### 2.10 Rules worth knowing

- An amount in the measure is worked out in the measure, on the item's locked row; an item's changes always add up to its balance.
- An undo leaves the stock as it was before what it undoes.

### 2.11 Code changes

| # | Change |
| --- | --- |
| BC5 | `stock-items.repository.ts`: `moveQuantity` takes a `StockMove` and answers the change and the balance |
| BC6 | `stock-item-movements.dto.ts`, `.rules.ts`, `.ledger.ts`: `measure_quantity` |
| BC7 | `stock-purchases.rules.ts`, `stock-item-movements.repository.ts`: the restore; new names through BC1 |
