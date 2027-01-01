# Clinozy API — final routes, sub-domain by sub-domain (fix-team-leads-and-store-payments-2027-01-01-zkxb)

**Route review final — 2027-01-01.** Every sub-domain is confirmed ([TL10](decisions.md)); the frontend may kick off on these routes.

Started from `main` at `ebd8514` on branch `fix/team-leads-and-store-payments`. Shaped by
[`routes-final-template.md`](../../../docs/design-workflow/process/routes-final-template.md). Paths are under `/api/v1`.

## Sub-domains (in build order)

| # | Sub-domain | Folder (`src/domains/…`) | Routes | Builds on | Status |
| --- | --- | --- | --- | --- | --- |
| 1 | Payments | `app/sub-domains/billing/payments/` | 0 new, 2 changed | — | **final (rev 1, confirmed 2027-01-01)** |

Total: **0 routes added, 0 removed**; no table, column or permission changes.

---

## 1. Payments — final (rev 1, confirmed 2027-01-01)

### 1.1 Decisions

TL3 in [decisions.md](decisions.md).

### 1.2 Open questions

None.

### 1.3 Tables and relations

Unchanged. Read: `app.payments.pending_credit_id` → `app.pending_credits.invoice_id` → `app.invoices.type`.

### 1.4 Permissions

Unchanged.

### 1.5 Common to every route

As today: Bearer, `200` with `{ data, meta }`.

### 1.6 Objects returned

Unchanged; more rows.

### 1.7 Routes

| # | Method | Path | Purpose | Gate | Idem |
| --- | --- | --- | --- | --- | --- |
| 1 | GET | `/app/medical-payments` | The store's slice of payments **(changed: rows)** | as today | — |
| 2 | GET | `/app/medical-payments/exports` | Its file, same filter **(changed: rows)** | as today | — |

### 1.8 Request details

Unchanged.

### 1.9 Errors

As today.

### 1.10 Rules worth knowing

- A payment settling a pending credit of a `medical` invoice, either way, and its reversal, is the store's; a clinic bill's credit is not.
- Nothing is listed twice; clinic Payments and Day close are unchanged.

### 1.11 Code changes

| # | Change |
| --- | --- |
| BC1 | `payments.repository.ts` `medicalStorePayment()`: one more `exists` over `pending_credits` joined to `invoices`; its TSDoc and `payments.overview.md` |

### 1.12 Nested sub-domains

None.
