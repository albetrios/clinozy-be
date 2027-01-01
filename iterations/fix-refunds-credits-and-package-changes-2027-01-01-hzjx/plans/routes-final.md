# Route review — fix-refunds-credits-and-package-changes-2027-01-01-hzjx

Brief from scratch: no schema-routes drop. The review covers only the routes this iteration adds or changes (detail and before → after in [route-changes.md](route-changes.md)). Every sub-domain below is confirmed under the user's standing answer ([RC19](decisions.md)).

| # | Sub-domain | Route | Change | Confirmed |
| --- | --- | --- | --- | --- |
| 1 | billing/payments | `POST /app/payments/{payment_id}/reverse` | a new reversal after a deleted one (RC12); a medicine return's refund refused (RC9) | ✓ |
| 2 | billing/payments | `DELETE /app/payments/{payment_id}`, `POST /app/payments/{payment_id}/restore` | a return's refund refused (RC9); a supplier bill due again uses open credits (RC18); a package's cancelled sessions follow (RC7) | ✓ |
| 3 | billing/payments | `POST /app/payments/{payment_id}/use-on-bill` (new) | an advance used on a bill in one request, idempotent (RC11) | ✓ |
| 4 | medical/medical-sales | `POST /app/medical-sales/{medical_sale_id}/returns/{medical_sale_return_id}/undo` (new; final path as built) | Undo return: money, stock and the sale mark together, idempotent (RC9) | ✓ |
| 5 | billing/pending-credits | `POST /app/pending-credits/{pending_credit_id}/settle` | use on another bill moves the named bill (147); Got it back pays the named bill (150); optional sessions to cancel (145) | ✓ |
| 6 | billing/invoice-credit-notes | `POST` credit note | optional sessions to cancel (145) | ✓ |
| 7 | billing/invoices | `POST`/`PATCH /app/invoices` | an item's optional `final_amount` (185) | ✓ |
| 8 | medical/medical-sales | `POST`/`PATCH /app/medical-sales` | a line's optional `final_amount` (185); read: each line's frozen cost (207) | ✓ |
| 9 | patients/patient-offerings | reads, `PATCH` | the sold name (130); sessions 0 allowed, `sessions_cancelled` read (145) | ✓ |

**Route review final** — 2027-01-01, every sub-domain confirmed (standing answer).
