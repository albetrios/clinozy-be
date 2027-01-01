`src/domains/app/sub-domains/billing/pending-credits/`

# Pending credit

Parent: [billing](../billing.overview.md)

## Purpose

Money owed to or by someone — a contact or a typed name — settled in parts (launch ROUTE #136 —
routes-final 8.D, B23–B24). Table `app.pending_credits`.

## Layout

| File | Role |
| --- | --- |
| `pending-credits.schema.ts` | the table: `0 ≤ settled ≤ amount`, `open` exactly while some is left, RLS |
| `pending-credits.constants.ts` | directions, statuses, settle methods |
| `pending-credits.rules.ts` | who it is with, change and delete only while nothing is settled, the settle action, who recorded each credit |
| `pending-credits.repository.ts` | the shared reads and writes (`q` by the typed party, the contact — a mobile typed any way — or the number), plus the guarded settled amount |
| `pending-credits.{dto,validator,serializer,types}.ts` | request shapes, the response with `left_amount`, `payment_ids`, `given_back_amount`, `undoable_given_back_amount` and `created_by_membership_id` |
| `pending-credits.service.ts` / `.controller.ts` / `.routes.ts` | routes 21–27 |

## Routes

| Route | Gate |
| --- | --- |
| `GET /app/pending-credits` | `payment:read` |
| `POST /app/pending-credits` | `payment:create` |
| `GET /app/pending-credits/{pending_credit_id}` | `payment:read` |
| `PATCH /app/pending-credits/{pending_credit_id}` | `payment:update` |
| `DELETE /app/pending-credits/{pending_credit_id}` | `payment:delete` |
| `POST /app/pending-credits/{pending_credit_id}/restore` | `payment:delete` |
| `POST /app/pending-credits/{pending_credit_id}/settle` | `payment:create`; a `give` credit's settlement (a refund, or the credit used on a bill) also `payment:delete` — 403 `missing_permission` (launch D83 (1)) |

## Key invariants

- **What was given back (bug 79):** every read says `given_back_amount` — the credit's live `refund`
  payments that no live reversal undid. Its `status` follows the payment that settled the last rupee, so a
  credit given back in part and then used on a bill reads `used` and still shows what was given back;
  deleting the refund (the website's Undo give-back) or reversing it brings it to 0.
  `undoable_given_back_amount` is the part of it the reader can undo: its refunds on a day still
  open (a closed day's entry is reversed, never deleted — B6), at a branch they may write in, when
  they hold `payment:delete` — exactly what their delete of the refund would do, so the website
  offers Undo give-back only while it is above 0 (DC25, DC26).
- **Settled in parts by payments (B24):** a refund (with a credit note on its invoice — a bill that
  moved to another contact since is no longer its invoice), money
  back, or a receipt paid by `credit_amount` on one of the party's invoices; each points at the
  credit and moves its settled amount in the same transaction. A use on a bill lands at the
  invoice's branch, dated now, as one `credit` split — that day must be open (`409 day_closed`;
  D81 PAY-M6).
- **A settlement names the party:** the credit's contact, or — a typed party with no contact — its
  `party_name` as the refund's or money back's `payee_name`, so the ledger's FROM / TO, Day-close
  review and `GET /app/payments?q=` show and find it (QA FIN-001).
- **The organization's (B4):** no branch filter on the credit itself — but its settlement writes in a
  branch's ledger, so without `branch:read` that branch must be one of the caller's open ones (D9): another
  one is a 400 on `branch_id` for money, and a bill there a 409 `nothing_due`.
