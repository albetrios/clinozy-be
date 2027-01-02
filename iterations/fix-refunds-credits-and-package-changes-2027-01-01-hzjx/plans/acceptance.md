# fix-refunds-credits-and-package-changes-2027-01-01-hzjx — acceptance

Each bug's Done-when (its criterion A-n of `BRIEF.md`) and its must-not-breaks (`BRIEF.md` › Rules), each with the test that
proves it, named `file` › test. Server side only: the website's half (bug 152, and "on the page", print and forms) is proven in
clinozy-fe's iteration. **Result** `pass` = a test asserts it; `open` = no server test asserts it (said in the row). The test
results are in `plans/test-report.md` (written by `pnpm iteration:test-report` at Close); no run on the running app is recorded
here.

Files: `package-refund` = `src/domains/app/sub-domains/billing/__tests__/integration/package-refund-sessions.integration.test.ts` ·
`packages` = `src/domains/app/sub-domains/patients/__tests__/integration/patient-packages.integration.test.ts` ·
`credit-names-bill` = `src/domains/app/__tests__/integration/app-credit-names-a-bill.integration.test.ts` ·
`advance-on-bill` = `src/domains/app/__tests__/integration/app-advance-on-bill.integration.test.ts` ·
`advance-credit` = `src/domains/app/__tests__/integration/app-advance-credit-by-hand.integration.test.ts` ·
`reversal-supplier` = `src/domains/app/__tests__/integration/app-reversal-and-supplier-credits.integration.test.ts` ·
`return-undo` = `src/domains/app/sub-domains/medical/__tests__/integration/medical-return-undo.integration.test.ts` ·
`final-amount` = `src/domains/app/sub-domains/billing/__tests__/integration/invoice-final-amount.integration.test.ts` ·
`amounts` = `src/domains/app/sub-domains/billing/invoices/__tests__/unit/invoices.amounts.unit.test.ts` ·
`amounts-property` = `…/invoices/__tests__/unit/invoices.amounts.property.unit.test.ts` ·
`validator` = `…/invoices/__tests__/unit/invoices.validator.unit.test.ts` ·
`margin` = `src/domains/app/sub-domains/medical/__tests__/integration/medical-sale-margin.integration.test.ts` ·
`ledger` = `src/domains/app/sub-domains/billing/payments/__tests__/unit/payments.ledger.unit.test.ts` ·
`flow-refund` = `src/domains/app/__tests__/e2e/flow-refund-and-credit.e2e.test.ts` ·
`billing-desk` = `src/domains/app/sub-domains/billing/__tests__/integration/billing-desk.integration.test.ts` ·
`idempotency` = `src/tests/unit/middleware/idempotency.middleware.unit.test.ts` ·
`day-close-take` = `src/domains/app/sub-domains/billing/__tests__/integration/day-close-got-back-take.integration.test.ts` ·
`cost-bill` = `src/domains/app/sub-domains/medical/__tests__/integration/medical-sale-cost-bill.integration.test.ts` ·
`refunded-before` = `src/domains/app/sub-domains/patients/__tests__/integration/patient-package-refunded-before.integration.test.ts` ·
`final-lowest` = `src/domains/app/sub-domains/billing/__tests__/integration/invoice-final-lowest-price.integration.test.ts`.

## Bug 145 — a paid-back package is closed (row 5)

| Item | Kind | Result | Evidence |
| --- | --- | --- | --- |
| A-1 all 4 given back: 0 left, a session refused by the server | Done-when | pass | `package-refund` › "A-1: a full credit note cancels all 4 — nothing left, a session refused, the money unchanged" |
| A-1 1 of 4 used keeps that 1 | Done-when | pass | `package-refund` › "1 of 4 used keeps that one; more than what is left is a 409 (a stale screen)" |
| A-1 taking back the refund gives the sessions back | Done-when | pass | `package-refund` › "undo: delete and restore the refund, reverse it on a closed day, delete the reversal" |
| A-1 Cancelled on the page, a session refused on the page | Done-when | open | website (clinozy-fe) |
| Sessions already used stay on the file | must-not-break | pass | `package-refund` › "1 of 4 used keeps that one; …" |
| A money-back without a cancel keeps the sessions | must-not-break | pass | `package-refund` › "a refund without cancel_sessions keeps the sessions; a wrong package is refused" |
| Two at once, double click, retry | limit | pass | `package-refund` › "two people at once: a refund cancelling all and a session — one wins, never negative", "two refunds at once cancel at most what is left", "a double click and a retry with the same key cancel once"; `idempotency` › "returns 409 conflict_in_flight when another request wins the SETNX race" |
| Cancelled sessions never come back through a bill edit | limit | pass | `package-refund` › "B5b: a bill edit that changes the item of a package with cancelled sessions is a 409 — they are not revived", "B5b: removing the line of a package with cancelled sessions is a 409 — the note keeps its package", "B5c: the change preview refuses the same quantity as the save — a 400 on the line, not a 200" |
| Packages refunded before the change | limit | pass | left, not repaired ([RC5](decisions.md)); a package refunded the old way (a credit note naming no package, sessions lowered by hand, `sessions_cancelled` 0): `refunded-before` › "reads as before: 1 sold left, 1 used, nothing left, used up, 0 cancelled", "edits as before: its expiry, raising and lowering its sessions", "its old refund taken back and brought back again never touches the sessions" |

