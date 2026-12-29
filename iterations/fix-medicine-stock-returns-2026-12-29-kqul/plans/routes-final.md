# Clinozy API — final routes, sub-domain by sub-domain (fix-medicine-stock-returns-2026-12-29-kqul)

**Route review final — 2026-12-29.** Every sub-domain is confirmed ([MS16](decisions.md)); the frontend may kick off on these routes.

Started from `main` at `b22efe0` on branch `fix/medicine-stock-returns`. Shaped by
[`routes-final-template.md`](../../../docs/design-workflow/process/routes-final-template.md). Paths are under `/api/v1/app`.

## Sub-domains (in build order)

| # | Sub-domain | Folder (`src/domains/app/sub-domains/…`) | Routes | Builds on | Status |
| --- | --- | --- | --- | --- | --- |
| 1 | Purchase orders | `medical/medical-purchase-orders/` | 0 new, 3 changed | medicines | **final (rev 1, confirmed 2026-12-29)** |
| 2 | Supplier credits | `medical/suppliers/supplier-credits/` | 0 new, 5 changed | medicines, purchase orders | **final (rev 1, confirmed 2026-12-29)** |

App total: **0 routes added, 0 removed**; no permission changes.

---

## 1. Purchase orders — final (rev 1, confirmed 2026-12-29)

### 1.1 Decisions

MS5–MS7, MS10, MS11, MS13, MS14, MS21–MS23 in [decisions.md](decisions.md).

### 1.2 Open questions

None.

### 1.3 Tables and relations

Unchanged. `medicine_batches.purchase_rate` and `medicine_supplier_prices.rate` hold a pack's cost **with GST**.

### 1.4 Permissions · 1.5 Common to every route · 1.6 Objects returned

Unchanged.

### 1.7 Routes

| # | Method | Path | Purpose | Gate | Idem |
| --- | --- | --- | --- | --- | --- |
| 1 | POST | `/medical-purchase-orders` | Create **(changed: a typed medicine's price)** | as today | as today |
| 2 | PATCH | `/medical-purchase-orders/{medical_purchase_order_id}` | Change **(changed: as 1)** | as today | as today |
| 3 | POST | `/medical-purchase-orders/{medical_purchase_order_id}/receive` | Receive goods **(changed)** | as today | as today |

### 1.8 Request details

| Route | Field | Rule |
| --- | --- | --- |
| 3 | `expected_updated_at` | optional; the order's `updated_at` as read — another one is refused |
| 3 | `items[].is_gst_inclusive` of a line without `id` | unless sent: the first ordered line's of that medicine, else on top when every ordered line is, else inside |
| 3 | `items[].gst_percent` of a line without `id` | the ordered line's of that medicine unless sent, else the medicine's |

### 1.9 Errors

| Route | Status | When |
| --- | --- | --- |
| 3 | 409 `transition_not_allowed` | already received — checked first, as today |
| 3 | 409 `record_changed` | changed since `expected_updated_at`, or an `items[].id` that is no longer a line (was a 400 with the id) |

### 1.10 Rules worth knowing

- The cost of a pack with GST on top = rate × (1 + GST ÷ 100), to the paisa.

### 1.11 Code changes

| # | Change |
| --- | --- |
| BC1 | `medicines.stock.ts`: the cost of a pack; `medical-purchase-orders.rules.ts`: used for the batch, the supplier's price, a typed medicine |
| BC2 | migration: rates corrected, the trigger for the old release |
| BC3 | `medical-purchase-orders.rules.ts`: an extra line's GST |
| BC4 | `medical-purchase-orders.dto.ts`, `.rules.ts`, the locale texts: the changed order |

### 1.12 Nested sub-domains

None.

---

## 2. Supplier credits — final (rev 1, confirmed 2026-12-29)

### 2.1 Decisions

MS4, MS8, MS9, MS12, MS18.

### 2.2 Open questions

None.

### 2.3 Tables and relations

`supplier_credits.units_per_pack smallint NULL` (1–1000) and `pack_rate numeric(12,2) NULL`, above 0 ([db-changes.md](db-changes.md) DB-1, DB-2).

### 2.4 Permissions · 2.5 Common to every route

Unchanged.

### 2.6 Objects returned

A credit gains `units_per_pack` (number): `quantity` counts units, this many to a pack.

### 2.7 Routes

| # | Method | Path | Purpose | Gate | Idem |
| --- | --- | --- | --- | --- | --- |
| 1 | POST | `/suppliers/{supplier_id}/credits` | Return stock **(changed)** | as today | as today |
| 2 | GET | `/suppliers/{supplier_id}/credits`, `/supplier-credits`, the credit's read | **(changed: output)** | as today | |
| 3 | POST | the credit's restore | **(changed: output)** | as today | as today |

### 2.8 Request details

| Route | Field | Rule |
| --- | --- | --- |
| 1 | `pack_rate` | optional, above 0: one pack's price with GST, used only when neither the batch nor the supplier has one |
| 1 | `expected_amount` | optional: the credit the form shows — another one is refused |

### 2.9 Errors

| Route | Status | When |
| --- | --- | --- |
| 1 | 400 `pack_rate` | no price on the batch, none of the supplier, none sent |
| 1 | 409 `record_changed` | the credit comes to another amount than `expected_amount` |

### 2.10 Rules worth knowing

- A price that leaves the return at ₹0 counts as none.
- The amount is the units' share of the pack's price, rounded once; `rate` is one unit's, for reading.

### 2.11 Code changes

| # | Change |
| --- | --- |
| BC5 | `supplier-credits.rules.ts`, `.dto.ts`, `medicines.repository.ts`: the price of a return |
| BC6 | `supplier-credits.schema.ts`, `.serializer.ts`, `.types.ts`, seed, migration: units per pack |
