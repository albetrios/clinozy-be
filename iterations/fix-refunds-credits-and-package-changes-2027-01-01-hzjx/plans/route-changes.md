# Route changes

Before → after, one line each; the final shapes are in `docs/routes.txt` and the OpenAPI document after the build ([AS-BUILT.md](../AS-BUILT.md) records any name the build changed).

| Route | Before | After |
| --- | --- | --- |
| reverse a payment | 409 `already_reversed` once any reversal existed, deleted too | only a live reversal blocks; a return's refund → 409 `refund_of_return` |
| delete / restore a payment | the refund of a medicine return removed alone; a supplier bill due again ignored open credits | a return's refund → 409 `refund_of_return`; open credits applied oldest first; a package's cancelled sessions follow the refund |
| use an advance on a bill | — (only PATCH `invoice_id` on an open day) | new `POST /app/payments/{payment_id}/use-on-bill` (`X-Idempotency-Key`) |
| undo a medicine return | — | new route; 409 `return_undone` when already undone |
| settle a pending credit | use_on_bill left the named bill paid; money on a take wrote money_back only | the named bill goes down (credit note); a take on a named bill with a due becomes a receipt on it; 409 `credit_own_invoice`, `invoice_paid`, `more_than_due`; optional `cancel_sessions` |
| create a credit note | — | optional `cancel_sessions` |
| create / update an invoice, a medicine sale | a line's discount only as a percent | optional `final_amount` per line (not with `discount_percent`) |
| read a medicine sale | margin from today's batch rate and pack size | margin from the cost frozen on the line, returns taken out |
| read a patient's packages | the price list's name today | the bill line's name; `sessions_cancelled`; `sessions_total` may be 0 |
