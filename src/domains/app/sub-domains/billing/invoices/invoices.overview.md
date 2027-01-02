`src/domains/app/sub-domains/billing/invoices/`

# Invoice

Parent: [billing](../billing.overview.md)

## Purpose

A bill — clinic, consultation or medical — with its lines and who is credited (launch ROUTE #136
— routes-final 8.A, B8–B15, B28). Tables `app.invoices`, `app.invoice_items` (the lines, was a
jsonb array) and `app.invoice_members` (was `app.invoice_team_memberships`). The server sets each
line's rate and GST and computes every amount — a new offering line at its billed price, the best
live offer on the invoice date at the branch, never below the lowest price (M26, routes-final
§3.10); a save creates the patient offerings it sells and bills the treatments it names. Two
previews answer what a bill or a change would come to and write nothing (D81, Q2).

## Layout

| File | Role |
| --- | --- |
| `invoices.schema.ts` | the three tables: the two numbers from triggers (B11), the GSTIN kept from the branch (bug 76), the stored amounts, generated `due_amount` / `payment_status`, the deferrable line-number key, RLS |
| `invoices.constants.ts` | types, payment statuses, GST rates, limits |
| `invoices.amounts.ts` | the amounts of a bill in paise — line and overall discounts, GST inclusive or not, the rounding (B9) |
| `invoices.lines.ts` | plans a save's lines (offerings or medicines, the billed price, the plan row, the treatments, the lowest price — naming the line, `items/<n>`) and writes them (B10, B13, B28, M26) |
| `invoices.rules.ts` | the billed contact, settled and paid guards, "Paid now", the activity entry, the two previews, a page's lines, contact and who billed it |
| `invoices.{dto,validator,serializer,types}.ts` | request shapes, parsing, the response |
| `invoices.repository.ts` / `.service.ts` / `.controller.ts` / `.routes.ts` | routes 1–7, the previews; `q` by the billed contact (a mobile typed any way); the list's `meta.due_total` / `meta.paid_total` (D81) and `meta.covers_every_branch` (whether they are over every branch, PF16) |

## Routes

| Route | Gate |
| --- | --- |
| `GET /app/invoices` | `payment:read` |
| `GET /app/invoices/exports` | `payment:export` |
| `POST /app/invoices` | `payment:create` |
| `POST /app/invoices/preview` | `payment:create` (nothing written — the key optional) |
| `GET /app/invoices/{invoice_id}` | `payment:read` |
| `PATCH /app/invoices/{invoice_id}` | `payment:update` |
| `POST /app/invoices/{invoice_id}/preview` | `payment:update` (nothing written — the key optional) |
| `DELETE /app/invoices/{invoice_id}` | `payment:delete` |
| `POST /app/invoices/{invoice_id}/restore` | `payment:delete` |

## Key invariants

- **Money from the server (B5, B9):** every line's and the invoice's amounts are computed and
  stored by the save; `paid_amount` and `refunded_amount` move only with payment writes (a refund
  moves its money from one to the other); `due_amount` (total − paid − refunded) and
  `payment_status` are generated, so a refunded invoice owes no more than before it (launch D93).
  `paid_in_full_at` — the last moment the due reached 0 — is kept by the
  `trg_invoices_paid_in_full_at` trigger on every write (payments, refunds, edits, the previous
  release, repairs in SQL); the `payment_due` task rule counts a debt from it (iteration 16 TR15).
  It is never sent in the API.
- **Billed at the live offer (M26):** a new or changed offering line's rate is the lowest of its
  live percent, amount-off and fixed-price offers on the offer price (else the list price) at the
  invoice's branch on its date, raised to the lowest price; a session line adds the most free
  sessions a live extra-sessions offer gives (a product or consultation line names no
  extra offer). The rule is the offerings' own (`offers/offers.pricing.ts`), the same one the
  offerings list's `billed_prices` uses. A kept line keeps its rate, its offering
  (deleted since or not, O13) and the sessions it sold, whatever its offering is today — another
  quantity adds or takes what the changed units were sold with (`sessions_per_unit`, the same rule in
  the preview; not known for some old sales — then what is stored is shared over the quantity); one that sold none sells none. Taking a unit away when
  fewer sessions are left than it was sold with is a 400 `sessions_already_taken_off` on the line. A change or a delete holds the bill's
  patient offerings first, so sessions staff lower or a treatment spends meanwhile count.
- **A line's agreed final amount (bug 185, RC14):** a line may be sent as `final_amount` (GST
  included, not with `discount_percent`, at most what it comes to with no discount) — it is priced
  as if GST were inside that amount, so it comes to it to the paisa, and `discount_percent` stores
  the percent it comes to (what the previous release and the print read). On a change a kept line
  keeps its final while its item and quantity stay; a percent sent, or another quantity, drops it.
  Lines saved before hold null and are priced by their percent as always. A medicine sale shares an
  item's final across its batch lines.
- **A preview writes nothing (D81, Q2):** it plans exactly as the save does and refuses what the
  save would (a bill's contact may wait until the patient is picked).
- **A line's description (feat-bill-line-description BD4):** optional free text (1–280), printed
  under the line's name; on a change a kept line keeps it unless sent, `null` clears it. It never
  moves an amount. Medical sale lines show it too (taken on `POST /app/medical-sales`).
- **A line's name is what it sold (bug 130):** the patient's package and an invoiced plan row read
  the name of the live line that billed them (`findInvoicesOfItems`, `findInvoicedNames` — the
  latest line when several), not today's price list.
- **A bill keeps its GSTIN (bug 76):** a new bill — `POST /app/invoices` and a medical sale's —
  takes its branch's `gst_number` as it is then, once; the branch of a bill never changes, and a branch
  edited or closed later changes no bill, so a reprint shows what the first print did. Bills made
  before it were filled once from their branch (`20261230081818_invoices_gst_number`). The numbering
  trigger sets it, from the same locked branch read as the number's series, so a bill prints the
  GSTIN it is counted under; `chk_invoices_invoice_series` holds the two together (bug 73, VC25).
- **A bill prints its branch's phone (bug 76, fix-bill-print-branch-phone):** every invoice answer
  carries `branch_phone`, its own branch's phone today, read live — unlike the GSTIN it is not kept —
  for a closed branch and one the reader does not work at too, so a print needs no second read. The
  rules' `decorate` reads it once per page through the branches service (the `branchPhones` port);
  null when none is read. Nothing else of the branch is answered.
- **Editable until settled (B12):** a payment on a closed day freezes it (`409 invoice_settled`);
  the total never goes under the money the bill has taken in, refunds included; the date stays in its financial year.
- **What moves with a change:** a new date moves the end date of its packages, except one set by
  hand (one that is not the old date plus the days it was sold with — `validity_days`; one sold
  before they were kept uses its offering's); a new contact, only while no money came in, takes the
  patient offerings along and leaves the old patient's plan rows, planned again (PK7).
- **Deleted only unpaid (B14):** nothing paid and no credit note; its patient offerings go and
  come back with it, none with a spent session.
- **Tenant isolation:** ENABLE + FORCE RLS on the organization GUC on all three tables.
