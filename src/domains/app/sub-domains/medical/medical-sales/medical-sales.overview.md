`src/domains/app/sub-domains/medical/medical-sales/`

# Medical sale

Parent: [medical](../medical.overview.md)

## Purpose

The store's sales — each with its `medical` invoice — their void and undo, returns from the
patient, and who owes on them (launch ROUTE #153 — routes-final 11.H, MD19–MD21; rev 2 MD23–MD25,
ROUTE #186–#187). The store's Payments tab moved to [`medical-payments/`](../medical-payments/medical-payments.overview.md)
(MD31). Tables
`app.medical_sales`, `app.medical_sale_returns` and `app.medical_sale_return_items`.

## Layout

| File | Role |
| --- | --- |
| `medical-sales.schema.ts` | the tables: one invoice per sale, a prescription filled once, the void reasons, returns, RLS |
| `medical-sales.rules.ts` | the sale through the invoice ledger, the void and undo with the stock, the return, the page fields |
| `medical-sales.repository.ts` | the shared reads and writes, the status filter, lines, invoices, returns |
| `medical-sales.{dto,validator,serializer,types}.ts` | request shapes, the response |
| `medical-sales.service.ts` / `.controller.ts` / `.routes.ts` | routes 44–50 and 52 (`dues` a collection view of the rules) |

## Routes

| Route | Gate |
| --- | --- |
| `GET /app/medical-sales` | `medicine:read` |
| `GET /app/medical-sales/exports` | `medicine:export` |
| `POST /app/medical-sales` | `medicine:create` (`payment` needs `payment:create`) |
| `GET /app/medical-sales/{medical_sale_id}` | `medicine:read` |
| `DELETE /app/medical-sales/{medical_sale_id}` | `medicine:delete` |
| `POST /app/medical-sales/{medical_sale_id}/restore` | `medicine:delete` |
| `POST /app/medical-sales/{medical_sale_id}/returns` | `payment:delete` (money given back, as every refund — D83, MD23) |
| `POST /app/medical-sales/{medical_sale_id}/returns/{medical_sale_return_id}/undo` | `payment:delete` (money taken back — RC9) |
| `GET /app/medical-sales/dues` | `medicine:read` |

## Key invariants

- **A line's description (feat-bill-line-description BD10):** taken per item on the sale and
  written on every line its batches draw — the only way to set one, since the sale's invoice is
  never changed.
- **A sale is never edited:** its invoice is the sale's — `/invoices` refuses to change, delete or
  restore it (`409 invoice_of_sale`).
- **Void** only with nothing paid and nothing returned; it puts the stock back and deletes the
  invoice; the undo takes the stock again from the same batches.
- **Return** only on a sale paid in full — its invoice's `due_amount` is 0 (`409 sale_not_paid`;
  a refund or a store-credit return never raises it, launch D93); the refund is a credit note with
  its refund payment. A line's returns add up to exactly its amount: each gives the share up to and
  with its packs, less what the line gave back before. Packs given free alone give nothing back — a
  return of 0, with no credit note;
  `unused`, `doctor_changed` and `wrong_item` packs go back into their batch.
- **Undo return (RC9):** a return is taken back whole in one transaction — its restocked packs leave
  their batches (`409 not_enough_stock`), its refund is deleted on its open day or reversed today
  when the day is closed (a closed day never changes), a store credit goes while none of it is used
  (`409 credit_settled`) — and the return is marked undone (`deleted_at`, who, `delete_reason`,
  `delete_note`): listed with `undone_at`, counted by no total, status or returnable quantity. Twice
  is a `409 return_undone`; the sale's and the invoice's locks run a return and an undo one after the
  other. The refund alone is never deleted, reversed or restored (`409 refund_of_return`), and the
  undone return's credit note is deleted with it.
- **A return shows its refund as it is now (bug 148):** `refund_mode` and `refund_splits` are read
  from the return's refund payment (the live one, else the one deleted last) in the returns read —
  one query per page — so a mode changed on the payment shows on the sale; `refund_mode` stays the
  written value only for store credit and packs given free.
- **Price per unit (change-pharmacy-record-fields D2, D6):** a line is charged its batch's MRP (the
  medicine's when the batch has none) over the medicine's `units_per_pack`, rounded down to the
  paisa; the line snapshots the pack label (`pack_size`) and `hsn_code`. The sale's cost is the
  batch's purchase rate per unit.
- **Margin (bug 207, RC16, RC17):** each medicine line keeps its cost when sold
  (`invoice_items.purchase_rate`, `units_per_pack`, written while the drawn batches are locked), so
  a re-buy, a rate edit or a pack-size change never moves an old sale; a line without it (the
  previous release) reads today's values. The lines' amounts less their cost, net of live returns — the money a
  return gave back leaves the sale, and the cost only of the packs that went back on the shelf (a
  written-off pack stays a cost); an undone return counts for nothing.
- **Dues totals (bug 211):** the dues answer at most `limit` buyers, but `meta.summary`
  (`customer_count`, `due_total`) counts every buyer the same filters and branch scope match. It is
  read in the rows' own statement (window sums before the `limit`), so a sale saved meanwhile is in
  both or in neither.
- **Search:** `q` on the Sales tab and on the dues is the sale number, or one phrase of the buyer's
  search text or of the medicines' names; a mobile typed any way matches by its digits, and a
  handle with or without its `@`.
