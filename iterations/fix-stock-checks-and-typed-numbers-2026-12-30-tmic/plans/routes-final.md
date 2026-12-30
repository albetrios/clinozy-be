# Clinozy API — final routes, sub-domain by sub-domain (fix-stock-checks-and-typed-numbers-2026-12-30-tmic)

**Route review final — 2026-12-30.** Every sub-domain is confirmed ([SN11](decisions.md)); the frontend may kick off on these routes.

Started from `main` at `b609f75` on branch `fix/stock-checks-and-typed-numbers`. Shaped by
[`routes-final-template.md`](../../../docs/design-workflow/process/routes-final-template.md).

## Sub-domains (in build order)

| # | Sub-domain | Folder (`src/domains/…`) | Routes | Builds on | Status |
| --- | --- | --- | --- | --- | --- |
| 1 | Clinic stock | `app/sub-domains/stock/` | 0 new, 4 changed | items, movements, counts, purchases | **final (confirmed 2026-12-30)** |
| 2 | Searches | `app/sub-domains/contacts/`, `app/sub-domains/medical/` | 0 new, 11 changed | contacts | **final (confirmed 2026-12-30)** |

App total: **0 routes added, 0 removed**; no permission code added.

---

## 1. Clinic stock — final (confirmed 2026-12-30)

### 1.1 Decisions

SN4 – SN10, SN13, SN14, SN17 in [decisions.md](decisions.md).

### 1.2 Open questions

None.

### 1.3 Tables and relations

`app.stock_items.quantity_version` — integer, 0 to start, counted up by a database trigger whenever the balance changes ([SN13, SN17](decisions.md)).

### 1.4 Permissions

Unchanged.

### 1.5 Routes

| # | Method | Path | Change |
| --- | --- | --- | --- |
| 1 | POST | `/app/stock-counts` | each line takes an optional `expected_quantity_version`, the item's `quantity_version` when it was counted. An item whose stock moved since: `409 stock_changed`, naming the items; nothing is saved. A deleted item: `400` on `lines`, with its name; an id that is no item of the clinic: `400` without the id |
| 2 | POST | `/app/stock-items/{stock_item_id}/movements` | `adjust` takes an optional `expected_quantity_version`; `409 stock_changed`. On another type: `400` |
| 3 | PATCH | `/app/stock-items/{stock_item_id}` | optional `counted_quantity` with its `expected_quantity_version`, both or neither: writes an `adjust` movement in the same save; `409 stock_changed` leaves the item as it was. A count equal to the stock writes no movement; a count alone leaves `updated_at` |
| 3a | GET | every item answer | `quantity_version`: goes up with every movement |
| 4 | GET | `/app/stock-purchases` and every purchase answer | `stock_vendor_name`, `items[].stock_item_name`: as the vendor and the item are called now, deleted ones included; the export has them too |

---

## 2. Searches — final (confirmed 2026-12-30)

### 2.1 Decisions

SN15, SN16, SN18 in [decisions.md](decisions.md).

### 2.2 Open questions

None.

### 2.3 Tables and relations

Unchanged.

### 2.4 Permissions

Unchanged.

### 2.5 Routes

| # | Method | Path | Change |
| --- | --- | --- | --- |
| 5 | GET | `/app/contacts`, `/app/leads`, `/app/patients`, `/app/appointments` | `q`: digits are a phone only when they stand alone; a handle is found with or without `@`; other scripts' digits are read as 0-9 |
| 5a | GET | `/app/invoices`, `/app/payments`, `/app/pending-credits`, `/app/medical-sales` and its dues | `q`: a typed mobile or handle, the same reading ([SN15](decisions.md)) |
| 5b | GET | every list with a running number (stock items, stock purchases, offerings, medicines, medical purchase orders, credit notes) and the prescriptions | `q`: the number in Arabic or Hindi digits |
| 6 | GET | `/app/suppliers` | `q`: a typed mobile is read as the contact search reads it |
| 7 | GET | `/app/medical-reps` | the same |
