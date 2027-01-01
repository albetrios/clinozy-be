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
| `payments.rules.ts` | what each kind needs, the day lock, the money a write moves, the recorded edits, the reverse action, a page's link numbers and who recorded each row |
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
| `DELETE /app/payments/{payment_id}` | `payment:delete` |
| `POST /app/payments/{payment_id}/restore` | `payment:delete` |

## Key invariants

- **Kind fixes direction (B17); splits add up (B18)** — both held by `CHECK`s.
- **A closed day locks its money (B6):** every write reads the day close `FOR SHARE`; a settled
  payment is undone only by a reversal (once).
- **A payment and its live reversal cancel out:** while the reversal is live the payment is neither
  changed nor deleted (`409 already_reversed`); a reversal comes back only onto its payment as it
  was, and deleting one gives a pending credit the state the payment had given it (B23).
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
