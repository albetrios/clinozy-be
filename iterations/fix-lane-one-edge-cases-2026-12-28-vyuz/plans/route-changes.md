# fix-lane-one-edge-cases-2026-12-28-vyuz — route changes

Iteration `fix-lane-one-edge-cases-2026-12-28-vyuz` · MODE initial (Baseline `none`, [LO1](decisions.md)) · Intake mode `brief` ·
Intake hash `610379151a97` · 2026-12-28.

| Area | NEW | CHANGED | REMOVED |
| --- | --- | --- | --- |
| Payments | 0 | 3 | 0 |
| Pending credits | 0 | 1 | 0 |
| Invoices | 0 | 2 | 0 |
| Purchases | 0 | 2 | 0 |

| # | Change | Method | Path | Access | Operation | Source | Built |
| --- | --- | --- | --- | --- | --- | --- | --- |
| RC-1 | CHANGED — refuses an undone payment | PATCH | `/api/v1/app/payments/{payment_id}` | payment · update | change a payment | `BRIEF.md:7` | as proposed — `68098ca` ([AS-BUILT](../AS-BUILT.md)) |
| RC-2 | CHANGED — refuses an undone payment | DELETE | `/api/v1/app/payments/{payment_id}` | payment · delete | delete a payment | `BRIEF.md:7` | as proposed — `68098ca` ([AS-BUILT](../AS-BUILT.md)) |
| RC-3 | CHANGED — refuses another payer's bill, an undo entry whose payment moved | POST | `/api/v1/app/payments/{payment_id}/restore` | payment · delete | undo a delete | `BRIEF.md:7`, `:13` | as proposed — `68098ca` ([AS-BUILT](../AS-BUILT.md)) |
| RC-4 | CHANGED — kept lines keep sessions and a deleted service; the end date follows | PATCH | `/api/v1/app/invoices/{invoice_id}` | payment · update | change a bill | `BRIEF.md:8–9`, `:12–13` | as proposed — `68098ca` ([AS-BUILT](../AS-BUILT.md)) |
| RC-5 | CHANGED — as RC-4, nothing written | POST | `/api/v1/app/invoices/{invoice_id}/preview` | payment · update | preview a change | `BRIEF.md:9` | as proposed — `68098ca` ([AS-BUILT](../AS-BUILT.md)) |
| RC-6 | CHANGED — refuses a deleted supplier | POST | `/api/v1/app/medical-purchase-orders/{medical_purchase_order_id}/restore` | as today | undo a cancel | `BRIEF.md:16` | as proposed — `68098ca` ([AS-BUILT](../AS-BUILT.md)) |
| RC-7 | CHANGED — refuses a deleted vendor | POST | `/api/v1/app/stock-purchases/{stock_purchase_id}/restore` | as today | undo a delete | `BRIEF.md:16` | as proposed — `68098ca` ([AS-BUILT](../AS-BUILT.md)) |
| RC-8 | CHANGED — a bill moved to another contact since is a plain refund | POST | `/api/v1/app/pending-credits/{pending_credit_id}/settle` | as today | settle a credit | `BRIEF.md:13` | with the review fixes ([AS-BUILT](../AS-BUILT.md), LO28) |

## Before → after

| # | Route | What changes | Before | After | Why |
| --- | --- | --- | --- | --- | --- |
| RC-1, RC-2 | payment change, delete | behaviour | an undone payment changes and the bill counts it twice | refused, `already_reversed` | LO4 |
| RC-3 | payment restore | behaviour | lands on whoever's bill it is now | refused, `record_restore_conflict` | LO5, LO6 |
| RC-4, RC-5 | bill change, preview | behaviour | sessions rebuilt, a deleted service refused, the end date left behind | sessions, service and end date as the bill says | LO7–LO11 |
| RC-6, RC-7 | purchase restore | behaviour | back without its supplier or vendor | refused, `record_restore_conflict` | LO16 |
| every route with a date | input | a year outside 1900–2199 is a server error or stored | a `400` on the field | LO12 |
