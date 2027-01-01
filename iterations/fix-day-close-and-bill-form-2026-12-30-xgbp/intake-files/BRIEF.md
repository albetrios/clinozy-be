# Brief — Day close, bill print and bill form: nine bugs

## What changes

Nine bugs of iteration 11 of the clinic's bug list ("Clinozy QA · Bug hunt"), by their number there. Bug 73 of that iteration is left for later, as asked.

- **74 — The Final box stays open while you type.** A half-typed or too-low price never throws away the line's figures: the last good rate and total stay, the Final box stays open, the warning names the line, and a price under the lowest price is still never saved.
- **75 — Quick fill adds, never replaces.** "Package · …" and "Repeat #…" add their lines to the bill, as "Plan · …" does; Repeat also brings its team; a chip hides once its lines are on the bill; the same on Edit invoice.
- **76 — A bill prints its own branch.** The print of a bill or a pharmacy sale reads the bill's own branch, open or closed — name, address, phone — and the GSTIN the bill was made with: every new bill keeps its branch's GSTIN, and every old bill gets its branch's current GSTIN once.
- **77 — A day with money is never forgotten.** Yesterday with payments and no close shows the "not closed" reminder; the opening says when an earlier day is still open and offers to close it first; when an earlier day closes, the next open day whose opening was carried takes the new count (a recount and a closed day never change), and its log says so.
- **78 — A paid stock purchase shows in the money pages at once.** Saving, changing or deleting a stock purchase that moves money refreshes Payments and Day close, as every other money write does.
- **79 — A give-back from Pending can be undone.** A settled give-back credit has "Undo give-back" on an open day for Owner, Admin and Accountant: the refund and its credit note go, the credit opens again and the bill is paid again; the blocked delete of the payment says so and leads there.
- **80 — The close checks what the person saw.** Close day sends the expected cash on the screen; when the server's has moved (a colleague recorded cash), the close is refused with a 409, the page shows the new amount and asks to check the count and the reason again.
- **81 — Reopen is for today and yesterday.** Older days have no Reopen, on the page and on the server; the close log keeps the count, the expected cash and the reason; a reopened day gets a full day before the auto-close takes it.
- **82 — A day that closed itself shows its gap.** When more cash went out than the drawer held, the page shows the expected cash, the difference and the reason, also in Previous closes.

## Why

Money that moved without a close, a close on old figures, or an old count lost to the hourly job leaves a drawer that never adds up, and staff look for money that is not lost. A bill typed with care loses its lines or locks its price, and a reprinted bill of a closed branch is no longer a proper GST bill.

## Affected screens, entities and routes

- Screens: New and Edit invoice (Items, Quick fill), the printed bill and pharmacy sale, Clinic stock › Purchases, Payments, Patient file › Payments, Payments › Pending, Payments › Day close (opening, close, reopen, previous closes)
- Entities: day close and its events, invoice, medical sale, branch, payment, pending credit, stock purchase
- Routes: `POST /app/day-closes/{day_close_id}/close` (an optional `expected_cash`), `POST /app/day-closes/{day_close_id}/reopen` (today and yesterday only), the day-close auto-close job, `GET /app/branches/{branch_id}/contact` (the print fields of a branch), the invoice and medical-sale create and reads (`gst_number` kept on the bill)

## Rules

- Fix the whole cause, everywhere it can happen; every "Done when" and "must not break" of the cards holds.
- A closed day never changes; a recounted opening never changes; nothing already counted is replaced by a guess.
- Old bills get their branch's current GSTIN once, and never again after that.
- **Situations each fix must survive** (each proven by one small real test):
  - 74: price checks answering late or out of order; a too-low price at save; a bill only for reading.
  - 75: a chip pressed twice; Edit invoice with its saved lines.
  - 76: a Doctor, Front desk and Owner printing a closed branch's bill; a branch without a GSTIN; the pharmacy sale; a slow read.
  - 77: two people starting the same past day; a day without payments; a reload; another branch; today already started when yesterday closes later; the job closing an older day.
  - 78: a double save; a purchase not paid; a changed or deleted paid purchase.
  - 79: two undos at the same moment; a double click; a closed day; Front desk and Doctor; a reload after the undo; a medicine-return refund.
  - 80: cash recorded while counting (two real saves at the same moment); two closes at once; a double click; a reload; a client that sends no expected cash.
  - 81: Front desk and Doctor; a day older than yesterday; a reopen while the hourly job runs; a page left open over midnight; the first count and reason.
  - 82: days that closed themselves before the fix; Previous closes.

## Acceptance criteria

- A-1 (74) 12500 typed with a second between figures is taken; 9000 shows the warning and 12500 can be typed after it; the rate stays while the warning shows; a price under the lowest is never saved; a bill only for reading stays locked.
- A-2 (75) A typed line and "Package · …" give both lines; a typed line and "Repeat #…" keep the typed line and add Repeat's lines and team; on an empty bill the chips work as before; Plan still adds; the same on Edit invoice.
- A-3 (76) A bill of a closed branch prints its name, address, phone and GSTIN for every role; a branch without a GSTIN prints no GSTIN line; the pharmacy sale too; open branches print as before; a new bill keeps its GSTIN when the branch's changes later.
- A-4 (77) Payments yesterday and no close: the reminder shows today and opens yesterday; after yesterday closes, today's carried opening is yesterday's count, with a line in its log; a day without payments gives no reminder; a recounted opening stays.
- A-5 (78) A ₹700 cash stock purchase shows in Payments and lowers Day close's expected cash at once; the right count asks no reason; a purchase not paid adds no line; stock levels still change at once.
- A-6 (79) The blocked delete names the credit and leads to it; Undo give-back opens the credit again and the bill is paid again; the payment can then be deleted; a closed day keeps it; Front desk and Doctor see no Undo.
- A-7 (80) Cash recorded while counting: the close is stopped and the new difference shows; after checking again the day closes with the shown difference; with no change it closes at once as before; two closes at once: one counts.
- A-8 (81) No Reopen on a day older than yesterday, on the page and the server (a clear refusal); Reopen for today and yesterday works; the close log shows count, expected and reason; a day reopened a minute ago is not closed by the next hourly job.
- A-9 (82) A day that closed itself below zero shows expected −₹500, difference +₹500 and its reason, in the day and in Previous closes; a day that closed itself as expected says so as before.

## Out of scope

- Bug 73 (left for later, as asked); bug 185 (a round price in Final becomes an odd amount) and the other iterations of the bug list.