## Bug 130 — a sold package keeps its sold name (row 2)

| Item | Kind | Result | Evidence |
| --- | --- | --- | --- |
| A-2 the old patient reads "Hair pack of 4", as the bill; a new sale reads "Hair pack of 6" | Done-when | pass | `packages` › "bug 130: a sold package keeps its bill line's name and sessions after the price list changes" |
| A-2 the plan ("last purchases") reads the bill's name | Done-when | pass | `packages` › "bug 130: an invoiced plan row reads its bill line's name; one not yet billed, today's" |
| Old data shows the line's name at once | limit | pass | `packages` › "bug 130: a package written before the change reads its line's name, no migration" |
| New package sales use the new name and sessions | must-not-break | pass | `packages` › "bug 130: a sold package keeps …" (the new sale reads "Hair pack of 6", 6 sessions) |
| Search and filters on packages still work | must-not-break | pass | `packages` › "bug 130: a sold package keeps …" (`is_package=true`, `offering_id` + `status` filters) |

## Bug 147 — a credit used on a new bill comes off the old bill (row 3)

| Item | Kind | Result | Evidence |
| --- | --- | --- | --- |
| A-3 A ₹0 paid, ₹1,000 given back, the file paid once, a second give-back refused | Done-when | pass | `credit-names-bill` › "A gives its money back, B is paid, the file is paid once, A is not given back twice"; `ledger` › "a credit used on another bill moves its own bill's money from paid to refunded" |
| A-3 ₹400 used leaves ₹600 | Done-when | pass | `credit-names-bill` › "part: ₹400 used leaves ₹600 to give back on A, not a rupee more" |
| A-3 undo brings both bills back | Done-when | pass | `credit-names-bill` › "undo: delete, restore, and reverse on a closed day move both bills"; `ledger` › "a reversal of that receipt moves it back; nothing else moves a second bill" |
| A credit with no bill can still be used on a bill | must-not-break | pass | `credit-names-bill` › "a credit naming no bill is used as before (no credit note)" |
| Give back in cash still writes its credit note once | must-not-break | pass | `flow-refund` › "5. the rest is given back in cash, and the books agree" |
| Store-credit returns never counted twice | must-not-break | pass | `return-undo` › "a deleted refund restored after a store-credit return: never more than paid less held" |
| Two at once, retry, another branch, a credit on its own bill | limit | pass | `credit-names-bill` › "two people at once: …", "double click and retry: …", "bill A in another branch: …", "RC8: a credit used on its own bill is refused (409 credit_own_invoice)" |

## Bug 150 — Got it back pays the bill it names (row 3)

