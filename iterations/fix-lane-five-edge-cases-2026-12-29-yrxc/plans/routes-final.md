# Clinozy API — final routes, sub-domain by sub-domain (fix-lane-five-edge-cases-2026-12-29-yrxc)

**Route review final — 2026-12-29.** Every sub-domain is confirmed ([LF17](decisions.md)); the frontend may kick off on these routes.

Started from `main` at `4a6e322` on branch `fix/lane-five-edge-cases`. Shaped by
[`routes-final-template.md`](../../../docs/design-workflow/process/routes-final-template.md). Paths are under `/api/v1/app`.

## Sub-domains (in build order)

| # | Sub-domain | Folder (`src/domains/app/sub-domains/…`) | Routes | Builds on | Status |
| --- | --- | --- | --- | --- | --- |
| 1 | Medical — medicines, sales, purchases, supplier credits | `medical/medicines/`, `medical/medical-sales/`, `medical/medical-purchase-orders/`, `medical/suppliers/supplier-credits/` | 0 new, 11 changed | manufacturers, suppliers, invoices | **final (rev 1, confirmed 2026-12-29)** |

App total: **0 routes added, 0 removed**; no field or permission changes.

---

## 1. Medical — final (rev 1, confirmed 2026-12-29)

### 1.1 Decisions

LF5–LF15 in [decisions.md](decisions.md).

### 1.2 Open questions

None blocking; AMBER defaults LF6, LF7, LF8, LF12, LF15.

### 1.3 Tables and relations

Unchanged.

### 1.4 Permissions

Unchanged.

### 1.5 Common to every route

As today: Bearer, `200` with `{ data, meta }`, `204` on delete.

### 1.6 Objects returned

Unchanged. A medicine's `manufacturer` is `null` when it has none or it was deleted; `stock_level` counts unexpired packs.

### 1.7 Routes

| # | Method | Path | Purpose | Gate | Idem |
| --- | --- | --- | --- | --- | --- |
| 1 | GET | `/medicines` | List **(changed: levels, a deleted maker)** | `medicine:read` | |
| 2 | GET | `/medicines/exports` | Export **(changed: as 1)** | `medicine:export` | |
| 3 | GET | `/medicines/{medicine_id}` | Read **(changed: as 1)** | `medicine:read` | |
| 4 | PATCH | `/medicines/{medicine_id}` | Change **(changed: a kept batch's supplier)** | `medicine:update` | as today |
| 5 | POST | `/medicines/{medicine_id}/restore` | Undo a delete **(changed: a deleted maker)** | `medicine:delete` | as today |
| 6 | POST | `/medicines/near-expiry-discount` | Set or remove **(changed: leftovers)** | `medicine:update` | as today |
| 7 | POST | `/medical-sales` | Sell **(changed: discount by batch)** | `medicine:create` | as today |
| 8 | DELETE | `/medical-sales/{medical_sale_id}` | Void **(changed: brings the medicine back)** | `medicine:delete` | as today |
| 9 | POST | `/medical-sales/{medical_sale_id}/returns` | Return **(changed: as 8)** | `payment:delete` | as today |
| 10 | POST | `/medical-purchase-orders/{medical_purchase_order_id}/receive` | Receive **(changed: as 8, units)** | `medicine:update` | as today |
| 11 | DELETE | `/suppliers/{supplier_id}/credits/{supplier_credit_id}` | Void a credit **(changed: as 8)** | `medicine:delete` | as today |

### 1.8 Request details

Unchanged but one sort: routes 1 and 2 take `sort=sellable_quantity` (the unexpired packs, lowest first — LF23).

### 1.9 Errors

| Route | Status | When |
| --- | --- | --- |
| 8–11 | 409 `record_restore_conflict` | the stock's medicine was deleted and another live one has its name |
| 4 | 400 `batches`, `supplier_prices` | a new or changed batch, or a price, names a deleted supplier — a kept batch's own is not checked |

### 1.10 Rules worth knowing

- Near expiry: the batch's month ends within 90 days and has not ended.
- `quantity` is every pack; what can be sold is the batches with `is_expired: false`.

### 1.11 Code changes

| # | Change |
| --- | --- |
| BC1 | `medicines.stock.ts`: near expiry; the stock move brings a deleted medicine back |
| BC2 | `medicines.repository.ts`: the sellable quantity, the levels, the leftover discounts, live makers |
| BC3 | `medicines.rules.ts`: levels from the batches; a kept batch's supplier |
| BC4 | `medical-sales.rules.ts`: the discount by batch |
| BC5 | `medical-purchase-orders.rules.ts`: a deleted medicine's units per pack |
| BC6 | the repair migration; the locale text of the refusal |

### 1.12 Nested sub-domains

`suppliers/supplier-credits` — route 11.
