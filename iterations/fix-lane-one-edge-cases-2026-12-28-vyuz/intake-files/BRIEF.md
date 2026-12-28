# Brief — Lane one (Money): ten edge-case bugs in bills, payments, dates and undo

## What changes

Ten bugs from "Clinozy QA · Round 1 · Edge Case Bugs (28 Dec 2026)", by their number there.

- **1 — An undone payment is locked.** A payment with a live undo entry cannot be edited or deleted; the undo entry is deleted first. The website offers neither Edit nor Delete on it and says why.
- **2 — Lowered sessions stay lowered.** A bill change that keeps a line's service and quantity keeps the package's sessions exactly as they are.
- **3 — A bill keeps a deleted service.** An open bill's line whose service was deleted can still be changed (quantity, discount, other lines); only a new line refuses the deleted service.
- **6 — Clear message for a deleted linked record.** The message on the field has its words filled in and says what to do.
- **8 — The Pending word comes back.** Deleting an undo entry gives the credit the state it had before the undo ("Received", not "Returned").
- **9 — The package's end date follows the bill's date.** Moving a bill's date moves the end date of the packages on it, unless the end date was set by hand.
- **10 — A payment stays with its payer.** After a bill moved to another patient, the first patient's payment cannot be brought back onto it, and the first patient's plan row is released.
- **11 — A far-away bill date is refused** with a message on the date, not a server error.
- **27 — A date with a wrong year (0000, 0026) is refused** with a message on the date, not a server error.
- **62 — Undo refuses when the supplier or vendor is deleted.** Bringing back a purchase order or a stock purchase whose supplier or vendor was deleted is refused, and says so.

## Why

A clinic or a patient sees wrong money or wrong sessions, money owed drops out of a total, or the server answers "Something went wrong" to a mistake the person could fix.

## Affected screens, entities and routes

- Screens: Payments, Medical › Payments, a patient's Payments section, Day close's review (the ledger row's actions)
- Entities: payment, invoice, invoice item, patient offering, patient offering suggestion, pending credit, medical purchase order, stock purchase; every date field of the app
- Routes: the change, delete and restore of `payments`; the change of `invoices` and its preview; the restore of `medical-purchase-orders` and `stock-purchases`; every route that takes a date or a linked record's id

## Rules

- A payment is undone once, and the bill moves with every entry: a payment and its undo entry always cancel out exactly.
- A receipt's contact is the bill's contact — on create, change and restore.
- A kept bill line keeps what it was sold with: name, price, sessions.
- An end date set by hand is never overwritten by a date change.
- Permissions, routes, fields and the success answers do not change.

## Acceptance criteria

- [ ] A-1 Editing or deleting a payment with a live undo entry is a 409 `already_reversed`; the bill's paid amount does not move; once the undo entry is deleted, both work again.
- [ ] A-2 An undo entry is not brought back when its payment was deleted or changed meanwhile.
- [ ] A-3 Restoring a receipt whose bill now belongs to another contact is refused; the bill still shows the full amount due.
- [ ] A-4 A bill moved to another patient no longer names the first patient's plan row, and that row can be billed again.
- [ ] A-5 A package lowered from 10 to 9 sessions (quantity 2) stays 9 after an overall discount; one lowered from 3 to 1 (quantity 3) can still be discounted.
- [ ] A-6 A bill line whose service was deleted takes a new quantity at its old price, keeps its package, and lets another line be added; a new line with the deleted service is a 400.
- [ ] A-7 Moving a bill's date moves an untouched package end date with it; one set by hand stays; a line changed to another package takes the new package's end date.
- [ ] A-8 A bill dated 9999-12-31, and dates in the years 0000 and 0026 on a contact, a treatment, a report and a review, are a 400 on that field.
- [ ] A-9 Deleting the undo entry of a "Take" credit's settlement answers `got_back` again.
- [ ] A-10 A deleted linked record's field message has no `{{…}}` left, in every language, and says to pick another one.
- [ ] A-11 Undoing the cancel of a purchase order, or the delete of a stock purchase, whose supplier or vendor is deleted is a 409; it works once the supplier or vendor is back.
- [ ] A-12 The website shows neither Edit nor Delete on an undone payment, opens no drawer for it, and says it was undone.

## Out of scope

- Every other bug of the list (lanes two to eleven), new permissions, new screens, any change of stored data.
- Repairing bills whose undone payment was already deleted before this fix.