| Item | Kind | Result | Evidence |
| --- | --- | --- | --- |
| A-4 the bill is paid; the payment row names the bill | Done-when | pass | `credit-names-bill` › "got it back pays the bill: a receipt on it, the credit got back" (`invoice_id` on the receipt; the number is the list's existing decoration) |
| A-4 ₹100 leaves ₹100 due and ₹100 open | Done-when | pass | `credit-names-bill` › "part: ₹100 leaves ₹100 due and ₹100 open" |
| A-4 a bill already paid is said, not taken twice | Done-when | pass | `credit-names-bill` › "the bill paid meanwhile (old screen): 409 invoice_paid, nothing taken, the credit open", "more than the due: 409 more_than_due" |
| A Take with no bill stays money back; a supplier Take is not changed | must-not-break | pass | `credit-names-bill` › "a take naming no bill, and a supplier take, stay money back"; `ledger` › "bug 150: money received on the bill a take names is got back, not used" |
| Undo (reverse) opens the note and the due again | must-not-break | pass | `credit-names-bill` › "undo: delete, restore, reverse on a closed day, delete the reversal" |
| Money counted once in the day close | must-not-break | pass | `day-close-take` › "a take for a bill got back in cash: one receipt, ₹200 once in cash in, the close balances", "a take naming no bill stays one money-back entry; closing the day balances to the rupee" |
| Two at once, double click | limit | pass | `credit-names-bill` › "two people: Receive on the bill and Got it back at once — the money is taken once", "double click: the same key answers once" |

## Bug 151 — an advance shows and is used on the next bill (row 7)

| Item | Kind | Result | Evidence |
| --- | --- | --- | --- |
| A-5 the advance shows; used, ₹9,160 due, the advance gone, the day's cash unchanged | Done-when | pass | `advance-on-bill` › "A-5: the advance shows, is used on the bill in one step, the due drops, the cash does not move" |
| A-5 the bill / Collect forms show it, one tap | Done-when | open | website (clinozy-fe) |
| An advance can still be taken with no bill and given back | must-not-break | pass | `advance-on-bill` › "advances taken before the change, and a hand-made credit from an advance, show the right left figure"; `advance-credit` › "by hand: only an advance, only its own person, never more than is left" |
| Counted once in the day close | must-not-break | pass | `advance-on-bill` › "A-5: …" (`expected_cash` of the day close), "the advance's day already closed: still used, the closed day never changes" |
| Two at once, retry, another branch, closed day, undo | limit | pass | `advance-on-bill` › "two people use one advance at once on two bills — never more than it holds", "double click and retry: …", "an advance in another branch: …", "undo: delete and restore the use, reverse it and delete the reversal — …"; `advance-credit` › "two people at once: a hand-made credit and a use on a bill of one advance — never more than it holds", "QA: a used-then-undone advance use credit is never restored and paid out twice" |

## Bug 152 — a retry never writes a payment twice

| Item | Kind | Result | Evidence |
| --- | --- | --- | --- |
| A-6 one payment after a lost answer and a retry | Done-when | open | website only ([RC13](decisions.md)); the server's refusal of a changed retry is unchanged |

## Bug 153 — a supplier's open credit is used when a bill is due again (row 1)

| Item | Kind | Result | Evidence |
| --- | --- | --- | --- |
| A-7 delete: ₹700 due, the credit adjusted, ₹700 to pay; undo | Done-when | pass | `reversal-supplier` › "delete: ₹700 due, the credit adjusted; Undo brings the payment back" |
| A-7 after a smaller payment and after a reversal | Done-when | pass | `reversal-supplier` › "a smaller edit, then raising it back", "a reversal on a closed day, and deleting it" |
| Undo right after a delete still puts the payment back | must-not-break | pass | `reversal-supplier` › "delete: … Undo brings the payment back" |
| A supplier credit is never used for more than its amount | must-not-break | pass | `reversal-supplier` › "two payments of one supplier deleted at once stay consistent" (₹300 on the oldest bill only) |
| A clinic stock bill without credits works as before | must-not-break | pass | `reversal-supplier` › "a clinic stock bill without credits works as before" |
| Oldest bill first | limit | pass | `reversal-supplier` › "the newer bill due first, then the older: the credit ends on the oldest" |

## Bug 155 — a payment whose reversal was deleted can be reversed again (row 1)

| Item | Kind | Result | Evidence |
| --- | --- | --- | --- |
| A-8 reverse, delete the reversal, reverse again: one live reversal, the cash right | Done-when | pass | `reversal-supplier` › "reverse, delete the reversal, reverse again: one live reversal, the cash right" |
| A-8 two at once make one reversal | Done-when | pass | `reversal-supplier` › "two Reverse at once: exactly one reversal" |
| A reversed payment still says it is reversed | must-not-break | pass | `reversal-supplier` › "reverse, delete the reversal, reverse again: …" (`reversed_by_payment_id`) |
| A restore of the deleted reversal while a new one is live | limit | pass | `reversal-supplier` › "one wins; the other is a 409 already_reversed — never a restore conflict"; "Undo right after deleting a reversal still works" |

## Bug 148 — a return's refund is never removed alone (row 1)

| Item | Kind | Result | Evidence |
| --- | --- | --- | --- |
| A-9 delete and reverse refused; the mode still changes | Done-when | pass | `return-undo` › "the refund alone can't be deleted or reversed; its mode still changes" |
| A-9 Undo return puts back money, stock and the mark together | Done-when | pass | `return-undo` › "undo return: stock back, the sale paid, returnable again; twice is a 409" |
| A refund not from a return can still be deleted on its day | must-not-break | pass | `return-undo` › "a refund that is not from a return is still deleted on its day and restored" |
| A closed day never changes | must-not-break | pass | `return-undo` › "a refund on a closed day: undo writes a reversal today; the closed day never changes" |
| The 10-second Undo still works | must-not-break | pass | `return-undo` › "a refund that is not from a return is still deleted on its day and restored" (the server's restore; the toast is the website's) |
| Two undos, retry, store credit, another organization | limit | pass | `return-undo` › "two undos at once: one 200, one 409; an undo and a new return at once stay right", "undo return: … twice is a 409" (same key replays), "a store-credit return: undo takes the credit back; a used credit refuses", "another organization’s member: undo is a 404 and nothing moves" |

## Bug 185 — a typed Final stays exact (row 6)

| Item | Kind | Result | Evidence |
| --- | --- | --- | --- |
| A-10 Final 4000 → ₹4,000.00; ₹4,000 paid → fully paid | Done-when | pass | `final-amount` › "a typed Final of ₹4,000 is a ₹4,000.00 bill; ₹4,000 paid makes it fully paid (A-10)"; `amounts` › "₹3,500 + 18% typed as ₹4,000 comes to ₹4,000.00, not ₹3,999.91" |
| A-10 12500 and 13000 exact; the server agrees with the preview | Done-when | pass | `final-amount` › "₹12,500 and ₹13,000 on ₹12,000 + 18% stay exact; the preview agrees"; `amounts-property` › "for every GST slab, either side of the price" |
| A-10 the print and the list agree | Done-when | open | website (clinozy-fe) |
| GST right on the lower price | must-not-break | pass | `amounts` › "₹12,000 + 18% typed as ₹12,500 and ₹13,000 stay exact; a GST-inclusive line too" |
| A typed Disc % still works | must-not-break | pass | `final-amount` › "a bill sent with a percent, and one saved before the change, read and edit as before"; `amounts` › "a line without a final amount is priced exactly as before (regression)" |
| The lowest price rule stays | must-not-break | pass | a final below is a 400 `below_lowest_price` on `items/<n>` (create, change, both previews), at or above is kept exactly: `final-lowest` › "a final below the lowest price (₹3,539 < ₹3,000 + 18%) is a 400 on the line; nothing is written", "a final at the lowest price and above is saved exactly: total = the typed final", "a change to a final below is a 400 and the bill stays; a change to one above is exact"; medicines have no lowest price: "a medicine sale has no lowest price: a final well under its MRP is kept exactly"; `billing-desk` › "bills the best live offer at the branch, never below the lowest price (M26)" |
| An old tab still sending a percent; medicine sales (RC15) | limit | pass | `final-amount` › "an older tab that sends back the stored percent keeps the final; another percent clears it", "a medicine sale line keeps its final across the batches it draws (RC15)"; `validator` › "refuses it with a discount_percent, negative, or past the paisa" |

## Bug 207 — a past sale's profit never changes (row 4)

| Item | Kind | Result | Evidence |
| --- | --- | --- | --- |
| A-11 bought again at another rate: the old sale keeps its margin, a new one uses the new rate | Done-when | pass | `margin` › "the batch bought again at another rate: the old sale keeps its margin, a new one uses the new rate" |
| A-11 units per pack changed; the batch rate edited | Done-when | pass | `margin` › "the medicine's units per pack changed: the old sale keeps its margin and its units", "the batch's rate edited by hand: the old sale keeps its margin" |
| Returns take their share out | must-not-break | pass | `margin` › "a return takes its share out; an undone return no longer does", "a written-off return: the money goes back, the cost of the packs stays" |
| Bills and dues stay as they are | must-not-break | pass | `cost-bill` › "two sales alike but for the batch rate bill the same: ₹336, ₹100 paid, ₹236 due", "emptied, filled by the migration, rate and units changed: the bill, lines and due never move" |
| Old sales frozen at what they show; the previous release during the deploy | limit | pass | `margin` › "old sales are frozen by the migration at what they show today", "a line the previous release wrote (no frozen cost) reads today's rate and pack size" |

## Every bug

| Item | Kind | Result | Evidence |
| --- | --- | --- | --- |
| Past money records are never rewritten | must-not-break | pass | the migrations ([db-changes.md](db-changes.md)) add columns only; the one backfill writes cost columns, proven by `margin` › "old sales are frozen by the migration at what they show today" |
| A website open before the change keeps working | must-not-break | pass | every new body field optional ([route-changes.md](route-changes.md)); `final-amount` › "an older tab …"; `margin` › "a line the previous release wrote …"; `packages` › "a write of the previous release, which knows no such column, is right too" |
