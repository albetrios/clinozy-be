# Clinozy API — final routes, sub-domain by sub-domain (fix-visits-checkout-and-patient-file-2027-01-01-olok)

**Route review final — 2027-01-01.** Every sub-domain is confirmed ([VC17](decisions.md)); the frontend may kick off on these routes.

Started from `main` at `ebd8514` on branch `fix/visits-checkout-and-patient-file`. Shaped by
[`routes-final-template.md`](../../../docs/design-workflow/process/routes-final-template.md). Paths are under `/api/v1`.

## Sub-domains (in build order)

| # | Sub-domain | Folder (`src/domains/…`) | Routes | Builds on | Status |
| --- | --- | --- | --- | --- | --- |
| 1 | Invoices | `app/sub-domains/billing/invoices/` | 0 new, 2 changed (behaviour) | — | **final (rev 1, confirmed 2027-01-01)** |

Total: **0 routes added, 0 removed**; one column; no permission changes. Tables without routes: `app.record_counters` (the counts).

---

## 1. Invoices — final (rev 1, confirmed 2027-01-01)

### 1.1 Decisions

VC3 – VC7 in [decisions.md](decisions.md).

### 1.2 Open questions

None.

### 1.3 Tables and relations

`app.invoices` + `invoice_series` text, not null, default empty, written by the numbering trigger only. Unique
(`organization_id`, `invoice_series`, `financial_year`, `invoice_number`) where the series is not empty, built concurrently; the
per-branch unique index is dropped concurrently. `app.record_counters`: invoice key `invoices:gstin:<GSTIN>:<financial year>` for
a branch with a GST number, `invoices:<branch_id>:<financial year>` without (unchanged). GST counters seeded from the highest
branch count; a GST counter met for the first time starts from the highest count of the branches holding it.

### 1.4 Permissions

Unchanged.

### 1.5 Common to every route

As today.

### 1.6 Objects returned

Unchanged (the series is not returned).

### 1.7 Routes

| # | Method | Path | Purpose | Gate | Idem |
| --- | --- | --- | --- | --- | --- |
| 1 | POST | `/app/invoices` | Create a bill **(changed: its number)** | as today | as today |
| 2 | POST | `/app/medical-sales` | A pharmacy sale and its bill **(changed: its number)** | as today | as today |

### 1.8 Request details

Unchanged.

### 1.9 Errors

Unchanged.

### 1.10 Rules worth knowing

Two bills at the same moment wait on the one counter row, as today. A GST number changed while a bill is saved numbers it under
the number read; both counts only grow. Old bills are never rewritten.

### 1.11 Code changes

Two migrations (the trigger function, column and seed; then the indexes concurrently), the invoice schema, the record-counter
doc, the invoice-numbering tests and the billing overview.

### 1.12 Nested sub-domains

None.
