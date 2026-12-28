# Clinozy API — final routes, sub-domain by sub-domain (fix-lane-one-edge-cases-2026-12-28-vyuz)

**Route review final — 2026-12-28.** Every sub-domain is confirmed ([LO18](decisions.md)); the frontend may kick off on these routes.

Started from `main` at `ae0cd3b` on branch `fix/lane-one-edge-cases`. Shaped by
[`routes-final-template.md`](../../../docs/design-workflow/process/routes-final-template.md). Paths are under `/api/v1/app`.

## Sub-domains (in build order)

| # | Sub-domain | Folder (`src/domains/app/sub-domains/…`) | Routes | Builds on | Status |
| --- | --- | --- | --- | --- | --- |
| 1 | Billing — payments, invoices | `billing/payments/`, `billing/invoices/` | 0 new, 6 changed | pending credits, patient offerings, plan rows | **final (rev 1, confirmed 2026-12-28)** |
| 2 | Shared record rules — purchases, dates, messages | `../base-record.*`, `medical/medical-purchase-orders/`, `stock/stock-purchases/` | 0 new, 2 changed | — | **final (rev 1, confirmed 2026-12-28)** |

App total: **0 routes added, 0 removed**; no field, permission or success answer changes.

---

## 1. Billing — final (rev 1, confirmed 2026-12-28)

### 1.1 Decisions

LO4–LO11, LO15 in [decisions.md](decisions.md).

### 1.2 Open questions

None blocking; AMBER defaults LO5, LO7, LO8, LO10.

### 1.3 Tables and relations

Unchanged.

### 1.4 Permissions

Unchanged.

### 1.5 Common to every route

As today: Bearer, `200` with `{ data, meta }`, `204` on delete.

### 1.6 Objects returned

Unchanged.

### 1.7 Routes

| # | Method | Path | Purpose | Gate | Idem |
| --- | --- | --- | --- | --- | --- |
| 1 | PATCH | `/payments/{payment_id}` | Change **(changed: refusal)** | `payment:update` | as today |
| 2 | DELETE | `/payments/{payment_id}` | Delete **(changed: refusal)** | `payment:delete` | as today |
| 3 | POST | `/payments/{payment_id}/restore` | Undo a delete **(changed: refusal)** | as today | as today |
| 4 | PATCH | `/invoices/{invoice_id}` | Change a bill **(changed: kept lines)** | `payment:update` | as today |
| 5 | POST | `/invoices/{invoice_id}/preview` | Preview a change **(changed: kept lines)** | as today | |
| 6 | POST | `/pending-credits/{pending_credit_id}/settle` | Settle **(changed: a moved bill is not named)** | as today | as today |

### 1.8 Request details

Unchanged.

### 1.9 Errors

| Route | Status | When |
| --- | --- | --- |
| 1, 2 | 409 `already_reversed` | a live undo entry undoes the payment |
| 2, 3 | 409 `record_restore_conflict` | the money would go back onto a bill that is gone or another contact's (a receipt restored, its undo entry deleted) |
| 3 | 409 `record_restore_conflict` | an undo entry whose payment was deleted or changed meanwhile |
| 4, 5 | 400 `contact_id` | the contact changes on a bill money came in on, refunded or not ([LO21](decisions.md)) |
| 4, 5 | 400 `items` | a new line, or a line changed to a deleted service — as today |

### 1.10 Rules worth knowing

- A payment and its live undo entry cancel out exactly.
- A kept line keeps its service (deleted or not), price and sessions; only its own change moves them.
- The end date of a package follows the bill's date unless it was set by hand (LO10).

### 1.11 Code changes

| # | Change |
| --- | --- |
| BC1 | `payments.rules.ts`: the undone-payment guard on change and delete; the restore checks |
| BC2 | `payments.ledger.ts`: the credit's state from the payment an undo entry undid |
| BC3 | `invoices.lines.ts`: sessions, a kept line's deleted service, the plan row of a moved bill |
| BC4 | `invoices.rules.ts`, `invoices.repository.ts`: the end date follows the bill's date; released plan rows |

### 1.12 Nested sub-domains

None.

---

## 2. Shared record rules — final (rev 1, confirmed 2026-12-28)

### 2.1 Decisions

LO12–LO14, LO16.

### 2.2 Open questions

None blocking; AMBER defaults LO12, LO14.

### 2.3 Tables and relations · 2.4 Permissions · 2.5 Common · 2.6 Objects · 2.8 Request details

Unchanged.

### 2.7 Routes

| # | Method | Path | Purpose | Gate | Idem |
| --- | --- | --- | --- | --- | --- |
| 1 | POST | `/medical-purchase-orders/{medical_purchase_order_id}/restore` | Undo a cancel **(changed: refusal)** | as today | as today |
| 2 | POST | `/stock-purchases/{stock_purchase_id}/restore` | Undo a delete **(changed: refusal)** | as today | as today |

### 2.9 Errors

| Route | Status | When |
| --- | --- | --- |
| 1, 2 | 409 `record_restore_conflict` | the supplier or vendor is deleted |
| every route with a date | 400 on the field | a year outside 1900–2199 |

### 2.10 Rules worth knowing

- A reference opts in to being live on a restore; a past record may still name a deleted service.
- A field message with the main message's key takes the main message's words.

### 2.11 Code changes

| # | Change |
| --- | --- |
| BC5 | `base-record.types.ts`, `base-record.service.ts`: a reference that must be live on a restore; both purchases opt in |
| BC6 | `record-fields.util.ts`: the years a date, an instant and a month take |
| BC7 | `error-handler.middleware.ts` and the locale texts |
