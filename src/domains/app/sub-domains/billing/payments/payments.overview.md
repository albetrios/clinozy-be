`src/domains/app/sub-domains/billing/payments/`

# Payment

Parent: [billing](../billing.overview.md)

## Purpose

One entry of money in or out — the ledger (launch ROUTE #136 — routes-final 8.C, B17–B22).
Tables `app.payments` (splits as columns) and `app.payment_edits` (what each change changed).

## Layout

| File | Role |
| --- | --- |
| `payments.schema.ts` | the two tables: kind ↔ direction, the split columns summing to `amount`, the links, RLS |
| `payments.constants.ts` | kinds, directions, modes, expense categories, the fields an edit records (`PAYMENT_EDIT_RECORDED_FIELDS` — the OpenAPI response map types each one's `from` / `to` from it) |
| `payments.ledger.ts` | the money helpers every billing write shares: splits ↔ columns, the day lock, the invoice's paid amount, the pending credit's settled amount, the activity entry, `recordPayment` |
| `payments.rules.ts` | what each kind needs, the day lock, the money a write moves, the recorded edits, the reverse and use-on-bill actions, a page's link numbers and who recorded each row |
| `payments.{dto,validator,serializer,types}.ts` | request shapes, the ledger query, the response with `splits`, `edit_count`, `last_edit`, `created_by_membership_id` and the link numbers (`invoice`, `invoice_credit_note_number`, `pending_credit_number`, `stock_purchase`, `medical_purchase_order`) |
| `payments.repository.ts` / `.service.ts` / `.controller.ts` / `.routes.ts` | routes 12–20 (the edits page is the controller's own handler); `q` by the payee, the billed contact (a mobile typed any way, a handle with or without `@`) or the number; the billing helpers the sub-domains share — the member who recorded a row (`findRecordedByMemberships`, `membershipOfUserSql`) and `q` on the billed contact (`contactSearchSql`) |

## Routes

| Route | Gate |
| --- | --- |
| `GET /app/payments` | `payment:read` |
| `GET /app/payments/exports` | `payment:export` |
| `POST /app/payments` | `payment:create` |
| `GET /app/payments/{payment_id}` | `payment:read` |
| `PATCH /app/payments/{payment_id}` | `payment:update` |
| `GET /app/payments/{payment_id}/edits` | `payment:read` |
| `POST /app/payments/{payment_id}/reverse` | `payment:delete` |
| `POST /app/payments/{payment_id}/use-on-bill` | `payment:create` |
| `DELETE /app/payments/{payment_id}` | `payment:delete` |
| `POST /app/payments/{payment_id}/restore` | `payment:delete` |

## Key invariants

- **Kind fixes direction (B17); splits add up (B18)** — both held by `CHECK`s.
- **A closed day locks its money (B6):** every write reads the day close `FOR SHARE`; a settled
  payment is undone only by a reversal — one live reversal at a time (a partial unique index on
  live rows; the payment locked while it is reversed): once its reversal is deleted it may be
  reversed again, and the deleted one no longer comes back (RC12, replacing D72(7)'s "once"); a
  restore that races a new Reverse is a `409 already_reversed` too (bug 155).
- **A payment and its live reversal cancel out:** while the reversal is live the payment is neither
  changed nor deleted (`409 already_reversed`); a reversal comes back only onto its payment as it
  was, and deleting one gives a pending credit the state the payment had given it (B23).
- **A medicine return's refund moves with its return (RC9):** it, or its reversal, is never
  deleted, reversed or restored alone (`409 refund_of_return`); "Undo return" on the sale takes it
  back — deleted on its open day, reversed today on a closed one — and deletes its credit note in
  the same transaction. Its modes still change. A return's refund and its reversal name their
  `medical_sale_id` and `medical_sale_return_id` (one read per page).
- **A credit note is live exactly while its money counts (bugs 147, 148):** the reversal of a
  refund or of a credit used on another bill deletes the note it carries; deleting the reversal
  brings it back. Restoring such a payment (or deleting its reversal) gives back at most what the
  note's bill has paid less its live store-credit notes (`409 more_than_paid`).
- **An advance is read and used on a bill (bug 151, RC11):** an advance is a live receipt with no
  bill, no pending credit and no `credit` split; `advance_left` is its amount less the live `give`
  credits from it (`source_payment_id`), 0 once deleted or reversed. `use-on-bill` holds the advance
  (the action's row lock), then the bill, writes a `give` credit from it and uses it on the bill at
  once — a receipt paid by `credit`, today at the bill's branch, naming the advance
  (`advance_payment_id`, its reversal too): no cash moves and the advance's own day never changes.
  Two uses at once run one after the other (`409 more_than_left`). That credit is live exactly while
  its use counts — the use deleted or reversed deletes it (the advance comes back), restored or its
  reversal deleted brings it back, at most what is left (`409 more_than_left`). An advance already
  used keeps its contact, gets no bill, is neither deleted nor reversed, and never drops below what
  is used (`409 advance_used`). The contact read sums `advance_total`.
- **Lock order — the pending credit before any bill:** a settle holds the credit, then its bills;
  every delete, restore, edit or reversal of a settlement takes the credit right after the payment
  row (a use of an advance takes the advance first), so the two never deadlock.
- **A medical order due again takes its supplier's credits (RC18):** a delete, a lower edit or a
  reversal of a supplier bill takes back the supplier's credits and lays them again at once — the
  oldest credit on the oldest bill still due, whichever bill fell due first — under the supplier's
  lock; a payment coming back (restore, a deleted reversal, a raised edit) takes them back
  first and lays them again on what is still due. A new payment over the due stays a 409.
- **Money goes back only to its payer (B17):** restoring a payment, or deleting a reversal, on a
  bill that is gone or another contact's now is a `409 record_restore_conflict`.
- **The invoice's money moves in the same transaction (B21):** receipts add to `paid_amount`,
  refunds move theirs from `paid_amount` to `refunded_amount`, reversals undo either — in one
  guarded statement, neither under 0 nor the two together over the total (launch D93).
- **Money owed again needs its party (S11, MD7):** taking a supplier-bill payment off a purchase
  brings its deleted supplier or vendor back; a `409 record_restore_conflict` when a live one took
  the name.
- **The store's money is read from its links (MD22, MD31, MD33):** the `is_medical_store` filter
  (`GET /app/medical-payments`) takes money on a `medical` invoice, a medical order's supplier
  bill, a `medicines` expense and its reversal, and the money settling a pending credit of a
  `medical` invoice or of a sale's return — a credit's money carries `pending_credit_id`, not
  `invoice_id`, so it is read through the credit (bug 192). A store credit used on a clinic bill lists too: it
  is the store's credit being paid out, as a return's credit already was (TL3).
- **Changes are recorded (B20):** each `PATCH` writes the changed fields to `app.payment_edits` —
  `changes` is `{ field: { from, to } }`, each value shaped as its field (`splits` a list of
  `{ mode, amount }`, `paid_at` an instant, the links public ids, the texts strings; D81 PAY-M5).
- **The ledger row says what it is (D81):** who recorded it (their membership — the live one,
  else the one they left) and the numbers of what it points at, read in one batch per page.
