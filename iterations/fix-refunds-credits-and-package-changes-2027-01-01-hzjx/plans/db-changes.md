# DB changes

```mermaid
erDiagram
  patient_offerings { int sessions_total "0..999 (was 1..)" int sessions_cancelled "new, default 0" }
  invoice_credit_notes { bigint patient_offering_id "new, nullable" int sessions_cancelled "new, default 0" }
  invoice_items { numeric final_amount "new, nullable" }
  medical_sale_items { numeric unit_cost "new, frozen at sale" int units_per_pack "new, frozen at sale" numeric final_amount "new, nullable" }
  medical_sale_returns { timestamptz deleted_at "new: an undone return" }
  payments { index idx_payments_reverses_payment_id "unique on live rows only (was all rows)" }
```

Before → after: every column is new and nullable or defaulted, so the previous release keeps writing during the deploy. Old sales' cost is backfilled from what they show today ([RC16](decisions.md)); no money column is rewritten ([RC5](decisions.md)). Exact names as built are in [AS-BUILT.md](../AS-BUILT.md).
