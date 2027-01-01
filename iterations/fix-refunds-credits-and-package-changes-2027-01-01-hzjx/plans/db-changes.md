# fix-refunds-credits-and-package-changes-2027-01-01-hzjx — database changes

Iteration `fix-refunds-credits-and-package-changes-2027-01-01-hzjx` · MODE initial (Baseline `none`, [RC1](decisions.md)) · Intake mode `brief` ·
Intake hash `803a27687668` · 2027-01-01. Synced with what was built at Close (the schema files and `migrations/`).

| NEW | CHANGED | REMOVED |
| --- | --- | --- |
| 0 | 5 | 0 |

No new table. A medicine sale's lines are the lines of its `medical` invoice, so bugs 207 and 185 change
`app.invoice_items` — there is no `medical_sale_items` table (the plan named one; corrected at Close,
[AS-BUILT](../AS-BUILT.md) rows 4 and 6).

## Overview

```mermaid
erDiagram
  patient_offering["patient_offering · CHANGED · app.patient_offerings"]
  invoice_credit_note["invoice_credit_note · CHANGED · app.invoice_credit_notes"]
  invoice_item["invoice_item · CHANGED · app.invoice_items"]
  medical_sale_return["medical_sale_return · CHANGED · app.medical_sale_returns"]
  payment["payment · CHANGED · app.payments"]
  pending_credit["pending_credit · EXISTING · app.pending_credits"]
  invoice_item ||--o| patient_offering : "sold"
  invoice_credit_note }o--o| patient_offering : "cancelled sessions of"
  payment }o--o| payment : "reverses (one live)"
  payment }o--o| payment : "draws on advance"
  pending_credit }o--o| payment : "source_payment_id (advance)"
  medical_sale_return ||--o| payment : "refund"
```

## Before → after

| Table | What changes | Before | After | Why | Migration |
| --- | --- | --- | --- | --- | --- |
| `app.payments` | index `idx_payments_live_reverses_payment_id` | `idx_payments_reverses_payment_id` unique on every row with `reverses_payment_id` | unique on live rows only (`deleted_at IS NULL`); `idx_payments_reverses_payment_id` stays as a plain (non-unique) lookup index | bug 155, [RC12](decisions.md) | `20270101165322_payments_live_reversal_unique.sql` |
| `app.medical_sale_returns` | `deleted_at`, `deleted_by_user_id` (→ `auth.users`, set null), `delete_reason` (`mistake`, `wrong_mode`, `wrong_items`, `other`), `delete_note` (required for `other`) | — | an undone return (shown as `undone_at` / `undo_reason`) | bug 148, [RC9](decisions.md) | `20270101165323_medical_sale_returns_undo.sql`, `20270101165336_medical_sale_returns_undo_indexes.sql`, `20270101165337_validate_medical_sale_returns_undo.sql` |
| `app.invoice_items` | `purchase_rate` (money), `units_per_pack` (count ≥ 1) — medicine lines only (`chk_invoice_items_cost`) | the margin read today's batch rate and the medicine's pack size | frozen at sale; old medicine lines backfilled from what they show today, in batches of 5,000 that commit one by one; a medicine line the previous release inserts takes its cost from `trg_invoice_items_cost_for_previous_release`; a null still there falls back to today's values | bug 207, [RC16](decisions.md), [RC17](decisions.md) | `20270101171738_invoice_items_cost_snapshot.sql`, `20270101171739_validate_invoice_items_cost_snapshot.sql`, `20270101171740_invoice_items_cost_for_previous_release.sql`, `20270101171741_invoice_items_cost_snapshot_fill.sql` |
| `app.invoice_items` | `final_amount` (money ≥ 0, nullable) | a line's discount only as a rounded percent | the agreed final amount, GST inside, kept to the paisa; the percent it comes to is still stored for older readers | bug 185, [RC14](decisions.md), [RC15](decisions.md) | `20270101173733_invoice_items_final_amount.sql`, `20270101173734_validate_invoice_items_final_amount.sql` |
| `app.patient_offerings` | `sessions_total` check; `sessions_cancelled` (0–999, default 0) | `sessions_total` 1–999 | `sessions_total` 0–999; `sessions_cancelled` counts what refunds took off it | bug 145, [RC6](decisions.md) | `20270101180000_package_cancelled_sessions.sql`, `20270101180002_validate_package_cancelled_sessions.sql` |
| `app.invoice_credit_notes` | `patient_offering_id` (→ `app.patient_offerings` by `(organization_id, id)`, set null), `sessions_cancelled` (0–999, default 0; > 0 when a package is named) | — | the note records the sessions it cancelled, so taking its money back gives them back | bug 145, [RC7](decisions.md) | `20270101180000_package_cancelled_sessions.sql`, `20270101180001_package_cancelled_sessions_indexes.sql`, `20270101180002_validate_package_cancelled_sessions.sql` |
| `app.payments` | `advance_payment_id` (→ `app.payments`, restrict) | — | a use-on-bill receipt names the advance it draws on | bug 151, [RC11](decisions.md) | `20270101190000_payments_advance_payment.sql`, `20270101190001_payments_advance_payment_index.sql`, `20270101190002_validate_payments_advance_payment.sql` |
| `app.pending_credits` | none — the existing `source_payment_id` now carries the advance a `give` credit draws on | — | read and checked (only a live advance of the same contact, at most what is left) | bug 151 | — |

Every column is new and nullable or defaulted, every constraint is added `NOT VALID` and validated in its own
migration, and indexes are built `CONCURRENTLY`, so the previous release keeps writing during the deploy. The one
data write is the bug 207 backfill of `purchase_rate` / `units_per_pack` on medicine lines ([RC16](decisions.md)),
batched in its own non-transactional file so no table stays locked for the fill, after a previous-release trigger
that fills the lines the previous release writes meanwhile; no money column is rewritten ([RC5](decisions.md)). Bugs 130, 147, 150 and 153 change no table.
